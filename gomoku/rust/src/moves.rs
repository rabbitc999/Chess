//! 候选落点生成与威胁识别（朴素棋型启发式）

use crate::eval::point_score;
use crate::forbidden::is_forbidden;
use crate::types::*;

const DIRS: [(i32, i32); 4] = [(0, 1), (1, 0), (1, 1), (1, -1)];

/// 从 (r,c) 沿方向 (dr,dc) 数连续同色棋子数（不含起点）
#[inline]
fn stone_count(board: &Board, r: i32, c: i32, color: u8, dr: i32, dc: i32) -> usize {
    let mut n = 0;
    let mut rr = r + dr;
    let mut cc = c + dc;
    while in_board(rr, cc) && board[idx(rr as usize, cc as usize)] == color {
        n += 1;
        rr += dr;
        cc += dc;
    }
    n
}

/// 判断某点是否允许 color 落子（启用禁手且为黑方时排除禁手点）
#[inline]
pub fn legal_move(board: &Board, pos: usize, color: u8, forbidden: bool) -> bool {
    !is_forbidden(board, pos, color, forbidden)
}

/// 落点的局部启发式分数：进攻价值略高于防守价值（10:9）
pub fn local_score(board: &Board, pos: usize, color: u8) -> i64 {
    let opp = opposite(color);
    point_score(board, pos, color) * 10 + point_score(board, pos, opp) * 9
}

/// 在 pos 落子是否立刻成五
#[inline]
pub fn is_winning_move(board: &Board, pos: usize, color: u8) -> bool {
    if board[pos] != EMPTY { return false; }
    let (r, c) = rc(pos);
    for &(dr, dc) in &DIRS {
        let count = 1
            + stone_count(board, r as i32, c as i32, color, dr, dc)
            + stone_count(board, r as i32, c as i32, color, -dr, -dc);
        if count >= 5 { return true; }
    }
    false
}

/// 所有与已有棋子距离 ≤ 2 的空点（棋子周围才可能产生有效威胁）
pub fn nearby_cells(board: &Board) -> Vec<usize> {
    let mut marked = [false; CELLS];
    let mut any = false;
    for p in 0..CELLS {
        if board[p] == EMPTY { continue; }
        any = true;
        let (r, c) = rc(p);
        for dr in -2..=2 {
            for dc in -2..=2 {
                let rr = r as i32 + dr;
                let cc = c as i32 + dc;
                if in_board(rr, cc) { marked[idx(rr as usize, cc as usize)] = true; }
            }
        }
    }
    if !any { return vec![idx(7, 7)]; }
    let mut out = Vec::with_capacity(120);
    for p in 0..CELLS {
        if marked[p] && board[p] == EMPTY { out.push(p); }
    }
    out
}

/// 生成排序后的候选点：己方成五 > 封堵对方成五 > 局部棋型分。
/// 只在邻域内筛选，取前 limit 个；分数相同按下标降序保证确定性。
/// # Arguments
/// * `board` - 当前棋盘
/// * `color` - 待落子颜色
/// * `limit` - 最多返回多少个候选点
/// * `forbidden` - 是否启用黑方禁手
/// # Returns
/// 按优先级降序排列的落点下标数组
pub fn candidates(board: &Board, color: u8, limit: usize, forbidden: bool) -> Vec<usize> {
    let opp = opposite(color);
    let mut scored: Vec<(i64, usize)> = Vec::with_capacity(64);
    for p in nearby_cells(board) {
        if !legal_move(board, p, color, forbidden) { continue; }
        let s = if is_winning_move(board, p, color) {
            1_000_000_000i64
        } else if is_winning_move(board, p, opp) && legal_move(board, p, opp, forbidden) {
            900_000_000i64
        } else {
            local_score(board, p, color)
        };
        scored.push((s, p));
    }
    scored.sort_unstable_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    scored.truncate(limit);
    scored.into_iter().map(|(_, p)| p).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::empty_board;

    /// 开局唯一候选点是天元
    #[test]
    fn first_move_is_center() {
        let b = empty_board();
        assert_eq!(candidates(&b, BLACK, 10, false), vec![idx(7, 7)]);
    }

    /// 成五点应排在候选点首位
    #[test]
    fn winning_move_is_first() {
        let mut b = empty_board();
        for c in 5..9 { b[idx(7, c)] = BLACK; }
        for c in 2..5 { b[idx(9, c)] = WHITE; }
        let ms = candidates(&b, BLACK, 10, false);
        assert!(ms[0] == idx(7, 4) || ms[0] == idx(7, 9));
        assert!(is_winning_move(&b, ms[0], BLACK));
    }

    /// 对方四连时，候选点首位应是封堵点
    #[test]
    fn blocks_opponent_five() {
        let mut b = empty_board();
        for c in 5..9 { b[idx(7, c)] = WHITE; }
        b[idx(2, 2)] = BLACK;
        let ms = candidates(&b, BLACK, 8, false);
        assert!(ms[0] == idx(7, 4) || ms[0] == idx(7, 9));
    }

    /// 邻域只含已有棋子附近的空点，不含棋子本身与远处空点
    #[test]
    fn nearby_cells_only_around_stones() {
        let mut b = empty_board();
        b[idx(0, 0)] = BLACK;
        let cells = nearby_cells(&b);
        assert!(!cells.contains(&idx(0, 0)));
        assert!(cells.contains(&idx(2, 2)));
        assert!(!cells.contains(&idx(7, 7)));
    }

    /// 启用禁手时黑方禁手点不会进入候选
    #[test]
    fn forbidden_points_excluded() {
        let mut b = empty_board();
        for c in 3..8 { b[idx(7, c)] = BLACK; }
        let ms = candidates(&b, BLACK, 20, true);
        assert!(!ms.contains(&idx(7, 8)));
    }
}
