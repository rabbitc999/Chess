//! 手工规则与棋形模式匹配的围棋引擎。
//! 只用显式编写的战术手顺、棋形模板与布局常识打分，不含神经网络、强化学习或深搜索，
//! 目标是下出像初学者的自然着手，让有基本围棋知识的人类能够战胜。
//! 与前端 src/heuristic.ts 使用同一套规则与分值，确保前后端选点一致。

use std::collections::HashSet;
use crate::engine::{candidates, group_and_liberties, play_move, PlayResult};
use crate::types::*;

/// 一次选点的结果。
#[derive(Clone, Copy, Debug)]
pub struct HeuristicResult {
    /// 选中的落点索引，PASS 表示虚着
    pub pos: i32,
    /// 该着的启发式评分
    pub score: i32,
    /// 评估过的候选点数量
    pub nodes: usize,
}

const STAR_POINTS: [usize; 5] = [3 * N + 3, 3 * N + 15, 15 * N + 3, 15 * N + 15, 9 * N + 9];
const KOMOKU: [usize; 8] = [
    2 * N + 3, 3 * N + 2, 2 * N + 15, 3 * N + 16,
    15 * N + 2, 16 * N + 3, 15 * N + 16, 16 * N + 15,
];
const ORTHOGONAL: [(i32, i32); 4] = [(-1, 0), (1, 0), (0, -1), (0, 1)];
const DIAGONAL: [(i32, i32); 4] = [(-1, -1), (-1, 1), (1, -1), (1, 1)];
const KNIGHT: [(i32, i32); 8] = [
    (-1, -2), (-1, 2), (1, -2), (1, 2),
    (-2, -1), (-2, 1), (2, -1), (2, 1),
];

/// 取棋盘上某点的颜色，越界返回 -1。
#[inline]
fn stone_at(board: &[i32], row: i32, col: i32) -> i32 {
    if row < 0 || row >= N as i32 || col < 0 || col >= N as i32 { return -1; }
    board[(row as usize) * N + col as usize]
}

/// 按四条轴的模式查表：F 己方、E 对方、. 空、X 棋盘外，两端字符按字典序排列。
fn axis_pattern_score(key: &str) -> i32 {
    match key {
        "FF" => 14,
        "F." => 5,
        ".." => 1,
        "FE" => 2,
        "E." => -3,
        "EE" => -6,
        _ => 0,
    }
}

/// 计算当前行棋方在 8 邻域内与棋子的间距分，避免贴成一团又鼓励合理开拆。
fn spacing_score(board: &[i32], row: i32, col: i32, side: i32) -> i32 {
    let mut adjacent = 0;
    let mut nearby = 0;
    let mut enemy_adjacent = 0;
    for dr in -1..=1 {
        for dc in -1..=1 {
            if dr == 0 && dc == 0 { continue; }
            let stone = stone_at(board, row + dr, col + dc);
            if stone == side { adjacent += 1; }
            else if stone == opposite(side) { enemy_adjacent += 1; }
        }
    }
    for dr in -3i32..=3 {
        for dc in -3i32..=3 {
            if dr.abs() < 2 && dc.abs() < 2 { continue; }
            if stone_at(board, row + dr, col + dc) == side { nearby += 1; }
        }
    }
    adjacent * -3 + enemy_adjacent * -4 + nearby.min(4) * 3
}

/// 按四条轴匹配手工棋形模式，并识别尖、跳、飞、拆等常见形。
fn shape_score(board: &[i32], row: i32, col: i32, side: i32) -> i32 {
    let mut score = 0;
    let axes: [[(i32, i32); 2]; 4] = [
        [(-1, 0), (1, 0)],
        [(0, -1), (0, 1)],
        [(-1, -1), (1, 1)],
        [(-1, 1), (1, -1)],
    ];
    let encode = |dr: i32, dc: i32| -> char {
        match stone_at(board, row + dr, col + dc) {
            -1 => 'X',
            EMPTY => '.',
            stone if stone == side => 'F',
            _ => 'E',
        }
    };
    for [a, b] in axes {
        let mut ends = [encode(a.0, a.1), encode(b.0, b.1)];
        ends.sort();
        let key = format!("{}{}", ends[0], ends[1]);
        score += axis_pattern_score(&key);
    }
    for (dr, dc) in ORTHOGONAL {
        if stone_at(board, row + dr, col + dc) == EMPTY
            && stone_at(board, row + dr * 2, col + dc * 2) == side { score += 8; }
        if stone_at(board, row + dr, col + dc) == EMPTY
            && stone_at(board, row + dr * 2, col + dc * 2) == EMPTY
            && stone_at(board, row + dr * 3, col + dc * 3) == side { score += 4; }
    }
    let has_diagonal_friend = DIAGONAL.iter()
        .any(|&(dr, dc)| stone_at(board, row + dr, col + dc) == side);
    if has_diagonal_friend && ORTHOGONAL.iter().all(|&(dr, dc)| {
        stone_at(board, row + dr, col + dc) != opposite(side)
    }) { score += 6; }
    if KNIGHT.iter().any(|&(dr, dc)| stone_at(board, row + dr, col + dc) == side) { score += 4; }
    score
}

/// 手工布局位置分：一线二线不利、三四线优先，星位与小目额外加分。
fn position_score(pos: usize) -> i32 {
    let (row, col) = rc(pos);
    let edge = row.min(col).min(N - 1 - row).min(N - 1 - col);
    let mut score = match edge {
        0 => -14,
        1 => -5,
        2 => 9,
        3 => 7,
        _ => 2,
    };
    let in_corner_band = (row <= 4 || row >= 14) && (col <= 4 || col >= 14);
    if in_corner_band { score += 5; }
    if STAR_POINTS.contains(&pos) { score += 10; }
    if KOMOKU.contains(&pos) { score += 7; }
    score
}

/// 战术手顺：提子、打吃、救己方被打吃块、自身气数，全部只看当前一手。
fn tactical_score(board: &[i32], pos: usize, side: i32, result: &PlayResult) -> i32 {
    let opp = opposite(side);
    let mut score = 0;
    if !result.captured.is_empty() {
        score += 110 + (result.captured.len() as i32 - 1) * 35;
    }
    let (row, col) = rc(pos);
    let mut around = Vec::with_capacity(4);
    if row > 0 { around.push(pos - N); }
    if row + 1 < N { around.push(pos + N); }
    if col > 0 { around.push(pos - 1); }
    if col + 1 < N { around.push(pos + 1); }

    let mut atari_enemy = 0;
    let mut saved_friend = 0;
    let mut checked = HashSet::new();
    for &q in &around {
        if checked.contains(&q) { continue; }
        let (before_stones, before_libs) = group_and_liberties(board, q);
        for s in before_stones { checked.insert(s); }
        if board[q] == opp {
            let (_, after_libs) = group_and_liberties(&result.board, q);
            if after_libs.len() == 1 { atari_enemy += 1; }
        } else if board[q] == side && before_libs.len() == 1 {
            let (_, after_libs) = group_and_liberties(&result.board, q);
            if after_libs.len() >= 2 { saved_friend += 1; }
        }
    }
    score += atari_enemy.min(3) * 40 + saved_friend.min(3) * 55;
    let (_, own_libs) = group_and_liberties(&result.board, pos);
    score += own_libs.len().min(8) as i32 * 3;
    if own_libs.len() == 1 && result.captured.is_empty() { score -= 40; }
    score
}

/// 对棋盘与行棋方做确定性 32 位哈希，用于温和失误而不引入随机性。
fn board_hash(board: &[i32], side: i32) -> u32 {
    let mut hash: u32 = if side == BLACK { 2166136261 } else { 2166136262 };
    for (p, &stone) in board.iter().enumerate() {
        if stone != EMPTY {
            hash = (hash ^ ((p + 1) as u32))
                .wrapping_mul(31)
                .wrapping_add(stone as u32);
        }
    }
    hash
}

/// 生成候选点：开局允许全盘占角，棋子变多后集中到局部接触处。
fn candidate_points(board: &[i32]) -> Vec<usize> {
    let stones = board.iter().filter(|&&v| v != EMPTY).count();
    if stones < 6 {
        return board.iter().enumerate()
            .filter(|&(_, &v)| v == EMPTY)
            .map(|(p, _)| p)
            .collect();
    }
    candidates(board)
}

/// 用手工规则与棋形模式为当前局面选点，与前端 chooseHeuristicMove 完全等价。
pub fn choose_heuristic_move(board: &[i32], side: i32) -> HeuristicResult {
    let mut scored: Vec<(usize, i32)> = Vec::new();
    for pos in candidate_points(board) {
        if let Some(result) = play_move(board, pos as i32, side) {
            let (row, col) = rc(pos);
            let total = tactical_score(board, pos, side, &result)
                + shape_score(board, row as i32, col as i32, side)
                + position_score(pos)
                + spacing_score(board, row as i32, col as i32, side);
            scored.push((pos, total));
        }
    }
    if scored.is_empty() { return HeuristicResult { pos: PASS, score: 0, nodes: 0 }; }
    scored.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let top_score = scored[0].1;
    let mild_count = scored.iter().take(3).filter(|&&(_, s)| top_score - s <= 10).count();
    let hash = board_hash(board, side);
    let chosen = if mild_count > 1 && hash % 5 == 0 {
        scored[(hash >> 4) as usize % mild_count]
    } else {
        scored[0]
    };
    HeuristicResult { pos: chosen.0 as i32, score: chosen.1, nodes: scored.len() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opening_chooses_star_point() {
        let result = choose_heuristic_move(&empty_board(), BLACK);
        assert!(STAR_POINTS.contains(&(result.pos as usize)));
        assert!(result.nodes > 0);
    }

    #[test]
    fn captures_when_possible() {
        let mut board = empty_board();
        board[9 * N + 9] = WHITE;
        board[8 * N + 9] = BLACK;
        board[10 * N + 9] = BLACK;
        board[9 * N + 8] = BLACK;
        let result = choose_heuristic_move(&board, BLACK);
        assert_eq!(result.pos, (9 * N + 10) as i32);
    }

    #[test]
    fn full_board_returns_pass() {
        let board = vec![BLACK; CELLS];
        assert_eq!(choose_heuristic_move(&board, WHITE).pos, PASS);
    }

    /// 与前端 heuristic.test.ts 的五个局面逐项一致。
    #[test]
    fn parity_cases() {
        let cases: Vec<(Vec<usize>, i32, i32, usize)> = vec![
            (vec![], 60, 38, 361),
            (vec![3 * N + 3], 72, 38, 360),
            (vec![3 * N + 3, 15 * N + 15, 3 * N + 15], 301, 39, 358),
            (vec![9 * N + 9, 8 * N + 9, 9 * N + 10, 10 * N + 9, 9 * N + 8], 288, 38, 356),
            (vec![3 * N + 3, 3 * N + 4, 15 * N + 15, 4 * N + 3, 15 * N + 16], 41, 68, 356),
        ];
        for (moves, pos, score, nodes) in cases {
            let mut board = empty_board();
            let mut side = BLACK;
            for &p in &moves {
                if let Some(res) = play_move(&board, p as i32, side) {
                    board = res.board;
                    side = opposite(side);
                }
            }
            let r = choose_heuristic_move(&board, side);
            assert_eq!(r.pos, pos, "pos for {:?}", moves);
            assert_eq!(r.score, score, "score for {:?}", moves);
            assert_eq!(r.nodes, nodes, "nodes for {:?}", moves);
        }
    }
}
