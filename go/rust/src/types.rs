pub const N: usize = 19;
pub const CELLS: usize = N * N;
pub const PASS: i32 = -1;
pub const BLACK: i32 = 1;
pub const WHITE: i32 = 2;
pub const EMPTY: i32 = 0;
pub const KOMI: f64 = 6.5;

pub type Board = Vec<i32>;

pub fn opposite(c: i32) -> i32 { if c == BLACK { WHITE } else { BLACK } }

pub fn rc(pos: usize) -> (usize, usize) { (pos / N, pos % N) }

pub fn neighbors(pos: usize) -> Vec<usize> {
    let (r, c) = rc(pos);
    let mut out = Vec::with_capacity(4);
    if r > 0 { out.push(pos - N); }
    if r + 1 < N { out.push(pos + N); }
    if c > 0 { out.push(pos - 1); }
    if c + 1 < N { out.push(pos + 1); }
    out
}

pub fn empty_board() -> Board { vec![EMPTY; CELLS] }

pub fn stone_name(c: i32) -> &'static str { if c == BLACK { "黑棋" } else { "白棋" } }
