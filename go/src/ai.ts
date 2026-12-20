import weightsData from '../models/rl-weights.json';
import { parseNnue, evaluateNnue, NnueNetwork } from './nnue.js';
import { candidates, features, playMove } from './engine.js';
import { BLACK, Board, Color, PASS, opposite } from './types.js';

export const BACKEND_URL = 'http://127.0.0.1:18083';

/** 统一最强选点：topK=1（取最优）、无噪声、5 层递归 negamax（alpha-beta 剪枝） */
export const TOP_K = 1;
export const SEARCH_DEPTH = 5;
/** 每层候选点上限（按即时分排序取前 N），防止围棋分支爆炸 */
export const SEARCH_BRANCH = 8;

export interface MoveResult {
  pos: number;
  score: number;
  nodes: number;
  ms: number;
  engine: 'rust' | 'ts';
}

const DEFAULT_WEIGHTS: number[] = [10.0, 3.0, 1.5, 4.0, 0.8, -3.0, 0.5, 2.0];
let weights: number[] = DEFAULT_WEIGHTS.slice();
try {
  const w = (weightsData as { weights?: number[] }).weights;
  if (Array.isArray(w) && w.length === DEFAULT_WEIGHTS.length) weights = w.slice();
} catch { /* 使用内置权重 */ }

let cachedNnue: NnueNetwork | null | undefined;
export function trainedNnue(): NnueNetwork | null {
  if (cachedNnue !== undefined) return cachedNnue;
  cachedNnue = parseNnue(JSON.stringify(weightsData));
  return cachedNnue;
}

export function currentWeights(): number[] { return weights.slice(); }

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) s += a[i] * b[i];
  return s;
}

/** 叶子静态评估：在 board 上落 pos 一手后，从 side 视角的即时分（线性 + NNUE），不展开 */
function evalMove(board: Board, side: Color, pos: number): number {
  const res = playMove(board, pos, side);
  if (!res) return -1e9;
  let score = dot(features(board, side, pos, res), weights);
  const net = trainedNnue();
  if (net) score += evaluateNnue(res.board, side, net) * 0.15;
  return score;
}

/** 递归 negamax：轮到 side 在 board 上走，返回 side 视角的最佳分。alpha-beta 剪枝。 */
function negamax(board: Board, side: Color, depth: number, alpha: number, beta: number): number {
  const moves = candidates(board);
  if (!moves.length) return 0;
  const net = trainedNnue();
  // 每层按即时分排序，只保留前 SEARCH_BRANCH 个候选，控制分支因子
  const scored: { s: number; pos: number }[] = [];
  for (const pos of moves) {
    const s = evalMove(board, side, pos);
    if (s > -1e8) scored.push({ s, pos });
  }
  scored.sort((a, b) => b.s - a.s);
  scored.length = Math.min(scored.length, SEARCH_BRANCH);
  void net;

  let best = -1e9;
  let a = alpha;
  for (const { s, pos } of scored) {
    let value: number;
    if (depth <= 1) {
      value = s;
    } else {
      const res = playMove(board, pos, side);
      if (!res) continue;
      value = -negamax(res.board, opposite(side), depth - 1, -beta, -a);
    }
    if (value > best) best = value;
    if (best > a) a = best;
    if (a >= beta) break;
  }
  return best;
}

/** 评估某手（无噪声）：先落己方一手，再从对手视角递归 depth-1 层，取负得到 side 视角分 */
function evaluate(board: Board, side: Color, pos: number): number {
  const res = playMove(board, pos, side);
  if (!res) return -1e9;
  if (SEARCH_DEPTH <= 1) return evalMove(board, side, pos);
  return -negamax(res.board, opposite(side), SEARCH_DEPTH - 1, -1e9, 1e9);
}

export function chooseMoveSync(board: Board, side: Color): MoveResult {
  const started = performance.now();
  const scored: { pos: number; score: number }[] = [];
  let nodes = 0;
  for (const pos of candidates(board)) {
    const score = evaluate(board, side, pos);
    nodes++;
    if (score > -1e8) scored.push({ pos, score });
  }
  if (!scored.length) {
    return { pos: PASS, score: 0, nodes, ms: performance.now() - started, engine: 'ts' };
  }
  scored.sort((a, b) => b.score - a.score);
  return { pos: scored[0].pos, score: scored[0].score, nodes, ms: performance.now() - started, engine: 'ts' };
}

let backendReady: boolean | null = null;

export async function detectBackend(force = false): Promise<boolean> {
  if (backendReady !== null && !force) return backendReady;
  try {
    const res = await fetch(`${BACKEND_URL}/health`, { signal: AbortSignal.timeout(700) });
    backendReady = res.ok;
  } catch { backendReady = false; }
  return backendReady!;
}

export async function chooseMove(board: Board, side: Color): Promise<MoveResult> {
  const fallback = () => chooseMoveSync(board, side);
  if (!(await detectBackend())) return fallback();
  try {
    const res = await fetch(`${BACKEND_URL}/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ board, side }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return fallback();
    const data = await res.json() as { pos?: number; score?: number; nodes?: number };
    if (typeof data.pos !== 'number') return fallback();
    return {
      pos: data.pos,
      score: data.score ?? 0,
      nodes: data.nodes ?? 1,
      ms: 0,
      engine: 'rust',
    };
  } catch { return fallback(); }
}

void BLACK;
