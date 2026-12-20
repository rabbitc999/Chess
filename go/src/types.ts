export const N = 19;
export const PASS = -1;

export const EMPTY = 0;
export const BLACK = 1;
export const WHITE = 2;
export type Color = 1 | 2;
export type Stone = 0 | 1 | 2;
export type Board = number[];
export type Level = 'easy' | 'medium' | 'hard';

export function opposite(c: Color): Color {
  return c === BLACK ? WHITE : BLACK;
}

export function idx(row: number, col: number): number {
  return row * N + col;
}

export function rc(pos: number): [number, number] {
  if (pos < 0 || pos >= N * N) return [-1, -1];
  return [Math.floor(pos / N), pos % N];
}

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

export function emptyBoard(): Board {
  return new Array<number>(N * N).fill(EMPTY);
}

export function stoneName(c: Color): string {
  return c === BLACK ? '黑棋' : '白棋';
}
