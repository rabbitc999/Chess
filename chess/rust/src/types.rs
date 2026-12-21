/// 红方编码为 0；与棋子编码的高位（`color_of`）一致。
pub const RED: u8 = 0;
/// 黑方编码为 1；棋子编码中体现为高位 1（即类型值加 8）。
pub const BLACK: u8 = 1;
/// 空格编码为 0；棋子类型都从 1 开始，因此不会混淆。
pub const EMPTY: u8 = 0;

/// 棋子类型编码 1~7；低位 3 bit 存类型，第 4 bit 存颜色。
pub const KING: u8 = 1;
pub const ADVISOR: u8 = 2;
pub const ELEPHANT: u8 = 3;
pub const HORSE: u8 = 4;
pub const ROOK: u8 = 5;
pub const CANNON: u8 = 6;
pub const SOLDIER: u8 = 7;

/// 棋盘类型：90 个格的定长字节数组，索引为 `row * 9 + col`（row 0 为黑方底线）。
pub type Board = [u8; 90];

/// 一步走法：起点、终点与被吃子编码（0 表示未吃子）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Move {
    pub from: u8,
    pub to: u8,
    pub capture: u8,
}

impl Move {
    /// 由 usize 坐标构造走法；棋盘只有 90 格，转 u8 不会截断。
    /// 被吃子编码由调用方从目标格读取后填入。
    pub fn new(from: usize, to: usize, capture: u8) -> Self {
        Move { from: from as u8, to: to as u8, capture }
    }
}

/// 取对方颜色；红黑只有两方，条件取反即可。
pub fn opposite(c: u8) -> u8 { if c == RED { BLACK } else { RED } }
/// 取棋子颜色位：第 4 bit 为 1 表示黑方；空格会被解释成红方，调用方需先排除。
pub fn color_of(p: u8) -> u8 { p >> 3 }
/// 取棋子类型：屏蔽高位颜色位，只保留低 3 bit。
pub fn type_of(p: u8) -> u8 { p & 7 }
/// 由颜色与类型合成棋子编码，黑方在第 4 bit 置 1（即 +8）。
pub fn make_piece(color: u8, t: u8) -> u8 { if color == RED { t } else { t + 8 } }
/// 行列转一维格索引 `row * 9 + col`，全项目统一的行主序编码。
pub fn rc(r: i32, c: i32) -> usize { (r * 9 + c) as usize }
/// 格索引转行号（整除 9）。
pub fn row_of(sq: usize) -> i32 { (sq / 9) as i32 }
/// 格索引转列号（对 9 取余）。
pub fn col_of(sq: usize) -> i32 { (sq % 9) as i32 }
/// 坐标是否落在 10 行 × 9 列内；走法生成的边界检查统一走这里。
pub fn in_board(r: i32, c: i32) -> bool { (0..10).contains(&r) && (0..9).contains(&c) }
/// 九宫范围：列 3~5，黑方行 0~2、红方行 7~9；将/士不得出此范围。
pub fn in_palace(color: u8, r: i32, c: i32) -> bool {
    (3..=5).contains(&c) && if color == BLACK { (0..=2).contains(&r) } else { (7..=9).contains(&r) }
}
/// 是否已过河：红方行 <=4、黑方行 >=5；兵/卒过河后才允许横走。
pub fn crossed_river(color: u8, r: i32) -> bool { if color == RED { r <= 4 } else { r >= 5 } }
