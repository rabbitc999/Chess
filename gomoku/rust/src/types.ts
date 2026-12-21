/** 棋盘边长：标准五子棋为 15×15 */
export const N = 15;
/** 棋盘格子总数：225（= N * N），也是一维棋盘数组的长度 */
export const CELLS = N * N;
/** 空格标记：棋盘数组中该值表示该点尚未落子 */
export const EMPTY = 0;
/** 黑棋标记：棋盘数组中该值表示黑子 */
export const BLACK = 1;
/** 白棋标记：棋盘数组中该值表示白子 */
export const WHITE = 2;

/** 棋盘：长度 CELLS 的一维字节数组，索引由 idx(r,c) 计算，值为 EMPTY/BLACK/WHITE */
export type Board = Uint8Array;
/** 棋子颜色：黑（BLACK）或白（WHITE） */
export type Color = 1 | 2;
/** AI 难度档：简单/中等/困难 */
export type Level = 'easy' | 'medium' | 'hard';

/**
 * 把二维坐标 (行, 列) 编码为一维棋盘索引：idx = r * N + c。
 * @param r 行号（0 起）
 * @param c 列号（0 起）
 * @returns 一维数组下标
 */
export const idx = (r: number, c: number): number => r * N + c;
/**
 * 把一维棋盘索引解码回二维坐标 (行, 列)，是 idx 的逆运算。
 * @param p 一维数组下标
 * @returns [行号, 列号]
 */
export const rc = (p: number): [number, number] => [Math.floor(p / N), p % N];
/**
 * 取对方颜色：黑变白、白变黑。
 * @param c 当前颜色
 * @returns 相反颜色
 */
export const opposite = (c: Color): Color => (c === BLACK ? WHITE : BLACK);
/**
 * 判断二维坐标是否落在棋盘范围内。
 * @param r 行号
 * @param c 列号
 * @returns 在棋盘内返回 true
 */
export const inBoard = (r: number, c: number): boolean => r >= 0 && r < N && c >= 0 && c < N;

/** 一次搜索的结果：落点、评分、访问节点数、实际搜索深度、耗时与所用引擎 */
export interface SearchResult {
  pos: number;
  score: number;
  nodes: number;
  depth: number;
  ms: number;
  engine: 'rust' | 'ts';
}
