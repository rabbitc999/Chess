use crate::types::*;

pub fn initial_board() -> Board {
    let mut b = [EMPTY; 90];
    let back = [ROOK, HORSE, ELEPHANT, ADVISOR, KING, ADVISOR, ELEPHANT, HORSE, ROOK];
    for col in 0..9 {
        b[rc(0, col)] = back[col as usize] + 8;
        b[rc(9, col)] = back[col as usize];
    }
    b[rc(2, 1)] = CANNON + 8;
    b[rc(2, 7)] = CANNON + 8;
    b[rc(7, 1)] = CANNON;
    b[rc(7, 7)] = CANNON;
    for col in [0, 2, 4, 6, 8] {
        b[rc(3, col)] = SOLDIER + 8;
        b[rc(6, col)] = SOLDIER;
    }
    b
}

fn letter_to_type(ch: char) -> Option<u8> {
    Some(match ch { 'K' => KING, 'A' => ADVISOR, 'B' => ELEPHANT, 'N' => HORSE,
        'R' => ROOK, 'C' => CANNON, 'P' => SOLDIER, _ => return None })
}

pub fn from_fen(fen: &str) -> Result<(Board, u8), String> {
    let parts: Vec<&str> = fen.trim().split_whitespace().collect();
    if parts.is_empty() { return Err("空 FEN".into()); }
    let mut board = [EMPTY; 90];
    let rows: Vec<&str> = parts[0].split('/').collect();
    if rows.len() != 10 { return Err(format!("FEN 应有 10 行，实际 {}", rows.len())); }
    for (r, text) in rows.iter().enumerate() {
        let mut c: i32 = 0;
        for ch in text.chars() {
            if let Some(n) = ch.to_digit(10) { c += n as i32; continue; }
            let upper = ch.to_ascii_uppercase();
            let t = letter_to_type(upper).ok_or_else(|| format!("非法 FEN 字符 {}", ch))?;
            if c > 8 { return Err("FEN 行过长".into()); }
            board[rc(r as i32, c)] = if ch.is_ascii_uppercase() { t } else { t + 8 };
            c += 1;
        }
    }
    let side = if parts.get(1).map(|s| *s) == Some("b") { BLACK } else { RED };
    Ok((board, side))
}

pub fn to_fen(board: &Board, side: u8) -> String {
    const LETTERS: [char; 7] = ['K', 'A', 'B', 'N', 'R', 'C', 'P'];
    let mut rows = Vec::new();
    for r in 0..10 {
        let mut text = String::new();
        let mut empty = 0;
        for c in 0..9 {
            let p = board[rc(r, c)];
            if p == EMPTY { empty += 1; continue; }
            if empty > 0 { text.push_str(&empty.to_string()); empty = 0; }
            let ch = LETTERS[(type_of(p) - 1) as usize];
            text.push(if color_of(p) == RED { ch } else { ch.to_ascii_lowercase() });
        }
        if empty > 0 { text.push_str(&empty.to_string()); }
        rows.push(text);
    }
    format!("{} {}", rows.join("/"), if side == RED { "w" } else { "b" })
}

pub fn find_king(board: &Board, color: u8) -> Option<usize> {
    let king = make_piece(color, KING);
    board.iter().position(|&p| p == king)
}

pub fn kings_facing(board: &Board) -> bool {
    let (Some(red), Some(black)) = (find_king(board, RED), find_king(board, BLACK)) else { return false };
    if red % 9 != black % 9 { return false; }
    let (lo, hi) = if red < black { (red, black) } else { (black, red) };
    for sq in (lo + 9..hi).step_by(9) { if board[sq] != EMPTY { return false; } }
    true
}

pub fn do_move(board: &mut Board, m: Move) -> u8 {
    let captured = board[m.to as usize];
    board[m.to as usize] = board[m.from as usize];
    board[m.from as usize] = EMPTY;
    captured
}

pub fn undo_move(board: &mut Board, m: Move, captured: u8) {
    board[m.from as usize] = board[m.to as usize];
    board[m.to as usize] = captured;
}

/// by 方是否攻击 target 格；用于将军判定
pub fn is_square_attacked(board: &Board, target: usize, by: u8) -> bool {
    let (tr, tc) = (row_of(target), col_of(target));
    let rook = make_piece(by, ROOK);
    let cannon = make_piece(by, CANNON);
    let king = make_piece(by, KING);
    for (dr, dc) in [(-1, 0), (1, 0), (0, -1), (0, 1)] {
        let (mut r, mut c) = (tr + dr, tc + dc);
        let mut screen = false;
        while in_board(r, c) {
            let p = board[rc(r, c)];
            if !screen {
                if p != EMPTY {
                    if p == rook || p == king { return true; } // 含飞将
                    screen = true;
                }
            } else if p != EMPTY {
                if p == cannon { return true; }
                break;
            }
            r += dr; c += dc;
        }
    }

    let horse = make_piece(by, HORSE);
    for (dr, dc, lr, lc) in [(-2, -1, -1, 0), (-2, 1, -1, 0), (2, -1, 1, 0), (2, 1, 1, 0),
        (-1, -2, 0, -1), (1, -2, 0, -1), (-1, 2, 0, 1), (1, 2, 0, 1)] {
        let (r, c) = (tr + dr, tc + dc);
        if !in_board(r, c) { continue; }
        if board[rc(tr + lr, tc + lc)] != EMPTY { continue; }
        if board[rc(r, c)] == horse { return true; }
    }

    let soldier = make_piece(by, SOLDIER);
    let forward = if by == RED { -1 } else { 1 };
    let sr = tr - forward;
    if in_board(sr, tc) && board[rc(sr, tc)] == soldier { return true; }
    let crossed = if by == RED { tr <= 4 } else { tr >= 5 };
    if crossed {
        for dc in [-1, 1] {
            if in_board(tr, tc + dc) && board[rc(tr, tc + dc)] == soldier { return true; }
        }
    }

    let advisor = make_piece(by, ADVISOR);
    let elephant = make_piece(by, ELEPHANT);
    for dr in [-1, 1] {
        for dc in [-1, 1] {
            let (r, c) = (tr + dr, tc + dc);
            if !in_board(r, c) { continue; }
            let p = board[rc(r, c)];
            if p == advisor || p == king { return true; }
            let (er, ec) = (tr + dr * 2, tc + dc * 2);
            if in_board(er, ec) && p == EMPTY && board[rc(er, ec)] == elephant { return true; }
        }
    }
    false
}

pub fn in_check(board: &Board, color: u8) -> bool {
    match find_king(board, color) {
        None => true,
        Some(sq) => kings_facing(board) || is_square_attacked(board, sq, opposite(color)),
    }
}
