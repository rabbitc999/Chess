import weightData from '../models/rl-weights.json';
import { parseNnue, NnueNetwork } from './nnue.js';
import { localSearch } from './engine.js';
import { isForbidden } from './forbidden.js';
import { Board, Color, SearchResult } from './types.js';

export const BACKEND_URL = 'http://127.0.0.1:18082';
const model = weightData as { weights: number[] };
export const WEIGHTS: number[] = model.weights;

/** 统一最强搜索：3 层迭代加深，无噪声、无随机采样、无节奏限制 */
export const SEARCH_DEPTH = 3;

let cachedNnue: NnueNetwork | null | undefined;
export function trainedNnue(): NnueNetwork | null {
  if (cachedNnue !== undefined) return cachedNnue;
  cachedNnue = parseNnue(JSON.stringify(weightData));
  return cachedNnue;
}

let backendState: boolean | null = null;

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  try { return await Promise.race([promise, timeout]); }
  finally { if (timer !== undefined) clearTimeout(timer); }
}

/** 探测 Rust 后端是否在运行（结果缓存，失败可重试） */
export async function detectBackend(force = false): Promise<boolean> {
  if (backendState !== null && !force) return backendState;
  try {
    const res = await withTimeout(fetch(`${BACKEND_URL}/health`), 700);
    backendState = res.ok && (await res.json()).engine === 'rust';
  } catch {
    backendState = false;
  }
  return backendState;
}

/** 选择 AI 落点：优先 Rust HTTP 后端，失败回退浏览器内置引擎。统一最强搜索，无噪声。 */
export async function chooseMove(
  board: Board,
  side: Color,
  forbidden = false,
): Promise<SearchResult> {
  if (await detectBackend()) {
    try {
      const res = await withTimeout(fetch(`${BACKEND_URL}/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ board: Array.from(board), side, forbidden }),
      }), 8000);
      if (res.ok) {
        const data = await res.json() as {
          pos: number; score: number; nodes: number; depth: number; ms: number; engine: string;
        };
        if (Number.isInteger(data.pos) && data.pos >= 0 && data.pos < 225 && board[data.pos] === 0
          && !(forbidden && side === 1 && isForbidden(board, data.pos, side))) {
          return { pos: data.pos, score: data.score, nodes: data.nodes, depth: data.depth, ms: data.ms, engine: 'rust' };
        }
      }
    } catch {
      backendState = false;
    }
  }
  return localSearch(board, side, WEIGHTS, SEARCH_DEPTH, 0, 1, {
    forbidden,
  }, trainedNnue());
}
