//! 围棋公共常量与基础工具，前端与后端必须保持同一套编码约定

/// 棋盘边长：标准 19×19 围棋盘
pub const N: usize = 19;
/// 交叉点总数 361，也是一维数组长度
pub const CELLS: usize = N * N;
/// 虚着哨兵值，与合法索引 0..360 区分开
pub const PASS: i32 = -1;
/// 黑棋标记
pub const BLACK: i32 = 1;
/// 白棋标记
pub const WHITE: i32 = 2;
/// 空点标记
pub const EMPTY: i32 = 0;
/// 贴目：黑先行，终局补偿白棋 6.5 目
pub const KOMI: f64 = 6.5;

/// 棋盘按行优先存为一维数组，索引 = row * N + col
pub type Board = Vec<i32>;

/// 返回对手颜色。
/// # Arguments
/// * `c` - 当前行棋方
pub fn opposite(c: i32) -> i32 { if c == BLACK { WHITE } else { BLACK } }

/// 一维棋盘索引转二维坐标 (行, 列)。
/// # Arguments
/// * `pos` - 棋盘索引 0..360
pub fn rc(pos: usize) -> (usize, usize) { (pos / N, pos % N) }

/// 返回交叉点上下左右四个方向的合法邻居索引（角 2、边 3、中 4）。
/// 气与棋块连通性都依赖它；越界位置在边界处被自然过滤。
/// # Arguments
/// * `pos` - 棋盘索引
pub fn neighbors(pos: usize) -> Vec<usize> {
    let (r, c) = rc(pos);
    let mut out = Vec::with_capacity(4);
    if r > 0 { out.push(pos - N); }
    if r + 1 < N { out.push(pos + N); }
    if c > 0 { out.push(pos - 1); }
    if c + 1 < N { out.push(pos + 1); }
    out
}

/// 创建全空棋盘。
/// # Returns
/// 长度 `CELLS`、全部为 `EMPTY` 的向量
pub fn empty_board() -> Board { vec![EMPTY; CELLS] }

/// 返回颜色的中文名称，用于日志与状态输出。
/// # Arguments
/// * `c` - 颜色标记
pub fn stone_name(c: i32) -> &'static str { if c == BLACK { "黑棋" } else { "白棋" } }
