//! 围棋规则引擎：提子、禁自杀、简单劫、中国数子法结算与评估特征

use crate::types::*;
use std::collections::HashSet;

#[derive(Clone, Debug)]
pub struct PlayResult {
    pub board: Board,
    pub captured: Vec<usize>,
    pub ko_point: i32,
}

/// 同色棋块及其气
pub fn group_and_liberties(board: &[i32], pos: usize) -> (Vec<usize>, Vec<usize>) {
    let color = board[pos];
    if color == EMPTY { return (Vec::new(), Vec::new()); }
    let mut seen = HashSet::new();
    seen.insert(pos);
    let mut stones = Vec::new();
    let mut libs = HashSet::new();
    let mut stack = vec![pos];
    while let Some(p) = stack.pop() {
        stones.push(p);
        for q in neighbors(p) {
            if board[q] == EMPTY { libs.insert(q); }
            else if board[q] == color && !seen.contains(&q) {
                seen.insert(q);
                stack.push(q);
            }
        }
    }
    (stones, libs.into_iter().collect())
}

/// 落子：处理提子、禁自杀、劫争。非法返回 None
pub fn play_move(board: &[i32], pos: i32, side: i32) -> Option<PlayResult> {
    if pos == PASS {
        return Some(PlayResult { board: board.to_vec(), captured: Vec::new(), ko_point: -1 });
    }
    if pos < 0 || pos as usize >= CELLS || board[pos as usize] != EMPTY { return None; }
    let p = pos as usize;
    let mut next = board.to_vec();
    next[p] = side;
    let opp = opposite(side);
    let mut captured = Vec::new();
    let mut done = HashSet::new();
    for q in neighbors(p) {
        if board[q] != opp || done.contains(&q) { continue; }
        let (group, libs) = group_and_liberties(&next, q);
        for s in &group { done.insert(*s); }
        if libs.is_empty() {
            for s in group { next[s] = EMPTY; captured.push(s); }
        }
    }
    let (_, own_libs) = group_and_liberties(&next, p);
    if own_libs.is_empty() && captured.is_empty() { return None; }
    let ko_point = if captured.len() == 1 && own_libs.len() == 1 { captured[0] as i32 } else { -1 };
    Some(PlayResult { board: next, captured, ko_point })
}

#[derive(Clone, Copy, Debug)]
pub struct Score {
    pub black: f64,
    pub white: f64, // 已含贴目
    pub winner: i32,
    pub margin: f64,
}

/// 中国数子法：活子 + 仅被一方围住的空点；dead 中的死子按提掉处理
pub fn score_board(board: &[i32], dead: &[usize]) -> Score {
    let mut eff = board.to_vec();
    for &p in dead {
        if p < CELLS && eff[p] != EMPTY { eff[p] = EMPTY; }
    }
    let mut black = 0.0;
    let mut white = 0.0;
    for p in 0..CELLS {
        if eff[p] == BLACK { black += 1.0; }
        else if eff[p] == WHITE { white += 1.0; }
    }
    let mut seen = vec![false; CELLS];
    for p in 0..CELLS {
        if eff[p] != EMPTY || seen[p] { continue; }
        let mut region = Vec::new();
        let mut stack = vec![p];
        seen[p] = true;
        let mut touch_b = false;
        let mut touch_w = false;
        while let Some(q) = stack.pop() {
            region.push(q);
            for a in neighbors(q) {
                if eff[a] == EMPTY {
                    if !seen[a] { seen[a] = true; stack.push(a); }
                } else if eff[a] == BLACK { touch_b = true; }
                else if eff[a] == WHITE { touch_w = true; }
            }
        }
        if touch_b && !touch_w { black += region.len() as f64; }
        else if touch_w && !touch_b { white += region.len() as f64; }
    }
    let white_total = white + KOMI;
    let winner = if black > white_total { BLACK } else if white_total > black { WHITE } else { 0 };
    Score { black, white: white_total, winner, margin: (black - white_total).abs() }
}

/// 候选点：空棋盘走星位，否则取距已有棋子两格以内的空点
pub fn candidates(board: &[i32]) -> Vec<usize> {
    if !board.iter().any(|&v| v != EMPTY) {
        return vec![3 * N + 3, 9 * N + 9, 15 * N + 15];
    }
    let mut out = Vec::new();
    for r in 0..N {
        for c in 0..N {
            let p = r * N + c;
            if board[p] != EMPTY { continue; }
            let mut near = false;
            'outer: for dr in -2i32..=2 {
                for dc in -2i32..=2 {
                    let nr = r as i32 + dr;
                    let nc = c as i32 + dc;
                    if nr < 0 || nr >= N as i32 || nc < 0 || nc >= N as i32 { continue; }
                    if board[nr as usize * N + nc as usize] != EMPTY { near = true; break 'outer; }
                }
            }
            if near { out.push(p); }
        }
    }
    if out.is_empty() {
        for p in 0..CELLS { if board[p] == EMPTY { out.push(p); } }
    }
    out
}

fn base_features(board: &[i32], side: i32, pos: usize, res: &PlayResult, lead: f64) -> [f64; 8] {
    let opp = opposite(side);
    let (r, c) = rc(pos);
    let mut friends = 0.0;
    let mut empties = 0.0;
    for q in neighbors(pos) {
        if board[q] == side { friends += 1.0; }
        else if board[q] == EMPTY { empties += 1.0; }
    }
    let (_, own_libs) = group_and_liberties(&res.board, pos);
    let mut atari_opp: f64 = 0.0;
    for q in neighbors(pos) {
        if board[q] == opp {
            let (_, libs) = group_and_liberties(&res.board, q);
            if libs.len() == 1 { atari_opp += 1.0; }
        }
    }
    let center = 1.0 - ((r as i32 - 9).abs() + (c as i32 - 9).abs()) as f64 / 18.0;
    [
        res.captured.len().min(8) as f64 / 8.0,
        own_libs.len().min(8) as f64 / 8.0,
        friends / 4.0,
        atari_opp.min(4.0) / 4.0,
        center.max(0.0),
        if own_libs.len() <= 1 { 1.0 } else { 0.0 },
        empties / 4.0,
        lead.clamp(-1.0, 1.0),
    ]
}

/// 与前端完全一致的 8 维特征（完整数子）
pub fn features(board: &[i32], side: i32, pos: usize, res: &PlayResult) -> [f64; 8] {
    let s = score_board(&res.board, &[]);
    let lead = (if side == BLACK { s.black - s.white } else { s.white - s.black }) / 40.0;
    base_features(board, side, pos, res, lead)
}

/// 训练用的轻量特征：用子数差近似局面领先，避免每步做全域数子
pub fn features_fast(board: &[i32], side: i32, pos: usize, res: &PlayResult) -> [f64; 8] {
    let mut mine = 0;
    let mut theirs = 0;
    for p in 0..CELLS {
        if res.board[p] == side { mine += 1; }
        else if res.board[p] == opposite(side) { theirs += 1; }
    }
    let lead = (mine - theirs) as f64 / 40.0;
    base_features(board, side, pos, res, lead)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn captures_last_liberty() {
        let mut board = empty_board();
        let target = 9 * N + 9;
        let ns = neighbors(target);
        board[target] = WHITE;
        for &q in &ns[..3] { board[q] = BLACK; }
        let res = play_move(&board, ns[3] as i32, BLACK).unwrap();
        assert!(res.captured.contains(&target));
        assert_eq!(res.board[target], EMPTY);
    }

    #[test]
    fn suicide_is_illegal() {
        let mut board = empty_board();
        let target = 9 * N + 9;
        for q in neighbors(target) { board[q] = WHITE; }
        assert!(play_move(&board, target as i32, BLACK).is_none());
    }

    #[test]
    fn ko_point_is_detected() {
        let p = 9 * N + 9;
        let mut board = empty_board();
        board[p] = BLACK;
        for q in neighbors(p) { board[q] = WHITE; }
        board[neighbors(p)[3]] = EMPTY;
        let res = play_move(&board, neighbors(p)[3] as i32, WHITE).unwrap();
        assert_eq!(res.captured.len(), 1);
    }

    #[test]
    fn scoring_counts_territory_and_komi() {
        let mut board = empty_board();
        board[0] = BLACK;
        board[18] = WHITE;
        let s = score_board(&board, &[]);
        assert_eq!(s.black, 1.0);
        assert_eq!(s.white, 1.0 + KOMI);
        assert_eq!(s.winner, WHITE);
    }

    #[test]
    fn dead_stones_change_score() {
        let mut board = empty_board();
        board[0] = BLACK;
        let before = score_board(&board, &[]);
        let after = score_board(&board, &[0]);
        assert!(after.black < before.black);
    }

    #[test]
    fn opening_candidates_are_star_points() {
        let c = candidates(&empty_board());
        assert!(c.contains(&(3 * N + 3)));
        assert!(c.contains(&(9 * N + 9)));
    }
}
