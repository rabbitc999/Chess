import { isForbidden } from './forbidden.js';
import { BLACK, Board, CELLS, Color, EMPTY, N, SearchResult, idx, inBoard, opposite, rc } from './types.js';

/** 四个判定方向：横、竖、正斜(\)、反斜(/) */
const DIRS: [number, number][] = [[0, 1], [1, 0], [1, 1], [1, -1]];

/** 5 格窗口内单一颜色棋子数的朴素分档（人工设定，无训练权重） */
export const WINDOW_SCORE = [0, 1, 20, 300, 5000, 100000] as const;
/** 成五的终止分数 */
export const MATE = 1_000_000;
/** alpha-beta 搜索窗口边界（与 Rust 后端一致，取有限值） */
export const INF = 1_000_000_000_000;
/** 极大极小搜索深度 */
export const SEARCH_DEPTH = 3;
/** 每层保留的候选落点数 */
export const BEAM_WIDTH = 8;

/**
 * 创建空棋盘。
 * @returns 长度 CELLS、全为 EMPTY 的一维棋盘数组
 */
export function emptyBoard(): Board { return new Uint8Array(CELLS); }

/**
 * 从落子序列重建棋盘与当前该谁落子。
 * 黑棋先手，每落一手交替；非法（越界或占用）的落点被跳过且不切换行棋方。
 * @param moves 依次落子的一维下标数组
 * @returns 重建后的棋盘与下一手颜色
 */
export function boardFromMoves(moves: number[]): { board: Board; side: Color } {
  const board = emptyBoard();
  let side: Color = BLACK;
  for (const p of moves) {
    if (p >= 0 && p < CELLS && board[p] === EMPTY) {
      board[p] = side;
      side = opposite(side);
    }
  }
  return { board, side };
}

/**
 * 判断最后落点 pos 是否形成五连（长连同样算赢）。
 * 以落点为中心，沿四个方向分别向两侧数同色连续子，任一方向合计≥5 即获胜。
 * @param board 当前棋盘
 * @param pos 最后落点下标
 * @param color 落子颜色
 * @returns 形成五连返回 true
 */
export function winnerAt(board: Board, pos: number, color: Color): boolean {
  const [r, c] = rc(pos);
  for (const [dr, dc] of DIRS) {
    let count = 1;
    for (let s = 1; s < 5; s++) {
      const rr = r + dr * s, cc = c + dc * s;
      if (!inBoard(rr, cc) || board[idx(rr, cc)] !== color) break;
      count++;
    }
    for (let s = 1; s < 5; s++) {
      const rr = r - dr * s, cc = c - dc * s;
      if (!inBoard(rr, cc) || board[idx(rr, cc)] !== color) break;
      count++;
    }
    if (count >= 5) return true;
  }
  return false;
}

/**
 * 扫描全盘找出已五连的胜方。
 * @param board 当前棋盘
 * @returns 胜方颜色；0 表示无胜方
 */
export function boardWinner(board: Board): Color | 0 {
  for (let p = 0; p < CELLS; p++) {
    const v = board[p];
    if (v !== EMPTY && winnerAt(board, p, v as Color)) return v as Color;
  }
  return 0;
}

/**
 * 判断棋盘是否已落满（和棋条件）。
 * @param board 当前棋盘
 * @returns 无空格返回 true
 */
export function isFull(board: Board): boolean {
  for (let p = 0; p < CELLS; p++) if (board[p] === EMPTY) return false;
  return true;
}

/**
 * 判断对局是否结束。
 * 先校验最后落点是否成五（快速路径），再全盘扫描，最后判断是否和棋。
 * @param board 当前棋盘
 * @param lastMove 最后落点下标，提供时优先校验
 * @returns 胜方颜色；0=和棋；null=未结束
 */
export function gameOver(board: Board, lastMove?: number): Color | 0 | null {
  if (lastMove !== undefined && board[lastMove] !== EMPTY) {
    const v = board[lastMove] as Color;
    if (winnerAt(board, lastMove, v)) return v;
  }
  const w = boardWinner(board);
  if (w !== 0) return w;
  if (isFull(board)) return 0;
  return null;
}

/**
 * 从 (r,c) 沿方向 (dr,dc) 数连续同色棋子数（不含起点）。
 * @param board 当前棋盘
 * @param r 起点行号
 * @param c 起点列号
 * @param color 目标颜色
 * @param dr 方向行增量
 * @param dc 方向列增量
 * @returns 该方向连续同色子数
 */
function stoneCount(board: Board, r: number, c: number, color: Color, dr: number, dc: number): number {
  let n = 0, rr = r + dr, cc = c + dc;
  while (inBoard(rr, cc) && board[idx(rr, cc)] === color) { n++; rr += dr; cc += dc; }
  return n;
}

/**
 * 判断在空点 pos 落子后是否立即形成五连。
 * 统计四个方向上落点两侧同色连续子，加上落点自身若≥5 即成五。
 * @param board 当前棋盘
 * @param pos 待落子下标
 * @param color 落子颜色
 * @returns 立即成五返回 true
 */
export function isWinningMove(board: Board, pos: number, color: Color): boolean {
  if (board[pos] !== EMPTY) return false;
  const [r, c] = rc(pos);
  for (const [dr, dc] of DIRS) {
    const n = 1 + stoneCount(board, r, c, color, dr, dc) + stoneCount(board, r, c, color, -dr, -dc);
    if (n >= 5) return true;
  }
  return false;
}

/**
 * 生成候选邻域：所有与任意已有棋子相距≤2 格的空点。
 * 远离棋子的空点不可能产生有效威胁，据此把搜索空间从 225 缩到局部。
 * 空棋盘时返回天元（中心点 7,7）。
 * @param board 当前棋盘
 * @returns 候选空点下标数组
 */
export function nearbyCells(board: Board): number[] {
  const marked = new Uint8Array(CELLS);
  let any = false;
  for (let p = 0; p < CELLS; p++) {
    if (board[p] === EMPTY) continue;
    any = true;
    const [r, c] = rc(p);
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
      if (inBoard(r + dr, c + dc)) marked[idx(r + dr, c + dc)] = 1;
    }
  }
  if (!any) return [idx(7, 7)];
  const out: number[] = [];
  for (let p = 0; p < CELLS; p++) if (marked[p] && board[p] === EMPTY) out.push(p);
  return out;
}

// ---- 朴素棋型评估（5 格窗口分档，无神经网络与训练权重）----
/** 所有 15 条行、15 条列、29 条正斜线与 29 条反斜线的格子索引 */
const LINES: number[][] = (() => {
  const out: number[][] = [];
  for (let r = 0; r < N; r++) out.push(Array.from({ length: N }, (_, c) => idx(r, c)));
  for (let c = 0; c < N; c++) out.push(Array.from({ length: N }, (_, r) => idx(r, c)));
  for (let s = 0; s < 2 * N - 1; s++) {
    const line: number[] = [];
    for (let r = 0; r < N; r++) {
      const c = s - r;
      if (c >= 0 && c < N) line.push(idx(r, c));
    }
    out.push(line);
  }
  for (let d = 0; d < 2 * N - 1; d++) {
    const line: number[] = [];
    for (let r = 0; r < N; r++) {
      const c = r + d - (N - 1);
      if (c >= 0 && c < N) line.push(idx(r, c));
    }
    out.push(line);
  }
  return out;
})();

/**
 * 局面静态评估：滑动 5 格窗口，窗口内只有一方棋子时按棋子数加分，双方混杂则不计分。
 * 活四、活三因占据多个高分窗口自然高于眠四、眠三，无需任何训练参数。
 * @param board 当前棋盘
 * @param side 观察方颜色
 * @returns side 视角的局面分，越大越有利
 */
export function evaluate(board: Board, side: Color): number {
  const opp = opposite(side);
  let score = 0;
  for (const line of LINES) {
    for (let i = 0; i + 5 <= line.length; i++) {
      let mine = 0, theirs = 0;
      for (let k = 0; k < 5; k++) {
        const v = board[line[i + k]];
        if (v === side) mine++;
        else if (v === opp) theirs++;
      }
      if (mine > 0 && theirs === 0) score += WINDOW_SCORE[mine];
      else if (theirs > 0 && mine === 0) score -= WINDOW_SCORE[theirs];
    }
  }
  return score;
}

/**
 * 落点价值：模拟 color 落在 pos，在四个方向上统计所有包含该点的 5 格窗口分。
 * 越界视作对方棋子阻挡；同时加上靠近天元的位置分。
 * @param board 当前棋盘
 * @param pos 待落子空点
 * @param color 落子颜色
 * @returns 该点对该颜色的价值，越大越好
 */
export function pointScore(board: Board, pos: number, color: Color): number {
  if (board[pos] !== EMPTY) return 0;
  const [r, c] = rc(pos);
  const opp = opposite(color);
  let score = 14 - Math.abs(r - 7) - Math.abs(c - 7);
  for (const [dr, dc] of DIRS) {
    const line: number[] = [];
    for (let d = -4; d <= 4; d++) {
      const rr = r + dr * d, cc = c + dc * d;
      line.push(inBoard(rr, cc) ? board[idx(rr, cc)] : opp);
    }
    line[4] = color;
    for (let start = 0; start <= 4; start++) {
      let mine = 0, blocked = false;
      for (let k = 0; k < 5; k++) {
        const v = line[start + k];
        if (v === opp) { blocked = true; break; }
        if (v === color) mine++;
      }
      if (!blocked) score += WINDOW_SCORE[mine];
    }
  }
  return score;
}

/**
 * 候选点排序用的局部启发式：进攻价值略高于防守价值（10:9）。
 * @param board 当前棋盘
 * @param pos 待落子空点
 * @param color 待落子颜色
 * @returns 排序分数
 */
export function localScore(board: Board, pos: number, color: Color): number {
  const opp = opposite(color);
  return pointScore(board, pos, color) * 10 + pointScore(board, pos, opp) * 9;
}

/**
 * 判断某点是否允许 color 落子：启用禁手且为黑方时排除禁手点。
 * @param board 当前棋盘
 * @param pos 落点下标
 * @param color 落子颜色
 * @param forbidden 是否启用禁手
 * @returns 可落子返回 true
 */
function legalMove(board: Board, pos: number, color: Color, forbidden: boolean): boolean {
  return !(forbidden && color === BLACK && isForbidden(board, pos, color));
}

/**
 * 生成排序后的候选落点，优先级：己方成五 > 对方成五 > 局部棋型分。
 * 只在邻域内筛选，取分数最高的 limit 个；同分按下标降序保证确定性。
 * @param board 当前棋盘
 * @param color 待落子颜色
 * @param limit 最多返回多少个候选点
 * @param forbidden 是否启用黑方禁手
 * @returns 按优先级降序排列的落点下标数组
 */
export function candidates(
  board: Board,
  color: Color,
  limit: number,
  forbidden = false,
): number[] {
  const opp = opposite(color);
  const scored: [number, number][] = [];
  for (const p of nearbyCells(board)) {
    if (!legalMove(board, p, color, forbidden)) continue;
    const s = isWinningMove(board, p, color) ? 1_000_000_000
      : (isWinningMove(board, p, opp) && legalMove(board, p, opp, forbidden)) ? 900_000_000
      : localScore(board, p, color);
    scored.push([s, p]);
  }
  scored.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  return scored.slice(0, limit).map(x => x[1]);
}

/** 搜索可选项：深度、每层候选数与禁手开关 */
export interface SearchOptions {
  depth?: number;
  width?: number;
  forbidden?: boolean;
}

/**
 * 朴素五子棋搜索：胜负快速路径 + 极大极小（negamax）+ alpha-beta 剪枝。
 * 只使用 5 格窗口棋型打分与邻域候选排序，不含任何强化学习或神经网络权重。
 * @param board 当前棋盘
 * @param side 待落子颜色
 * @param options 搜索深度、候选数与禁手开关
 * @returns 搜索结果（落点、评分、节点数、深度、耗时）
 */
export function localSearch(board: Board, side: Color, options: SearchOptions = {}): SearchResult {
  const start = performance.now();
  const depth = options.depth ?? SEARCH_DEPTH;
  const width = options.width ?? BEAM_WIDTH;
  const forbidden = options.forbidden ?? false;
  const opp = opposite(side);
  const work = board.slice();
  let nodes = 0;

  /** negamax 递归：双方统一以当前落子方视角评分，子节点取负切换视角 */
  const negamax = (player: Color, d: number, alpha0: number, beta: number, ply: number): number => {
    nodes++;
    if (d <= 0) return evaluate(work, player);
    let alpha = alpha0;
    const moves = candidates(work, player, width, forbidden);
    if (!moves.length) return evaluate(work, player);
    let best = -INF;
    for (const p of moves) {
      if (isWinningMove(work, p, player)) { best = MATE - ply; break; }
      work[p] = player;
      const score = -negamax(opposite(player), d - 1, -beta, -alpha, ply + 1);
      work[p] = EMPTY;
      if (score > best) best = score;
      if (score > alpha) alpha = score;
      if (alpha >= beta) break;
    }
    return best;
  };

  const near = nearbyCells(work);
  // 立即成五直接走；对方立即成五则必须封堵，无需进入搜索
  const win = near.find(p => legalMove(work, p, side, forbidden) && isWinningMove(work, p, side));
  if (win !== undefined) {
    return { pos: win, score: MATE, nodes: 0, depth: 0, ms: Math.round(performance.now() - start), engine: 'ts' };
  }
  const block = near.find(p => legalMove(work, p, opp, forbidden) && isWinningMove(work, p, opp));
  if (block !== undefined) {
    return { pos: block, score: MATE - 1, nodes: 0, depth: 0, ms: Math.round(performance.now() - start), engine: 'ts' };
  }

  const moves = candidates(work, side, width, forbidden);
  let bestPos = moves[0] ?? idx(7, 7);
  let bestScore = -INF;
  for (const p of moves) {
    work[p] = side;
    const score = -negamax(opp, depth - 1, -INF, INF, 1);
    work[p] = EMPTY;
    if (score > bestScore) { bestScore = score; bestPos = p; }
  }
  return {
    pos: bestPos,
    score: bestScore === -INF ? evaluate(work, side) : bestScore,
    nodes,
    depth,
    ms: Math.round(performance.now() - start),
    engine: 'ts',
  };
}
