import { isForbidden } from './forbidden.js';
import { BLACK, Board, CELLS, Color, EMPTY, N, SearchResult, idx, inBoard, opposite, rc } from './types.js';

const DIRS: [number, number][] = [[0, 1], [1, 0], [1, 1], [1, -1]];

export function emptyBoard(): Board { return new Uint8Array(CELLS); }

export function boardFromMoves(moves: number[]): { board: Board; side: Color } {
  const board = emptyBoard();
  let side: Color = BLACK;
  for (const p of moves) {
    if (p >= 0 && p < CELLS && board[p] === EMPTY) {
      board[p] = side;
      side = opposite(side);
    }
  }
  return { board, side };
}

/** 最后落点 pos 是否形成五连（长连同样算赢） */
export function winnerAt(board: Board, pos: number, color: Color): boolean {
  const [r, c] = rc(pos);
  for (const [dr, dc] of DIRS) {
    let count = 1;
    for (let s = 1; s < 5; s++) {
      const rr = r + dr * s, cc = c + dc * s;
      if (!inBoard(rr, cc) || board[idx(rr, cc)] !== color) break;
      count++;
    }
    for (let s = 1; s < 5; s++) {
      const rr = r - dr * s, cc = c - dc * s;
      if (!inBoard(rr, cc) || board[idx(rr, cc)] !== color) break;
      count++;
    }
    if (count >= 5) return true;
  }
  return false;
}

export function boardWinner(board: Board): Color | 0 {
  for (let p = 0; p < CELLS; p++) {
    const v = board[p];
    if (v !== EMPTY && winnerAt(board, p, v as Color)) return v as Color;
  }
  return 0;
}

export function isFull(board: Board): boolean {
  for (let p = 0; p < CELLS; p++) if (board[p] === EMPTY) return false;
  return true;
}

/** 返回胜方颜色；0=和棋；null=未结束 */
export function gameOver(board: Board, lastMove?: number): Color | 0 | null {
  if (lastMove !== undefined && board[lastMove] !== EMPTY) {
    const v = board[lastMove] as Color;
    if (winnerAt(board, lastMove, v)) return v;
  }
  const w = boardWinner(board);
  if (w !== 0) return w;
  if (isFull(board)) return 0;
  return null;
}

function stoneCount(board: Board, r: number, c: number, color: Color, dr: number, dc: number): number {
  let n = 0, rr = r + dr, cc = c + dc;
  while (inBoard(rr, cc) && board[idx(rr, cc)] === color) { n++; rr += dr; cc += dc; }
  return n;
}

function openAt(board: Board, r: number, c: number): boolean {
  return inBoard(r, c) && board[idx(r, c)] === EMPTY;
}

export function isWinningMove(board: Board, pos: number, color: Color): boolean {
  if (board[pos] !== EMPTY) return false;
  const [r, c] = rc(pos);
  for (const [dr, dc] of DIRS) {
    const n = 1 + stoneCount(board, r, c, color, dr, dc) + stoneCount(board, r, c, color, -dr, -dc);
    if (n >= 5) return true;
  }
  return false;
}

export function nearbyCells(board: Board): number[] {
  const marked = new Uint8Array(CELLS);
  let any = false;
  for (let p = 0; p < CELLS; p++) {
    if (board[p] === EMPTY) continue;
    any = true;
    const [r, c] = rc(p);
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
      if (inBoard(r + dr, c + dc)) marked[idx(r + dr, c + dc)] = 1;
    }
  }
  if (!any) return [idx(7, 7)];
  const out: number[] = [];
  for (let p = 0; p < CELLS; p++) if (marked[p] && board[p] === EMPTY) out.push(p);
  return out;
}

export function localScore(board: Board, pos: number, color: Color): number {
  const [r, c] = rc(pos);
  const opp = opposite(color);
  let score = 14 - Math.abs(r - 7) - Math.abs(c - 7);
  for (const [dr, dc] of DIRS) {
    const ownA = stoneCount(board, r, c, color, dr, dc);
    const ownB = stoneCount(board, r, c, color, -dr, -dc);
    const own = ownA + ownB + 1;
    const ownEnds = Number(openAt(board, r + dr * (ownA + 1), c + dc * (ownA + 1)))
      + Number(openAt(board, r - dr * (ownB + 1), c - dc * (ownB + 1)));
    const oppA = stoneCount(board, r, c, opp, dr, dc);
    const oppB = stoneCount(board, r, c, opp, -dr, -dc);
    const oppRun = oppA + oppB;
    const oppEnds = oppRun === 0 ? 0
      : Number(openAt(board, r + dr * (oppA + 1), c + dc * (oppA + 1)))
        + Number(openAt(board, r - dr * (oppB + 1), c - dc * (oppB + 1)));
    score += own >= 5 ? 2_000_000
      : own === 4 && ownEnds === 2 ? 200_000
      : own === 4 ? 30_000
      : own === 3 && ownEnds === 2 ? 20_000
      : own === 3 ? 3_000
      : own === 2 && ownEnds === 2 ? 2_000
      : own === 2 ? 300 : own === 1 ? 100 : 0;
    score += oppRun >= 5 ? 1_500_000
      : oppRun === 4 && oppEnds >= 1 ? 150_000
      : oppRun === 4 ? 25_000
      : oppRun === 3 && oppEnds === 2 ? 12_000
      : oppRun === 3 ? 2_000
      : oppRun === 2 && oppEnds === 2 ? 1_200 : oppRun === 2 ? 200 : 0;
  }
  return score;
}

export function candidates(board: Board, color: Color, limit: number): number[] {
  const cells = nearbyCells(board);
  const opp = opposite(color);
  const scored = cells.map(p => {
    const s = isWinningMove(board, p, color) ? 1_000_000_000
      : isWinningMove(board, p, opp) ? 900_000_000
      : localScore(board, p, color);
    return [s, p] as [number, number];
  });
  scored.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  return scored.slice(0, limit).map(x => x[1]);
}

// ---- 评估特征 ----
const LINES: number[][] = (() => {
  const out: number[][] = [];
  for (let r = 0; r < N; r++) out.push(Array.from({ length: N }, (_, c) => idx(r, c)));
  for (let c = 0; c < N; c++) out.push(Array.from({ length: N }, (_, r) => idx(r, c)));
  for (let s = 0; s < 2 * N - 1; s++) {
    const line: number[] = [];
    for (let r = 0; r < N; r++) {
      const c = s - r;
      if (c >= 0 && c < N) line.push(idx(r, c));
    }
    out.push(line);
  }
  for (let d = 0; d < 2 * N - 1; d++) {
    const line: number[] = [];
    for (let r = 0; r < N; r++) {
      const c = r + d - (N - 1);
      if (c >= 0 && c < N) line.push(idx(r, c));
    }
    out.push(line);
  }
  return out;
})();

export type Features = number[]; // 16 维

export function extractOne(board: Board, color: Color): number[] {
  const f = new Array(8).fill(0);
  const opp = opposite(color);
  for (const line of LINES) {
    const padded = [opp, ...line.map(p => board[p]), opp];
    for (let i = 0; i + 5 <= padded.length; i++) {
      let mine = 0, theirs = 0;
      for (let k = 0; k < 5; k++) {
        const v = padded[i + k];
        if (v === color) mine++;
        else if (v === opp) theirs++;
      }
      if (theirs > 0 || mine === 0) continue;
      const open = padded[i] === EMPTY && padded[i + 5] === EMPTY;
      if (mine === 5) f[0]++;
      else if (mine === 4) { f[2]++; if (open) f[1]++; }
      else if (mine === 3) { f[4]++; if (open) f[3]++; }
      else if (mine === 2) { f[6]++; if (open) f[5]++; }
    }
  }
  let center = 0;
  for (let p = 0; p < CELLS; p++) if (board[p] === color) {
    const [r, c] = rc(p);
    center += (7 - Math.max(Math.abs(r - 7), Math.abs(c - 7))) / 7;
  }
  f[7] = center;
  return f;
}

export function extractFeatures(board: Board, side: Color): Features {
  return [...extractOne(board, side), ...extractOne(board, opposite(side))];
}

export function evaluate(board: Board, side: Color, weights: number[]): number {
  const f = extractFeatures(board, side);
  let s = 0;
  for (let i = 0; i < f.length; i++) s += f[i] * weights[i];
  return s;
}

// ---- 轻量搜索（浏览器回退引擎）----
export interface TempoOptions {
  ply?: number;
  aiOnly?: boolean;
  minWinPly?: number;
  targetWinPly?: number;
  forbidden?: boolean;
}

export function localSearch(
  board: Board,
  side: Color,
  weights: number[],
  depth: number,
  noise: number,
  seed = 1,
  tempo: TempoOptions = {},
): SearchResult {
  const start = performance.now();
  const work = board.slice();
  const MATE = 1e8;
  let nodes = 0;
  const aiOnly = tempo.aiOnly ?? false;
  const currentPly = tempo.ply ?? 0;
  const minWinPly = tempo.minWinPly ?? 50;
  const targetWinPly = tempo.targetWinPly ?? 80;
  const paced = aiOnly && currentPly < targetWinPly;
  const useForbidden = tempo.forbidden ?? false;
  const legal = (b: Board, p: number, c: Color): boolean =>
    !(useForbidden && c === BLACK && isForbidden(b, p, c));

  const negamax = (player: Color, d: number, alpha0: number, beta: number, ply: number): number => {
    nodes++;
    if (d <= 0) return evaluate(work, player, weights);
    let alpha = alpha0;
    const moves = candidates(work, player, 10).filter(p => legal(work, p, player));
    if (!moves.length) return 0;
    let best = -Infinity;
    for (const p of moves) {
      if (isWinningMove(work, p, player)) { best = MATE - ply; break; }
      work[p] = player;
      const score = -negamax(opposite(player), d - 1, -beta, -alpha, ply + 1);
      work[p] = EMPTY;
      if (score > best) best = score;
      if (score > alpha) alpha = score;
      if (alpha >= beta) break;
    }
    return best;
  };

  const near = nearbyCells(work);
  // 节奏控制：AI 对战在 targetWinPly 前不主动成五，但仍封堵对方
  const win = near.find(p => isWinningMove(work, p, side) && legal(work, p, side));
  if (win !== undefined && !paced) return { pos: win, score: MATE, nodes: 0, depth: 0, ms: 0, engine: 'ts' };
  const block = near.find(p => isWinningMove(work, p, opposite(side))
    && !(paced && isWinningMove(work, p, side)) && legal(work, p, opposite(side)));
  if (block !== undefined) return { pos: block, score: -MATE, nodes: 0, depth: 0, ms: 0, engine: 'ts' };

  let moves = candidates(work, side, 10).filter(p => legal(work, p, side));
  if (aiOnly && currentPly < minWinPly) {
    moves = moves.filter(p => !isWinningMove(work, p, side));
  }
  if (!moves.length) {
    moves = near.filter(p => !isWinningMove(work, p, side) && legal(work, p, side)).slice(0, 10);
  }
  const pairs = moves.map(p => {
    if (isWinningMove(work, p, side)) return [p, paced ? -MATE : MATE] as [number, number];
    work[p] = side;
    const s = -negamax(opposite(side), depth - 1, -Infinity, Infinity, 1);
    work[p] = EMPTY;
    return [p, s] as [number, number];
  });
  pairs.sort((a, b) => b[1] - a[1]);
  let best = pairs[0]?.[0] ?? idx(7, 7);
  let x = seed >>> 0;
  const random = () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 0x100000000; };
  if (noise > 0 && random() < noise && pairs.length > 1) {
    const top = Math.min(4, pairs.length);
    best = pairs[Math.floor(random() * top)][0];
  }
  // 噪声抽样后的硬保护：未到解禁点绝不落子成五
  if ((paced && isWinningMove(work, best, side)) || !legal(work, best, side)) {
    const alternative = pairs.find(([p]) => !isWinningMove(work, p, side) && legal(work, p, side))?.[0]
      ?? near.find(p => !isWinningMove(work, p, side) && legal(work, p, side));
    if (alternative !== undefined) best = alternative;
  }
  return {
    pos: best,
    score: pairs[0]?.[1] ?? 0,
    nodes,
    depth,
    ms: Math.round(performance.now() - start),
    engine: 'ts',
  };
}
