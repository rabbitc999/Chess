use crate::engine::{do_move, initial_board, undo_move};
use crate::eval::{evaluate_for_side, Weights};
use crate::moves::{game_status, legal_moves};
use crate::types::*;
use std::collections::HashMap;

pub const MATE: i32 = 100_000;

pub struct Rng { s: u64 }
impl Rng {
    pub fn new(seed: u64) -> Self { Rng { s: seed } }
    pub fn next(&mut self) -> u64 {
        self.s ^= self.s << 13;
        self.s ^= self.s >> 7;
        self.s ^= self.s << 17;
        self.s
    }
}

fn zobrist() -> [[u64; 16]; 90] {
    let mut r = Rng::new(0xC0FFEE_1234_5678);
    let mut t = [[0u64; 16]; 90];
    for sq in 0..90 { for p in 0..16 { t[sq][p] = r.next(); } }
    t
}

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

#[derive(Clone, Copy)]
struct Entry { depth: i32, score: i32, flag: u8, best: Option<Move> }
const EXACT: u8 = 0;
const LOWER: u8 = 1;
const UPPER: u8 = 2;

const PIECE_VALUE: [i32; 8] = [0, 1000, 20, 20, 45, 90, 45, 10];
fn order_score(m: Move) -> i32 { if m.capture == EMPTY { 0 } else { PIECE_VALUE[type_of(m.capture) as usize] * 10 } }

/// AI 对战节奏控制参数（仅 ai_only 模式生效，人机对战忽略）
#[derive(Clone, Copy, Debug)]
pub struct Pacing {
    /// 当前已走手数
    pub ply: usize,
    /// 最短对局手数门槛：在此之前禁止将死/困毙对方
    pub min_win_ply: usize,
    /// 期望平均手数附近的解禁点：达到后才允许正常将死
    pub target_win_ply: usize,
}

impl Default for Pacing {
    fn default() -> Self { Pacing { ply: 0, min_win_ply: 50, target_win_ply: 80 } }
}

pub struct Engine<'a> {
    pub weights: &'a Weights,
    pub pst: &'a [[f64; 90]; 8],
    pub z: [[u64; 16]; 90],
    tt: HashMap<u64, Entry>,
    pub nodes: u64,
    deadline: std::time::Instant,
    time_limit_ms: u64,
    /// 节奏控制：None 表示普通对局（人机），Some 表示 AI 对战观战模式
    pub pacing: Option<Pacing>,
}

pub struct SearchResult { pub mv: Move, pub score: i32, pub depth: i32, pub nodes: u64 }

impl<'a> Engine<'a> {
    pub fn new(weights: &'a Weights, pst: &'a [[f64; 90]; 8]) -> Self {
        Engine { weights, pst, z: zobrist(), tt: HashMap::with_capacity(200_000), nodes: 0,
            deadline: std::time::Instant::now(), time_limit_ms: 0, pacing: None }
    }

    pub fn set_pacing(&mut self, pacing: Option<Pacing>) { self.pacing = pacing; }

    pub fn set_time_limit(&mut self, ms: u64) {
        self.time_limit_ms = ms;
        self.deadline = std::time::Instant::now() + std::time::Duration::from_millis(ms);
    }

    fn time_up(&self) -> bool { self.time_limit_ms > 0 && std::time::Instant::now() >= self.deadline }
    fn eval(&self, b: &Board, side: u8) -> i32 { evaluate_for_side(b, self.weights, self.pst, side) }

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

    fn negamax(&mut self, b: &mut Board, side: u8, depth: i32, mut alpha: i32, beta: i32, ply: i32) -> i32 {
        self.nodes += 1;
        if self.time_up() { return self.eval(b, side); }
        let key = hash_board(b, side, &self.z);
        let hit = self.tt.get(&key).copied();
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

    /// 判断某着法走完后对方是否无合法着法（即将死/困毙，会立即结束对局）
    fn ends_game(&self, b: &mut Board, side: u8, m: Move) -> bool {
        let cap = do_move(b, m);
        let no_reply = legal_moves(b, opposite(side)).is_empty();
        undo_move(b, m, cap);
        no_reply
    }

    /// 迭代加深搜索；noise/temperature 用于低难度引入随机性
    pub fn search(&mut self, b: &mut Board, side: u8, depth: i32, noise: i32,
                  temperature: f64, rng: &mut Rng) -> Option<SearchResult> {
        self.tt.clear();
        self.nodes = 0;
        let root = legal_moves(b, side);
        if root.is_empty() { return None; }

        // AI 对战节奏控制：解禁点前禁止将死/困毙对方，保证对局长度
        let pacing = self.pacing;
        let paced = pacing.map_or(false, |p| p.ply < p.target_win_ply);
        let hard_filter = pacing.map_or(false, |p| p.ply < p.min_win_ply);
        // 预先标记哪些根着法会结束对局（仅观战节奏模式需要）
        let ending: Vec<bool> = if paced {
            root.iter().map(|&m| self.ends_game(b, side, m)).collect()
        } else {
            vec![false; root.len()]
        };

        let mut chosen = root[0];
        let mut last_score = 0;
        for d in 1..=depth {
            let mut best_score = i32::MIN;
            let mut scored: Vec<(Move, i32)> = Vec::with_capacity(root.len());
            let mut ordered: Vec<usize> = (0..root.len()).collect();
            ordered.sort_by_key(|&i| if root[i] == chosen { 0 } else { 1 });
            for i in ordered {
                let m = root[i];
                // 绝对下限前：直接剔除制胜着法；只要还有别的着法就不允许提前结束
                if hard_filter && ending[i] && root.len() > 1 { continue; }
                let c = do_move(b, m);
                let s = -self.negamax(b, opposite(side), d - 1, -MATE, MATE, 1);
                undo_move(b, m, c);
                // 节奏期内把制胜着法压到极低价，正常应手仍按要求搜索
                let base = if paced && ending[i] { -MATE } else { s };
                let noisy = if noise > 0 { base + (rng.next() % (2 * noise as u64 + 1)) as i32 - noise } else { base };
                scored.push((m, noisy));
                if noisy > best_score { best_score = noisy; chosen = m; }
            }
            if self.time_up() { break; }
            if temperature > 0.0 && scored.len() > 1 {
                let max = scored.iter().map(|x| x.1).max().unwrap_or(0) as f64;
                let ws: Vec<f64> = scored.iter().map(|x| ((x.1 as f64 - max) / temperature).exp()).collect();
                let total: f64 = ws.iter().sum();
                let mut pick = (rng.next() as f64 / u64::MAX as f64) * total;
                for (i, w) in ws.iter().enumerate() {
                    pick -= w;
                    if pick <= 0.0 { chosen = scored[i].0; break; }
                }
            }
            last_score = best_score;
            if best_score > MATE - 100 { break; }
        }
        // 硬保护：噪声/温度抽样后仍可能选中制胜着法，解禁点前强制替换为非制胜着法
        if paced && self.ends_game(b, side, chosen) {
            if let Some(alt) = root.iter().find(|&&m| {
                let cap = do_move(b, m);
                let no_reply = legal_moves(b, opposite(side)).is_empty();
                undo_move(b, m, cap);
                !no_reply
            }) {
                chosen = *alt;
                last_score = -MATE;
            }
        }
        Some(SearchResult { mv: chosen, score: last_score, depth, nodes: self.nodes })
    }
}

pub fn make_rng(seed: u64) -> Rng { Rng::new(seed) }

/// AI 对战模拟统计：每步随机难度（简单/中等/困难）+ 对应噪声 + 节奏参数，
/// 与前端观战模式一致，用于统计对局手数分布。
#[derive(Clone, Debug)]
pub struct SimulateStats {
    pub games: usize,
    pub avg_plies: f64,
    pub min_plies: usize,
    pub max_plies: usize,
    pub short_games: usize, // 低于 50 手的局数
    pub red_wins: usize,
    pub black_wins: usize,
    pub draws: usize,
}

pub fn simulate_ai_games(
    weights: &Weights,
    pst: &[[f64; 90]; 8],
    games: usize,
    seed: u64,
    min_win_ply: usize,
    target_win_ply: usize,
) -> SimulateStats {
    simulate_ai_games_capped(weights, pst, games, seed, min_win_ply, target_win_ply, 0)
}

/// 带裁决上限的模拟：达到 hard_stop_ply 仍未分胜负时按子力/局面评估裁决。
/// hard_stop_ply = 0 表示不裁决。
pub fn simulate_ai_games_capped(
    weights: &Weights,
    pst: &[[f64; 90]; 8],
    games: usize,
    seed: u64,
    min_win_ply: usize,
    target_win_ply: usize,
    hard_stop_ply: usize,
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
            // 裁决上限：达到门槛仍未分胜负时按局面评估判定，避免超长对局
            if hard_stop_ply > 0 && plies >= hard_stop_ply {
                let adv = evaluate_for_side(&board, weights, pst, RED);
                if adv > 30 { red_wins += 1; }
                else if adv < -30 { black_wins += 1; }
                else { draws += 1; }
                break;
            }
            // 前端每步随机选一档难度；噪声沿用三档观战配置
            let pick = (rng.next() % 3) as usize;
            let (depth, noise) = match pick {
                0 => (1, 140),
                1 => (2, 25),
                _ => (3, 0),
            };
            let step_seed = rng.next();
            let mut step_rng = make_rng(step_seed);
            engine.set_pacing(Some(Pacing {
                ply: plies,
                min_win_ply,
                target_win_ply,
            }));
            let mv = match engine.search(&mut board, side, depth, noise, 0.0, &mut step_rng) {
                Some(r) => r.mv,
                None => { draws += 1; break; }
            };
            halfmove = if do_move(&mut board, mv) != EMPTY { 0 } else { halfmove + 1 };
            side = opposite(side);
            plies += 1;
            // 安全阀：极端情况下（双方均无可结束着法）避免死循环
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
