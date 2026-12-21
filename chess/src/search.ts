import { doMove, undoMove } from './board.js';
import { evaluateForSide, Weights } from './evaluation.js';
import { legalMoves } from './moves.js';
import { BLACK, Board, Color, EMPTY, Move, RED, typeOf } from './types.js';
import { evaluateNnueCp, NnueNetwork } from './nnue.js';

/** 将死分数的基准值；实际返回 MATE - ply，鼓励搜索选择更短的杀棋。 */
export const MATE = 100000;

/**
 * mulberry32：可复现的伪随机数发生器，用于生成固定的 Zobrist 键表。
 * 同一 seed 每次得到同一串数值，保证哈希键在刷新后可复现。
 * @param seed 初始种子
 * @returns 每次调用产出 [0,1) 随机数的函数
 */
function rng(seed: number): () => number {
  return () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 固定种子，保证每局的置换表键规则一致。 */
const rand = rng(0xC0FFEE);
/** Zobrist 键表：每个（格号, 棋子编码）一对 32 位随机数；棋子编码 0 保留不用。 */
const ZOBRIST = Array.from({ length: 90 }, () => Array.from({ length: 16 }, () => Math.floor(rand() * 0x100000000)));
/** 走方键：黑方走时混入，避免同一棋子布局因轮到不同方而哈希冲突。 */
const SIDE_KEY = Math.floor(rand() * 0x100000000);

/**
 * Zobrist 哈希：对每个非空棋子异或其（格号, 编码）随机数，再混入走方。
 * 用 hi/lo 两半组合并右移，把结果压进 JS 安全整数范围（< 2^53）作为 Map 的键。
 * @param board 当前棋盘
 * @param side 轮到走棋的一方
 * @returns 该局面的置换表键
 */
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

/** 走法排序用的子力价值（帅/仕/相/马/车/炮/兵），索引即棋子类型。 */
const PIECE_VALUE = [0, 1000, 20, 20, 45, 90, 45, 10];

/**
 * 吃子走法的排序分数：MVV（Most Valuable Victim），优先搜索吃大子的着法。
 * 不吃子返回 0，这样所有吃子都会排在安静着法前面，提高 alpha-beta 剪枝效率。
 * @param move 待打分的走法
 * @returns 排序分数
 */
function moveOrderScore(move: Move): number {
  if (move.capture === EMPTY) return 0;
  return PIECE_VALUE[typeOf(move.capture)] * 10; // MVV：优先吃大子
}

/** 置换表条目：搜索深度、分数、边界类型及该节点的最佳走法（用于排序提示）。 */
interface TTEntry { depth: number; score: number; flag: 0 | 1 | 2; move: Move | null }
/** 分数类型：精确值 / 下界（beta 截断）/ 上界（alpha 截断）。 */
const EXACT = 0, LOWER = 1, UPPER = 2;

/** 一次搜索的入参。 */
export interface SearchOptions {
  /** 供回退评估器使用的线性权重（NNUE 可用时不参与打分） */
  weights: Weights;
  /** 迭代加深的最大层数 */
  maxDepth: number;
  /** 最大思考时间（毫秒），超时后使用已完成深度的结果 */
  timeLimitMs?: number;
}

/** 一次搜索的返回值。 */
export interface SearchResult {
  /** 选定的走法 */
  move: Move;
  /** 该走法的搜索评分 */
  score: number;
  /** 实际完成的深度 */
  depth: number;
  /** 访问的节点数，用于性能观察 */
  nodes: number;
}

/**
 * alpha-beta 负极大搜索（含置换表与静态搜索）。
 * 搜索中直接原地做/撤销走法，避免复制棋盘；NNUE 装载后替代线性评估打分。
 */
export class Engine {
  readonly weights: Weights;
  tt = new Map<number, TTEntry>();
  nodes = 0;
  private stopTime = 0;
  private nnue: NnueNetwork | null = null;

  /** 用给定线性权重创建引擎；NNUE 可随后通过 setNnue 装载。 */
  constructor(weights: Weights) { this.weights = weights; }

  /**
   * 装载/卸载 NNUE 网络；非 null 时评估切换到神经网络。
   * @param net 网络对象，传 null 回到线性评估
   */
  setNnue(net: NnueNetwork | null): void { this.nnue = net; }

  /**
   * 当前局面评分：优先 NNUE，未装载时用线性评估；两者都返回走方视角的 centipawn。
   * @param board 待评估棋盘
   * @param side 评估视角
   * @returns 该方视角分数
   */
  private eval(board: Board, side: Color): number {
    return this.nnue ? evaluateNnueCp(board, side, this.nnue) : evaluateForSide(board, this.weights, side);
  }

  /** 清空置换表；换局或改变权重后调用，避免复用过期条目。 */
  clear(): void { this.tt.clear(); }

  /** 设置从现在起 ms 毫秒后超时；搜索中定期用 timeUp 检查。 */
  setTimeLimit(ms: number): void { this.stopTime = Date.now() + ms; }

  /** 是否已到思考时限；stopTime 为 0 表示不限时。 */
  private timeUp(): boolean { return this.stopTime > 0 && Date.now() >= this.stopTime; }

  /**
   * 静态搜索：只继续搜索吃子着法，避免深度截断处在吃子中间导致评估失真（水平线效应）。
   * stand-pat 超过 beta 直接截断，否则只扩展吃子并沿 alpha-beta 窗口推进。
   * @param board 当前棋盘（搜索中会做/撤销走法）
   * @param side 轮到走棋的一方
   * @param alpha 当前下界
   * @param beta 当前上界
   * @param ply 当前层数（供将死分数换算）
   * @param qdepth 静态搜索剩余深度，防止吃子链无限延长
   * @returns 该节点的分数
   */
  private quiesce(board: Board, side: Color, alpha: number, beta: number, ply: number, qdepth: number): number {
    this.nodes++;
    const stand = this.eval(board, side);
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

  /**
   * 负极大主搜索：alpha-beta + 置换表 + MVV 排序。
   * 每层的分数对下一层取负（因为换手），无合法走法按将死/困毙返回 -MATE+ply；
   * 置换表按深度和 EXACT/LOWER/UPPER 边界决定是否可直接返回缓存分数。
   * @param board 当前棋盘（搜索中做/撤销走法，返回时复原）
   * @param side 轮到走棋的一方
   * @param depth 剩余搜索深度
   * @param alpha 当前下界
   * @param beta 当前上界
   * @param ply 距根节点的层数
   * @returns 该方视角的节点分数
   */
  private negamax(board: Board, side: Color, depth: number, alpha: number, beta: number, ply: number): number {
    this.nodes++;
    if (this.timeUp()) return this.eval(board, side);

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

    // 置换表提示着法优先，其余按吃子价值排序：好着法先搜能让 alpha-beta 更早剪枝
    moves.sort((a, b) => {
      if (hit?.move && (a.from === hit.move.from && a.to === hit.move.to)) return -1;
      if (hit?.move && (b.from === hit.move.from && b.to === hit.move.to)) return 1;
      return moveOrderScore(b) - moveOrderScore(a);
    });

    // 保存入口 alpha 用于判断该节点的分数是上界、下界还是精确值
    const originalAlpha = alpha;
    let best = -Infinity, bestMove: Move | null = null;
    for (const move of moves) {
      const captured = doMove(board, move);
      const score = -this.negamax(board, side === RED ? BLACK : RED, depth - 1, -beta, -alpha, ply + 1);
      undoMove(board, move, captured);
      if (score > best) { best = score; bestMove = move; }
      if (score > alpha) alpha = score;
      // beta 截断：后续兄弟节点只会更差，无需再搜
      if (alpha >= beta) break;
    }
    // 没抬高 alpha => 只知上界；触发 beta 截断 => 只知下界；否则是精确值
    const flag: 0 | 1 | 2 = best <= originalAlpha ? UPPER : best >= beta ? LOWER : EXACT;
    this.tt.set(key, { depth, score: best, flag, move: bestMove });
    return best;
  }

  /**
   * 对外搜索入口：清空置换表后做迭代加深，逐层把上一层最佳走法排到最前，
   * 超时则保留上一个完整深度的结果；找到接近 MATE 的杀棋时提前收手。
   * @param board 当前棋盘（搜索结束后复原）
   * @param side 轮到走棋的一方
   * @param options 深度、时限与评估权重
   * @returns 最佳走法及搜索统计
   */
  search(board: Board, side: Color, options: SearchOptions): SearchResult {
    this.tt.clear();
    this.nodes = 0;
    if (options.timeLimitMs && options.timeLimitMs > 0) this.setTimeLimit(options.timeLimitMs);
    else this.stopTime = 0;
    const rootMoves = legalMoves(board, side);
    if (rootMoves.length === 0) throw new Error('当前无合法走法，游戏已结束');

    let chosen = rootMoves[0];
    let bestScore = -Infinity;

    for (let depth = 1; depth <= options.maxDepth; depth++) {
      // 上一层的最佳走法优先搜索
      rootMoves.sort((a, b) => (a.from === chosen.from && a.to === chosen.to ? -1 : 0) - (b.from === chosen.from && b.to === chosen.to ? -1 : 0));
      let iterBest = -Infinity;
      let iterMove = chosen;
      for (const move of rootMoves) {
        const captured = doMove(board, move);
        const score = -this.negamax(board, side === RED ? BLACK : RED, depth - 1, -MATE, MATE, 1);
        undoMove(board, move, captured);
        if (score > iterBest) { iterBest = score; iterMove = move; }
      }
      if (this.timeUp()) break;
      chosen = iterMove;
      bestScore = iterBest;
      if (bestScore > MATE - 100) break; // 找到杀棋
    }
    return { move: chosen, score: bestScore, depth: options.maxDepth, nodes: this.nodes };
  }
}
