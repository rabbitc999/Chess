import { BLACK, Board, CELLS, Color, EMPTY, idx, inBoard, rc } from './types.js';

export type ForbiddenKind = 'overline' | 'double-four' | 'double-three';

const DIRS: [number, number][] = [[0, 1], [1, 0], [1, 1], [1, -1]];

interface Line {
  values: number[];
  at: number;
}

/** 取过 pos 的整条直线（含边界外的阻挡色） */
function lineAt(board: Board, r: number, c: number, dr: number, dc: number): Line {
  const coords: number[] = [];
  let rr = r, cc = c;
  while (inBoard(rr - dr, cc - dc)) { rr -= dr; cc -= dc; }
  while (inBoard(rr, cc)) { coords.push(idx(rr, cc)); rr += dr; cc += dc; }
  const values = [BLACK === 1 ? 2 : 1, ...coords.map(p => board[p]), BLACK === 1 ? 2 : 1];
  return { values, at: 1 + coords.findIndex(p => p === idx(r, c)) };
}

function setAt(values: number[], i: number, color: Color): number[] {
  const next = values.slice();
  next[i] = color;
  return next;
}

/** 连成五（不含长连）的连续长度 */
function runLength(values: number[], i: number, color: Color): number {
  let n = 1;
  for (let k = i - 1; k >= 0 && values[k] === color; k--) n++;
  for (let k = i + 1; k < values.length && values[k] === color; k++) n++;
  return n;
}

/** 在该方向是否已有立即成五点（四） */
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

/** 活四：连续四子两端皆空，且内部包含 at */
function isOpenFour(values: number[], at: number, color: Color): boolean {
  const run = runLength(values, at, color);
  if (run !== 4) return false;
  let start = at, end = at;
  while (start > 0 && values[start - 1] === color) start--;
  while (end < values.length - 1 && values[end + 1] === color) end++;
  return values[start - 1] === EMPTY && values[end + 1] === EMPTY;
}

/** 活三：再走一手可成活四（且包含 at 所在棋块） */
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
    if (runLength(line.values, line.at, BLACK) >= 6) return 'overline';
    if (hasFour(line.values, line.at, BLACK)) fourDirs++;
    else if (hasThree(line.values, line.at, BLACK)) threeDirs++;
  }
  if (fourDirs >= 2) return 'double-four';
  if (threeDirs >= 2) return 'double-three';
  return null;
}

export function forbiddenLabel(kind: ForbiddenKind): string {
  return kind === 'overline' ? '长连禁手' : kind === 'double-four' ? '四四禁手' : '三三禁手';
}

export function isForbidden(board: Board, pos: number, color: Color): boolean {
  return forbiddenKind(board, pos, color) !== null;
}
