import weightData from '../models/rl-weights.json';
import { parseNnue, NnueNetwork } from './nnue.js';
import { localSearch } from './engine.js';
import { isForbidden } from './forbidden.js';
import { Board, Color, SearchResult } from './types.js';

/** Rust 后端服务地址（本地回环，端口 18082） */
export const BACKEND_URL = 'http://127.0.0.1:18082';
/** 打包进前端的强化学习权重文件 */
const model = weightData as { weights: number[] };
/** 线性评估用的 16 维权重 */
export const WEIGHTS: number[] = model.weights;

/** 统一最强搜索：3 层迭代加深，无噪声、无随机采样、无节奏限制 */
export const SEARCH_DEPTH = 3;

let cachedNnue: NnueNetwork | null | undefined;
/**
 * 懒加载并缓存 NNUE 网络（从权重 JSON 的 nnue 字段解析）。
 * 首次调用解析，之后直接返回缓存；无 nnue 字段时返回 null。
 * @returns 解析好的 NNUE 网络或 null
 */
export function trainedNnue(): NnueNetwork | null {
  if (cachedNnue !== undefined) return cachedNnue;
  cachedNnue = parseNnue(JSON.stringify(weightData));
  return cachedNnue;
}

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
 * 通过 GET /health 检查响应，且返回的 engine 必须为 'rust'。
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
 * 选择 AI 落点：优先 Rust HTTP 后端，失败回退浏览器内置引擎。统一最强搜索，无噪声。
 * 调后端时把棋盘与禁手开关 POST 到 /move，并校验返回落点合法（空点、非禁手）。
 * @param board 当前棋盘
 * @param side 待落子颜色
 * @param forbidden 是否启用黑方禁手
 * @returns 搜索结果；来源引擎可能是 rust 或 ts
 */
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
