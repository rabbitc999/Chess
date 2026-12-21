use crate::engine::{do_move, initial_board, undo_move};
use crate::eval::{evaluate_for_side, Weights};
use crate::nnue::Network;
use crate::moves::{game_status, legal_moves};
use crate::types::*;
use std::collections::HashMap;

pub const MATE: i32 = 100_000;

/// xorshift 伪随机数发生器：状态仅 64 位，供 Zobrist 键与采样使用。
pub struct Rng { s: u64 }
impl Rng {
    /// 用给定种子创建随机数发生器；相同种子产生相同序列。
    pub fn new(seed: u64) -> Self { Rng { s: seed } }
    /// 推进一次状态并返回 64 位随机数。
    pub fn next(&mut self) -> u64 {
        self.s ^= self.s << 13;
        self.s ^= self.s >> 7;
        self.s ^= self.s << 17;
        self.s
    }
}

/// 用固定种子生成 Zobrist 键表：每个（格号, 棋子编码）一个随机 64 位数。
fn zobrist() -> [[u64; 16]; 90] {
    let mut r = Rng::new(0xC0FFEE_1234_5678);
    let mut t = [[0u64; 16]; 90];
    for sq in 0..90 { for p in 0..16 { t[sq][p] = r.next(); } }
    t
}

/// 局面哈希：非空棋子按格号旋转后异或 Zobrist 值，再混入走方键；
/// 旋转与额外常数让相邻格的键差异充分扩散，减少置换表冲突。
pub fn hash_board(board: &Board, side: u8, z: &[[u64; 16]; 90]) -> u64 {
    let mut h = 0x9E3779B97F4A7C15u64;
    for sq in 0..90 {
        let p = board[sq];
        if p != EMPTY {
            h ^= z[sq][p as usize].rotate_left((sq % 31) as u32 + 1);
            h = h.rotate_left(7);
        }
    }
    if side == BLACK { h ^= 0xA5A5A5A5A5A5A5A5; }
    h
}

/// 置换表条目：搜索深度、分数、边界类型与该节点最佳走法（用作排序提示）。
#[derive(Clone, Copy)]
struct Entry { depth: i32, score: i32, flag: u8, best: Option<Move> }
/// 边界类型：精确分 / 下界（beta 截断）/ 上界（alpha 截断）。
const EXACT: u8 = 0;
const LOWER: u8 = 1;
const UPPER: u8 = 2;

/// 走法排序用的子力价值，索引即棋子类型；兵=10、车=90，便于 MVV 优先吃大子。
const PIECE_VALUE: [i32; 8] = [0, 1000, 20, 20, 45, 90, 45, 10];
/// 吃子走法的排序分数：被吃子价值 ×10；不吃子为 0，排在所有吃子之后。
fn order_score(m: Move) -> i32 { if m.capture == EMPTY { 0 } else { PIECE_VALUE[type_of(m.capture) as usize] * 10 } }

/// alpha-beta 搜索引擎：持有权重/位置表引用、Zobrist 表与置换表，原地做/撤销走法。
pub struct Engine<'a> {
    pub weights: &'a Weights,
    pub pst: &'a [[f64; 90]; 8],
    pub z: [[u64; 16]; 90],
    tt: HashMap<u64, Entry>,
    pub nodes: u64,
    deadline: std::time::Instant,
    time_limit_ms: u64,
    /// NNUE 评估网络（Some 时优先于线性评估）
    pub nnue: Option<&'a Network>,
}

/// 搜索返回值：最佳走法、分数、完成深度与访问节点数。
pub struct SearchResult { pub mv: Move, pub score: i32, pub depth: i32, pub nodes: u64 }

impl<'a> Engine<'a> {
    /// 创建引擎：生成 Zobrist 表并预分配置换表；时限默认为 0（不限时）。
    pub fn new(weights: &'a Weights, pst: &'a [[f64; 90]; 8]) -> Self {
        Engine { weights, pst, z: zobrist(), tt: HashMap::with_capacity(200_000), nodes: 0,
            deadline: std::time::Instant::now(), time_limit_ms: 0, nnue: None }
    }

    /// 装载 NNUE 网络，评估将从线性权重切换到神经网络。
    pub fn set_nnue(&mut self, net: &'a Network) { self.nnue = Some(net); }

    /// 设置从调用时刻起 ms 毫秒的截止时间；0 表示不限时。
    pub fn set_time_limit(&mut self, ms: u64) {
        self.time_limit_ms = ms;
        self.deadline = std::time::Instant::now() + std::time::Duration::from_millis(ms);
    }

    /// 是否已超过思考时限；未设置时限时恒为 false。
    fn time_up(&self) -> bool { self.time_limit_ms > 0 && std::time::Instant::now() >= self.deadline }
    /// 局面评估：优先 NNUE（若已装载），否则用线性评估；统一返回走方视角 centipawn。
    fn eval(&self, b: &Board, side: u8) -> i32 {
        match self.nnue {
            Some(net) => crate::eval::evaluate_nnue_cp(b, side, net),
            None => evaluate_for_side(b, self.weights, self.pst, side),
        }
    }

    /// 静态搜索：只延伸吃子着法，消除深度截断处的水平线效应；qdepth 限制吃子链长度。
    /// stand-pat 超过 beta 直接截断，否则更新 alpha 后继续搜索吃子。
    fn quiesce(&mut self, b: &mut Board, side: u8, mut alpha: i32, beta: i32, qdepth: i32) -> i32 {
        self.nodes += 1;
        let stand = self.eval(b, side);
        if stand >= beta { return beta; }
        if stand > alpha { alpha = stand; }
        if qdepth <= 0 || self.time_up() { return alpha; }
        let mut moves = legal_moves(b, side);
        moves.retain(|m| m.capture != EMPTY);
        moves.sort_by(|a, b| order_score(*b).cmp(&order_score(*a)));
        for m in moves {
            let c = do_move(b, m);
            let s = -self.quiesce(b, opposite(side), -beta, -alpha, qdepth - 1);
            undo_move(b, m, c);
            if s >= beta { return beta; }
            if s > alpha { alpha = s; }
        }
        alpha
    }

    /// 负极大主搜索：置换表边界判断 + alpha-beta 剪枝 + 提示着法/MVV 排序。
    /// 换手时对子节点分数取负，无合法走法返回 -MATE+ply（越早被杀分越低）。
    fn negamax(&mut self, b: &mut Board, side: u8, depth: i32, mut alpha: i32, beta: i32, ply: i32) -> i32 {
        self.nodes += 1;
        if self.time_up() { return self.eval(b, side); }
        let key = hash_board(b, side, &self.z);
        let hit = self.tt.get(&key).copied();
        // 缓存条目足够深时按边界类型判断能否直接返回：精确值必然可用，
        // 下界超过 beta 或上界低于 alpha 则说明当前窗口内结果已确定
        if let Some(e) = hit {
            if e.depth >= depth {
                if e.flag == EXACT { return e.score; }
                if e.flag == LOWER && e.score >= beta { return e.score; }
                if e.flag == UPPER && e.score <= alpha { return e.score; }
            }
        }
        let mut moves = legal_moves(b, side);
        if moves.is_empty() { return -MATE + ply; }
        if depth <= 0 { return self.quiesce(b, side, alpha, beta, 3); }

        // 提示着法给极大排序加权，再叠加 MVV；好着法先搜能显著提高剪枝率
        let preferred = hit.and_then(|e| e.best);
        moves.sort_by(|a, b| {
            let pa = preferred.map_or(0, |p| if p == *a { 1_000_000 } else { 0 });
            let pb = preferred.map_or(0, |p| if p == *b { 1_000_000 } else { 0 });
            (pb + order_score(*b)).cmp(&(pa + order_score(*a)))
        });

        let original_alpha = alpha;
        let (mut best, mut best_mv) = (i32::MIN, None);
        for m in moves {
            let c = do_move(b, m);
            let s = -self.negamax(b, opposite(side), depth - 1, -beta, -alpha, ply + 1);
            undo_move(b, m, c);
            if s > best { best = s; best_mv = Some(m); }
            if s > alpha { alpha = s; }
            if alpha >= beta { break; }
        }
        let flag = if best <= original_alpha { UPPER } else if best >= beta { LOWER } else { EXACT };
        self.tt.insert(key, Entry { depth, score: best, flag, best: best_mv });
        best
    }

    /// 迭代加深搜索：纯极大极小 + alpha-beta + 置换表，无噪声、无随机采样、无步数限制。
    /// 参数 noise/temperature/rng 保留以兼容调用方，但不再使用。
    pub fn search(&mut self, b: &mut Board, side: u8, depth: i32, _noise: i32,
                  _temperature: f64, _rng: &mut Rng) -> Option<SearchResult> {
        self.tt.clear();
        self.nodes = 0;
        let root = legal_moves(b, side);
        if root.is_empty() { return None; }

        let mut chosen = root[0];
        let mut last_score = 0;
        for d in 1..=depth {
            let mut best_score = i32::MIN;
            let mut ordered: Vec<usize> = (0..root.len()).collect();
            ordered.sort_by_key(|&i| if root[i] == chosen { 0 } else { 1 });
            for i in ordered {
                let m = root[i];
                let c = do_move(b, m);
                let s = -self.negamax(b, opposite(side), d - 1, -MATE, MATE, 1);
                undo_move(b, m, c);
                if s > best_score { best_score = s; chosen = m; }
            }
            if self.time_up() { break; }
            last_score = best_score;
            if best_score > MATE - 100 { break; }
        }
        Some(SearchResult { mv: chosen, score: last_score, depth, nodes: self.nodes })
    }
}

/// 以种子构造随机数发生器，供训练采样与模拟对局使用。
pub fn make_rng(seed: u64) -> Rng { Rng::new(seed) }

/// AI 对战模拟统计：双方统一用最强搜索（3 层、无噪声、无节奏限制），对局自然结束。
/// 只统计并展示手数分布，不设步数上限、不人为控制平均或最长步数。
#[derive(Clone, Debug)]
pub struct SimulateStats {
    pub games: usize,
    pub avg_plies: f64,
    pub min_plies: usize,
    pub max_plies: usize,
    pub short_games: usize, // 低于 50 手的局数（仅作展示，不构成限制）
    pub red_wins: usize,
    pub black_wins: usize,
    pub draws: usize,
}

/// 模拟 AI 自我对局的便捷入口，直接委托给带死循环安全阀的版本。
/// 双方统一使用最强搜索（3 层、无噪声、无节奏限制），统计手数与胜负分布。
pub fn simulate_ai_games(
    weights: &Weights,
    pst: &[[f64; 90]; 8],
    games: usize,
    seed: u64,
) -> SimulateStats {
    simulate_ai_games_capped(weights, pst, games, seed)
}

/// 对局自然进行到 end，搜集手数统计。仅有一个纯技术性死循环安全阀（600 手），
/// 与节奏控制无关：正常对局在将死/困毙/自然限着时早已结束。
pub fn simulate_ai_games_capped(
    weights: &Weights,
    pst: &[[f64; 90]; 8],
    games: usize,
    seed: u64,
) -> SimulateStats {
    let mut rng = make_rng(seed);
    let mut engine = Engine::new(weights, pst);
    let mut total_plies = 0usize;
    let mut shortest = usize::MAX;
    let mut longest = 0usize;
    let mut short_games = 0usize;
    let mut red_wins = 0usize;
    let mut black_wins = 0usize;
    let mut draws = 0usize;

    for _ in 0..games {
        let mut board = initial_board();
        let mut side = RED;
        let mut halfmove = 0u32;
        let mut plies = 0usize;
        loop {
            let st = game_status(&mut board, side, halfmove);
            if st.over {
                match st.winner {
                    Some(RED) => red_wins += 1,
                    Some(BLACK) => black_wins += 1,
                    None => draws += 1,
                    _ => {}
                }
                break;
            }
            let step_seed = rng.next();
            let mut step_rng = make_rng(step_seed);
            // 统一最强搜索：3 层，无噪声、无随机采样、无节奏限制
            let mv = match engine.search(&mut board, side, 3, 0, 0.0, &mut step_rng) {
                Some(r) => r.mv,
                None => { draws += 1; break; }
            };
            halfmove = if do_move(&mut board, mv) != EMPTY { 0 } else { halfmove + 1 };
            side = opposite(side);
            plies += 1;
            // 纯技术性死循环安全阀（非节奏控制）：极端情况下双方均无可结束着法时退出
            if plies >= 600 { draws += 1; break; }
        }
        total_plies += plies;
        shortest = shortest.min(plies);
        longest = longest.max(plies);
        if plies < 50 { short_games += 1; }
    }

    SimulateStats {
        games,
        avg_plies: total_plies as f64 / games as f64,
        min_plies: shortest,
        max_plies: longest,
        short_games,
        red_wins,
        black_wins,
        draws,
    }
}
