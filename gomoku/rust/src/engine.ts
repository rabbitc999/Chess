import { BLACK, Board, CELLS, Color, EMPTY, N, SearchResult, idx, inBoard, opposite, rc } from './types.js';

/** 四个判定方向：横、竖、正斜(\)、反斜(/) */
const DIRS: [number, number][] = [[0, 1], [1, 0], [1, 1], [1, -1]];

/**
 * 创建空棋盘。
 * @returns 长度 CELLS、全为 EMPTY 的一维棋盘数组
 */
export function emptyBoard(): Board { return new Uint8Array(CELLS); }

/**
 * 从落子序列重建棋盘与当前该谁落子；黑先手，每手交替，非法落点跳过且不切换行棋方。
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
 * 以落点为中心沿四个方向各向两侧数同色连续子，任一方向合计≥5 即获胜。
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
 * 判断对局是否结束：先校验最后落点是否成五，再全盘扫描，最后判断是否和棋。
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
 * 生成候选邻域：所有与任意已有棋子相距≤2 格的空点；空棋盘时返回天元。
 * 远离棋子的空点不可能产生有效威胁，据此把搜索空间从 225 缩到局部。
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
 * 基础分偏向中心；四个方向按己方/对方连长与开放端数分档，进攻分高于防守分。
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
/** 所有行、列、正斜线与反斜线的格子索引，供 5 连窗口特征提取 */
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
/** 搜索节奏参数：当前步数、是否 AI 对战模式、最短/目标成五手数（用于观赏性控节奏） */
export interface TempoOptions {
  ply?: number;
  aiOnly?: boolean;
  minWinPly?: number;
  targetWinPly?: number;
}

/**
 * 浏览器内置回退引擎：negamax + alpha-beta 剪枝的局部搜索。
 * 支持节奏控制（AI 对战门槛前不主动成五）与噪声抽样（观赏性随机走法）。
 * @param board 当前棋盘
 * @param side 待落子颜色
 * @param weights 线性评估权重
 * @param depth 搜索层数
 * @param noise 噪声概率，>0 时有机会在前几名中随机选着
 * @param seed 随机种子（确定性伪随机）
 * @param tempo 节奏选项
 * @returns 搜索结果（落点、评分、节点数、深度、耗时）
 */
export function localSearch(
  board: Board,
  side: Color,
  weights: number[],
  depth: number,
  noise: number,
  seed = 1,
  tempo: TempoOptions = {},
): SearchResult {
  const start = performance.now();
  const work = board.slice();
  const MATE = 1e8;
  let nodes = 0;
  const aiOnly = tempo.aiOnly ?? false;
  const currentPly = tempo.ply ?? 0;
  const minWinPly = tempo.minWinPly ?? 50;
  const targetWinPly = tempo.targetWinPly ?? 80;
  const paced = aiOnly && currentPly < targetWinPly;

  /**
   * negamax 递归：双方统一用当前 player 视角评分，子节点取负切换视角。
   * @param player 当前落子方
   * @param d 剩余深度
   * @param alpha0 alpha 下界
   * @param beta beta 上界
   * @param ply 已走步数
   * @returns 当前 player 视角的最佳分数
   */
  const negamax = (player: Color, d: number, alpha0: number, beta: number, ply: number): number => {
    nodes++;
    if (d <= 0) return evaluate(work, player, weights);
    let alpha = alpha0;
    const moves = candidates(work, player, 10);
    if (!moves.length) return 0;
    let best = -Infinity;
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
  // 节奏控制：AI 对战在 targetWinPly 前不主动成五，但仍封堵对方
  const win = near.find(p => isWinningMove(work, p, side));
  if (win !== undefined && !paced) return { pos: win, score: MATE, nodes: 0, depth: 0, ms: 0, engine: 'ts' };
  const block = near.find(p => isWinningMove(work, p, opposite(side))
    && !(paced && isWinningMove(work, p, side)));
  if (block !== undefined) return { pos: block, score: -MATE, nodes: 0, depth: 0, ms: 0, engine: 'ts' };

  let moves = candidates(work, side, 10);
  if (aiOnly && currentPly < minWinPly) {
    moves = moves.filter(p => !isWinningMove(work, p, side));
  }
  if (!moves.length) {
    moves = near.filter(p => !isWinningMove(work, p, side)).slice(0, 10);
  }
  const pairs = moves.map(p => {
    if (isWinningMove(work, p, side)) return [p, paced ? -MATE : MATE] as [number, number];
    work[p] = side;
    const s = -negamax(opposite(side), depth - 1, -Infinity, Infinity, 1);
    work[p] = EMPTY;
    return [p, s] as [number, number];
  });
  pairs.sort((a, b) => b[1] - a[1]);
  let best = pairs[0]?.[0] ?? idx(7, 7);
  // 线性同余伪随机数：同一 seed 产生确定性序列，保证观赏噪声可复现
  let x = seed >>> 0;
  const random = () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 0x100000000; };
  if (noise > 0 && random() < noise && pairs.length > 1) {
    const top = Math.min(4, pairs.length);
    best = pairs[Math.floor(random() * top)][0];
  }
  // 噪声抽样后的硬保护：未到解禁点绝不落子成五
  if (paced && isWinningMove(work, best, side)) {
    const alternative = pairs.find(([p]) => !isWinningMove(work, p, side))?.[0]
      ?? near.find(p => !isWinningMove(work, p, side));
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
