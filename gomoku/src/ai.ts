import weightData from '../models/rl-weights.json';
import { localSearch } from './engine.js';
import { isForbidden } from './forbidden.js';
import { Board, Color, Level, SearchResult } from './types.js';

export const BACKEND_URL = 'http://127.0.0.1:18082';
const model = weightData as {
  weights: number[];
  tempo?: { min_win_ply?: number; target_win_ply?: number };
};
export const WEIGHTS: number[] = model.weights;
export const TEMPO = {
  minWinPly: model.tempo?.min_win_ply ?? 50,
  targetWinPly: model.tempo?.target_win_ply ?? 80,
};

const LEVEL_CONFIG: Record<Level, { depth: number; candidates: number; noise: number; seed: number }> = {
  easy: { depth: 1, candidates: 8, noise: 0.55, seed: 11 },
  medium: { depth: 2, candidates: 10, noise: 0.18, seed: 22 },
  hard: { depth: 2, candidates: 12, noise: 0, seed: 33 },
};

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

/**
 * 选择 AI 落点：优先 Rust HTTP 后端，失败回退浏览器内置引擎。
 * seed / noise 可选覆盖：AI 对战模式用动态种子 + 观赏性噪声，让人机对局每盘都不同。
 */
export async function chooseMove(
  board: Board,
  side: Color,
  level: Level,
  seed?: number,
  noise?: number,
  ply = 0,
  aiOnly = false,
  forbidden = false,
): Promise<SearchResult> {
  if (await detectBackend()) {
    try {
      const payload: Record<string, unknown> = { board: Array.from(board), side, level };
      if (seed !== undefined) payload.seed = seed >>> 0;
      if (noise !== undefined) payload.noise = noise;
      if (aiOnly) {
        payload.ply = ply;
        payload.aiOnly = true;
      }
      payload.forbidden = forbidden;
      const res = await withTimeout(fetch(`${BACKEND_URL}/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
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
  const cfg = LEVEL_CONFIG[level];
  const useNoise = noise ?? cfg.noise;
  const useSeed = seed ?? cfg.seed;
  return localSearch(board, side, WEIGHTS, cfg.depth, useNoise, useSeed, {
    ply,
    aiOnly,
    minWinPly: TEMPO.minWinPly,
    targetWinPly: TEMPO.targetWinPly,
    forbidden,
  });
}

export function levelLabel(level: Level): string {
  return { easy: '简单', medium: '中等', hard: '困难' }[level];
}
