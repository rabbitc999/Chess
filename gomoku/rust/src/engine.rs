//! 棋盘操作与胜负判定

use crate::types::*;

/// 创建空棋盘：长度 CELLS、全为 EMPTY 的一维数组
pub fn empty_board() -> Board {
    vec![EMPTY; CELLS]
}

/// 从落子序列重建棋盘与下一手颜色；黑先手，每手交替
pub fn board_from_moves(moves: &[usize]) -> (Board, u8) {
    let mut board = empty_board();
    let mut side = BLACK;
    for &p in moves {
        if p < CELLS { board[p] = side; }
        side = opposite(side);
    }
    (board, side)
}

/// 落子：把 mv.pos 处的格子设为 color
#[inline]
pub fn do_move(board: &mut Board, mv: Move, color: u8) {
    board[mv.pos] = color;
}

/// 撤销落子：把 mv.pos 处的格子清为空，供搜索回溯使用
#[inline]
pub fn undo_move(board: &mut Board, mv: Move) {
    board[mv.pos] = EMPTY;
}

/// 判断最后落在 pos 的 color 是否形成五连（长连也算赢，未启禁手）
pub fn winner_at(board: &Board, pos: usize, color: u8) -> bool {
    let (r, c) = rc(pos);
    const DIRS: [(i32, i32); 4] = [(0, 1), (1, 0), (1, 1), (1, -1)];
    for &(dr, dc) in &DIRS {
        let mut count = 1usize;
        for step in 1..5 {
            let rr = r as i32 + dr * step;
            let cc = c as i32 + dc * step;
            if !in_board(rr, cc) || board[idx(rr as usize, cc as usize)] != color { break; }
            count += 1;
        }
        for step in 1..5 {
            let rr = r as i32 - dr * step;
            let cc = c as i32 - dc * step;
            if !in_board(rr, cc) || board[idx(rr as usize, cc as usize)] != color { break; }
            count += 1;
        }
        if count >= 5 { return true; }
    }
    false
}

/// 扫描全盘找出已五连的胜方；无胜方返回 None
pub fn board_winner(board: &Board) -> Option<u8> {
    for p in 0..CELLS {
        let color = board[p];
        if color == EMPTY { continue; }
        if winner_at(board, p, color) { return Some(color); }
    }
    None
}

/// 判断棋盘是否已落满（和棋条件）
#[inline]
pub fn is_full(board: &Board) -> bool {
    board.iter().all(|&x| x != EMPTY)
}

/// 当前局面是否已经结束
pub fn game_over(board: &Board, last_move: Option<usize>) -> Option<u8> {
    if let Some(p) = last_move {
        if board[p] != EMPTY && winner_at(board, p, board[p]) {
            return Some(board[p]);
        }
    }
    if let Some(w) = board_winner(board) { return Some(w); }
    if is_full(board) { return Some(0); } // 0 表示和棋
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 测试辅助：在指定 (行,列) 坐标批量落子
    fn put(board: &mut Board, color: u8, cells: &[(usize, usize)]) {
        for &(r, c) in cells { board[idx(r, c)] = color; }
    }

    #[test]
    fn detects_five_in_all_directions() {
        let dirs: [(i32, i32); 4] = [(0, 1), (1, 0), (1, 1), (1, -1)];
        for &(dr, dc) in &dirs {
            let mut b = empty_board();
            let mut cells = Vec::new();
            for k in 0..5 {
                let r = (7 + dr * k) as usize;
                let c = (7 + dc * k) as usize;
                cells.push((r, c));
            }
            put(&mut b, BLACK, &cells);
            assert_eq!(board_winner(&b), Some(BLACK));
        }
    }

    #[test]
    fn four_is_not_a_win() {
        let mut b = empty_board();
        put(&mut b, WHITE, &[(7, 5), (7, 6), (7, 7), (7, 8)]);
        assert_eq!(board_winner(&b), None);
    }

    #[test]
    fn overline_counts_as_win() {
        let mut b = empty_board();
        put(&mut b, BLACK, &[(7, 3), (7, 4), (7, 5), (7, 6), (7, 7), (7, 8)]);
        assert_eq!(board_winner(&b), Some(BLACK));
    }

    #[test]
    fn board_from_moves_alternates_sides() {
        let (b, side) = board_from_moves(&[idx(7, 7), idx(7, 8)]);
        assert_eq!(b[idx(7, 7)], BLACK);
        assert_eq!(b[idx(7, 8)], WHITE);
        assert_eq!(side, BLACK);
    }
}
