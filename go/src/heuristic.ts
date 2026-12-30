// 手工规则与棋形模式匹配的围棋引擎。
// 只用显式编写的战术手顺、棋形模板与布局常识打分，不含神经网络、强化学习或深搜索，
// 目标是下出像初学者的自然着手，让有基本围棋知识的人类能够战胜。
// 本模块与 Rust 后端 src/heuristic.rs 使用同一套规则与分值，确保前后端选点一致。
import { candidates, groupAndLiberties, playMove } from './engine.js';
import { BLACK, Board, Color, EMPTY, N, PASS, opposite, rc } from './types.js';

export interface HeuristicResult {
  /** 选中的落点索引，PASS 表示虚着 */
  pos: number;
  /** 该着的启发式评分，供界面展示 */
  score: number;
  /** 评估过的候选点数量 */
  nodes: number;
}

/** 星位与天元，开局按手工布局常识优先占据 */
const STAR_POINTS = new Set([3 * N + 3, 3 * N + 15, 15 * N + 3, 15 * N + 15, 9 * N + 9]);

/** 小目坐标，角部常见的第二选择 */
const KOMOKU = new Set([
  2 * N + 3, 3 * N + 2, 2 * N + 15, 3 * N + 16,
  15 * N + 2, 16 * N + 3, 15 * N + 16, 16 * N + 15,
]);

/**
 * 沿一条轴看落点两侧的棋子状态，两端字符按字典序排列后查表。
 * F 表示己方子、E 表示对方子、. 表示空、X 表示棋盘外。
 * 例如「粘」对应 FF，「尖 / 跳」的基础是 F.，「被夹」是 EE。
 */
const AXIS_PATTERN_SCORE: Record<string, number> = {
  FF: 14,
  'F.': 5,
  '..': 1,
  FE: 2,
  'E.': -3,
  EE: -6,
};

/** 正交四方向：上下、左右 */
const ORTHOGONAL: [number, number][] = [[-1, 0], [1, 0], [0, -1], [0, 1]];
/** 斜向四方向 */
const DIAGONAL: [number, number][] = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
/** 马步八方向，用于识别「飞」 */
const KNIGHT: [number, number][] = [
  [-1, -2], [-1, 2], [1, -2], [1, 2],
  [-2, -1], [-2, 1], [2, -1], [2, 1],
];

/** 取棋盘上某点的颜色，越界返回 -1 */
function stoneAt(board: Board, row: number, col: number): number {
  if (row < 0 || row >= N || col < 0 || col >= N) return -1;
  return board[row * N + col];
}

/** 计算当前行棋方在 8 邻域内与棋子的间距分，避免贴成一团又鼓励合理开拆 */
function spacingScore(board: Board, row: number, col: number, side: Color): number {
  let adjacent = 0;
  let nearby = 0;
  let enemyAdjacent = 0;
  for (let dr = -1; dr <= 1; ++dr) {
    for (let dc = -1; dc <= 1; ++dc) {
      if (dr === 0 && dc === 0) continue;
      const stone = stoneAt(board, row + dr, col + dc);
      if (stone === side) adjacent++;
      else if (stone === opposite(side)) enemyAdjacent++;
    }
  }
  for (let dr = -3; dr <= 3; ++dr) {
    for (let dc = -3; dc <= 3; ++dc) {
      if (Math.abs(dr) < 2 && Math.abs(dc) < 2) continue;
      if (Math.abs(dr) > 3 || Math.abs(dc) > 3) continue;
      if (stoneAt(board, row + dr, col + dc) === side) nearby++;
    }
  }
  return adjacent * -3 + enemyAdjacent * -4 + Math.min(nearby, 4) * 3;
}

/** 按四条轴匹配手工棋形模式，并识别尖、跳、飞、拆等常见形 */
function shapeScore(board: Board, row: number, col: number, side: Color): number {
  let score = 0;
  const axes: [number, number][][] = [
    [[-1, 0], [1, 0]],
    [[0, -1], [0, 1]],
    [[-1, -1], [1, 1]],
    [[-1, 1], [1, -1]],
  ];
  for (const [a, b] of axes) {
    const encode = (dr: number, dc: number): string => {
      const stone = stoneAt(board, row + dr, col + dc);
      if (stone < 0) return 'X';
      if (stone === EMPTY) return '.';
      return stone === side ? 'F' : 'E';
    };
    const key = [encode(a[0], a[1]), encode(b[0], b[1])].sort().join('');
    score += AXIS_PATTERN_SCORE[key] ?? 0;
  }
  for (const [dr, dc] of ORTHOGONAL) {
    // 隔一格有己方子且中间为空：跳或拆
    if (stoneAt(board, row + dr, col + dc) === EMPTY
      && stoneAt(board, row + dr * 2, col + dc * 2) === side) score += 8;
    // 隔两格有己方子且中间两格为空：拆二 / 拆三
    if (stoneAt(board, row + dr, col + dc) === EMPTY
      && stoneAt(board, row + dr * 2, col + dc * 2) === EMPTY
      && stoneAt(board, row + dr * 3, col + dc * 3) === side) score += 4;
  }
  let hasDiagonalFriend = false;
  for (const [dr, dc] of DIAGONAL) {
    if (stoneAt(board, row + dr, col + dc) === side) hasDiagonalFriend = true;
  }
  // 尖：斜一格有己方子，且四个正交邻点没有敌子贴身
  if (hasDiagonalFriend && ORTHOGONAL.every(([dr, dc]) => {
    const stone = stoneAt(board, row + dr, col + dc);
    return stone !== opposite(side);
  })) score += 6;
  for (const [dr, dc] of KNIGHT) {
    if (stoneAt(board, row + dr, col + dc) === side) { score += 4; break; }
  }
  return score;
}

/** 手工布局位置分：一线二线不利、三四线优先，星位与小目额外加分 */
function positionScore(pos: number): number {
  const [row, col] = rc(pos);
  const edge = Math.min(row, col, N - 1 - row, N - 1 - col);
  let score = edge === 0 ? -14 : edge === 1 ? -5 : edge === 2 ? 9 : edge === 3 ? 7 : 2;
  const inCornerBand = (row <= 4 || row >= 14) && (col <= 4 || col >= 14);
  if (inCornerBand) score += 5;
  if (STAR_POINTS.has(pos)) score += 10;
  if (KOMOKU.has(pos)) score += 7;
  return score;
}

/** 战术手顺：提子、打吃、救己方被打吃块、自身气数，全部只看当前一手 */
function tacticalScore(board: Board, pos: number, side: Color, result: { board: Board; captured: number[] }): number {
  const opp = opposite(side);
  let score = 0;
  if (result.captured.length > 0) score += 110 + (result.captured.length - 1) * 35;
  const around: number[] = [];
  if (pos >= N) around.push(pos - N);
  if (pos + N < N * N) around.push(pos + N);
  if (pos % N > 0) around.push(pos - 1);
  if (pos % N < N - 1) around.push(pos + 1);

  let atariEnemy = 0;
  let savedFriend = 0;
  const checked = new Set<number>();
  for (const q of around) {
    if (checked.has(q)) continue;
    const before = groupAndLiberties(board, q);
    for (const s of before.stones) checked.add(s);
    if (board[q] === opp) {
      const after = groupAndLiberties(result.board, q);
      if (after.liberties.length === 1) atariEnemy++;
    } else if (board[q] === side && before.liberties.length === 1) {
      const after = groupAndLiberties(result.board, q);
      if (after.liberties.length >= 2) savedFriend++;
    }
  }
  score += Math.min(atariEnemy, 3) * 40 + Math.min(savedFriend, 3) * 55;
  const own = groupAndLiberties(result.board, pos);
  score += Math.min(own.liberties.length, 8) * 3;
  if (own.liberties.length === 1 && result.captured.length === 0) score -= 40;
  return score;
}

/** 对棋盘与行棋方做确定性 32 位哈希，用于温和失误而不引入随机性 */
function boardHash(board: Board, side: Color): number {
  let hash = side === BLACK ? 2166136261 : 2166136262;
  for (let p = 0; p < board.length; ++p) {
    if (board[p] !== EMPTY) hash = Math.imul(hash ^ (p + 1), 31) + board[p];
  }
  return hash >>> 0;
}

/** 生成候选点：开局允许全盘占角，棋子变多后集中到局部接触处 */
function candidatePoints(board: Board): number[] {
  let stones = 0;
  for (let p = 0; p < board.length; ++p) if (board[p] !== EMPTY) stones++;
  if (stones < 6) {
    const all: number[] = [];
    for (let p = 0; p < board.length; ++p) if (board[p] === EMPTY) all.push(p);
    return all;
  }
  return candidates(board);
}

/**
 * 用手工规则与棋形模式为当前局面选点。
 * 候选按总分降序排列；在分差不超过 10 的非战术局面中按哈希偶尔退让到次优着，
 * 让电脑下得更像人类初学者，同时保持相同局面结果完全确定。
 * @param board 当前棋盘（不会被修改）
 * @param side 行棋方
 * @returns 落点、评分与候选数；无空点时返回 PASS
 */
export function chooseHeuristicMove(board: Board, side: Color): HeuristicResult {
  const candidatesList = candidatePoints(board);
  const scored: { pos: number; score: number }[] = [];
  for (const pos of candidatesList) {
    const result = playMove(board, pos, side);
    if (!result) continue;
    const [row, col] = rc(pos);
    const total = tacticalScore(board, pos, side, result)
      + shapeScore(board, row, col, side)
      + positionScore(pos)
      + spacingScore(board, row, col, side);
    scored.push({ pos, score: total });
  }
  if (scored.length === 0) return { pos: PASS, score: 0, nodes: 0 };
  scored.sort((a, b) => b.score - a.score || a.pos - b.pos);
  const topScore = scored[0].score;
  const mildChoices = scored.filter(item => topScore - item.score <= 10).slice(0, 3);
  const hash = boardHash(board, side);
  const choice = mildChoices.length > 1 && hash % 5 === 0
    ? mildChoices[(hash >>> 4) % mildChoices.length]
    : scored[0];
  return { pos: choice.pos, score: choice.score, nodes: scored.length };
}
