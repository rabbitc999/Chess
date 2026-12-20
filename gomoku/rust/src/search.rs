//! Alpha-beta 搜索：迭代加深 + 置换表 + 候选点排序 + 难度噪声

use std::collections::HashMap;
use std::time::Instant;
use crate::engine::{do_move, game_over};
use crate::eval::{evaluate, Weights};
use crate::forbidden::is_forbidden;
use crate::moves::{candidates, is_winning_move, nearby_cells};
use crate::types::*;

const MATE: f64 = 1.0e8;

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
    fn base(depth: u8, candidates: usize, noise: f64, time_ms: u64, seed: u64) -> Self {
        SearchConfig {
            depth, candidates, noise, time_ms, seed,
            ply: 0, ai_only: false, min_win_ply: 50, target_win_ply: 80, forbidden: false,
        }
    }

    pub fn for_level(level: &str) -> Self {
        match level {
            "easy" => Self::base(1, 8, 0.55, 500, 1),
            "medium" => Self::base(2, 10, 0.18, 1000, 2),
            _ => Self::base(3, 12, 0.0, 2000, 3),
        }
    }
}

#[derive(Clone, Debug)]
pub struct SearchResult {
    pub pos: usize,
    pub score: f64,
    pub nodes: u64,
    pub depth: u8,
    pub ms: u64,
}

#[derive(Clone, Copy)]
struct TTEntry {
    depth: i32,
    score: f64,
    flag: u8, // 0=EXACT 1=LOWER 2=UPPER
    best: usize,
}

struct Zobrist {
    keys: Vec<u64>,
    side_key: u64,
}

impl Zobrist {
    fn new() -> Self {
        let mut rng = Rng::new(0xC0FFEE123456789);
        let mut keys = Vec::with_capacity(CELLS * 2);
        for _ in 0..CELLS * 2 { keys.push(rng.next()); }
        Zobrist { keys, side_key: rng.next() }
    }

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

struct Searcher<'a> {
    board: &'a mut Board,
    side: u8,
    weights: &'a Weights,
    cfg: &'a SearchConfig,
    zobrist: Zobrist,
    tt: HashMap<u64, TTEntry>,
    nodes: u64,
    start: Instant,
    stopped: bool,
}

impl<'a> Searcher<'a> {
    fn time_up(&self) -> bool {
        self.cfg.time_ms > 0 && self.start.elapsed().as_millis() as u64 >= self.cfg.time_ms
    }

    fn negamax(&mut self, side: u8, depth: i32, mut alpha: f64, beta: f64, ply: i32) -> f64 {
        self.nodes += 1;
        if (self.nodes & 255) == 0 && self.time_up() {
            self.stopped = true;
            return evaluate(self.board, side, self.weights);
        }
        if depth <= 0 {
            return evaluate(self.board, side, self.weights);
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
            if is_winning_move(self.board, mv.pos, side) {
                best = MATE - ply as f64;
                best_move = mv.pos;
                break;
            }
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
        if !self.stopped {
            let flag = if best <= orig_alpha { 2 } else if best >= beta { 1 } else { 0 };
            self.tt.insert(key, TTEntry { depth, score: best, flag, best: best_move });
        }
        best
    }

    /// 返回按分数排序的 (pos, score)
    fn root(&mut self, depth: i32, previous: &HashMap<usize, f64>) -> Vec<(usize, f64)> {
        let mut moves: Vec<Move> = candidates(self.board, self.side, self.cfg.candidates)
            .into_iter()
            .filter(|m| !is_forbidden(self.board, m.pos, self.side, self.cfg.forbidden))
            .collect();
        // AI 对战节奏控制：50 手前绝不主动成五，保证对局下限
        if self.cfg.ai_only && self.cfg.ply < self.cfg.min_win_ply {
            moves.retain(|m| !is_winning_move(self.board, m.pos, self.side));
        }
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
                let win_allowed = !self.cfg.ai_only || self.cfg.ply >= self.cfg.target_win_ply;
                scored.push((mv.pos, if win_allowed { MATE } else { -MATE }));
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

pub fn search(board: &Board, side: u8, weights: &Weights, cfg: &SearchConfig) -> SearchResult {
    let start = Instant::now();
    let mut work = board.clone();

    // 立即胜 / 立即堵：无需搜索。AI 对战在节奏门槛前跳过立即胜，但仍必须堵对方。
    let nearby = nearby_cells(&work);
    let win_allowed = !cfg.ai_only || cfg.ply >= cfg.target_win_ply;
    if win_allowed {
        if let Some(&p) = nearby.iter().find(|&&p| {
            is_winning_move(&work, p, side)
                && !is_forbidden(&work, p, side, cfg.forbidden)
        }) {
            return SearchResult { pos: p, score: MATE, nodes: 0, depth: 0, ms: start.elapsed().as_millis() as u64 };
        }
    }
    let paced = cfg.ai_only && cfg.ply < cfg.target_win_ply;
    if let Some(&p) = nearby.iter().find(|&&p| {
        is_winning_move(&work, p, opposite(side))
            && !(paced && is_winning_move(&work, p, side))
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

    // 难度噪声：按概率在较次的候选里随机选，制造可被击败的弱点
    let mut rng = Rng::new(cfg.seed.wrapping_mul(6364136223846793005).wrapping_add(nodes));
    if cfg.noise > 0.0 && !pool.is_empty() && rng.unit() < cfg.noise {
        best_pos = pool[rng.below(pool.len())];
    }

    // AI 对战节奏硬保护：噪声抽样后仍禁止提前成五，保证最小手数与平均手数目标。
    if (cfg.ai_only && cfg.ply < cfg.target_win_ply && is_winning_move(&work, best_pos, side))
        || is_forbidden(&work, best_pos, side, cfg.forbidden) {
        let alternative = pool.iter().copied()
            .find(|&p| !is_winning_move(&work, p, side) && !is_forbidden(&work, p, side, cfg.forbidden))
            .or_else(|| nearby_cells(&work).into_iter()
                .find(|&p| !is_winning_move(&work, p, side) && !is_forbidden(&work, p, side, cfg.forbidden)));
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

/// 按前端 AI 对战配置模拟多局，统计对局长度分布。
/// 每步随机选择简单/中等/困难，并分别使用 0.55/0.35/0.22 的观赏噪声。
pub fn simulate_ai_games(weights: &Weights, games: usize, seed: u64) -> SimulateStats {
    simulate_ai_games_with_noise_scale(weights, games, seed, 1.0)
}

/// 与 simulate_ai_games 相同，但可整体缩放观战噪声，用于评估扰动强度对对局长度的影响。
pub fn simulate_ai_games_with_noise_scale(
    weights: &Weights,
    games: usize,
    seed: u64,
    noise_scale: f64,
) -> SimulateStats {
    simulate_ai_games_with_tempo(weights, games, seed, noise_scale, 50, 80)
}

/// 可指定节奏门槛的模拟入口，用于标定平均手数。
pub fn simulate_ai_games_with_tempo(
    weights: &Weights,
    games: usize,
    seed: u64,
    noise_scale: f64,
    min_win_ply: usize,
    target_win_ply: usize,
) -> SimulateStats {
    let mut rng = Rng::new(seed);
    let levels = ["easy", "medium", "hard"];
    let base_noise = [0.55f64, 0.35, 0.22];
    let spectator_noise = [
        (base_noise[0] * noise_scale).clamp(0.0, 1.0),
        (base_noise[1] * noise_scale).clamp(0.0, 1.0),
        (base_noise[2] * noise_scale).clamp(0.0, 1.0),
    ];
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
            let li = rng.below(levels.len());
            let mut cfg = SearchConfig::for_level(levels[li]);
            cfg.seed = (rng.next() & 0xFFFF_FFFF) as u64;
            cfg.noise = spectator_noise[li];
            cfg.ply = plies;
            cfg.ai_only = true;
            cfg.min_win_ply = min_win_ply;
            cfg.target_win_ply = target_win_ply;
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

    #[test]
    fn ai_mode_delays_win_until_target_ply() {
        let mut b = empty_board();
        for c in 5..9 { b[idx(7, c)] = BLACK; }
        b[idx(2, 2)] = WHITE;
        b[idx(2, 3)] = WHITE;
        let mut early = SearchConfig::for_level("hard");
        early.ai_only = true;
        early.ply = 10;
        let r = search(&b, BLACK, &Weights::default_weights(), &early);
        assert!(r.pos != idx(7, 4) && r.pos != idx(7, 9));

        let mut late = early;
        late.ply = 80;
        let r = search(&b, BLACK, &Weights::default_weights(), &late);
        assert!(r.pos == idx(7, 4) || r.pos == idx(7, 9));
    }

    #[test]
    fn opening_move_is_near_center() {
        let b = empty_board();
        let cfg = SearchConfig::for_level("medium");
        let r = search(&b, BLACK, &Weights::default_weights(), &cfg);
        let (row, col) = rc(r.pos);
        assert!(row >= 5 && row <= 9 && col >= 5 && col <= 9, "落点 {} 不在中心区域", r.pos);
    }

    #[test]
    fn hard_level_has_more_depth_than_easy() {
        assert!(SearchConfig::for_level("hard").depth > SearchConfig::for_level("easy").depth);
        assert!(SearchConfig::for_level("hard").noise < SearchConfig::for_level("easy").noise);
    }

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
