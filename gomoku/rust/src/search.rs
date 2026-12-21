//! Alpha-beta 搜索：迭代加深 + 置换表 + 候选点排序（统一最强配置，无噪声、无节奏限制）

use std::collections::HashMap;
use std::time::Instant;
use crate::engine::{do_move, game_over};
use crate::eval::{evaluate, Weights};
use crate::nnue::Network;
use crate::forbidden::is_forbidden;
use crate::moves::{candidates, is_winning_move, nearby_cells};
use crate::types::*;

const MATE: f64 = 1.0e8;

/// 搜索配置：深度、候选数、噪声、时限、随机种子与节奏/禁手参数
#[derive(Clone, Debug)]
pub struct SearchConfig {
    pub depth: u8,
    pub candidates: usize,
    pub noise: f64,
    pub time_ms: u64,
    pub seed: u64,
    /// 当前已走手数；AI 对战模式由前端/模拟传入
    pub ply: usize,
    /// 仅 AI 对战启用：达到门槛前不主动成五，保证对局长度
    pub ai_only: bool,
    /// 最短对局手数（默认 50）
    pub min_win_ply: usize,
    /// 期望平均手数附近的解禁点（默认 90）
    pub target_win_ply: usize,
    /// 黑方禁手（三三 / 四四 / 长连）
    pub forbidden: bool,
}

impl SearchConfig {
    /// 统一最强配置：3 层迭代加深 + 12 候选，无噪声、无随机采样、无节奏限制。
    /// 保留全部字段以兼容调用方，但节奏字段不再生效。
    pub fn strongest() -> Self {
        SearchConfig {
            depth: 3, candidates: 12, noise: 0.0, time_ms: 2000, seed: 1,
            ply: 0, ai_only: false, min_win_ply: 50, target_win_ply: 80, forbidden: false,
        }
    }

    /// 兼容旧调用：忽略 level，始终返回统一最强配置。
    pub fn for_level(_level: &str) -> Self { Self::strongest() }
}

/// 一次搜索的结果：落点、评分、访问节点数、实际深度、耗时（毫秒）
#[derive(Clone, Debug)]
pub struct SearchResult {
    pub pos: usize,
    pub score: f64,
    pub nodes: u64,
    pub depth: u8,
    pub ms: u64,
}

/// 置换表条目：已搜深度、分数、边界标志(0=精确 1=下界 2=上界)与最佳着法
#[derive(Clone, Copy)]
struct TTEntry {
    depth: i32,
    score: f64,
    flag: u8, // 0=EXACT 1=LOWER 2=UPPER
    best: usize,
}

/// Zobrist 哈希：为每个 (格子,颜色) 与行棋方预生成随机键，用于置换表键
struct Zobrist {
    keys: Vec<u64>,
    side_key: u64,
}

impl Zobrist {
    /// 用固定种子生成哈希键，保证同一局面哈希一致
    fn new() -> Self {
        let mut rng = Rng::new(0xC0FFEE123456789);
        let mut keys = Vec::with_capacity(CELLS * 2);
        for _ in 0..CELLS * 2 { keys.push(rng.next()); }
        Zobrist { keys, side_key: rng.next() }
    }

    /// 计算局面的 Zobrist 哈希：异或所有棋子的键，黑方行棋时再异或 side_key
    fn hash(&self, board: &Board, side: u8) -> u64 {
        let mut h = if side == BLACK { self.side_key } else { 0 };
        for p in 0..CELLS {
            let v = board[p];
            if v == EMPTY { continue; }
            h ^= self.keys[p * 2 + (v as usize - 1)];
        }
        h
    }
}

/// 搜索器：持有棋盘可变借用与配置，封装 negamax、置换表、计时等状态
struct Searcher<'a> {
    board: &'a mut Board,
    side: u8,
    weights: &'a Weights,
    cfg: &'a SearchConfig,
    nnue: Option<&'a Network>,
    zobrist: Zobrist,
    tt: HashMap<u64, TTEntry>,
    nodes: u64,
    start: Instant,
    stopped: bool,
}

impl<'a> Searcher<'a> {
    /// 是否已到达时间上限（time_ms 为 0 表示不限制）
    fn time_up(&self) -> bool {
        self.cfg.time_ms > 0 && self.start.elapsed().as_millis() as u64 >= self.cfg.time_ms
    }

    /// 叶节点评估：线性分 +（可选）NNUE 分×0.6（两者量级接近）
    fn eval(&self, side: u8) -> f64 {
        evaluate(self.board, side, self.weights)
            + match self.nnue {
                Some(net) => crate::eval::evaluate_nnue(self.board, side, net) as f64 * 0.6,
                None => 0.0,
            }
    }

    /// negamax + alpha-beta 主递归：双方统一用当前 side 视角评分，子节点取负切换视角。
    /// 含计时中断、置换表剪枝、TT 最佳着法优先、立即成五早停与置换表写回。
    fn negamax(&mut self, side: u8, depth: i32, mut alpha: f64, beta: f64, ply: i32) -> f64 {
        self.nodes += 1;
        if (self.nodes & 255) == 0 && self.time_up() {
            self.stopped = true;
            return self.eval(side);
        }
        if depth <= 0 {
            return self.eval(side);
        }

        let key = self.zobrist.hash(self.board, side);
        let mut tt_move = usize::MAX;
        if let Some(e) = self.tt.get(&key) {
            tt_move = e.best;
            if e.depth >= depth && ply > 0 {
                match e.flag {
                    0 => return e.score,
                    1 if e.score >= beta => return e.score,
                    2 if e.score <= alpha => return e.score,
                    _ => {}
                }
            }
        }

        let mut moves: Vec<Move> = candidates(self.board, side, self.cfg.candidates)
            .into_iter()
            .filter(|m| !is_forbidden(self.board, m.pos, side, self.cfg.forbidden))
            .collect();
        if moves.is_empty() { return 0.0; }
        // 把置换表记录的最佳着法提到首位，增强剪枝（着法排序）
        if tt_move < CELLS {
            if let Some(i) = moves.iter().position(|m| m.pos == tt_move) {
                let m = moves.remove(i);
                moves.insert(0, m);
            }
        }

        let orig_alpha = alpha;
        let mut best = f64::NEG_INFINITY;
        let mut best_move = moves[0].pos;
        for mv in moves {
            // 立即成五直接给接近 MATE 的胜分，ply 越小分越高（越快取胜越好）
            if is_winning_move(self.board, mv.pos, side) {
                best = MATE - ply as f64;
                best_move = mv.pos;
                break;
            }
            // 试落 -> 递归 -> 撤销，保持棋盘不变
            self.board[mv.pos] = side;
            let score = -self.negamax(opposite(side), depth - 1, -beta, -alpha, ply + 1);
            self.board[mv.pos] = EMPTY;
            if self.stopped { break; }
            if score > best {
                best = score;
                best_move = mv.pos;
            }
            if score > alpha { alpha = score; }
            if alpha >= beta { break; }
        }
        // 未被时间中断时写回置换表：根据 best 与 alpha/beta 关系标注边界类型
        if !self.stopped {
            let flag = if best <= orig_alpha { 2 } else if best >= beta { 1 } else { 0 };
            self.tt.insert(key, TTEntry { depth, score: best, flag, best: best_move });
        }
        best
    }

    /// 根节点搜索：逐个试着并返回按分数降序排列的 (落点, 分数)。
    /// 候选不足时退化为邻域点；用上一轮迭代的分数排序以增强剪枝。
    fn root(&mut self, depth: i32, previous: &HashMap<usize, f64>) -> Vec<(usize, f64)> {
        let mut moves: Vec<Move> = candidates(self.board, self.side, self.cfg.candidates)
            .into_iter()
            .filter(|m| !is_forbidden(self.board, m.pos, self.side, self.cfg.forbidden))
            .collect();
        if moves.is_empty() {
            moves = nearby_cells(self.board)
                .into_iter()
                .filter(|&p| !is_winning_move(self.board, p, self.side)
                    && !is_forbidden(self.board, p, self.side, self.cfg.forbidden))
                .take(self.cfg.candidates)
                .map(Move::new)
                .collect();
        }
        moves.sort_by(|a, b| {
            let sa = previous.get(&a.pos).copied().unwrap_or(f64::NEG_INFINITY);
            let sb = previous.get(&b.pos).copied().unwrap_or(f64::NEG_INFINITY);
            sb.partial_cmp(&sa).unwrap_or(std::cmp::Ordering::Equal)
        });

        let mut scored = Vec::with_capacity(moves.len());
        for mv in &moves {
            if self.time_up() { self.stopped = true; break; }
            if is_winning_move(self.board, mv.pos, self.side) {
                scored.push((mv.pos, MATE));
                continue;
            }
            self.board[mv.pos] = self.side;
            let s = -self.negamax(opposite(self.side), depth - 1, -f64::INFINITY, f64::INFINITY, 1);
            self.board[mv.pos] = EMPTY;
            scored.push((mv.pos, s));
            if self.stopped { break; }
        }
        scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        scored
    }
}

/// 默认搜索（无 NNUE），保持原有调用签名
pub fn search(board: &Board, side: u8, weights: &Weights, cfg: &SearchConfig) -> SearchResult {
    search_impl(board, side, weights, cfg, None)
}

/// 带 NNUE 评估的搜索
pub fn search_with_nnue(board: &Board, side: u8, weights: &Weights, cfg: &SearchConfig,
                        net: &Network) -> SearchResult {
    search_impl(board, side, weights, cfg, Some(net))
}

/// 搜索实现：先处理立即胜/堵，再逐层迭代加深，最后做禁手兜底。
/// nnue 为 Some 时启用 NNUE 混合评估。
fn search_impl(board: &Board, side: u8, weights: &Weights, cfg: &SearchConfig,
               nnue: Option<&Network>) -> SearchResult {
    let start = Instant::now();
    let mut work = board.clone();

    // 立即胜 / 立即堵：无需搜索，始终按胜负优先级处理，无节奏门槛。
    let nearby = nearby_cells(&work);
    if let Some(&p) = nearby.iter().find(|&&p| {
        is_winning_move(&work, p, side)
            && !is_forbidden(&work, p, side, cfg.forbidden)
    }) {
        return SearchResult { pos: p, score: MATE, nodes: 0, depth: 0, ms: start.elapsed().as_millis() as u64 };
    }
    if let Some(&p) = nearby.iter().find(|&&p| {
        is_winning_move(&work, p, opposite(side))
            && !is_forbidden(&work, p, opposite(side), cfg.forbidden)
    }) {
        return SearchResult { pos: p, score: -MATE, nodes: 0, depth: 0, ms: start.elapsed().as_millis() as u64 };
    }

    if candidates(&work, side, cfg.candidates).iter()
        .all(|m| is_forbidden(&work, m.pos, side, cfg.forbidden)) {
        return SearchResult { pos: idx(7, 7), score: 0.0, nodes: 0, depth: 0, ms: 0 };
    }

    let mut s = Searcher {
        board: &mut work,
        side,
        weights,
        cfg,
        nnue,
        zobrist: Zobrist::new(),
        tt: HashMap::new(),
        nodes: 0,
        start,
        stopped: false,
    };

    let mut previous: HashMap<usize, f64> = HashMap::new();
    let mut reached_depth = 0;
    let mut best_pos = idx(7, 7);
    let mut best_score = 0.0;
    let mut pool: Vec<usize> = Vec::new();

    // 迭代加深：逐层搜索，用上一层结果排序下一层；超时则停在已完成的深度
    for depth in 1..=cfg.depth as i32 {
        let pairs = s.root(depth, &previous);
        if pairs.is_empty() { break; }
        if s.stopped && depth > 1 { break; }
        reached_depth = depth;
        best_pos = pairs[0].0;
        best_score = pairs[0].1;
        pool = pairs.iter().take(4).map(|(p, _)| *p).collect();
        previous = pairs.into_iter().collect();
    }

    let nodes = s.nodes;
    drop(s);

    // 禁手保护：若最优着被禁，退而取第一个合法着（原汁原味：无噪声、无节奏限制）
    if is_forbidden(&work, best_pos, side, cfg.forbidden) {
        let alternative = pool.iter().copied()
            .find(|&p| !is_forbidden(&work, p, side, cfg.forbidden))
            .or_else(|| nearby_cells(&work).into_iter()
                .find(|&p| !is_forbidden(&work, p, side, cfg.forbidden)));
        if let Some(p) = alternative {
            best_pos = p;
            best_score = -MATE;
        }
    }

    SearchResult {
        pos: best_pos,
        score: best_score,
        nodes,
        depth: reached_depth as u8,
        ms: start.elapsed().as_millis() as u64,
    }
}

/// AI 对战模拟统计：按前端的实际观战参数（每步随机难度 + 动态种子 + 观赏噪声）运行
#[derive(Clone, Debug)]
pub struct SimulateStats {
    pub games: usize,
    pub min_plies: usize,
    pub max_plies: usize,
    pub avg_plies: f64,
    pub short_games: usize, // 少于 50 手的局数
    pub black_wins: usize,
    pub white_wins: usize,
    pub draws: usize,
}

/// 按统一最强搜索模拟多局，统计对局长度分布（不设步数上限、不人为控制平均或最长手数）。
/// 双方每步都用 3 层无噪声搜索，对局自然进行到分出胜负或棋盘填满。
/// _seed 保留兼容旧调用（确定性搜索无需随机种子）。
pub fn simulate_ai_games(weights: &Weights, games: usize, _seed: u64) -> SimulateStats {
    simulate_ai_games_capped(weights, games)
}

/// 兼容旧调用：噪声缩放参数忽略，统一最强搜索。
pub fn simulate_ai_games_with_noise_scale(
    weights: &Weights,
    games: usize,
    seed: u64,
    _noise_scale: f64,
) -> SimulateStats {
    simulate_ai_games(weights, games, seed)
}

/// 兼容旧调用：节奏门槛参数忽略，统一最强搜索。
pub fn simulate_ai_games_with_tempo(
    weights: &Weights,
    games: usize,
    seed: u64,
    _noise_scale: f64,
    _min_win_ply: usize,
    _target_win_ply: usize,
) -> SimulateStats {
    simulate_ai_games(weights, games, seed)
}

/// 模拟多局 AI 对战的核心实现：统计胜负、平均/最短/最长手数与短局数
fn simulate_ai_games_capped(weights: &Weights, games: usize) -> SimulateStats {
    let mut min_plies = usize::MAX;
    let mut max_plies = 0usize;
    let mut total = 0usize;
    let mut short_games = 0usize;
    let mut black_wins = 0usize;
    let mut white_wins = 0usize;
    let mut draws = 0usize;

    for _ in 0..games {
        let mut board = vec![EMPTY; CELLS];
        let mut side = BLACK;
        let mut last = None;
        let mut plies = 0usize;

        while plies < CELLS {
            if let Some(w) = game_over(&board, last) {
                match w {
                    BLACK => black_wins += 1,
                    WHITE => white_wins += 1,
                    _ => draws += 1,
                }
                break;
            }
            let cfg = SearchConfig::strongest();
            let result = search(&board, side, weights, &cfg);
            let pos = if result.pos < CELLS && board[result.pos] == EMPTY {
                result.pos
            } else {
                match board.iter().position(|&v| v == EMPTY) {
                    Some(p) => p,
                    None => {
                        draws += 1;
                        break;
                    }
                }
            };
            do_move(&mut board, Move::new(pos), side);
            last = Some(pos);
            side = opposite(side);
            plies += 1;
        }

        if plies < 50 { short_games += 1; }
        min_plies = min_plies.min(plies);
        max_plies = max_plies.max(plies);
        total += plies;
    }

    SimulateStats {
        games,
        min_plies: if games == 0 { 0 } else { min_plies },
        max_plies,
        avg_plies: if games == 0 { 0.0 } else { total as f64 / games as f64 },
        short_games,
        black_wins,
        white_wins,
        draws,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::empty_board;

    /// 有四连时应直接成五
    #[test]
    fn takes_immediate_win() {
        let mut b = empty_board();
        for c in 5..9 { b[idx(7, c)] = BLACK; }
        b[idx(2, 2)] = WHITE;
        b[idx(2, 3)] = WHITE;
        let cfg = SearchConfig::for_level("hard");
        let r = search(&b, BLACK, &Weights::default_weights(), &cfg);
        assert!(r.pos == idx(7, 4) || r.pos == idx(7, 9));
        assert_eq!(r.score, MATE);
    }

    /// 对方有四连时应封堵
    #[test]
    fn blocks_immediate_loss() {
        let mut b = empty_board();
        for c in 5..9 { b[idx(7, c)] = WHITE; }
        b[idx(2, 2)] = BLACK;
        b[idx(2, 3)] = BLACK;
        let cfg = SearchConfig::for_level("hard");
        let r = search(&b, BLACK, &Weights::default_weights(), &cfg);
        assert!(r.pos == idx(7, 4) || r.pos == idx(7, 9));
    }

    /// 四连局面应直接成五，不受旧节奏门槛影响
    #[test]
    fn no_pacing_takes_immediate_win() {
        // 无节奏限制：四连局面应直接成五，不因手数门槛拖延（原汁原味）
        let mut b = empty_board();
        for c in 5..9 { b[idx(7, c)] = BLACK; }
        b[idx(2, 2)] = WHITE;
        b[idx(2, 3)] = WHITE;
        let mut cfg = SearchConfig::strongest();
        cfg.ai_only = true;
        cfg.ply = 10; // 旧节奏门槛内，现在应无效
        let r = search(&b, BLACK, &Weights::default_weights(), &cfg);
        assert!(r.pos == idx(7, 4) || r.pos == idx(7, 9), "应立即成五");
    }

    /// 开局落点应位于中心区域
    #[test]
    fn opening_move_is_near_center() {
        let b = empty_board();
        let cfg = SearchConfig::strongest();
        let r = search(&b, BLACK, &Weights::default_weights(), &cfg);
        let (row, col) = rc(r.pos);
        assert!(row >= 5 && row <= 9 && col >= 5 && col <= 9, "落点 {} 不在中心区域", r.pos);
    }

    /// 所有难度档都返回同一最强配置（无噪声）
    #[test]
    fn all_levels_use_unified_strongest_config() {
        // 无难度分档：任意 level 都返回同一最强配置（无噪声）
        for lv in ["easy", "medium", "hard"] {
            let cfg = SearchConfig::for_level(lv);
            assert_eq!(cfg.depth, 3);
            assert_eq!(cfg.noise, 0.0);
        }
    }

    /// 启用禁手时不应落在双三点
    #[test]
    fn forbidden_mode_avoids_double_three_point() {
        let mut b = empty_board();
        for p in [idx(7, 6), idx(7, 8), idx(6, 7), idx(8, 7)] { b[p] = BLACK; }
        let mut cfg = SearchConfig::for_level("hard");
        cfg.noise = 0.0;
        cfg.forbidden = true;
        let r = search(&b, BLACK, &Weights::default_weights(), &cfg);
        assert_ne!(r.pos, idx(7, 7));
    }
}
