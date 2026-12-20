import { toFen } from './board.js';
import { normalizeWeights, Weights } from './evaluation.js';
import { legalMoves } from './moves.js';
import { Engine, PaceConfig } from './search.js';
import { Board, Color, Move, RED } from './types.js';
import weightsJson from '../models/rl-weights.json';

export type Level = 'easy' | 'medium' | 'hard';

export interface LevelConfig {
  depth: number;
  noise: number;
  temperature: number;
  timeLimitMs: number;
  label: string;
  desc: string;
}

/** 三档难度：搜索深度 + 噪声/温度 + 思考时间 */
export const LEVELS: Record<Level, LevelConfig> = {
  easy: { depth: 1, noise: 160, temperature: 0, timeLimitMs: 300,
    label: '简单', desc: '简单：1 层搜索，较大随机扰动，适合入门。' },
  medium: { depth: 2, noise: 30, temperature: 0, timeLimitMs: 900,
    label: '中等', desc: '中等：2 层搜索 + 训练权重，带少量随机性。' },
  hard: { depth: 3, noise: 0, temperature: 0, timeLimitMs: 4000,
    label: '困难', desc: '困难：3 层迭代加深 + 置换表 + 静态搜索，全力应战。' },
};

export const RUST_BACKEND_URL = 'http://127.0.0.1:18081';

/** AI 对战节奏参数（从模型读取）：最少 50 手、解禁点 50 手、裁决上限 120 手 */
export interface TempoConfig {
  minWinPly: number;
  targetWinPly: number;
  hardStopPly: number;
}
const tempoRaw = (weightsJson as any).tempo;
export const TEMPO: TempoConfig = {
  minWinPly: tempoRaw?.min_win_ply ?? 50,
  targetWinPly: tempoRaw?.target_win_ply ?? 50,
  hardStopPly: tempoRaw?.hard_stop_ply ?? 120,
};

/** 训练产出的权重（由 Rust 自对弈 TD 学习生成） */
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

async function askRust(board: Board, side: Color, level: Level,
                       aiOnly: boolean, ply: number): Promise<Move | null> {
  try {
    const payload: Record<string, unknown> = { fen: toFen(board, side), level };
    if (aiOnly) {
      payload.aiOnly = true;
      payload.ply = ply;
      payload.minWinPly = TEMPO.minWinPly;
      payload.targetWinPly = TEMPO.targetWinPly;
    }
    const res = await fetch(`${RUST_BACKEND_URL}/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const legal = legalMoves(board, side);
    const found = legal.find(m => m.from === data.from && m.to === data.to);
    return found ?? null;
  } catch { return null; }
}

/** AI 选点：优先 Rust 后端，不可用时回退到浏览器内 TS 引擎 */
export async function chooseMove(board: Board, side: Color, level: Level,
                                preferRust: boolean,
                                aiOnly = false, ply = 0): Promise<MoveResult> {
  if (preferRust) {
    const mv = await askRust(board, side, level, aiOnly, ply);
    if (mv) return { move: mv, backend: 'rust' };
  }
  const cfg = LEVELS[level];
  const engine = new Engine(trainedWeights());
  const pace: PaceConfig | undefined = aiOnly
    ? { ply, minWinPly: TEMPO.minWinPly, targetWinPly: TEMPO.targetWinPly }
    : undefined;
  const result = engine.search(board, side, {
    weights: trainedWeights(),
    maxDepth: cfg.depth,
    noise: cfg.noise,
    temperature: cfg.temperature,
    timeLimitMs: cfg.timeLimitMs,
    pace,
  });
  return { move: result.move, backend: 'typescript', nodes: result.nodes };
}

/** 同步版本，供测试与非异步调用使用 */
export function chooseMoveSync(board: Board, side: Color, level: Level): Move {
  const cfg = LEVELS[level];
  const w = trainedWeights();
  const engine = new Engine(w);
  return engine.search(board, side, {
    weights: w, maxDepth: cfg.depth, noise: cfg.noise,
    temperature: cfg.temperature, timeLimitMs: cfg.timeLimitMs,
  }).move;
}

/** 供测试用：把走法转成坐标文本 */
export function moveText(m: Move): string {
  return `${m.from}->${m.to}`;
}

export { RED };
