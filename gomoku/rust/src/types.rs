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
}
