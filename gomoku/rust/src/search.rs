//! 朴素极大极小搜索：胜负快速路径 + alpha-beta 剪枝（无强化学习、无训练权重）

use std::time::Instant;
use crate::eval::{evaluate, INF, MATE};
use crate::moves::{candidates, is_winning_move, legal_move, nearby_cells};
use crate::types::*;

/// 搜索配置：深度、每层候选数与黑方禁手开关
#[derive(Clone, Debug)]
pub struct SearchConfig {
    pub depth: u8,
    pub width: usize,
    pub forbidden: bool,
}

impl Default for SearchConfig {
    fn default() -> Self {
        SearchConfig { depth: 3, width: 8, forbidden: false }
    }
}

/// 一次搜索的结果：落点、评分、访问节点数、深度、耗时（毫秒）
#[derive(Clone, Debug)]
pub struct SearchResult {
    pub pos: usize,
    pub score: i64,
    pub nodes: u64,
    pub depth: u8,
    pub ms: u64,
}

/// negamax 递归：双方统一以当前落子方视角评分，子节点取负切换视角
fn negamax(
    board: &mut Board,
    player: u8,
    d: u8,
    alpha0: i64,
    beta: i64,
    ply: u8,
    cfg: &SearchConfig,
    nodes: &mut u64,
) -> i64 {
    *nodes += 1;
    if d == 0 { return evaluate(board, player); }
    let mut alpha = alpha0;
    let moves = candidates(board, player, cfg.width, cfg.forbidden);
    if moves.is_empty() { return evaluate(board, player); }
    let mut best = -INF;
    for p in moves {
        if is_winning_move(board, p, player) { best = MATE - ply as i64; break; }
        board[p] = player;
        let score = -negamax(board, opposite(player), d - 1, -beta, -alpha, ply + 1, cfg, nodes);
        board[p] = EMPTY;
        if score > best { best = score; }
        if score > alpha { alpha = score; }
        if alpha >= beta { break; }
    }
    best
}

/// 选择落点：立即成五直接走，对方立即成五则封堵，否则做有界 alpha-beta 搜索。
/// # Arguments
/// * `board` - 当前棋盘
/// * `side` - 待落子颜色
/// * `cfg` - 搜索配置
/// # Returns
/// 搜索结果
pub fn search(board: &Board, side: u8, cfg: &SearchConfig) -> SearchResult {
    let start = Instant::now();
    let mut work = board.clone();
    let mut nodes = 0u64;
    let opp = opposite(side);
    let near = nearby_cells(&work);
    if let Some(&win) = near.iter().find(|&&p| {
        legal_move(&work, p, side, cfg.forbidden) && is_winning_move(&work, p, side)
    }) {
        return SearchResult {
            pos: win, score: MATE, nodes: 0, depth: 0, ms: start.elapsed().as_millis() as u64,
        };
    }
    if let Some(&block) = near.iter().find(|&&p| {
        legal_move(&work, p, opp, cfg.forbidden) && is_winning_move(&work, p, opp)
    }) {
        return SearchResult {
            pos: block, score: MATE - 1, nodes: 0, depth: 0, ms: start.elapsed().as_millis() as u64,
        };
    }
    let moves = candidates(&work, side, cfg.width, cfg.forbidden);
    let mut best_pos = idx(7, 7);
    let mut best_score = -INF;
    for p in moves {
        work[p] = side;
        let score = -negamax(&mut work, opp, cfg.depth.saturating_sub(1),
            -INF, INF, 1, cfg, &mut nodes);
        work[p] = EMPTY;
        if score > best_score { best_score = score; best_pos = p; }
    }
    SearchResult {
        pos: best_pos,
        score: if best_score == -INF { evaluate(&work, side) } else { best_score },
        nodes,
        depth: cfg.depth,
        ms: start.elapsed().as_millis() as u64,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::empty_board;

    #[test]
    fn opening_move_is_center() {
        let b = empty_board();
        let cfg = SearchConfig { forbidden: true, ..SearchConfig::default() };
        let r = search(&b, BLACK, &cfg);
        assert_eq!(r.pos, idx(7, 7));
        assert_eq!(r.score, 92);
        assert_eq!(r.nodes, 24);
        assert_eq!(r.depth, 3);
    }

    #[test]
    fn takes_immediate_five() {
        let mut b = empty_board();
        for c in 5..9 { b[idx(7, c)] = BLACK; }
        b[idx(2, 2)] = WHITE;
        let r = search(&b, BLACK, &SearchConfig::default());
        assert!(r.pos == idx(7, 4) || r.pos == idx(7, 9));
        assert_eq!(r.score, MATE);
    }

    #[test]
    fn blocks_opponent_five() {
        let mut b = empty_board();
        for c in 5..9 { b[idx(7, c)] = WHITE; }
        b[idx(2, 2)] = BLACK;
        let r = search(&b, BLACK, &SearchConfig::default());
        assert!(r.pos == idx(7, 4) || r.pos == idx(7, 9));
    }

    #[test]
    fn deterministic_and_does_not_modify_board() {
        let mut b = empty_board();
        b[idx(7, 7)] = BLACK;
        b[idx(7, 8)] = WHITE;
        b[idx(8, 7)] = BLACK;
        let snap = b.clone();
        let a = search(&b, BLACK, &SearchConfig::default());
        let c = search(&b, BLACK, &SearchConfig::default());
        assert_eq!(b, snap);
        assert_eq!(a.pos, c.pos);
        assert_eq!(a.score, c.score);
    }

    #[test]
    fn respects_forbidden_rule() {
        let mut b = empty_board();
        for c in 3..8 { b[idx(7, c)] = BLACK; }
        let cfg = SearchConfig { forbidden: true, ..SearchConfig::default() };
        let r = search(&b, BLACK, &cfg);
        assert_ne!(r.pos, idx(7, 8));
    }
}
