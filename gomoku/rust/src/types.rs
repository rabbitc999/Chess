//! 五子棋基础类型：棋盘 15x15，0=空 1=黑 2=白

/// 棋盘边长：标准五子棋为 15×15
pub const N: usize = 15;
/// 棋盘格子总数：225（= N * N），也是一维棋盘数组的长度
pub const CELLS: usize = N * N;
/// 空格标记：棋盘数组中该值表示该点尚未落子
pub const EMPTY: u8 = 0;
/// 黑棋标记：棋盘数组中该值表示黑子
pub const BLACK: u8 = 1;
/// 白棋标记：棋盘数组中该值表示白子
pub const WHITE: u8 = 2;

/// 棋盘：长度 CELLS 的一维数组，索引由 idx(r,c) 计算，值为 EMPTY/BLACK/WHITE
pub type Board = Vec<u8>;

/// 把二维坐标 (行, 列) 编码为一维棋盘索引：idx = r * N + c
#[inline]
pub fn idx(r: usize, c: usize) -> usize { r * N + c }

/// 把一维棋盘索引解码回二维坐标 (行, 列)，是 idx 的逆运算
#[inline]
pub fn rc(pos: usize) -> (usize, usize) { (pos / N, pos % N) }

/// 取对方颜色：黑变白、白变黑
#[inline]
pub fn opposite(color: u8) -> u8 {
    if color == BLACK { WHITE } else { BLACK }
}

/// 判断二维坐标是否落在棋盘范围内（坐标允许为负数，故用 i32）
#[inline]
pub fn in_board(r: i32, c: i32) -> bool {
    r >= 0 && r < N as i32 && c >= 0 && c < N as i32
}

/// 一步落子：用一维下标 pos 表示，行列由 rc 推导
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Move {
    pub pos: usize,
}

impl Move {
    /// 由一维下标构造一步落子
    #[inline]
    pub fn new(pos: usize) -> Self { Move { pos } }
    /// 返回落点所在行号
    #[inline]
    pub fn row(&self) -> usize { self.pos / N }
    /// 返回落点所在列号
    #[inline]
    pub fn col(&self) -> usize { self.pos % N }
}

/// 确定性伪随机数（xorshift64*），训练与搜索可复现
pub struct Rng {
    s: u64,
}

impl Rng {
    /// 用种子构造随机数发生器；种子为 0 时替换成黄金比例常数避免退化
    pub fn new(seed: u64) -> Self {
        Rng { s: if seed == 0 { 0x9E3779B97F4A7C15 } else { seed } }
    }

    /// xorshift64*：推进一步状态并返回一个 64 位伪随机数
    pub fn next(&mut self) -> u64 {
        let mut x = self.s;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.s = x;
        x.wrapping_mul(0x2545F4914F6CDD1D)
    }

    /// 返回 [0,1) 区间的均匀随机浮点数（取高 53 位除以 2^53）
    pub fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }

    /// 返回 [0,n) 区间的均匀随机整数；n 为 0 时返回 0
    pub fn below(&mut self, n: usize) -> usize {
        if n == 0 { 0 } else { (self.next() % n as u64) as usize }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 验证 idx 与 rc 互为逆运算
    #[test]
    fn index_roundtrip() {
        for p in [0, 7, 112, 224] {
            let (r, c) = rc(p);
            assert_eq!(idx(r, c), p);
        }
    }

    /// 同一 seed 的随机序列必须完全一致，保证训练/搜索可复现
    #[test]
    fn rng_is_deterministic() {
        let mut a = Rng::new(42);
        let mut b = Rng::new(42);
        for _ in 0..10 { assert_eq!(a.next(), b.next()); }
    }
}
