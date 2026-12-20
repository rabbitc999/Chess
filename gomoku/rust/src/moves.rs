//! 候选落点生成与威胁识别

use crate::types::*;

const DIRS: [(i32, i32); 4] = [(0, 1), (1, 0), (1, 1), (1, -1)];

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

#[inline]
fn open_at(board: &Board, r: i32, c: i32, _dr: i32, _dc: i32) -> bool {
    in_board(r, c) && board[idx(r as usize, c as usize)] == EMPTY
}

/// 在 pos 落子后，返回 (己方连长, 开放端数, 对方连长, 对方开放端数) 在某方向上的估计
fn direction_info(board: &Board, pos: usize, color: u8, dr: i32, dc: i32) -> (usize, usize, usize, usize) {
    let (r, c) = rc(pos);
    let opp = opposite(color);

    let own_a = stone_count(board, r as i32, c as i32, color, dr, dc);
    let own_b = stone_count(board, r as i32, c as i32, color, -dr, -dc);
    let own_run = own_a + own_b + 1;
    let own_ends = usize::from(open_at(board, r as i32 + dr * (own_a as i32 + 1), c as i32 + dc * (own_a as i32 + 1), dr, dc))
        + usize::from(open_at(board, r as i32 - dr * (own_b as i32 + 1), c as i32 - dc * (own_b as i32 + 1), -dr, -dc));

    let opp_a = stone_count(board, r as i32, c as i32, opp, dr, dc);
    let opp_b = stone_count(board, r as i32, c as i32, opp, -dr, -dc);
    let opp_run = opp_a + opp_b;
    let opp_ends = if opp_run == 0 {
        0
    } else {
        usize::from(open_at(board, r as i32 + dr * (opp_a as i32 + 1), c as i32 + dc * (opp_a as i32 + 1), dr, dc))
            + usize::from(open_at(board, r as i32 - dr * (opp_b as i32 + 1), c as i32 - dc * (opp_b as i32 + 1), -dr, -dc))
    };

    (own_run, own_ends, opp_run, opp_ends)
}

/// 落点的局部启发式分数（不扫描全盘，速度快）
pub fn local_score(board: &Board, pos: usize, color: u8) -> i64 {
    let (r, c) = rc(pos);
    let center_bonus = (14 - (r as i32 - 7).abs() - (c as i32 - 7).abs()) as i64;
    let mut score = center_bonus;
    for &(dr, dc) in &DIRS {
        let (own, own_ends, opp, opp_ends) = direction_info(board, pos, color, dr, dc);
        score += match (own, own_ends) {
            (n, _) if n >= 5 => 2_000_000,
            (4, 2) => 200_000,
            (4, 1) => 30_000,
            (3, 2) => 20_000,
            (3, 1) => 3_000,
            (2, 2) => 2_000,
            (2, 1) => 300,
            (1, 2) => 150,
            (1, 1) => 20,
            _ => 0,
        };
        score += match (opp, opp_ends) {
            (n, _) if n >= 5 => 1_500_000,
            (4, e) if e >= 1 => 150_000,
            (4, _) => 25_000,
            (3, 2) => 12_000,
            (3, 1) => 2_000,
            (2, 2) => 1_200,
            (2, 1) => 200,
            _ => 0,
        };
    }
    score
}

/// 落在此处是否立刻成五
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

/// 找全部立即成五的点
pub fn winning_moves(board: &Board, color: u8, nearby: &[usize]) -> Vec<usize> {
    nearby.iter().copied().filter(|&p| is_winning_move(board, p, color)).collect()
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

/// 生成排序后的候选点：成五 > 封堵 > 局部威胁分
pub fn candidates(board: &Board, color: u8, limit: usize) -> Vec<Move> {
    let nearby = nearby_cells(board);
    if nearby.is_empty() { return vec![]; }
    let opp = opposite(color);
    let mut scored: Vec<(i64, usize)> = Vec::with_capacity(nearby.len());
    for &p in &nearby {
        let s = if is_winning_move(board, p, color) {
            1_000_000_000i64
        } else if is_winning_move(board, p, opp) {
            900_000_000i64
        } else {
            local_score(board, p, color)
        };
        scored.push((s, p));
    }
    scored.sort_unstable_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    scored.truncate(limit);
    scored.into_iter().map(|(_, p)| Move::new(p)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::empty_board;

    #[test]
    fn first_move_is_center() {
        let b = empty_board();
        assert_eq!(candidates(&b, BLACK, 10), vec![Move::new(idx(7, 7))]);
    }

    #[test]
    fn winning_move_is_first() {
        let mut b = empty_board();
        for c in 5..9 { b[idx(7, c)] = BLACK; }
        for c in 2..5 { b[idx(9, c)] = WHITE; }
        let ms = candidates(&b, BLACK, 10);
        assert!(ms[0].pos == idx(7, 4) || ms[0].pos == idx(7, 9));
        assert!(is_winning_move(&b, ms[0].pos, BLACK));
    }

    #[test]
    fn blocks_opponent_five() {
        let mut b = empty_board();
        for c in 5..9 { b[idx(7, c)] = WHITE; }
        b[idx(2, 2)] = BLACK;
        let ms = candidates(&b, BLACK, 8);
        assert!(ms[0].pos == idx(7, 4) || ms[0].pos == idx(7, 9));
    }

    #[test]
    fn nearby_cells_only_around_stones() {
        let mut b = empty_board();
        b[idx(0, 0)] = BLACK;
        let cells = nearby_cells(&b);
        assert!(cells.contains(&idx(0, 0)) == false);
        assert!(cells.contains(&idx(2, 2)));
        assert!(!cells.contains(&idx(7, 7)));
    }
}
