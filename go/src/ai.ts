import { chooseHeuristicMove } from './heuristic.js';
import { Board, Color, PASS } from './types.js';

/** Rust 后端地址；探测失败时由浏览器内置的同款手工棋形引擎接管 */
export const BACKEND_URL = 'http://127.0.0.1:18083';

/** 一次选点的结果，同时记录引擎来源与启发式评分 */
export interface MoveResult {
  /** 选中的落点索引，PASS 表示虚着 */
  pos: number;
  /** 手工棋形规则的评估分 */
  score: number;
  /** 评估过的候选点数量 */
  nodes: number;
  /** 后端搜索耗时（毫秒） */
  ms: number;
  /** 实际使用的引擎：Rust 后端或浏览器内置手工引擎 */
  engine: 'heuristic' | 'fallback';
}

/** 后端可用性缓存：null 表示尚未探测，避免每次落子都发 /health 请求 */
let backendReady: boolean | null = null;

/**
 * 探测 Rust 后端健康状态，结果缓存；网络不可达时视为不可用。
 * @param force 为 true 时忽略缓存重新探测
 * @returns 后端是否可用
 */
export async function detectBackend(force = false): Promise<boolean> {
  if (backendReady !== null && !force) return backendReady;
  try {
    const res = await fetch(`${BACKEND_URL}/health`, { signal: AbortSignal.timeout(1200) });
    backendReady = res.ok;
  } catch { backendReady = false; }
  return backendReady!;
}

/**
 * 浏览器内置的手工棋形引擎，与 Rust 后端使用同一套规则与分值。
 * @param board 当前棋盘
 * @param side 行棋方
 * @returns 合法落点或 PASS
 */
export function chooseMoveSync(board: Board, side: Color): MoveResult {
  const started = performance.now();
  const result = chooseHeuristicMove(board, side);
  return {
    pos: result.pos,
    score: result.score,
    nodes: result.nodes,
    ms: performance.now() - started,
    engine: 'fallback',
  };
}

/**
 * 对外选点入口：优先请求 Rust 后端，不可用时回退到浏览器内置手工棋形引擎。
 * 两套实现完全等价，因此直接打开 index.html 也能得到同样的着法。
 * @param board 当前棋盘
 * @param side 行棋方
 * @returns 选点结果
 */
export async function chooseMove(board: Board, side: Color): Promise<MoveResult> {
  const fallback = () => chooseMoveSync(board, side);
  if (!(await detectBackend())) return fallback();
  try {
    const res = await fetch(`${BACKEND_URL}/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ board, side }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return fallback();
    const data = await res.json() as { pos?: number; score?: number; nodes?: number; ms?: number };
    if (typeof data.pos !== 'number' || (data.pos !== PASS && (data.pos < 0 || data.pos >= 361))) return fallback();
    return {
      pos: data.pos,
      score: data.score ?? 0,
      nodes: data.nodes ?? 0,
      ms: data.ms ?? 0,
      engine: 'heuristic',
    };
  } catch { return fallback(); }
}
