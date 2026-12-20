use crate::engine::{in_check, kings_facing};
use crate::types::*;

const ORTHO: [(i32, i32); 4] = [(-1, 0), (1, 0), (0, -1), (0, 1)];

pub fn pseudo_moves(board: &Board, color: u8) -> Vec<Move> {
    let mut moves: Vec<Move> = Vec::with_capacity(48);
    let forward = if color == RED { -1 } else { 1 };
    let push = |moves: &mut Vec<Move>, board: &Board, from: usize, to: usize| {
        if to >= 90 { return; } // 防御性边界检查
        let target = board[to];
        if target != EMPTY && color_of(target) == color { return; }
        moves.push(Move::new(from, to, target));
    };

    for sq in 0..90 {
        let piece = board[sq];
        if piece == EMPTY || color_of(piece) != color { continue; }
        let (row, col) = (row_of(sq), col_of(sq));
        match type_of(piece) {
            KING => {
                for (dr, dc) in ORTHO {
                    let (r, c) = (row + dr, col + dc);
                    if in_palace(color, r, c) { push(&mut moves, board, sq, rc(r, c)); }
                }
                // 飞将
                let enemy_king = make_piece(opposite(color), KING);
                let step = if color == RED { -1 } else { 1 };
                let mut r = row + step;
                while in_board(r, col) {
                    let p = board[rc(r, col)];
                    if p != EMPTY {
                        if p == enemy_king { moves.push(Move::new(sq, rc(r, col), p)); }
                        break;
                    }
                    r += step;
                }
            }
            ADVISOR => {
                for dr in [-1, 1] { for dc in [-1, 1] {
                    let (r, c) = (row + dr, col + dc);
                    if in_palace(color, r, c) { push(&mut moves, board, sq, rc(r, c)); }
                }}
            }
            ELEPHANT => {
                for dr in [-2, 2] { for dc in [-2, 2] {
                    let (r, c) = (row + dr, col + dc);
                    if !in_board(r, c) { continue; }
                    if (color == RED && r < 5) || (color == BLACK && r > 4) { continue; }
                    if board[rc(row + dr / 2, col + dc / 2)] != EMPTY { continue; }
                    push(&mut moves, board, sq, rc(r, c));
                }}
            }
            HORSE => {
                for (dr, dc, lr, lc) in [(-2, -1, -1, 0), (-2, 1, -1, 0), (2, -1, 1, 0), (2, 1, 1, 0),
                    (-1, -2, 0, -1), (1, -2, 0, -1), (-1, 2, 0, 1), (1, 2, 0, 1)] {
                    let (r, c) = (row + dr, col + dc);
                    if !in_board(r, c) { continue; }
                    if board[rc(row + lr, col + lc)] != EMPTY { continue; }
                    push(&mut moves, board, sq, rc(r, c));
                }
            }
            ROOK => {
                for (dr, dc) in ORTHO {
                    let (mut r, mut c) = (row + dr, col + dc);
                    while in_board(r, c) {
                        let t = rc(r, c);
                        let p = board[t];
                        if p == EMPTY { push(&mut moves, board, sq, t); }
                        else {
                            if color_of(p) != color { push(&mut moves, board, sq, t); }
                            break;
                        }
                        r += dr; c += dc;
                    }
                }
            }
            CANNON => {
                for (dr, dc) in ORTHO {
                    let (mut r, mut c) = (row + dr, col + dc);
                    let mut screen = false;
                    while in_board(r, c) {
                        let t = rc(r, c);
                        let p = board[t];
                        if !screen {
                            if p == EMPTY { push(&mut moves, board, sq, t); } else { screen = true; }
                        } else if p != EMPTY {
                            if color_of(p) != color { push(&mut moves, board, sq, t); }
                            break;
                        }
                        r += dr; c += dc;
                    }
                }
            }
            SOLDIER => {
                let r = row + forward;
                if in_board(r, col) { push(&mut moves, board, sq, rc(r, col)); }
                if crossed_river(color, row) {
                    for dc in [-1, 1] {
                        if in_board(row, col + dc) { push(&mut moves, board, sq, rc(row, col + dc)); }
                    }
                }
            }
            _ => {}
        }
    }
    moves
}

pub fn legal_moves(board: &mut Board, color: u8) -> Vec<Move> {
    let mut result = Vec::new();
    for m in pseudo_moves(board, color) {
        let captured = do_move_fn(board, m);
        let ok = !in_check(board, color);
        undo_move_fn(board, m, captured);
        if ok { result.push(m); }
    }
    result
}

fn do_move_fn(board: &mut Board, m: Move) -> u8 { crate::engine::do_move(board, m) }
fn undo_move_fn(board: &mut Board, m: Move, c: u8) { crate::engine::undo_move(board, m, c) }

pub fn has_legal_move(board: &mut Board, color: u8) -> bool {
    for m in pseudo_moves(board, color) {
        let c = do_move_fn(board, m);
        let ok = !in_check(board, color);
        undo_move_fn(board, m, c);
        if ok { return true; }
    }
    false
}

pub struct GameStatus { pub over: bool, pub winner: Option<u8>, pub reason: &'static str }

/// 中国象棋：困毙同样判负
pub fn game_status(board: &mut Board, side: u8, halfmove: u32) -> GameStatus {
    if has_legal_move(board, side) {
        if halfmove >= 120 { return GameStatus { over: true, winner: None, reason: "draw" }; }
        return GameStatus { over: false, winner: None, reason: "" };
    }
    let checked = in_check(board, side) || kings_facing(board);
    GameStatus { over: true, winner: Some(opposite(side)),
        reason: if checked { "checkmate" } else { "stalemate" } }
}
