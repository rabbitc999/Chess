import weightData from '../models/rl-weights.json';
import { localSearch } from './engine.js';
import { Board, Color, Level, SearchResult } from './types.js';

/** Rust 后端服务地址（本地回环，端口 18082） */
export const BACKEND_URL = 'http://127.0.0.1:18082';
/** 打包进前端的权重文件结构：线性权重 + 可选节奏参数 */
const model = weightData as {
  weights: number[];
  tempo?: { min_win_ply?: number; target_win_ply?: number };
};
/** 线性评估用的 16 维权重 */
export const WEIGHTS: number[] = model.weights;
/** 节奏参数：最短成五手数与目标成五手数，缺省为 50/80 */
export const TEMPO = {
  minWinPly: model.tempo?.min_win_ply ?? 50,
  targetWinPly: model.tempo?.target_win_ply ?? 80,
};

/** 各难度档的搜索参数：层数、候选数、噪声与种子（越难噪声越小、搜索越深） */
const LEVEL_CONFIG: Record<Level, { depth: number; candidates: number; noise: number; seed: number }> = {
  easy: { depth: 1, candidates: 8, noise: 0.55, seed: 11 },
  medium: { depth: 2, candidates: 10, noise: 0.18, seed: 22 },
  hard: { depth: 2, candidates: 12, noise: 0, seed: 33 },
};

let backendState: boolean | null = null;

/**
 * 给 Promise 加超时：ms 毫秒内未完成则以 Error('timeout') 拒绝。
 * 无论成功失败都会清除定时器，避免泄漏。
 * @param promise 待包装的异步操作
 * @param ms 超时毫秒数
 * @returns 原 Promise 的结果，超时则拒绝
 */
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  try { return await Promise.race([promise, timeout]); }
  finally { if (timer !== undefined) clearTimeout(timer); }
}

/**
 * 探测 Rust 后端是否在运行（结果缓存，失败可重试）。
 * 通过 GET /health 检查响应，且返回 engine 必须为 'rust'。
 * @param force 为 true 时跳过缓存重新探测
 * @returns 后端可用返回 true
 */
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
/**
 * 选择 AI 落点：优先 Rust HTTP 后端，失败回退浏览器内置引擎。
 * seed/noise 可选覆盖：AI 对战用动态种子 + 观赏噪声，让人机对局每盘不同。
 * @param board 当前棋盘
 * @param side 待落子颜色
 * @param level 难度档
 * @param seed 可选随机种子覆盖
 * @param noise 可选噪声概率覆盖
 * @param ply 当前已走手数（节奏控制用）
 * @param aiOnly 是否 AI 对战模式
 * @returns 搜索结果；来源引擎可能是 rust 或 ts
 */
export async function chooseMove(
  board: Board,
  side: Color,
  level: Level,
  seed?: number,
  noise?: number,
  ply = 0,
  aiOnly = false,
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
      const res = await withTimeout(fetch(`${BACKEND_URL}/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }), 8000);
      if (res.ok) {
        const data = await res.json() as {
          pos: number; score: number; nodes: number; depth: number; ms: number; engine: string;
        };
        if (Number.isInteger(data.pos) && data.pos >= 0 && data.pos < 225 && board[data.pos] === 0) {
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
  });
}

/**
 * 把难度档转成中文标签。
 * @param level 难度档
 * @returns '简单'/'中等'/'困难'
 */
export function levelLabel(level: Level): string {
  return { easy: '简单', medium: '中等', hard: '困难' }[level];
}
