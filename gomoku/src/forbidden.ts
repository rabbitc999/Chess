import { BLACK, Board, CELLS, Color, EMPTY, idx, inBoard, rc } from './types.js';

/** 黑方禁手类型：长连、双四、双三（四三不是禁手） */
export type ForbiddenKind = 'overline' | 'double-four' | 'double-three';

/** 四个判定方向：横、竖、正斜(\)、反斜(/) */
const DIRS: [number, number][] = [[0, 1], [1, 0], [1, 1], [1, -1]];

/** 一条过落点的直线：values 为沿线各格取值，at 为落点在该数组中的下标 */
interface Line {
  values: number[];
  at: number;
}

/**
 * 取过 (r,c) 沿方向 (dr,dc) 的整条直线。
 * 两端各补一个"对方"颜色（WHITE）作为越界阻挡，使端点不会被误判为空。
 * @param board 当前棋盘
 * @param r 落点行号
 * @param c 落点列号
 * @param dr 方向行增量
 * @param dc 方向列增量
 * @returns 直线取值数组与落点下标
 */
function lineAt(board: Board, r: number, c: number, dr: number, dc: number): Line {
  const coords: number[] = [];
  let rr = r, cc = c;
  while (inBoard(rr - dr, cc - dc)) { rr -= dr; cc -= dc; }
  while (inBoard(rr, cc)) { coords.push(idx(rr, cc)); rr += dr; cc += dc; }
  const values = [BLACK === 1 ? 2 : 1, ...coords.map(p => board[p]), BLACK === 1 ? 2 : 1];
  return { values, at: 1 + coords.findIndex(p => p === idx(r, c)) };
}

/**
 * 复制直线并模拟在下标 i 落子，返回新数组（不修改原数组）。
 * @param values 直线取值
 * @param i 模拟落子下标
 * @param color 落子颜色
 * @returns 落子后的新数组
 */
function setAt(values: number[], i: number, color: Color): number[] {
  const next = values.slice();
  next[i] = color;
  return next;
}

/**
 * 计算经过下标 i、颜色 color 的连续同色长度（向两侧扩展）。
 * @param values 直线取值
 * @param i 起点下标
 * @param color 目标颜色
 * @returns 连续同色棋子数
 */
function runLength(values: number[], i: number, color: Color): number {
  let n = 1;
  for (let k = i - 1; k >= 0 && values[k] === color; k--) n++;
  for (let k = i + 1; k < values.length && values[k] === color; k++) n++;
  return n;
}

/**
 * 判断该方向是否已经存在"四"：即再下一手即可连成恰好五子。
 * 通过枚举落点附近空格模拟落子，若连长恰好为 5 则视为成四点。
 * @param values 直线取值
 * @param at 落点下标
 * @param color 目标颜色
 * @returns 存在成五点返回 true
 */
function hasFour(values: number[], at: number, color: Color): boolean {
  for (let d = -4; d <= 4; d++) {
    if (d === 0) continue;
    const i = at + d;
    if (i < 1 || i >= values.length - 1 || values[i] !== EMPTY) continue;
    const after = setAt(values, i, color);
    const run = runLength(after, at, color);
    if (run === 5) return true;
  }
  return false;
}

/**
 * 判断是否为活四：连续四子且两端皆为空（两端都能成五）。
 * 只认恰好 4 连，长连不算；要求该连块包含 at 所在位置。
 * @param values 直线取值
 * @param at 落点下标
 * @param color 目标颜色
 * @returns 是活四返回 true
 */
function isOpenFour(values: number[], at: number, color: Color): boolean {
  const run = runLength(values, at, color);
  if (run !== 4) return false;
  let start = at, end = at;
  while (start > 0 && values[start - 1] === color) start--;
  while (end < values.length - 1 && values[end + 1] === color) end++;
  return values[start - 1] === EMPTY && values[end + 1] === EMPTY;
}

/**
 * 判断是否为活三：再下一手能形成活四（含 at 所在棋块）。
 * 枚举附近空格模拟落子，若连长≥3 且新落点构成活四则成立。
 * @param values 直线取值
 * @param at 落点下标
 * @param color 目标颜色
 * @returns 是活三返回 true
 */
function hasThree(values: number[], at: number, color: Color): boolean {
  for (let d = -3; d <= 3; d++) {
    if (d === 0) continue;
    const i = at + d;
    if (i < 1 || i >= values.length - 1 || values[i] !== EMPTY) continue;
    const after = setAt(values, i, color);
    if (runLength(after, at, color) < 3) continue;
    if (isOpenFour(after, i, color)) return true;
  }
  return false;
}

/**
 * 黑方禁手判定。返回禁手类型或 null。
 * 采用常见简化规则：长连、双四、双三；四三不是禁手。
 * 做法是先在副本上模拟落子，再沿四个方向统计：任一方向≥6 连即长连；
 * 有两个方向成四为双四；有两个方向成三为双三（成四方向优先，不再计三）。
 * @param board 当前棋盘
 * @param pos 待判定的落点
 * @param color 落子颜色（仅黑方会触发禁手）
 * @returns 禁手类型，无禁手返回 null
 */
export function forbiddenKind(board: Board, pos: number, color: Color): ForbiddenKind | null {
  if (color !== BLACK || pos < 0 || pos >= CELLS || board[pos] !== EMPTY) return null;
  const work = board.slice();
  work[pos] = BLACK;
  const [r, c] = rc(pos);
  let fourDirs = 0;
  let threeDirs = 0;
  for (const [dr, dc] of DIRS) {
    const line = lineAt(work, r, c, dr, dc);
    // 长连：落子后该方向连长 ≥6，直接判定（黑方不可长连取胜）
    if (runLength(line.values, line.at, BLACK) >= 6) return 'overline';
    // 三三/四四：逐方向累计；成四的方向优先计四，不再重复计三
    if (hasFour(line.values, line.at, BLACK)) fourDirs++;
    else if (hasThree(line.values, line.at, BLACK)) threeDirs++;
  }
  // 两个及以上方向成四 → 四四禁手；两个及以上方向成三 → 三三禁手
  if (fourDirs >= 2) return 'double-four';
  if (threeDirs >= 2) return 'double-three';
  return null;
}

/**
 * 把禁手类型转成中文提示文案。
 * @param kind 禁手类型
 * @returns 用于展示的中文标签
 */
export function forbiddenLabel(kind: ForbiddenKind): string {
  return kind === 'overline' ? '长连禁手' : kind === 'double-four' ? '四四禁手' : '三三禁手';
}

/**
 * 快捷判断某落点是否为黑方禁手。
 * @param board 当前棋盘
 * @param pos 待判定落点
 * @param color 落子颜色
 * @returns 是禁手返回 true
 */
export function isForbidden(board: Board, pos: number, color: Color): boolean {
  return forbiddenKind(board, pos, color) !== null;
}
