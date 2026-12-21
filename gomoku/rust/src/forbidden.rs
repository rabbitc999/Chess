//! 五子棋黑方禁手：长连、双四、双三（与前端 forbidden.ts 规则一致）

use crate::types::*;

/// 黑方禁手类型：长连（≥6 连）、双四、双三
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ForbiddenKind { Overline, DoubleFour, DoubleThree }

/// 四个判定方向：横、竖、正斜(\)、反斜(/)
const DIRS: [(i32, i32); 4] = [(0, 1), (1, 0), (1, 1), (1, -1)];

/// 一条过落点的直线：values 为沿线各格取值，at 为落点在该数组中的下标
struct Line { values: Vec<u8>, at: usize }

/// 取过 (r,c) 沿方向 (dr,dc) 的整条直线；两端各补一个 WHITE 作为越界阻挡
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

/// 复制直线并模拟在下标 i 落子，返回新数组（不修改原数组）
fn set_at(values: &[u8], i: usize, color: u8) -> Vec<u8> {
    let mut next = values.to_vec();
    next[i] = color;
    next
}

/// 计算经过下标 i、颜色 color 的连续同色长度（向两侧扩展）
fn run_length(values: &[u8], i: usize, color: u8) -> usize {
    let mut n = 1;
    let mut k = i;
    while k > 0 && values[k - 1] == color { n += 1; k -= 1; }
    k = i;
    while k + 1 < values.len() && values[k + 1] == color { n += 1; k += 1; }
    n
}

/// 判断该方向是否已存在"四"：再下一手即可连成恰好五子（枚举附近空格模拟落子）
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

/// 判断是否为活四：恰好连续四子且两端皆空（两端都能成五）
fn is_open_four(values: &[u8], at: usize, color: u8) -> bool {
    if run_length(values, at, color) != 4 { return false; }
    let mut start = at;
    let mut end = at;
    while start > 0 && values[start - 1] == color { start -= 1; }
    while end + 1 < values.len() && values[end + 1] == color { end += 1; }
    start > 0 && end + 1 < values.len()
        && values[start - 1] == EMPTY && values[end + 1] == EMPTY
}

/// 判断是否为活三：再下一手能形成活四（含 at 所在棋块）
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

/// 黑方禁手判定：模拟落子后逐方向统计，长连优先，其次双四、双三
pub fn forbidden_kind(board: &Board, pos: usize, color: u8) -> Option<ForbiddenKind> {
    if color != BLACK || pos >= CELLS || board[pos] != EMPTY { return None; }
    let mut work = board.clone();
    work[pos] = BLACK;
    let (r, c) = rc(pos);
    let mut fours = 0;
    let mut threes = 0;
    for &(dr, dc) in &DIRS {
        let line = line_at(&work, r, c, dr, dc);
        // 长连：任一方向连长 ≥6 直接禁用（黑方不可长连取胜）
        if run_length(&line.values, line.at, BLACK) >= 6 { return Some(ForbiddenKind::Overline); }
        // 三三/四四：成四方向优先计四，不再重复计三
        if has_four(&line.values, line.at, BLACK) { fours += 1; }
        else if has_three(&line.values, line.at, BLACK) { threes += 1; }
    }
    // 两个及以上方向成四 → 四四；两个及以上方向成三 → 三三
    if fours >= 2 { Some(ForbiddenKind::DoubleFour) }
    else if threes >= 2 { Some(ForbiddenKind::DoubleThree) }
    else { None }
}

/// 快捷判断：仅当启用禁手且为黑方时，落点为禁手才返回 true
pub fn is_forbidden(board: &Board, pos: usize, color: u8, enabled: bool) -> bool {
    enabled && color == BLACK && forbidden_kind(board, pos, color).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::empty_board;

    /// 测试辅助：构造空棋盘
    fn empty() -> Board { empty_board() }
    /// 测试辅助：在指定 (行,列) 批量落子
    fn put(b: &mut Board, color: u8, cells: &[(usize, usize)]) {
        for &(r, c) in cells { b[idx(r, c)] = color; }
    }

    /// 黑方长连应判禁手，白方同样形状合法
    #[test]
    fn overline_is_forbidden() {
        let mut b = empty();
        put(&mut b, BLACK, &[(7, 3), (7, 4), (7, 5), (7, 6), (7, 7)]);
        assert_eq!(forbidden_kind(&b, idx(7, 8), BLACK), Some(ForbiddenKind::Overline));
        assert_eq!(forbidden_kind(&b, idx(7, 8), WHITE), None);
    }

    /// 黑方双四应判禁手
    #[test]
    fn double_four_is_forbidden() {
        let mut b = empty();
        put(&mut b, BLACK, &[
            (7, 5), (7, 6), (7, 8), (5, 7), (6, 7), (8, 7),
        ]);
        assert_eq!(forbidden_kind(&b, idx(7, 7), BLACK), Some(ForbiddenKind::DoubleFour));
    }

    /// 黑方双三应判禁手
    #[test]
    fn double_three_is_forbidden() {
        let mut b = empty();
        put(&mut b, BLACK, &[(7, 6), (7, 8), (6, 7), (8, 7)]);
        assert_eq!(forbidden_kind(&b, idx(7, 7), BLACK), Some(ForbiddenKind::DoubleThree));
    }

    /// 普通活三不是禁手
    #[test]
    fn plain_three_is_allowed() {
        let mut b = empty();
        put(&mut b, BLACK, &[(7, 6), (7, 8)]);
        assert!(forbidden_kind(&b, idx(7, 7), BLACK).is_none());
    }
}
