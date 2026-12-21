/** 棋盘边长：标准 19×19 围棋盘 */
export const N = 19;
/** 虚着（Pass）的哨兵索引，与合法棋盘索引 0..360 区分开 */
export const PASS = -1;

/** 空点标记 */
export const EMPTY = 0;
/** 黑棋标记 */
export const BLACK = 1;
/** 白棋标记 */
export const WHITE = 2;
/** 行棋方取值：只能是黑或白 */
export type Color = 1 | 2;
/** 单个交叉点的状态：空 / 黑 / 白 */
export type Stone = 0 | 1 | 2;
/** 棋盘用一维数组按行优先存放，索引 = row * N + col */
export type Board = number[];
/** 难度档位；仅为兼容旧接口保留，当前引擎只有一套最强配置 */
export type Level = 'easy' | 'medium' | 'hard';

/**
 * 返回对手颜色。
 * @param c 当前行棋方
 * @returns 另一方的颜色
 */
export function opposite(c: Color): Color {
  return c === BLACK ? WHITE : BLACK;
}

/**
 * 二维坐标转一维索引（行优先）。
 * @param row 行号 0..18
 * @param col 列号 0..18
 * @returns 棋盘索引 0..360
 */
export function idx(row: number, col: number): number {
  return row * N + col;
}

/**
 * 一维索引转二维坐标 (行, 列)。
 * @param pos 棋盘索引，越界时返回 [-1, -1]
 * @returns 行号与列号组成的二元组
 */
export function rc(pos: number): [number, number] {
  if (pos < 0 || pos >= N * N) return [-1, -1];
  return [Math.floor(pos / N), pos % N];
}

/**
 * 返回交叉点在上、下、左、右方向的合法邻居（角 2 个、边 3 个、中 4 个）。
 * 气与棋块连通性都依赖它；越界索引返回空数组。
 * @param pos 棋盘索引
 * @returns 最多 4 个相邻点索引
 */
export function neighbors(pos: number): number[] {
  if (pos < 0 || pos >= N * N) return [];
  const r = Math.floor(pos / N), c = pos % N;
  const out: number[] = [];
  if (r > 0) out.push(pos - N);
  if (r < N - 1) out.push(pos + N);
  if (c > 0) out.push(pos - 1);
  if (c < N - 1) out.push(pos + 1);
  return out;
}

/**
 * 创建全空棋盘。
 * @returns 长度 361、全部为 EMPTY 的新数组
 */
export function emptyBoard(): Board {
  return new Array<number>(N * N).fill(EMPTY);
}

/**
 * 颜色的中文名称，用于状态栏提示。
 * @param c 颜色
 * @returns 「黑棋」或「白棋」
 */
export function stoneName(c: Color): string {
  return c === BLACK ? '黑棋' : '白棋';
}
