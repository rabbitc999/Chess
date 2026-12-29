import { toFen } from './board.js';
import { legalMoves } from './moves.js';
import { chooseFcMove, DIFFICULTY_DEPTH, Difficulty } from './txc.js';
import { Board, Color, Move, RED } from './types.js';

export const RUST_BACKEND_URL = 'http://127.0.0.1:18081';

/** 默认难度为 FC《中国象棋》菜单最高档「老头」，对应 4 层搜索。 */
export const DEFAULT_DIFFICULTY: Difficulty = 'oldman';
export { DIFFICULTY_DEPTH };
export type { Difficulty };

/** 难度档位对应的中文名，供界面与提示使用。 */
export const DIFFICULTY_LABEL: Record<Difficulty, string> = {
  child: '小孩',
  adult: '大人',
  oldman: '老头',
};

/** 把任意输入规范化为 FC 原版三档难度。 */
export function normalizeDifficulty(value: string | null | undefined): Difficulty {
  return value === 'child' || value === 'adult' || value === 'oldman' ? value : DEFAULT_DIFFICULTY;
}

/** 选点结果：走法、实际使用的引擎，以及 FC 原版搜索节点数。 */
export interface MoveResult { move: Move; backend: 'rust' | 'typescript'; nodes?: number }

/**
 * 探测 Rust 后端是否在线，失败（连接被拒或超时）时返回 false。
 * 前端据此决定优先调用后端还是浏览器内置引擎。
 */
export async function probeBackend(): Promise<boolean> {
  try {
    const res = await fetch(`${RUST_BACKEND_URL}/health`, { signal: AbortSignal.timeout(800) });
    return res.ok;
  } catch { return false; }
}

/**
 * 把局面以 FEN 和难度发给 Rust 后端求着；任何异常（超时、非 2xx、坏 JSON）都吞掉并返回 null。
 * 后端返回的 from/to 还要在本地合法走法里核对一次，避免不可信输入流入前端状态。
 */
async function askRust(board: Board, side: Color, difficulty: Difficulty): Promise<Move | null> {
  try {
    const res = await fetch(`${RUST_BACKEND_URL}/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fen: toFen(board, side), difficulty }),
      signal: AbortSignal.timeout(15000),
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
 * 两条路径运行同一套 FC 原版搜索逻辑与数值表，棋力与节点数一致。
 */
export async function chooseMove(
  board: Board,
  side: Color,
  preferRust: boolean,
  difficulty: Difficulty = DEFAULT_DIFFICULTY,
): Promise<MoveResult> {
  const level = normalizeDifficulty(difficulty);
  if (preferRust) {
    const mv = await askRust(board, side, level);
    if (mv) return { move: mv, backend: 'rust' };
  }
  const result = chooseFcMove(board, side, DIFFICULTY_DEPTH[level]);
  return { move: result.move, backend: 'typescript', nodes: result.nodes };
}

/** 同步选点版本，供测试与非异步调用使用：跳过后端探测，直接用浏览器内 FC 引擎。 */
export function chooseMoveSync(board: Board, side: Color, difficulty: Difficulty = DEFAULT_DIFFICULTY): Move {
  const level = normalizeDifficulty(difficulty);
  return chooseFcMove(board, side, DIFFICULTY_DEPTH[level]).move;
}

/** 供测试用：把走法转成 `from->to` 坐标文本，便于断言两个走法是否相同。 */
export function moveText(m: Move): string {
  return `${m.from}->${m.to}`;
}

export { RED };
