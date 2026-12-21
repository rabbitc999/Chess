import { isForbidden } from './forbidden.js';
import { evaluateNnue, NnueNetwork } from './nnue.js';
import { BLACK, Board, CELLS, Color, EMPTY, N, SearchResult, idx, inBoard, opposite, rc } from './types.js';

/** 四个判定方向：横、竖、正斜(\)、反斜(/) */
const DIRS: [number, number][] = [[0, 1], [1, 0], [1, 1], [1, -1]];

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
 * 判断坐标是否在棋盘内且为空点。
 * @param board 当前棋盘
 * @param r 行号
 * @param c 列号
 * @returns 是棋盘内空点返回 true
 */
function openAt(board: Board, r: number, c: number): boolean {
  return inBoard(r, c) && board[idx(r, c)] === EMPTY;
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

/**
 * 计算落点的局部启发式分数（不扫描全盘，速度快，用于候选点排序）。
 * 基础分偏向中心；四个方向分别统计己方/对方连长与开放端数，按棋型分档加权：
 * 成五 > 活四 > 冲四 > 活三 > 眠三 > 活二 > 眠二，防守对方威胁的分数略低于进攻。
 * @param board 当前棋盘
 * @param pos 待落子下标
 * @param color 落子颜色
 * @returns 启发式分数，越大越优
 */
export function localScore(board: Board, pos: number, color: Color): number {
  const [r, c] = rc(pos);
  const opp = opposite(color);
  // 位置分：越靠近天元(7,7)越高，中心为 14
  let score = 14 - Math.abs(r - 7) - Math.abs(c - 7);
  for (const [dr, dc] of DIRS) {
    const ownA = stoneCount(board, r, c, color, dr, dc);
    const ownB = stoneCount(board, r, c, color, -dr, -dc);
    const own = ownA + ownB + 1;
    const ownEnds = Number(openAt(board, r + dr * (ownA + 1), c + dc * (ownA + 1)))
      + Number(openAt(board, r - dr * (ownB + 1), c - dc * (ownB + 1)));
    const oppA = stoneCount(board, r, c, opp, dr, dc);
    const oppB = stoneCount(board, r, c, opp, -dr, -dc);
    const oppRun = oppA + oppB;
    const oppEnds = oppRun === 0 ? 0
      : Number(openAt(board, r + dr * (oppA + 1), c + dc * (oppA + 1)))
        + Number(openAt(board, r - dr * (oppB + 1), c - dc * (oppB + 1)));
    score += own >= 5 ? 2_000_000
      : own === 4 && ownEnds === 2 ? 200_000
      : own === 4 ? 30_000
      : own === 3 && ownEnds === 2 ? 20_000
      : own === 3 ? 3_000
      : own === 2 && ownEnds === 2 ? 2_000
      : own === 2 ? 300 : own === 1 ? 100 : 0;
    score += oppRun >= 5 ? 1_500_000
      : oppRun === 4 && oppEnds >= 1 ? 150_000
      : oppRun === 4 ? 25_000
      : oppRun === 3 && oppEnds === 2 ? 12_000
      : oppRun === 3 ? 2_000
      : oppRun === 2 && oppEnds === 2 ? 1_200 : oppRun === 2 ? 200 : 0;
  }
  return score;
}

/**
 * 生成排序后的候选落点，优先级：己方成五 > 封堵对方成五 > 局部启发式分数。
 * 只在邻域内筛选，取分数最高的 limit 个。
 * @param board 当前棋盘
 * @param color 待落子颜色
 * @param limit 最多返回多少个候选点
 * @returns 按优先级降序排列的落点下标数组
 */
export function candidates(board: Board, color: Color, limit: number): number[] {
  const cells = nearbyCells(board);
  const opp = opposite(color);
  const scored = cells.map(p => {
    // 胜负优先：成五给最高分，堵对方五连次之，两者都压过普通棋型分
    const s = isWinningMove(board, p, color) ? 1_000_000_000
      : isWinningMove(board, p, opp) ? 900_000_000
      : localScore(board, p, color);
    return [s, p] as [number, number];
  });
  scored.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  return scored.slice(0, limit).map(x => x[1]);
}

// ---- 评估特征 ----
/** 所有 15 条行、15 条列、29 条正斜线与 29 条反斜线的格子索引，供 5 连窗口特征提取 */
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

/** 评估特征向量：16 维（己方 8 维 + 对方 8 维） */
export type Features = number[]; // 16 维

/**
 * 抽取单方 8 维棋型特征：五连、活四、冲四、活三、眠三、活二、眠二、中心控制。
 * 在每条直线上滑 5 格窗口，窗口内无对方子时按己方子数分类，两端皆空记"活"。
 * 边界用对方颜色填充，避免越界端点被当作空。
 * @param board 当前棋盘
 * @param color 要统计的颜色
 * @returns 长度 8 的特征数组
 */
export function extractOne(board: Board, color: Color): number[] {
  const f = new Array(8).fill(0);
  const opp = opposite(color);
  for (const line of LINES) {
    const padded = [opp, ...line.map(p => board[p]), opp];
    for (let i = 0; i + 5 <= padded.length; i++) {
      let mine = 0, theirs = 0;
      for (let k = 0; k < 5; k++) {
        const v = padded[i + k];
        if (v === color) mine++;
        else if (v === opp) theirs++;
      }
      if (theirs > 0 || mine === 0) continue;
      const open = padded[i] === EMPTY && padded[i + 5] === EMPTY;
      if (mine === 5) f[0]++;
      else if (mine === 4) { f[2]++; if (open) f[1]++; }
      else if (mine === 3) { f[4]++; if (open) f[3]++; }
      else if (mine === 2) { f[6]++; if (open) f[5]++; }
    }
  }
  let center = 0;
  for (let p = 0; p < CELLS; p++) if (board[p] === color) {
    const [r, c] = rc(p);
    center += (7 - Math.max(Math.abs(r - 7), Math.abs(c - 7))) / 7;
  }
  f[7] = center;
  return f;
}

/**
 * 从 side 视角拼接 16 维特征：己方 8 维在前、对方 8 维在后。
 * @param board 当前棋盘
 * @param side 观察方颜色
 * @returns 16 维特征向量
 */
export function extractFeatures(board: Board, side: Color): Features {
  return [...extractOne(board, side), ...extractOne(board, opposite(side))];
}

/**
 * 线性评估器：特征向量与权重做点积，得到 side 视角的局面分。
 * @param board 当前棋盘
 * @param side 观察方颜色
 * @param weights 长度 16 的权重数组
 * @returns 局面分数，越大对 side 越有利
 */
export function evaluate(board: Board, side: Color, weights: number[]): number {
  const f = extractFeatures(board, side);
  let s = 0;
  for (let i = 0; i < f.length; i++) s += f[i] * weights[i];
  return s;
}

// ---- 轻量搜索（浏览器回退引擎）----
/** 搜索的节奏/禁手可选项；当前实现只使用 forbidden，其余字段保留兼容旧调用 */
export interface TempoOptions {
  ply?: number;
  aiOnly?: boolean;
  minWinPly?: number;
  targetWinPly?: number;
  forbidden?: boolean;
}

/**
 * 浏览器内置回退引擎：negamax + alpha-beta 剪枝的局部搜索。
 * 原汁原味统一最强搜索，无噪声、无随机采样、无步数/节奏限制；
 * _noise/_seed 仅为兼容旧调用方保留，不再影响结果；tempo 中只生效 forbidden。
 * @param board 当前棋盘
 * @param side 待落子颜色
 * @param weights 线性评估权重
 * @param depth 搜索层数
 * @param _noise 兼容旧调用（已忽略）
 * @param _seed 兼容旧调用（已忽略）
 * @param tempo 节奏/禁手选项，仅 forbidden 生效
 * @param nnue 可选的 NNUE 网络，提供时按 0.6 权重并入评估
 * @returns 搜索结果（落点、评分、节点数、深度、耗时）
 */
export function localSearch(
  board: Board,
  side: Color,
  weights: number[],
  depth: number,
  _noise?: number,
  _seed?: number,
  tempo: TempoOptions = {},
  nnue?: NnueNetwork | null,
): SearchResult {
  const start = performance.now();
  // 叶节点评估：线性特征分 +（可选）NNUE 分，两者量级接近故 NNUE 取 0.6 权重
  const evalBoard = (b: Board, s: Color): number =>
    evaluate(b, s, weights) + (nnue ? evaluateNnue(b, s, nnue) * 0.6 : 0);
  const work = board.slice();
  const MATE = 1e8;
  let nodes = 0;
  const useForbidden = tempo.forbidden ?? false;
  /**
   * 判断落点是否合法：仅当启用禁手且为黑方时，排除禁手点。
   * @param b 棋盘
   * @param p 落点下标
   * @param c 落子颜色
   * @returns 合法返回 true
   */
  const legal = (b: Board, p: number, c: Color): boolean =>
    !(useForbidden && c === BLACK && isForbidden(b, p, c));

  /**
   * negamax 递归：双方统一用"当前 player 视角"评分，子节点取负以切换视角。
   * @param player 当前落子方
   * @param d 剩余深度
   * @param alpha0 alpha 下界
   * @param beta beta 上界
   * @param ply 已走步数（用于让较早的胜分更大）
   * @returns 当前 player 视角的最佳分数
   */
  const negamax = (player: Color, d: number, alpha0: number, beta: number, ply: number): number => {
    nodes++;
    if (d <= 0) return evalBoard(work, player);
    let alpha = alpha0;
    const moves = candidates(work, player, 10).filter(p => legal(work, p, player));
    if (!moves.length) return 0;
    let best = -Infinity;
    for (const p of moves) {
      // 立即成五直接给接近 MATE 的胜分，步长 ply 让越快取胜分越高
      if (isWinningMove(work, p, player)) { best = MATE - ply; break; }
      // 试落子 -> 递归 -> 撤销，保持 work 棋盘不变
      work[p] = player;
      const score = -negamax(opposite(player), d - 1, -beta, -alpha, ply + 1);
      work[p] = EMPTY;
      if (score > best) best = score;
      if (score > alpha) alpha = score;
      // alpha-beta 剪枝：上界已被超过，后续着法无需再搜
      if (alpha >= beta) break;
    }
    return best;
  };

  const near = nearbyCells(work);
  // 立即成五 / 立即堵五：始终按胜负优先级处理，无需进入搜索，无节奏门槛
  const win = near.find(p => isWinningMove(work, p, side) && legal(work, p, side));
  if (win !== undefined) return { pos: win, score: MATE, nodes: 0, depth: 0, ms: 0, engine: 'ts' };
  const block = near.find(p => isWinningMove(work, p, opposite(side)) && legal(work, p, opposite(side)));
  if (block !== undefined) return { pos: block, score: -MATE, nodes: 0, depth: 0, ms: 0, engine: 'ts' };

  let moves = candidates(work, side, 10).filter(p => legal(work, p, side));
  if (!moves.length) {
    moves = near.filter(p => legal(work, p, side)).slice(0, 10);
  }
  const pairs = moves.map(p => {
    if (isWinningMove(work, p, side)) return [p, MATE] as [number, number];
    work[p] = side;
    const s = -negamax(opposite(side), depth - 1, -Infinity, Infinity, 1);
    work[p] = EMPTY;
    return [p, s] as [number, number];
  });
  pairs.sort((a, b) => b[1] - a[1]);
  // 取评估最优着；若非法则退而取第一个合法着
  let best = pairs[0]?.[0] ?? idx(7, 7);
  if (!legal(work, best, side)) {
    const alternative = pairs.find(([p]) => legal(work, p, side))?.[0];
    if (alternative !== undefined) best = alternative;
  }
  return {
    pos: best,
    score: pairs[0]?.[1] ?? 0,
    nodes,
    depth,
    ms: Math.round(performance.now() - start),
    engine: 'ts',
  };
}
