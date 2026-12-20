//! 五子棋黑方禁手：长连、双四、双三（与前端 forbidden.ts 规则一致）

use crate::types::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ForbiddenKind { Overline, DoubleFour, DoubleThree }

const DIRS: [(i32, i32); 4] = [(0, 1), (1, 0), (1, 1), (1, -1)];

struct Line { values: Vec<u8>, at: usize }

fn line_at(board: &Board, r: usize, c: usize, dr: i32, dc: i32) -> Line {
    let mut coords = Vec::new();
    let mut rr = r as i32;
    let mut cc = c as i32;
    while in_board(rr - dr, cc - dc) { rr -= dr; cc -= dc; }
    while in_board(rr, cc) { coords.push(idx(rr as usize, cc as usize)); rr += dr; cc += dc; }
    let mut values = Vec::with_capacity(coords.len() + 2);
    values.push(WHITE);
    for &p in &coords { values.push(board[p]); }
    values.push(WHITE);
    let at = 1 + coords.iter().position(|&p| p == idx(r, c)).unwrap_or(0);
    Line { values, at }
}

fn set_at(values: &[u8], i: usize, color: u8) -> Vec<u8> {
    let mut next = values.to_vec();
    next[i] = color;
    next
}

fn run_length(values: &[u8], i: usize, color: u8) -> usize {
    let mut n = 1;
    let mut k = i;
    while k > 0 && values[k - 1] == color { n += 1; k -= 1; }
    k = i;
    while k + 1 < values.len() && values[k + 1] == color { n += 1; k += 1; }
    n
}

fn has_four(values: &[u8], at: usize, color: u8) -> bool {
    for d in -4i32..=4 {
        if d == 0 { continue; }
        let i = at as i32 + d;
        if i < 1 || i >= values.len() as i32 - 1 { continue; }
        let i = i as usize;
        if values[i] != EMPTY { continue; }
        let after = set_at(values, i, color);
        if run_length(&after, at, color) == 5 { return true; }
    }
    false
}

fn is_open_four(values: &[u8], at: usize, color: u8) -> bool {
    if run_length(values, at, color) != 4 { return false; }
    let mut start = at;
    let mut end = at;
    while start > 0 && values[start - 1] == color { start -= 1; }
    while end + 1 < values.len() && values[end + 1] == color { end += 1; }
    start > 0 && end + 1 < values.len()
        && values[start - 1] == EMPTY && values[end + 1] == EMPTY
}

fn has_three(values: &[u8], at: usize, color: u8) -> bool {
    for d in -3i32..=3 {
        if d == 0 { continue; }
        let i = at as i32 + d;
        if i < 1 || i >= values.len() as i32 - 1 { continue; }
        let i = i as usize;
        if values[i] != EMPTY { continue; }
        let after = set_at(values, i, color);
        if run_length(&after, at, color) < 3 { continue; }
        if is_open_four(&after, i, color) { return true; }
    }
    false
}

pub fn forbidden_kind(board: &Board, pos: usize, color: u8) -> Option<ForbiddenKind> {
    if color != BLACK || pos >= CELLS || board[pos] != EMPTY { return None; }
    let mut work = board.clone();
    work[pos] = BLACK;
    let (r, c) = rc(pos);
    let mut fours = 0;
    let mut threes = 0;
    for &(dr, dc) in &DIRS {
        let line = line_at(&work, r, c, dr, dc);
        if run_length(&line.values, line.at, BLACK) >= 6 { return Some(ForbiddenKind::Overline); }
        if has_four(&line.values, line.at, BLACK) { fours += 1; }
        else if has_three(&line.values, line.at, BLACK) { threes += 1; }
    }
    if fours >= 2 { Some(ForbiddenKind::DoubleFour) }
    else if threes >= 2 { Some(ForbiddenKind::DoubleThree) }
    else { None }
}

pub fn is_forbidden(board: &Board, pos: usize, color: u8, enabled: bool) -> bool {
    enabled && color == BLACK && forbidden_kind(board, pos, color).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::empty_board;

    fn empty() -> Board { empty_board() }
    fn put(b: &mut Board, color: u8, cells: &[(usize, usize)]) {
        for &(r, c) in cells { b[idx(r, c)] = color; }
    }

    #[test]
    fn overline_is_forbidden() {
        let mut b = empty();
        put(&mut b, BLACK, &[(7, 3), (7, 4), (7, 5), (7, 6), (7, 7)]);
        assert_eq!(forbidden_kind(&b, idx(7, 8), BLACK), Some(ForbiddenKind::Overline));
        assert_eq!(forbidden_kind(&b, idx(7, 8), WHITE), None);
    }

    #[test]
    fn double_four_is_forbidden() {
        let mut b = empty();
        put(&mut b, BLACK, &[
            (7, 5), (7, 6), (7, 8), (5, 7), (6, 7), (8, 7),
        ]);
        assert_eq!(forbidden_kind(&b, idx(7, 7), BLACK), Some(ForbiddenKind::DoubleFour));
    }

    #[test]
    fn double_three_is_forbidden() {
        let mut b = empty();
        put(&mut b, BLACK, &[(7, 6), (7, 8), (6, 7), (8, 7)]);
        assert_eq!(forbidden_kind(&b, idx(7, 7), BLACK), Some(ForbiddenKind::DoubleThree));
    }

    #[test]
    fn plain_three_is_allowed() {
        let mut b = empty();
        put(&mut b, BLACK, &[(7, 6), (7, 8)]);
        assert!(forbidden_kind(&b, idx(7, 7), BLACK).is_none());
    }
}
