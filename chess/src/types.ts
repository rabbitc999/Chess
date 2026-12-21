/**
 * 行棋方标识：红方 = 0，黑方 = 1。
 * 与棋子编码的高位（piece >> 3）一致，便于用同一套位运算判断颜色。
 */
export const RED = 0 as const;
export const BLACK = 1 as const;
/** 行棋方类型：只能取 RED 或 BLACK 两个常量之一。 */
export type Color = typeof RED | typeof BLACK;

/** 空格编码为 0；任何棋子的类型位（piece & 7）都非 0，因此不会与空格混淆。 */
export const EMPTY = 0;

/**
 * 棋子类型（1~7），红子编码为 1~7，黑子编码为 9~15。
 * 低位 3 bit 存类型，第 4 bit（+8）表示黑方；这样类型提取只需 `& 7`，颜色提取只需 `>> 3`。
 */
export const KING = 1;
export const ADVISOR = 2;
export const ELEPHANT = 3;
export const HORSE = 4;
export const ROOK = 5;
export const CANNON = 6;
export const SOLDIER = 7;
/** 棋子类型联合类型：1~7，对应帅/仕/相/马/车/炮/兵。 */
export type PieceType = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** 棋子编码到中文单字名称的映射，红黑同名子（马/车/炮）分别列出，用于棋盘绘制与记谱。 */
export const PIECE_NAMES: Record<number, string> = {
  [RED + KING]: '帅', [RED + ADVISOR]: '仕', [RED + ELEPHANT]: '相',
  [RED + HORSE]: '马', [RED + ROOK]: '车', [RED + CANNON]: '炮', [RED + SOLDIER]: '兵',
  [BLACK * 8 + KING]: '将', [BLACK * 8 + ADVISOR]: '士', [BLACK * 8 + ELEPHANT]: '象',
  [BLACK * 8 + HORSE]: '马', [BLACK * 8 + ROOK]: '车', [BLACK * 8 + CANNON]: '炮', [BLACK * 8 + SOLDIER]: '卒',
};

/** 棋盘类型：90 个格子的定长数组，索引为 `row * 9 + col`（row 0 为黑方底线）。 */
export type Board = Uint8Array;

/** 一步走法：起点、终点与被吃子编码。 */
export interface Move {
  /** 起点格索引（0~89） */
  from: number;
  /** 终点格索引（0~89） */
  to: number;
  /** 被吃掉的棋子编码，0 表示未吃子；搜索做/撤销时用它原样复原棋盘。 */
  capture: number;
}

/** 对局结束判定结果：是否结束、胜方（null 为和棋）及结束原因。 */
export type GameResult = {
  over: boolean;
  /** null 表示和棋，否则为胜方颜色 */
  winner: Color | null;
  reason: 'checkmate' | 'stalemate' | 'draw' | '';
};

/** 返回对方颜色；红黑只有两方，直接用条件取反即可。 */
export const opposite = (c: Color): Color => (c === RED ? BLACK : RED);
/** 取棋子颜色的位运算封装；空格约定为红方，调用方应先排除 EMPTY。 */
export const colorOf = (piece: number): Color => (piece === EMPTY ? RED : ((piece >> 3) as Color));
/** 取棋子类型：屏蔽高位颜色位，只保留低 3 bit。 */
export const typeOf = (piece: number): PieceType => (piece & 7) as PieceType;
/** 由颜色与类型合成棋子编码；黑方在第 4 bit 置 1（即 +8）。 */
export const makePiece = (color: Color, type: PieceType): number => (color === RED ? type : type + 8);
/** 坐标是否落在 10 行 × 9 列的棋盘内；生成走法前用它跳过越界方向。 */
export const inBoard = (row: number, col: number): boolean =>
  row >= 0 && row < 10 && col >= 0 && col < 9;
/** 行列转一维格索引：`row * 9 + col`，全项目统一的行主序编码。 */
export const rc = (row: number, col: number): number => row * 9 + col;
/** 格索引转行号；整除 9 且向下取整（位或 0 等价于 trunc）。 */
export const rowOf = (sq: number): number => (sq / 9) | 0;
/** 格索引转列号；对 9 取余得到 0~8。 */
export const colOf = (sq: number): number => sq % 9;

/**
 * 九宫范围：黑方 row 0~2，红方 row 7~9，col 均为 3~5。
 * 将/帅与士只在该区域内活动，走法生成时直接调用此函数过滤。
 * @param color 棋子所属方
 * @param row 目标行
 * @param col 目标列
 * @returns 目标格是否属于该方的九宫
 */
export function inPalace(color: Color, row: number, col: number): boolean {
  return col >= 3 && col <= 5 && (color === BLACK ? (row >= 0 && row <= 2) : (row >= 7 && row <= 9));
}

/**
 * 是否已过河。红方过河 row<=4，黑方过河 row>=5。
 * 兵/卒只有过河后才允许横走，炮的架位偏好也与河界有关。
 * @param color 棋子所属方
 * @param row 棋子所在行
 * @returns 该棋子是否已越过河界
 */
export function crossedRiver(color: Color, row: number): boolean {
  return color === RED ? row <= 4 : row >= 5;
}
