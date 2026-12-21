import weightsData from '../models/rl-weights.json';
import { parseNnue, evaluateNnue, NnueNetwork } from './nnue.js';
import { candidates, features, playMove } from './engine.js';
import { BLACK, Board, Color, PASS, opposite } from './types.js';

/** Rust 后端地址；探测失败时自动回退到浏览器内置引擎 */
export const BACKEND_URL = 'http://127.0.0.1:18083';

/**
 * 统一最强选点：topK=1（取最优）、无噪声、5 层递归 negamax（alpha-beta 剪枝）。
 * 不再区分难度档位，也不做随机采样，保证同一局面结果确定。
 */
export const TOP_K = 1;
/** 递归搜索层数，越大越强但耗时指数增长 */
export const SEARCH_DEPTH = 5;
/** 每层候选点上限（按即时分排序取前 N），防止围棋分支爆炸 */
export const SEARCH_BRANCH = 8;

/** 一次选点的结果，同时记录引擎来源便于界面展示 */
export interface MoveResult {
  /** 选中的落点索引，PASS 表示虚着 */
  pos: number;
  /** 该手的评估分 */
  score: number;
  /** 实际评估过的候选点数 */
  nodes: number;
  /** 同步搜索耗时（毫秒），走后端时为 0 */
  ms: number;
  /** 实际使用的引擎：Rust 后端或浏览器内置 TS */
  engine: 'rust' | 'ts';
}

/** 内置线性权重，权重文件缺失或非法时使用；8 维与 engine.ts 的 features 对应 */
const DEFAULT_WEIGHTS: number[] = [10.0, 3.0, 1.5, 4.0, 0.8, -3.0, 0.5, 2.0];
let weights: number[] = DEFAULT_WEIGHTS.slice();
try {
  const w = (weightsData as { weights?: number[] }).weights;
  if (Array.isArray(w) && w.length === DEFAULT_WEIGHTS.length) weights = w.slice();
} catch { /* 使用内置权重 */ }

/** NNUE 网络缓存：undefined 表示尚未解析，null 表示权重文件里没有可用网络 */
let cachedNnue: NnueNetwork | null | undefined;

/**
 * 惰性解析并缓存训练好的 NNUE 网络，避免每次评估都重新解析大 JSON。
 * @returns 解析成功返回网络，否则返回 null（此时只用线性权重）
 */
export function trainedNnue(): NnueNetwork | null {
  if (cachedNnue !== undefined) return cachedNnue;
  cachedNnue = parseNnue(JSON.stringify(weightsData));
  return cachedNnue;
}

/**
 * 返回当前线性权重的副本，供测试与外部读取，避免被外部改写。
 * @returns 8 维权重数组
 */
export function currentWeights(): number[] { return weights.slice(); }

/**
 * 向量点积，按两者较短长度计算。
 * @param a 特征向量
 * @param b 权重向量
 * @returns 线性评估分
 */
function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) s += a[i] * b[i];
  return s;
}

/**
 * 叶子静态评估：在 board 上落 pos 一手后，从 side 视角的即时分（线性 + NNUE），不展开。
 * NNUE 权重按 0.15 缩放，使其与线性分处于同一量级；非法手返回极小值以便排序时淘汰。
 * @param board 当前棋盘
 * @param side 落子方
 * @param pos 候选落点
 * @returns 即时评估分
 */
function evalMove(board: Board, side: Color, pos: number): number {
  const res = playMove(board, pos, side);
  if (!res) return -1e9;
  let score = dot(features(board, side, pos, res), weights);
  const net = trainedNnue();
  if (net) score += evaluateNnue(res.board, side, net) * 0.15;
  return score;
}

/**
 * 递归 negamax：轮到 side 在 board 上走，返回 side 视角的最佳分。
 * 每层先按即时分排序并截断到 SEARCH_BRANCH 个候选，再用 alpha-beta 剪枝去掉不可能更优的分支。
 * 递归时交换视角并对返回值取负，这样同一函数可用于双方。
 * @param board 当前棋盘
 * @param side 当前行棋方
 * @param depth 剩余层数，1 时只看静态分
 * @param alpha 当前已知下界
 * @param beta 当前已知上界
 * @returns side 视角的最佳分
 */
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

/**
 * 评估某手（无噪声）：先落己方一手，再从对手视角递归 depth-1 层，取负得到 side 视角分。
 * 这样「我方得分」与「对手得分」始终同号可比，是 negamax 的标准写法。
 * @param board 当前棋盘
 * @param side 当前行棋方
 * @param pos 待评估落点
 * @returns side 视角的评估分
 */
function evaluate(board: Board, side: Color, pos: number): number {
  const res = playMove(board, pos, side);
  if (!res) return -1e9;
  if (SEARCH_DEPTH <= 1) return evalMove(board, side, pos);
  return -negamax(res.board, opposite(side), SEARCH_DEPTH - 1, -1e9, 1e9);
}

/**
 * 同步选点：遍历所有候选点逐一评估并取最高分，完全在浏览器内完成。
 * 无合法候选时返回 PASS，让调用方进入虚着流程。
 * @param board 当前棋盘
 * @param side 当前行棋方
 * @returns 含落点、分数、节点数与耗时的结果
 */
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

/** 后端可用性缓存：null 表示尚未探测，避免每次落子都发 /health 请求 */
let backendReady: boolean | null = null;

/**
 * 探测 Rust 后端健康状态，结果缓存；网络不可达时视为不可用。
 * 超时设得很短，保证后端未启动时界面也能迅速回退到 TS 引擎。
 * @param force 为 true 时忽略缓存重新探测
 * @returns 后端是否可用
 */
export async function detectBackend(force = false): Promise<boolean> {
  if (backendReady !== null && !force) return backendReady;
  try {
    const res = await fetch(`${BACKEND_URL}/health`, { signal: AbortSignal.timeout(700) });
    backendReady = res.ok;
  } catch { backendReady = false; }
  return backendReady!;
}

/**
 * 对外选点入口：优先请求 Rust 后端，失败或超时则回退到本地同步搜索。
 * 后端只返回落点与分数，耗时记为 0，因为搜索发生在服务端。
 * @param board 当前棋盘
 * @param side 当前行棋方
 * @returns 选点结果，engine 字段标明实际使用的引擎
 */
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
