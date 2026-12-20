import { BLACK, Board, Color, EMPTY, N, PASS, Stone, WHITE, emptyBoard, opposite, rc } from './types.js';

export interface PlayResult {
  board: Board;
  captured: number[];   // 被提掉的位置
  koPoint: number;      // 劫争禁止点，-1 表示无劫
}

export interface Group {
  stones: number[];
  liberties: number[];
}

/** 棋盘序列化，用于识别重复局面（劫争） */
export function boardKey(board: Board): string {
  return board.join('');
}

/** 同色棋块及其气 */
export function groupAndLiberties(board: Board, pos: number): Group {
  const color = board[pos];
  if (color === EMPTY || pos < 0 || pos >= N * N) return { stones: [], liberties: [] };
  const seen = new Set<number>([pos]);
  const stones: number[] = [];
  const libs = new Set<number>();
  const stack = [pos];
  const r = Math.floor(pos / N), c = pos % N;
  while (stack.length) {
    const p = stack.pop()!;
    stones.push(p);
    const pr = Math.floor(p / N), pc = p % N;
    const around: number[] = [];
    if (pr > 0) around.push(p - N);
    if (pr < N - 1) around.push(p + N);
    if (pc > 0) around.push(p - 1);
    if (pc < N - 1) around.push(p + 1);
    for (const q of around) {
      if (board[q] === EMPTY) libs.add(q);
      else if (board[q] === color && !seen.has(q)) { seen.add(q); stack.push(q); }
    }
  }
  void r; void c;
  return { stones, liberties: [...libs] };
}

/** 落子：处理提子、禁自杀与简单劫。非法返回 null。 */
export function playMove(board: Board, pos: number, side: Color): PlayResult | null {
  if (pos === PASS) return { board: board.slice(), captured: [], koPoint: -1 };
  if (pos < 0 || pos >= N * N || board[pos] !== EMPTY) return null;
  const next = board.slice();
  next[pos] = side;
  const opp = opposite(side);
  const captured: number[] = [];
  const done = new Set<number>();
  const r = Math.floor(pos / N), c = pos % N;
  const around: number[] = [];
  if (r > 0) around.push(pos - N);
  if (r < N - 1) around.push(pos + N);
  if (c > 0) around.push(pos - 1);
  if (c < N - 1) around.push(pos + 1);

  for (const q of around) {
    if (board[q] !== opp || done.has(q)) continue;
    const g = groupAndLiberties(next, q);
    for (const s of g.stones) done.add(s);
    if (g.liberties.length === 0) {
      for (const s of g.stones) { next[s] = EMPTY; captured.push(s); }
    }
  }
  const own = groupAndLiberties(next, pos);
  if (own.liberties.length === 0 && captured.length === 0) return null;
  const koPoint = captured.length === 1 && own.liberties.length === 1 ? captured[0] : -1;
  return { board: next, captured, koPoint };
}

export interface Score {
  black: number;
  white: number;   // 已含贴目 6.5
  winner: Color | 0;
  margin: number;
}

export const KOMI = 6.5;

/** 中国数子法：活子 + 仅被一方围住的空点；dead 为已标记死子的位置 */
export function scoreBoard(board: Board, dead: Set<number> = new Set()): Score {
  const eff = board.slice();
  for (const p of dead) if (eff[p] !== EMPTY) eff[p] = EMPTY;
  let black = 0, white = 0;
  for (let p = 0; p < eff.length; p++) {
    if (eff[p] === BLACK) black++;
    else if (eff[p] === WHITE) white++;
  }
  const seen = new Uint8Array(N * N);
  for (let p = 0; p < eff.length; p++) {
    if (eff[p] !== EMPTY || seen[p]) continue;
    const region: number[] = [];
    const stack = [p];
    seen[p] = 1;
    let touchB = false, touchW = false;
    while (stack.length) {
      const q = stack.pop()!;
      region.push(q);
      const qr = Math.floor(q / N), qc = q % N;
      const around: number[] = [];
      if (qr > 0) around.push(q - N);
      if (qr < N - 1) around.push(q + N);
      if (qc > 0) around.push(q - 1);
      if (qc < N - 1) around.push(q + 1);
      for (const a of around) {
        if (eff[a] === EMPTY) {
          if (!seen[a]) { seen[a] = 1; stack.push(a); }
        } else if (eff[a] === BLACK) touchB = true;
        else if (eff[a] === WHITE) touchW = true;
      }
    }
    if (touchB && !touchW) black += region.length;
    else if (touchW && !touchB) white += region.length;
  }
  const whiteTotal = white + KOMI;
  const winner: Color | 0 = black > whiteTotal ? BLACK : whiteTotal > black ? 2 : 0;
  return { black, white: whiteTotal, winner, margin: Math.abs(black - whiteTotal) };
}

/** 候选点：棋盘空时走星位，否则取距已有棋子两格以内的空点 */
export function candidates(board: Board): number[] {
  let any = false;
  for (let p = 0; p < board.length; p++) if (board[p] !== EMPTY) { any = true; break; }
  if (!any) return [3 * N + 3, 9 * N + 9, 15 * N + 15];
  const out: number[] = [];
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    const p = r * N + c;
    if (board[p] !== EMPTY) continue;
    let near = false;
    for (let dr = -2; dr <= 2 && !near; dr++) for (let dc = -2; dc <= 2; dc++) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= N || nc < 0 || nc >= N) continue;
      if (board[nr * N + nc] !== EMPTY) { near = true; break; }
    }
    if (near) out.push(p);
  }
  if (out.length) return out;
  for (let p = 0; p < board.length; p++) if (board[p] === EMPTY) out.push(p);
  return out;
}

/** 8 维特征，和 Rust 训练器保持一致 */
export function features(board: Board, side: Color, pos: number, result: PlayResult): number[] {
  const opp = opposite(side);
  const [r, c] = rc(pos);
  let friends = 0, enemies = 0, empties = 0;
  const rr = Math.floor(pos / N), cc = pos % N;
  const around: number[] = [];
  if (rr > 0) around.push(pos - N);
  if (rr < N - 1) around.push(pos + N);
  if (cc > 0) around.push(pos - 1);
  if (cc < N - 1) around.push(pos + 1);
  for (const q of around) {
    if (board[q] === side) friends++;
    else if (board[q] === opp) enemies++;
    else empties++;
  }
  const own = groupAndLiberties(result.board, pos);
  let atariOpp = 0;
  for (const q of around) if (board[q] === opp) {
    const g = groupAndLiberties(result.board, q);
    if (g.liberties.length === 1) atariOpp++;
  }
  const center = 1 - (Math.abs(r - 9) + Math.abs(c - 9)) / 18;
  const score = scoreBoard(result.board);
  const lead = side === BLACK ? score.black - score.white : score.white - score.black;
  return [
    Math.min(result.captured.length, 8) / 8,
    Math.min(own.liberties.length, 8) / 8,
    friends / 4,
    Math.min(atariOpp, 4) / 4,
    Math.max(0, center),
    own.liberties.length <= 1 ? 1 : 0,
    empties / 4,
    Math.max(-1, Math.min(1, lead / 40)),
  ];
}

export function boardFromMoves(moves: number[]): { board: Board; side: Color } {
  const board = emptyBoard();
  let side: Color = BLACK;
  for (const pos of moves) {
    if (pos === PASS) { side = opposite(side); continue; }
    const res = playMove(board, pos, side);
    if (res) { board.splice(0, board.length, ...res.board); side = opposite(side); }
  }
  return { board, side };
}

export type { Stone };
