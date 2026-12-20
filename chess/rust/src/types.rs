pub const RED: u8 = 0;
pub const BLACK: u8 = 1;
pub const EMPTY: u8 = 0;

pub const KING: u8 = 1;
pub const ADVISOR: u8 = 2;
pub const ELEPHANT: u8 = 3;
pub const HORSE: u8 = 4;
pub const ROOK: u8 = 5;
pub const CANNON: u8 = 6;
pub const SOLDIER: u8 = 7;

pub type Board = [u8; 90];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Move {
    pub from: u8,
    pub to: u8,
    pub capture: u8,
}

impl Move {
    pub fn new(from: usize, to: usize, capture: u8) -> Self {
        Move { from: from as u8, to: to as u8, capture }
    }
}

pub fn opposite(c: u8) -> u8 { if c == RED { BLACK } else { RED } }
pub fn color_of(p: u8) -> u8 { p >> 3 }
pub fn type_of(p: u8) -> u8 { p & 7 }
pub fn make_piece(color: u8, t: u8) -> u8 { if color == RED { t } else { t + 8 } }
pub fn rc(r: i32, c: i32) -> usize { (r * 9 + c) as usize }
pub fn row_of(sq: usize) -> i32 { (sq / 9) as i32 }
pub fn col_of(sq: usize) -> i32 { (sq % 9) as i32 }
pub fn in_board(r: i32, c: i32) -> bool { (0..10).contains(&r) && (0..9).contains(&c) }
pub fn in_palace(color: u8, r: i32, c: i32) -> bool {
    (3..=5).contains(&c) && if color == BLACK { (0..=2).contains(&r) } else { (7..=9).contains(&r) }
}
pub fn crossed_river(color: u8, r: i32) -> bool { if color == RED { r <= 4 } else { r >= 5 } }
