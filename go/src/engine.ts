import { BLACK, Board, Color, EMPTY, N, PASS, Stone, WHITE, emptyBoard, opposite, rc } from './types.js';

/** 一次落子的结算结果 */
export interface PlayResult {
  /** 提子与禁自杀判定后的新棋盘 */
  board: Board;
  /** 被提掉的位置（对方棋子） */
  captured: number[];   // 被提掉的位置
  /** 劫争禁止点，-1 表示本手未形成劫 */
  koPoint: number;      // 劫争禁止点，-1 表示无劫
}

/** 一块同色相连棋子及其全部气（相邻空点） */
export interface Group {
  /** 棋块包含的棋子索引 */
  stones: number[];
  /** 棋块的所有气；数量决定死活与是否被打吃 */
  liberties: number[];
}

/**
 * 棋盘序列化，用于识别重复局面（劫争）。
 * 直接拼接 361 个数字，保证相同局面得到相同字符串。
 * @param board 待序列化的棋盘
 * @returns 便于比较与缓存的字符串键
 */
export function boardKey(board: Board): string {
  return board.join('');
}

/**
 * 从 pos 出发用栈做洪泛，找出与之相连的同色棋块及该块的气。
 * 气是棋块存活的必要条件：气为 0 就要被提掉，气为 1 则是打吃。
 * @param board 当前棋盘
 * @param pos 棋块中任意一子的索引
 * @returns 棋子索引列表与气索引列表；空点或越界时都为空
 */
export function groupAndLiberties(board: Board, pos: number): Group {
  const color = board[pos];
  if (color === EMPTY || pos < 0 || pos >= N * N) return { stones: [], liberties: [] };
  const seen = new Set<number>([pos]);
  const stones: number[] = [];
  const libs = new Set<number>();
  const stack = [pos];
  const r = Math.floor(pos / N), c = pos % N;
  while (stack.length) {
    const p = stack.pop()!;
    stones.push(p);
    const pr = Math.floor(p / N), pc = p % N;
    const around: number[] = [];
    if (pr > 0) around.push(p - N);
    if (pr < N - 1) around.push(p + N);
    if (pc > 0) around.push(p - 1);
    if (pc < N - 1) around.push(p + 1);
    for (const q of around) {
      if (board[q] === EMPTY) libs.add(q);
      else if (board[q] === color && !seen.has(q)) { seen.add(q); stack.push(q); }
    }
  }
  void r; void c;
  return { stones, liberties: [...libs] };
}

/**
 * 落子并结算提子、禁自杀与简单劫。
 * 先试落子，再检查四邻的敌方棋块是否气尽；若自身气尽且没有提子则属自杀，判非法。
 * 只提一子且己方仅剩一气时形成劫，把被提点记为下一手的禁止回提点，避免无限循环。
 * @param board 落子前的棋盘（不会被修改）
 * @param pos 目标索引，PASS 表示虚着并原样返回棋盘
 * @param side 落子方
 * @returns 结算结果；落点被占、越界或自杀时返回 null
 */
export function playMove(board: Board, pos: number, side: Color): PlayResult | null {
  if (pos === PASS) return { board: board.slice(), captured: [], koPoint: -1 };
  if (pos < 0 || pos >= N * N || board[pos] !== EMPTY) return null;
  const next = board.slice();
  next[pos] = side;
  const opp = opposite(side);
  const captured: number[] = [];
  const done = new Set<number>();
  const r = Math.floor(pos / N), c = pos % N;
  const around: number[] = [];
  if (r > 0) around.push(pos - N);
  if (r < N - 1) around.push(pos + N);
  if (c > 0) around.push(pos - 1);
  if (c < N - 1) around.push(pos + 1);

  for (const q of around) {
    if (board[q] !== opp || done.has(q)) continue;
    const g = groupAndLiberties(next, q);
    for (const s of g.stones) done.add(s);
    if (g.liberties.length === 0) {
      for (const s of g.stones) { next[s] = EMPTY; captured.push(s); }
    }
  }
  const own = groupAndLiberties(next, pos);
  if (own.liberties.length === 0 && captured.length === 0) return null;
  const koPoint = captured.length === 1 && own.liberties.length === 1 ? captured[0] : -1;
  return { board: next, captured, koPoint };
}

/** 终局数子结果 */
export interface Score {
  /** 黑方子数（含围住的空点） */
  black: number;
  /** 白方子数（含围住的空点），已含贴目 6.5 */
  white: number;   // 已含贴目 6.5
  /** 胜方颜色，0 表示平局 */
  winner: Color | 0;
  /** 双方目数差的绝对值 */
  margin: number;
}

/** 贴目：黑棋先行，终局给白棋补偿 6.5 目 */
export const KOMI = 6.5;

/**
 * 中国数子法结算：活子 + 仅被一方围住的空点。
 * 用洪泛找出每块连通空区，只有单侧接触的一方才能把它计入地盘；两侧都接触的公气不计。
 * dead 中标记的死子先按空点处理，相当于终局把它们提掉再数。
 * @param board 当前棋盘
 * @param dead 已标记死子的位置集合，默认空集
 * @returns 双方目数、胜方与目差
 */
export function scoreBoard(board: Board, dead: Set<number> = new Set()): Score {
  const eff = board.slice();
  for (const p of dead) if (eff[p] !== EMPTY) eff[p] = EMPTY;
  let black = 0, white = 0;
  for (let p = 0; p < eff.length; p++) {
    if (eff[p] === BLACK) black++;
    else if (eff[p] === WHITE) white++;
  }
  const seen = new Uint8Array(N * N);
  for (let p = 0; p < eff.length; p++) {
    if (eff[p] !== EMPTY || seen[p]) continue;
    const region: number[] = [];
    const stack = [p];
    seen[p] = 1;
    let touchB = false, touchW = false;
    while (stack.length) {
      const q = stack.pop()!;
      region.push(q);
      const qr = Math.floor(q / N), qc = q % N;
      const around: number[] = [];
      if (qr > 0) around.push(q - N);
      if (qr < N - 1) around.push(q + N);
      if (qc > 0) around.push(q - 1);
      if (qc < N - 1) around.push(q + 1);
      for (const a of around) {
        if (eff[a] === EMPTY) {
          if (!seen[a]) { seen[a] = 1; stack.push(a); }
        } else if (eff[a] === BLACK) touchB = true;
        else if (eff[a] === WHITE) touchW = true;
      }
    }
    if (touchB && !touchW) black += region.length;
    else if (touchW && !touchB) white += region.length;
  }
  const whiteTotal = white + KOMI;
  const winner: Color | 0 = black > whiteTotal ? BLACK : whiteTotal > black ? 2 : 0;
  return { black, white: whiteTotal, winner, margin: Math.abs(black - whiteTotal) };
}

/**
 * 生成搜索候选点：空棋盘直取三个星位，否则只考虑距已有棋子两格以内的空点。
 * 这样可把搜索集中在局部接触处，避免全盘 361 点带来的分支爆炸。
 * 没有任何近邻空点时回退到全部空点。
 * @param board 当前棋盘
 * @returns 候选索引数组
 */
export function candidates(board: Board): number[] {
  let any = false;
  for (let p = 0; p < board.length; p++) if (board[p] !== EMPTY) { any = true; break; }
  if (!any) return [3 * N + 3, 9 * N + 9, 15 * N + 15];
  const out: number[] = [];
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    const p = r * N + c;
    if (board[p] !== EMPTY) continue;
    let near = false;
    for (let dr = -2; dr <= 2 && !near; dr++) for (let dc = -2; dc <= 2; dc++) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= N || nc < 0 || nc >= N) continue;
      if (board[nr * N + nc] !== EMPTY) { near = true; break; }
    }
    if (near) out.push(p);
  }
  if (out.length) return out;
  for (let p = 0; p < board.length; p++) if (board[p] === EMPTY) out.push(p);
  return out;
}

/**
 * 提取 8 维评估特征，索引与含义必须和 Rust 训练器保持一致。
 * 依次为：提子数、己方气数、邻友子数、打吃敌块数、中心度、己方是否只剩一气、邻空点数、领先目数。
 * 各维大致归一化到 [-1, 1]，便于线性权重直接点积。
 * @param board 落子前的棋盘
 * @param side 落子方
 * @param pos 落点索引
 * @param result 该手的结算结果
 * @returns 长度为 8 的特征数组
 */
export function features(board: Board, side: Color, pos: number, result: PlayResult): number[] {
  const opp = opposite(side);
  const [r, c] = rc(pos);
  let friends = 0, enemies = 0, empties = 0;
  const rr = Math.floor(pos / N), cc = pos % N;
  const around: number[] = [];
  if (rr > 0) around.push(pos - N);
  if (rr < N - 1) around.push(pos + N);
  if (cc > 0) around.push(pos - 1);
  if (cc < N - 1) around.push(pos + 1);
  for (const q of around) {
    if (board[q] === side) friends++;
    else if (board[q] === opp) enemies++;
    else empties++;
  }
  const own = groupAndLiberties(result.board, pos);
  let atariOpp = 0;
  for (const q of around) if (board[q] === opp) {
    const g = groupAndLiberties(result.board, q);
    if (g.liberties.length === 1) atariOpp++;
  }
  const center = 1 - (Math.abs(r - 9) + Math.abs(c - 9)) / 18;
  const score = scoreBoard(result.board);
  const lead = side === BLACK ? score.black - score.white : score.white - score.black;
  return [
    Math.min(result.captured.length, 8) / 8,
    Math.min(own.liberties.length, 8) / 8,
    friends / 4,
    Math.min(atariOpp, 4) / 4,
    Math.max(0, center),
    own.liberties.length <= 1 ? 1 : 0,
    empties / 4,
    Math.max(-1, Math.min(1, lead / 40)),
  ];
}

/**
 * 从着法序列重放棋盘；PASS 只交换行棋方，非法着法被忽略。
 * 主要供测试与复盘使用。
 * @param moves 按时间顺序排列的落点索引序列
 * @returns 重放后的棋盘与下一手行棋方
 */
export function boardFromMoves(moves: number[]): { board: Board; side: Color } {
  const board = emptyBoard();
  let side: Color = BLACK;
  for (const pos of moves) {
    if (pos === PASS) { side = opposite(side); continue; }
    const res = playMove(board, pos, side);
    if (res) { board.splice(0, board.length, ...res.board); side = opposite(side); }
  }
  return { board, side };
}

export type { Stone };
