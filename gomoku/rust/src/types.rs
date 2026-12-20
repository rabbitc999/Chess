//! 五子棋基础类型：棋盘 15x15，0=空 1=黑 2=白

pub const N: usize = 15;
pub const CELLS: usize = N * N;
pub const EMPTY: u8 = 0;
pub const BLACK: u8 = 1;
pub const WHITE: u8 = 2;

pub type Board = Vec<u8>;

#[inline]
pub fn idx(r: usize, c: usize) -> usize { r * N + c }

#[inline]
pub fn rc(pos: usize) -> (usize, usize) { (pos / N, pos % N) }

#[inline]
pub fn opposite(color: u8) -> u8 {
    if color == BLACK { WHITE } else { BLACK }
}

#[inline]
pub fn in_board(r: i32, c: i32) -> bool {
    r >= 0 && r < N as i32 && c >= 0 && c < N as i32
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Move {
    pub pos: usize,
}

impl Move {
    #[inline]
    pub fn new(pos: usize) -> Self { Move { pos } }
    #[inline]
    pub fn row(&self) -> usize { self.pos / N }
    #[inline]
    pub fn col(&self) -> usize { self.pos % N }
}

/// 确定性伪随机数（xorshift64*），训练与搜索可复现
pub struct Rng {
    s: u64,
}

impl Rng {
    pub fn new(seed: u64) -> Self {
        Rng { s: if seed == 0 { 0x9E3779B97F4A7C15 } else { seed } }
    }

    pub fn next(&mut self) -> u64 {
        let mut x = self.s;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.s = x;
        x.wrapping_mul(0x2545F4914F6CDD1D)
    }

    pub fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }

    pub fn below(&mut self, n: usize) -> usize {
        if n == 0 { 0 } else { (self.next() % n as u64) as usize }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn index_roundtrip() {
        for p in [0, 7, 112, 224] {
            let (r, c) = rc(p);
            assert_eq!(idx(r, c), p);
        }
    }

    #[test]
    fn rng_is_deterministic() {
        let mut a = Rng::new(42);
        let mut b = Rng::new(42);
        for _ in 0..10 { assert_eq!(a.next(), b.next()); }
    }
}
