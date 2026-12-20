import { toFen } from './board.js';
import { normalizeWeights, Weights } from './evaluation.js';
import { legalMoves } from './moves.js';
import { Engine } from './search.js';
import { Board, Color, Move, RED } from './types.js';
import weightsJson from '../models/rl-weights.json';
import { parseNnue, NnueNetwork } from './nnue.js';

export const RUST_BACKEND_URL = 'http://127.0.0.1:18081';

/** 统一搜索配置：训练权重 + 5 层迭代加深，无噪声、无随机采样、无节奏限制 */
export const SEARCH_DEPTH = 5;
export const SEARCH_TIME_MS = 4000;

/** 从打包权重中解析 NNUE 网络（若模型含 nnue 字段） */
let cachedNnue: NnueNetwork | null | undefined;
export function trainedNnue(): NnueNetwork | null {
  if (cachedNnue !== undefined) return cachedNnue;
  cachedNnue = parseNnue(JSON.stringify(weightsJson));
  return cachedNnue;
}

/** 训练产出的权重（由 Rust 自对弈强化学习生成） */
export function trainedWeights(): Weights {
  return normalizeWeights({
    material: [...(weightsJson as any).material] as number[],
    pst: [...(weightsJson as any).pst] as number[],
  });
}

export interface MoveResult { move: Move; backend: 'rust' | 'typescript'; nodes?: number }

/** 探测 Rust 后端是否在线 */
export async function probeBackend(): Promise<boolean> {
  try {
    const res = await fetch(`${RUST_BACKEND_URL}/health`, { signal: AbortSignal.timeout(800) });
    return res.ok;
  } catch { return false; }
}

async function askRust(board: Board, side: Color): Promise<Move | null> {
  try {
    const res = await fetch(`${RUST_BACKEND_URL}/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fen: toFen(board, side) }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const legal = legalMoves(board, side);
    const found = legal.find(m => m.from === data.from && m.to === data.to);
    return found ?? null;
  } catch { return null; }
}

/** AI 选点：优先 Rust 后端，不可用时回退到浏览器内 TS 引擎 */
export async function chooseMove(board: Board, side: Color, preferRust: boolean): Promise<MoveResult> {
  if (preferRust) {
    const mv = await askRust(board, side);
    if (mv) return { move: mv, backend: 'rust' };
  }
  const w = trainedWeights();
  const engine = new Engine(w);
  engine.setNnue(trainedNnue());
  const result = engine.search(board, side, {
    weights: w,
    maxDepth: SEARCH_DEPTH,
    timeLimitMs: SEARCH_TIME_MS,
  });
  return { move: result.move, backend: 'typescript', nodes: result.nodes };
}

/** 同步版本，供测试与非异步调用使用 */
export function chooseMoveSync(board: Board, side: Color): Move {
  const w = trainedWeights();
  const engine = new Engine(w);
  engine.setNnue(trainedNnue());
  return engine.search(board, side, {
    weights: w, maxDepth: SEARCH_DEPTH, timeLimitMs: SEARCH_TIME_MS,
  }).move;
}

/** 供测试用：把走法转成坐标文本 */
export function moveText(m: Move): string {
  return `${m.from}->${m.to}`;
}

export { RED };
