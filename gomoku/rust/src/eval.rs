//! 朴素棋型评估：5 格窗口分档打分，人工设定常数，不含训练权重与神经网络

use std::sync::OnceLock;
use crate::types::*;

/// 5 格窗口内单一颜色棋子数的朴素分档（下标为棋子数 0..=5）
pub const WINDOW_SCORE: [i64; 6] = [0, 1, 20, 300, 5000, 100000];
/// 成五的终止分数
pub const MATE: i64 = 1_000_000;
/// alpha-beta 搜索窗口边界（取有限值，避免对 i64::MIN 取负溢出）
pub const INF: i64 = 1_000_000_000_000;

/// 四个判定方向：横、竖、正斜(\)、反斜(/)
const DIRS: [(i32, i32); 4] = [(0, 1), (1, 0), (1, 1), (1, -1)];

/// 所有 15 条行、15 条列、29 条正斜线与 29 条反斜线的格子索引，仅初始化一次
fn lines() -> &'static Vec<Vec<usize>> {
    static LINES: OnceLock<Vec<Vec<usize>>> = OnceLock::new();
    LINES.get_or_init(|| {
        let mut out = Vec::with_capacity(4 * N - 2);
        for r in 0..N { out.push((0..N).map(|c| idx(r, c)).collect()); }
        for c in 0..N { out.push((0..N).map(|r| idx(r, c)).collect()); }
        for s in 0..2 * N - 1 {
            let mut line = Vec::new();
            for r in 0..N {
                let c = s as i32 - r as i32;
                if c >= 0 && c < N as i32 { line.push(idx(r, c as usize)); }
            }
            out.push(line);
        }
        for d in 0..2 * N - 1 {
            let mut line = Vec::new();
            for r in 0..N {
                let c = r as i32 + d as i32 - (N as i32 - 1);
                if c >= 0 && c < N as i32 { line.push(idx(r, c as usize)); }
            }
            out.push(line);
        }
        out
    })
}

/// 局面静态评估：滑动 5 格窗口，窗口内只有一方棋子时按棋子数加分，双方混杂不计分。
/// 活四、活三因占据多个高分窗口自然高于眠四、眠三，无需任何训练参数。
/// # Arguments
/// * `board` - 当前棋盘
/// * `side` - 观察方颜色
/// # Returns
/// side 视角的局面分，越大越有利
pub fn evaluate(board: &Board, side: u8) -> i64 {
    let opp = opposite(side);
    let mut score = 0i64;
    for line in lines() {
        if line.len() < 5 { continue; }
        for i in 0..=line.len() - 5 {
            let mut mine = 0usize;
            let mut theirs = 0usize;
            for k in 0..5 {
                match board[line[i + k]] {
                    v if v == side => mine += 1,
                    v if v == opp => theirs += 1,
                    _ => {}
                }
            }
            if mine > 0 && theirs == 0 { score += WINDOW_SCORE[mine]; }
            else if theirs > 0 && mine == 0 { score -= WINDOW_SCORE[theirs]; }
        }
    }
    score
}

/// 落点价值：模拟 color 落在 pos，在四个方向上统计所有包含该点的 5 格窗口分。
/// 越界视作对方棋子阻挡；同时加上靠近天元的位置分。
/// # Arguments
/// * `board` - 当前棋盘
/// * `pos` - 待落子空点
/// * `color` - 落子颜色
/// # Returns
/// 该点对该颜色的价值，越大越好
pub fn point_score(board: &Board, pos: usize, color: u8) -> i64 {
    if board[pos] != EMPTY { return 0; }
    let (r, c) = rc(pos);
    let opp = opposite(color);
    let mut score = (14 - (r as i32 - 7).abs() - (c as i32 - 7).abs()) as i64;
    for &(dr, dc) in &DIRS {
        let mut line = [opp; 9];
        for d in -4i32..=4 {
            let rr = r as i32 + dr * d;
            let cc = c as i32 + dc * d;
            if in_board(rr, cc) { line[(d + 4) as usize] = board[idx(rr as usize, cc as usize)]; }
        }
        line[4] = color;
        for start in 0..=4 {
            let mut mine = 0usize;
            let mut blocked = false;
            for k in 0..5 {
                let v = line[start + k];
                if v == opp { blocked = true; break; }
                if v == color { mine += 1; }
            }
            if !blocked { score += WINDOW_SCORE[mine]; }
        }
    }
    score
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::empty_board;

    #[test]
    fn empty_board_evaluates_to_zero() {
        let b = empty_board();
        assert_eq!(evaluate(&b, BLACK), 0);
        assert_eq!(evaluate(&b, WHITE), 0);
    }

    #[test]
    fn five_window_scores_are_monotonic() {
        for i in 1..6 { assert!(WINDOW_SCORE[i] > WINDOW_SCORE[i - 1]); }
    }

    #[test]
    fn open_three_scores_higher_than_blocked_three() {
        let mut open = empty_board();
        for c in 6..9 { open[idx(7, c)] = BLACK; }
        let mut blocked = open.clone();
        blocked[idx(7, 5)] = WHITE;
        assert!(evaluate(&open, BLACK) > evaluate(&blocked, BLACK));
    }

    #[test]
    fn point_score_favors_center_on_empty_board() {
        let b = empty_board();
        assert!(point_score(&b, idx(7, 7), BLACK) > point_score(&b, idx(0, 0), BLACK));
    }

    #[test]
    fn point_score_higher_for_winning_move() {
        let mut b = empty_board();
        for c in 5..9 { b[idx(7, c)] = BLACK; }
        assert!(point_score(&b, idx(7, 4), BLACK) > point_score(&b, idx(2, 2), BLACK));
    }
}
