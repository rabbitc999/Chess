import { doMove, undoMove } from './board.js';
import { evaluateForSide, Weights } from './evaluation.js';
import { legalMoves } from './moves.js';
import { BLACK, Board, Color, EMPTY, Move, RED, typeOf } from './types.js';

export const MATE = 100000;

/** mulberry32：可复现的伪随机数，用于 Zobrist 键 */
function rng(seed: number): () => number {
  return () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = rng(0xC0FFEE);
const ZOBRIST = Array.from({ length: 90 }, () => Array.from({ length: 16 }, () => Math.floor(rand() * 0x100000000)));
const SIDE_KEY = Math.floor(rand() * 0x100000000);

export function hashBoard(board: Board, side: Color): number {
  let hi = 0, lo = 0;
  for (let sq = 0; sq < 90; sq++) {
    const p = board[sq];
    if (p === EMPTY) continue;
    const key = ZOBRIST[sq][p];
    hi = (hi ^ key) >>> 0;
    lo = (lo + key + Math.imul(key, key >>> 7)) >>> 0;
  }
  if (side === BLACK) { hi ^= SIDE_KEY; lo ^= SIDE_KEY >>> 3; }
  // 控制在 JS 安全整数范围内（< 2^53）
  return (hi >>> 12) * 0x100000000 + lo;
}

const PIECE_VALUE = [0, 1000, 20, 20, 45, 90, 45, 10];

function moveOrderScore(move: Move): number {
  if (move.capture === EMPTY) return 0;
  return PIECE_VALUE[typeOf(move.capture)] * 10; // MVV：优先吃大子
}

interface TTEntry { depth: number; score: number; flag: 0 | 1 | 2; move: Move | null }
const EXACT = 0, LOWER = 1, UPPER = 2;

/** AI 对战节奏控制（仅观战模式传入，人机对战不传） */
export interface PaceConfig {
  ply: number;
  minWinPly: number;
  targetWinPly: number;
}

export interface SearchOptions {
  weights: Weights;
  maxDepth: number;
  /** 根节点随机扰动幅度（用于简单/中等难度） */
  noise?: number;
  /** 走法选择的随机温度，>0 时按分数 softmax 采样 */
  temperature?: number;
  /** 最大思考时间（毫秒），超时后使用已完成深度的结果 */
  timeLimitMs?: number;
  random?: () => number;
  /** AI 对战节奏：解禁点前禁止将死/困毙对方 */
  pace?: PaceConfig;
}

export interface SearchResult {
  move: Move;
  score: number;
  depth: number;
  nodes: number;
}

/**  alpha-beta 负极大搜索（含置换表与静态搜索） */
export class Engine {
  readonly weights: Weights;
  tt = new Map<number, TTEntry>();
  nodes = 0;
  private stopTime = 0;

  constructor(weights: Weights) { this.weights = weights; }

  clear(): void { this.tt.clear(); }

  setTimeLimit(ms: number): void { this.stopTime = Date.now() + ms; }

  private timeUp(): boolean { return this.stopTime > 0 && Date.now() >= this.stopTime; }

  private quiesce(board: Board, side: Color, alpha: number, beta: number, ply: number, qdepth: number): number {
    this.nodes++;
    const stand = evaluateForSide(board, this.weights, side);
    if (stand >= beta) return beta;
    if (stand > alpha) alpha = stand;
    if (qdepth <= 0 || this.timeUp()) return alpha;

    const moves = legalMoves(board, side).filter(m => m.capture !== EMPTY);
    moves.sort((a, b) => moveOrderScore(b) - moveOrderScore(a));
    for (const move of moves) {
      const captured = doMove(board, move);
      const score = -this.quiesce(board, side === RED ? BLACK : RED, -beta, -alpha, ply + 1, qdepth - 1);
      undoMove(board, move, captured);
      if (score >= beta) return beta;
      if (score > alpha) alpha = score;
    }
    return alpha;
  }

  private negamax(board: Board, side: Color, depth: number, alpha: number, beta: number, ply: number): number {
    this.nodes++;
    if (this.timeUp()) return evaluateForSide(board, this.weights, side);

    const key = hashBoard(board, side);
    const hit = this.tt.get(key);
    if (hit && hit.depth >= depth) {
      if (hit.flag === EXACT) return hit.score;
      if (hit.flag === LOWER && hit.score >= beta) return hit.score;
      if (hit.flag === UPPER && hit.score <= alpha) return hit.score;
    }

    const moves = legalMoves(board, side);
    if (moves.length === 0) return -MATE + ply; // 困毙/将死均判负
    if (depth <= 0) return this.quiesce(board, side, alpha, beta, ply, 3);

    moves.sort((a, b) => {
      if (hit?.move && (a.from === hit.move.from && a.to === hit.move.to)) return -1;
      if (hit?.move && (b.from === hit.move.from && b.to === hit.move.to)) return 1;
      return moveOrderScore(b) - moveOrderScore(a);
    });

    const originalAlpha = alpha;
    let best = -Infinity, bestMove: Move | null = null;
    for (const move of moves) {
      const captured = doMove(board, move);
      const score = -this.negamax(board, side === RED ? BLACK : RED, depth - 1, -beta, -alpha, ply + 1);
      undoMove(board, move, captured);
      if (score > best) { best = score; bestMove = move; }
      if (score > alpha) alpha = score;
      if (alpha >= beta) break;
    }
    const flag: 0 | 1 | 2 = best <= originalAlpha ? UPPER : best >= beta ? LOWER : EXACT;
    this.tt.set(key, { depth, score: best, flag, move: bestMove });
    return best;
  }

  /** 某着法走完后对方是否无合法着法（将死/困毙，会立即结束对局） */
  private endsGame(board: Board, side: Color, move: Move): boolean {
    const captured = doMove(board, move);
    const noReply = legalMoves(board, side === RED ? BLACK : RED).length === 0;
    undoMove(board, move, captured);
    return noReply;
  }

  search(board: Board, side: Color, options: SearchOptions): SearchResult {
    this.tt.clear();
    this.nodes = 0;
    if (options.timeLimitMs && options.timeLimitMs > 0) this.setTimeLimit(options.timeLimitMs);
    else this.stopTime = 0;
    const random = options.random ?? Math.random;
    const rootMoves = legalMoves(board, side);
    if (rootMoves.length === 0) throw new Error('当前无合法走法，游戏已结束');

    // AI 对战节奏控制：解禁点前禁止将死/困毙对方
    const pace = options.pace;
    const paced = !!pace && pace.ply < pace.targetWinPly;
    const hardFilter = !!pace && pace.ply < pace.minWinPly;
    const ending = paced ? rootMoves.map(m => this.endsGame(board, side, m)) : rootMoves.map(() => false);

    let chosen = rootMoves[0];

    for (let depth = 1; depth <= options.maxDepth; depth++) {
      let bestScore = -Infinity;
      const scored: { move: Move; score: number }[] = [];
      // 上一层的最佳走法优先搜索
      rootMoves.sort((a, b) => (a.from === chosen.from && a.to === chosen.to ? -1 : 0) - (b.from === chosen.from && b.to === chosen.to ? -1 : 0));
      for (let mi = 0; mi < rootMoves.length; mi++) {
        const move = rootMoves[mi];
        // 绝对下限前剔除制胜着法（只要还有别的着法）
        if (hardFilter && ending[mi] && rootMoves.length > 1) continue;
        const captured = doMove(board, move);
        const score = -this.negamax(board, side === RED ? BLACK : RED, depth - 1, -MATE, MATE, 1);
        undoMove(board, move, captured);
        const base = paced && ending[mi] ? -MATE : score;
        const noisy = base + (options.noise ? Math.round((random() - 0.5) * 2 * options.noise) : 0);
        scored.push({ move, score: noisy });
        if (noisy > bestScore) { bestScore = noisy; chosen = move; }
      }
      if (this.timeUp()) break;
      if (options.temperature && options.temperature > 0 && scored.length > 1) {
        const max = Math.max(...scored.map(s => s.score));
        const weights = scored.map(s => Math.exp((s.score - max) / options.temperature!));
        const total = weights.reduce((a, b) => a + b, 0);
        let pick = random() * total;
        for (let i = 0; i < scored.length; i++) {
          pick -= weights[i];
          if (pick <= 0) { chosen = scored[i].move; break; }
        }
      }
      if (bestScore > MATE - 100) break; // 找到杀棋
    }
    // 硬保护：噪声采样后仍禁止提前将死
    if (paced && this.endsGame(board, side, chosen)) {
      const alt = rootMoves.find(m => !this.endsGame(board, side, m));
      if (alt) chosen = alt;
    }
    return { move: chosen, score: 0, depth: options.maxDepth, nodes: this.nodes };
  }
}
