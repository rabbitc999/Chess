import { candidates } from './engine.js';
import { BLACK, Board, Color, PASS } from './types.js';

/** Rust 后端地址；探测失败时仅做最小合法兜底，真正棋力由 KataGo 后端提供 */
export const BACKEND_URL = 'http://127.0.0.1:18083';

/** 一次选点的结果，同时记录引擎来源与 KataGo GTP 坐标 */
export interface MoveResult {
  /** 选中的落点索引，PASS 表示虚着 */
  pos: number;
  /** 兼容旧界面的评估分（KataGo 通过 GTP 只返回着法，故为 0） */
  score: number;
  /** 兼容旧界面的节点数 */
  nodes: number;
  /** 后端搜索耗时（毫秒） */
  ms: number;
  /** 实际使用的引擎：KataGo 后端或离线兜底 */
  engine: 'katago' | 'fallback';
  /** KataGo 返回的 GTP 坐标，如 R16 / pass */
  gtp?: string;
}

/** 后端可用性缓存：null 表示尚未探测，避免每次落子都发 /health 请求 */
let backendReady: boolean | null = null;

/**
 * 探测 Rust + KataGo 后端健康状态，结果缓存；网络不可达时视为不可用。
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
 * 后端未启动时的最小合法兜底：从候选点中取一个，不再运行旧的线性/NNUE 算法。
 * @param board 当前棋盘
 * @param side 行棋方（仅用于接口兼容）
 * @returns 合法落点或 PASS
 */
export function chooseMoveSync(board: Board, side: Color): MoveResult {
  void side;
  const started = performance.now();
  const list = candidates(board);
  return {
    pos: list.length ? list[0] : PASS,
    score: 0,
    nodes: list.length,
    ms: performance.now() - started,
    engine: 'fallback',
  };
}

/**
 * 对外选点入口：把 19×19 棋盘交给 Rust 后端常驻的 KataGo GTP 引擎搜索。
 * 后端不可用时退化为最小合法兜底，界面会明确标注为备用引擎。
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
    const data = await res.json() as { pos?: number; score?: number; nodes?: number; ms?: number; gtp?: string };
    if (typeof data.pos !== 'number' || (data.pos !== PASS && (data.pos < 0 || data.pos >= 361))) return fallback();
    return {
      pos: data.pos,
      score: data.score ?? 0,
      nodes: data.nodes ?? 0,
      ms: data.ms ?? 0,
      engine: 'katago',
      gtp: data.gtp,
    };
  } catch { return fallback(); }
}

void BLACK;
