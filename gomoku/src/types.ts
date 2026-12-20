export const N = 15;
export const CELLS = N * N;
export const EMPTY = 0;
export const BLACK = 1;
export const WHITE = 2;

export type Board = Uint8Array;
export type Color = 1 | 2;
export type Level = 'easy' | 'medium' | 'hard';

export const idx = (r: number, c: number): number => r * N + c;
export const rc = (p: number): [number, number] => [Math.floor(p / N), p % N];
export const opposite = (c: Color): Color => (c === BLACK ? WHITE : BLACK);
export const inBoard = (r: number, c: number): boolean => r >= 0 && r < N && c >= 0 && c < N;

export interface SearchResult {
  pos: number;
  score: number;
  nodes: number;
  depth: number;
  ms: number;
  engine: 'rust' | 'ts';
}
