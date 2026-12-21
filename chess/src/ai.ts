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

/** NNUE 解析缓存：`undefined` 表示尚未解析，`null` 表示权重中没有网络。 */
let cachedNnue: NnueNetwork | null | undefined;
/**
 * 从打包权重中解析 NNUE 网络（若模型含 nnue 字段），结果缓存在模块级变量中，
 * 避免每次选点都重复解析大 JSON。
 * @returns 可用的 NNUE 网络；权重不含网络或不完整时为 null
 */
export function trainedNnue(): NnueNetwork | null {
  if (cachedNnue !== undefined) return cachedNnue;
  cachedNnue = parseNnue(JSON.stringify(weightsJson));
  return cachedNnue;
}

/**
 * 训练产出的权重（由 Rust 自对弈强化学习生成）。
 * 拷贝数组后再归一化，避免直接修改导入的 JSON 对象。
 * @returns 已裁剪到合理范围的线性评估权重
 */
export function trainedWeights(): Weights {
  return normalizeWeights({
    material: [...(weightsJson as any).material] as number[],
    pst: [...(weightsJson as any).pst] as number[],
  });
}

/** 选点结果：走法、实际使用的引擎，以及 TS 引擎的搜索节点数（便于统计）。 */
export interface MoveResult { move: Move; backend: 'rust' | 'typescript'; nodes?: number }

/**
 * 探测 Rust 后端是否在线，失败（连接被拒或超时）时返回 false。
 * 前端据此决定优先调用后端还是浏览器内置引擎。
 * @returns 后端 /health 是否返回成功状态
 */
export async function probeBackend(): Promise<boolean> {
  try {
    const res = await fetch(`${RUST_BACKEND_URL}/health`, { signal: AbortSignal.timeout(800) });
    return res.ok;
  } catch { return false; }
}

/**
 * 把局面以 FEN 发给 Rust 后端求着；任何异常（超时、非 2xx、坏 JSON）都吞掉并返回 null。
 * 后端返回的 from/to 还要在本地合法走法里核对一次，避免不可信输入流入前端状态。
 * @param board 当前棋盘
 * @param side 轮到走棋的一方
 * @returns 后端给出的合法走法；后端不可用时为 null
 */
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

/**
 * AI 选点：优先 Rust 后端，不可用时回退到浏览器内 TS 引擎。
 * 两条路径共用同一套权重与搜索深度，保证前后端棋力一致。
 * @param board 当前棋盘（不会被修改）
 * @param side 轮到走棋的一方
 * @param preferRust 是否先尝试 Rust 后端
 * @returns 走法及其来源引擎
 */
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

/**
 * 同步选点版本，供测试与非异步调用使用：跳过后端探测，直接用浏览器内引擎。
 * @param board 当前棋盘
 * @param side 轮到走棋的一方
 * @returns 引擎选定的走法
 */
export function chooseMoveSync(board: Board, side: Color): Move {
  const w = trainedWeights();
  const engine = new Engine(w);
  engine.setNnue(trainedNnue());
  return engine.search(board, side, {
    weights: w, maxDepth: SEARCH_DEPTH, timeLimitMs: SEARCH_TIME_MS,
  }).move;
}

/**
 * 供测试用：把走法转成 `from->to` 坐标文本，便于断言两个走法是否相同。
 * @param m 待格式化的走法
 * @returns 形如 `54->55` 的文本
 */
export function moveText(m: Move): string {
  return `${m.from}->${m.to}`;
}

export { RED };
