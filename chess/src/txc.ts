// FC《中国象棋 [TXC]》1991 原版 AI 引擎的 TypeScript 移植。
// 算法与数值表来自 eric-wen-dev-it/txc-chess-engine（MIT 许可）对 ROM 的逆向还原，
// 原版棋力计算入口为 CPU $8597，菜单档位 2/3/4 对应小孩/大人/老头。
// 本模块与 Rust 后端 txc.rs 使用同一套逻辑，确保前后端棋力一致。
import {
  square_mask, piece_mask, destination_mask, delta_mask, step_table,
  direction_index, directions, piece_square,
} from './txcTables.js';
import { toFen } from './board.js';
import { legalMoves } from './moves.js';
import { BLACK, Board, Color, EMPTY, Move, RED } from './types.js';

export const FC_RED = 16;
export const FC_BLACK = 32;
/** FC 菜单档位：小孩=2 层、大人=3 层、老头=4 层（最高档）。 */
export type Difficulty = 'child' | 'adult' | 'oldman';
export const DIFFICULTY_DEPTH: Record<Difficulty, number> = { child: 2, adult: 3, oldman: 4 };

export interface TxcMove { from: number; to: number }
export interface PastMove { move: TxcMove; captured: number }
export interface TxcPosition {
  /** 108 格（file*12+rank，每列 2 个边界格）；255 表示不可达格。 */
  board: Uint8Array;
  /** 32 个原始棋子 ID（16~47）的所在格；255 表示已被吃。 */
  square: Uint8Array;
  side: number; // 16 红 / 32 黑
  /** 红方减黑方的静态位置分（原版 $8000 为零点的无符号偏移另计）。 */
  score: number;
  recent: [PastMove, PastMove];
}
export interface TxcUndo {
  move: TxcMove; piece: number; captured: number; score: number;
  recent: [PastMove, PastMove];
}
export interface TxcResult { move: TxcMove; score: number; depth: number; nodes: number }

const NO_MOVE: TxcMove = { from: 255, to: 255 };
const mask16 = (v: number): number => v & 0xffff;
const valid = (s: number): boolean => s >= 0 && s < 108 && s % 12 < 10;
const same = (a: TxcMove, b: TxcMove): boolean => a.from === b.from && a.to === b.to;
const signed8 = (v: number): number => v & 0x80 ? v - 256 : v;
/** 原版以 $8000 为零点、红方求大黑方求小，故 better 按行棋方比较无符号分值。 */
const better = (side: number, a: number, b: number): boolean => side === FC_RED ? a > b : a < b;
const reaches = (side: number, a: number, b: number): boolean => side === FC_RED ? a >= b : a <= b;

/** 棋子 ID 低位 0..15 对应的类别：0 将、1~2 车、3~4 炮、5~6 马、7~8 士、9~10 象、11~15 兵。 */
function kind(piece: number): number {
  const n = piece & 15;
  return n === 0 ? 0 : n <= 2 ? 1 : n <= 4 ? 2 : n <= 6 ? 3 : n <= 8 ? 4 : n <= 10 ? 5 : 6;
}

/** $8886：按 32 个原始棋子 ID 累加位置评分表，红加黑减。 */
export function txcEvaluate(p: TxcPosition): number {
  let value = 0;
  for (let id = 16; id < 48; ++id) {
    if (valid(p.square[id])) {
      value += (id < 32 ? 1 : -1) * piece_square[id - 16][p.square[id]];
    }
  }
  return value;
}

/** $8049-$80FE：原版表格驱动的伪合法走法判定，保留蹩马腿、塞象眼、炮架与九宫限制。 */
export function txcPseudo(p: TxcPosition, from: number, to: number): number {
  if (!valid(from) || !valid(to)) return 0;
  const id = p.board[from], victim = p.board[to];
  if (id < 16 || id >= 48 || (id & victim & 0x30)) return 0;
  const delta = (to - from) & 0xff;
  if (piece_mask[id - 16] & delta_mask[delta]) return 0;
  const step = signed8(step_table[delta]);
  switch (kind(id)) {
    case 0:
      if (victim !== (id ^ 0x30)) {
        return !(square_mask[to] & (id < 32 ? 1 : 16)) ? 1 : 0;
      }
      // 两将照面时可直吃对方将帅
      // fall through
    case 1:
      for (let at = to - step; at !== from; at -= step) {
        if (!valid(at) || p.board[at]) return 0;
      }
      return 1;
    case 2: {
      let screens = 0;
      for (let at = to - step; at !== from; at -= step) {
        if (!valid(at)) return 0;
        if (p.board[at]) screens++;
      }
      return screens === (victim !== 0 ? 1 : 0) ? 1 : 0;
    }
    case 3: return p.board[(from + step) & 0xff] ? 0 : 1;
    case 4: return !(destination_mask[to] & 16) ? 1 : 0;
    case 5: return !(destination_mask[to] & 32) && !p.board[(from + step) & 0xff] ? 1 : 0;
    default: return !(destination_mask[to] & (id < 32 ? 64 : 128)) ? 1 : 0;
  }
}

/** $8555：检查己方将帅是否被对方任一棋子攻击（含飞将）。 */
export function txcInCheck(p: TxcPosition, side: number): boolean {
  const king = p.square[side];
  if (!valid(king)) return true;
  const enemy = side ^ 0x30;
  for (let id = enemy; id < enemy + 16; ++id) {
    if (valid(p.square[id]) && txcPseudo(p, p.square[id], king)) return true;
  }
  return false;
}

/** $B89C/$B97E：增量位置分、吃子与撤销，保留原版按行棋方选符号的行为。 */
export function txcMake(p: TxcPosition, m: TxcMove): TxcUndo {
  const id = p.board[m.from], victim = p.board[m.to];
  const sign = p.side === FC_RED ? 1 : -1;
  const undo: TxcUndo = {
    move: { from: m.from, to: m.to }, piece: id, captured: victim, score: p.score,
    recent: [{ move: { ...p.recent[0].move }, captured: p.recent[0].captured },
      { move: { ...p.recent[1].move }, captured: p.recent[1].captured }],
  };
  p.recent[0] = p.recent[1];
  p.recent[1] = { move: { from: m.from, to: m.to }, captured: victim };
  if (id) p.score += sign * (piece_square[id - 16][m.to] - piece_square[id - 16][m.from]);
  if (victim) {
    p.score += sign * piece_square[victim - 16][m.to];
    p.square[victim] = 255;
  }
  p.board[m.to] = id;
  p.board[m.from] = 0;
  if (id) p.square[id] = m.to;
  p.side ^= 0x30;
  return undo;
}

export function txcUnmake(p: TxcPosition, u: TxcUndo): void {
  p.side ^= 0x30;
  p.score = u.score;
  p.recent[0] = u.recent[0];
  p.recent[1] = u.recent[1];
  p.board[u.move.from] = u.piece;
  p.board[u.move.to] = u.captured;
  if (u.piece) p.square[u.piece] = u.move.from;
  if (u.captured) p.square[u.captured] = u.move.to;
}

/** $8701：按原版棋子/方向顺序生成合法着法，含直接吃将捷径与 80 着上限。 */
export function txcGenerate(p: TxcPosition): TxcMove[] {
  const moves: TxcMove[] = [];
  const side = p.side, enemy = side ^ 0x30;
  if (!valid(p.square[side])) return moves;
  // 可直接吃将时立即返回该着法
  for (let id = side; id < side + 16; ++id) {
    if (txcPseudo(p, p.square[id], p.square[enemy])) {
      return [{ from: p.square[id], to: p.square[enemy] }];
    }
  }
  for (let id = side; id < side + 16; ++id) {
    const from = p.square[id];
    if (!valid(from)) continue;
    for (let i = direction_index[id - 16]; directions[i]; ++i) {
      const step = signed8(directions[i]);
      let to = from;
      do {
        to += step;
        if (!valid(to)) break;
        if (txcPseudo(p, from, to)) {
          const m = { from, to };
          const undo = txcMake(p, m);
          const legal = !txcInCheck(p, side);
          txcUnmake(p, undo);
          if (legal) {
            moves.push(m);
            if (moves.length === 80) return moves;
          }
        }
      } while (kind(id) === 1 || kind(id) === 2);
    }
  }
  return moves;
}

/** 解析 FEN 到原版 108 格棋盘；同类棋子按从右往左分配原始 ID，与 txc_fen 一致。 */
export function txcFromFen(fen: string): TxcPosition {
  const p: TxcPosition = {
    board: new Uint8Array(256).fill(255),
    square: new Uint8Array(48).fill(255),
    side: FC_RED, score: 0,
    // txc_fen 用 memset 清零，故 recent 初始着法为 {0,0}，与 NO_MOVE 不同
    recent: [{ move: { from: 0, to: 0 }, captured: 0 }, { move: { from: 0, to: 0 }, captured: 0 }],
  };
  for (let f = 0; f < 9; ++f) for (let r = 0; r < 10; ++r) p.board[f * 12 + r] = 0;
  const counts = Array.from({ length: 2 }, () => new Array(7).fill(0));
  const bases = [0, 1, 3, 5, 7, 9, 11];
  const caps = [1, 2, 2, 2, 2, 2, 5];
  const letters: Record<string, number> = { k: 0, r: 1, c: 2, n: 3, h: 3, a: 4, b: 5, e: 5, p: 6 };
  const parts = fen.trim().split(/\s+/);
  const rows = parts[0].split('/');
  if (rows.length !== 10) throw new Error('FEN 应有 10 行');
  let row = 0, file = 0;
  for (const text of rows) {
    for (const ch of text) {
      if (ch === '/') throw new Error('FEN 格式错误');
      if (ch >= '1' && ch <= '9') { file += Number(ch); if (file > 9) throw new Error('FEN 行过长'); continue; }
      const lower = ch.toLowerCase();
      const type = letters[lower];
      if (type === undefined) throw new Error(`非法 FEN 字符 ${ch}`);
      const team = ch === lower ? 1 : 0;
      if (file >= 9 || counts[team][type] >= caps[type]) throw new Error('FEN 棋子数量非法');
      const id = 16 + team * 16 + bases[type] + counts[team][type]++;
      const s = file * 12 + (9 - row);
      p.board[s] = id;
      p.square[id] = s;
      file++;
    }
    if (file !== 9) throw new Error('FEN 行长度错误');
    file = 0;
    row++;
  }
  p.side = parts[1] === 'b' ? FC_BLACK : FC_RED;
  // 同类棋子原始 ID 从右往左编号（$E1FD）
  const oldSquares = p.square.slice();
  for (let team = 0; team < 2; ++team) {
    for (let type = 0; type < 7; ++type) {
      for (let n = 0; n < counts[team][type]; ++n) {
        const id = 16 + team * 16 + bases[type] + n;
        const old = 16 + team * 16 + bases[type] + counts[team][type] - 1 - n;
        p.square[id] = oldSquares[old];
        p.board[p.square[id]] = id;
      }
    }
  }
  p.score = txcEvaluate(p);
  return p;
}

// ---- 原版搜索核心：$8597-$B89A ----

interface SearchState {
  position: TxcPosition;
  bound: Uint16Array; // 14
  value: Uint16Array; // 14
  pv: TxcMove[][];    // [8][9]
  already: TxcMove[]; // 8
  killer: TxcMove[][]; // [8][2]
  history: PastMove[]; // 15，history[ply+2] 是 ply 处所走的着法
  stage: Int8Array;   // 14
  followPv: number;
  nodes: number;
}

function emptyState(p: TxcPosition): SearchState {
  // C 版先用 memset 清零整个 Search，再显式把 pv[i][0]、already[i]、killer[i][k] 置为 NO_MOVE。
  // 其余 pv[i][j]（j>0）与 history 保持 {0,0}，原版 valid(0) 为真会影响后续 PV 试探。
  const s: SearchState = {
    position: p, bound: new Uint16Array(14), value: new Uint16Array(14),
    pv: Array.from({ length: 8 }, () => Array.from({ length: 9 }, () => ({ from: 0, to: 0 }))),
    already: Array.from({ length: 8 }, () => ({ from: 0, to: 0 })),
    killer: Array.from({ length: 8 }, () => [{ ...NO_MOVE }, { ...NO_MOVE }]),
    history: Array.from({ length: 15 }, () => ({ move: { from: 0, to: 0 }, captured: 0 })),
    stage: new Int8Array(14), followPv: 0, nodes: 0,
  };
  for (let i = 0; i < 8; ++i) {
    s.pv[i][0] = { ...NO_MOVE };
    s.already[i] = { ...NO_MOVE };
    s.killer[i][0] = s.killer[i][1] = { ...NO_MOVE };
  }
  for (let i = 0; i < 2; ++i) {
    s.history[i] = { move: { ...p.recent[i].move }, captured: p.recent[i].captured };
  }
  return s;
}

/** $B1FB/$B583：原版特有的两层回退着法筛选，保留 X 仍为格号的 quirks。 */
function rejectReversal(s: SearchState, side: number, ply: number, move: TxcMove): [number, number] {
  const previous = s.history[ply], last = s.history[ply + 1];
  const p = s.position;
  if (move.from !== previous.move.to || move.to !== previous.move.from ||
      previous.captured || last.captured) return [0, ply];
  const lastPiece = p.board[last.move.to];
  if (lastPiece < 16 || lastPiece >= 48) return [0, ply];
  const mask = piece_mask[lastPiece - 16] & 0xc8;
  if (mask && !(mask & 0x80)) {
    if (((last.move.to - last.move.from) & 0xff) === (side === FC_RED ? 1 : 255)) return [0, ply];
  } else if (mask & 0x80) {
    const step = signed8(step_table[(last.move.from - last.move.to) & 0xff]);
    if (p.board[(last.move.to + step) & 0xff]) return [0, ply];
  }
  if (side === FC_RED ? s.bound[ply + 1] >= 0x8000 : s.bound[ply + 1] < 0x8000) return [1, ply];
  // 临时把对方上一手棋子放回原格，测试旧格是否受攻击
  p.board[last.move.from] = lastPiece;
  p.board[last.move.to] = 0;
  const attacked = txcPseudo(p, move.from, last.move.from);
  p.board[last.move.to] = lastPiece;
  p.board[last.move.from] = 0;
  return [attacked, last.move.from]; // $B1BC/$B544 遗留的 ordering_index
}

/** $B27F/$B607：走子、窗口/全窗口搜索、更新 PV 与杀手着法。 */
function tryMove(s: SearchState, side: number, ply: number, remaining: number,
                 move: TxcMove, mode: number): boolean {
  // mode 0 安静着法 / 1 普通 / 2 吃子 / 3 PV 与回吃
  if ((mode === 0 || mode === 2) && ply < 8 &&
      (same(move, s.killer[ply][0]) || same(move, s.killer[ply][1]))) return false;
  let orderingIndex = ply;
  if (mode === 0 || mode === 1) {
    const [reject, idx] = rejectReversal(s, side, ply, move);
    orderingIndex = idx;
    if (reject) return false;
  }
  let scout = 0;
  if (orderingIndex < 7 && valid(s.already[orderingIndex].from)) {
    if (same(move, s.already[orderingIndex])) return false;
    scout = reaches(side, s.value[orderingIndex], s.bound[orderingIndex + 1]) ? 1 : 0;
  }
  const p = s.position;
  const undo = txcMake(p, move);
  s.history[ply + 2] = { move, captured: undo.captured };
  if (s.stage[ply] < -16 && s.history[ply + 1].move.to !== move.to &&
      valid(p.square[side ^ 48]) &&
      txcPseudo(p, s.history[ply + 1].move.to, p.square[side])) {
    txcUnmake(p, undo);
    return false;
  }
  if (scout) {
    s.bound[orderingIndex + 2] = mask16(s.bound[orderingIndex + 1] + (side === FC_RED ? 1 : -1));
    node(s, side ^ 48, ply + 1, remaining);
    if (!better(side, s.value[ply + 1], s.bound[ply + 1])) {
      txcUnmake(p, undo);
      return false;
    }
  }
  s.bound[ply + 2] = s.bound[ply];
  node(s, side ^ 48, ply + 1, remaining);
  txcUnmake(p, undo);
  if (!better(side, s.value[ply + 1], s.value[ply])) return false;
  s.value[ply] = s.value[ply + 1];
  if (ply < 7) {
    s.pv[ply][0] = move;
    let i = 0;
    do {
      s.pv[ply][i + 1] = s.pv[ply + 1][i];
      i++;
    } while (valid(s.pv[ply + 1][i - 1].from) && i < 7 - ply);
  }
  if (!better(side, s.value[ply], s.bound[ply + 1])) return false;
  if (!reaches(side, s.value[ply], s.bound[ply])) {
    s.bound[ply + 1] = s.value[ply];
    return false;
  }
  if (ply < 8 && s.stage[ply] >= 0) {
    if (!s.stage[ply]) s.killer[ply][1] = s.killer[ply][0];
    if (!s.stage[ply] || !valid(s.killer[ply][0].from)) s.killer[ply][0] = move;
    else s.killer[ply][1] = move;
  }
  return true;
}

/** $8DC7/$903B：按己方 ID 倒序尝试吃指定目标格。 */
function capturesTo(s: SearchState, side: number, ply: number, remaining: number, to: number): boolean {
  if (!valid(to)) return false;
  for (let id = side + 15; id >= side; --id) {
    const from = s.position.square[id];
    if (txcPseudo(s.position, from, to) &&
        tryMove(s, side, ply, remaining, { from, to }, 2)) return true;
  }
  return false;
}

/** $92AF/$A211：红黑两路合并的搜索节点。 */
function nodeBody(s: SearchState, side: number, ply: number, remaining: number): void {
  const p = s.position;
  s.nodes++;
  const evaluation = (): number => mask16(p.score + 32768);
  if (ply >= 12) { s.value[ply] = evaluation(); return; }
  if (ply < 8) s.pv[ply][0] = { ...NO_MOVE };
  if (!valid(p.square[side])) {
    // $A23C 的 SBC 未先置进位，保留低字节与异常高字节
    const high = side === FC_RED ? ply + 32 : 223 - ply;
    s.value[ply] = mask16((s.value[ply] & 255) | (high << 8));
    return;
  }
  s.value[ply] = side === FC_RED ? 0x1000 : 0xf000;
  const lastTo = s.history[ply + 1].move.to;
  if (txcPseudo(p, lastTo, p.square[side])) {
    s.stage[ply] = -32; // 被将军：选择性延伸
  } else {
    --remaining;
    if (remaining < 0) {
      const v = evaluation();
      if (better(side, v, s.bound[ply + 1])) {
        if (reaches(side, v, s.bound[ply])) { s.value[ply] = v; return; }
        s.bound[ply + 1] = v;
      }
      s.value[ply] = v;
    }
    s.stage[ply] = -1;
  }
  if (ply < 7) {
    s.already[ply] = { ...NO_MOVE };
    if (s.followPv) {
      const old = s.pv[0][ply];
      if (!valid(old.from)) s.followPv = 0;
      else {
        if (tryMove(s, side, ply, remaining, old, 3)) return;
        s.already[ply] = old;
      }
    }
  }
  // 回吃上一手落子
  for (let id = side; id < side + 16; ++id) {
    const from = p.square[id];
    if (txcPseudo(p, from, lastTo) &&
        tryMove(s, side, ply, remaining, { from, to: lastTo }, 3)) return;
  }
  // 双杀手着法
  if (ply < 8 && valid(s.killer[ply][0].from)) {
    for (let k = 0; k < 2; ++k) {
      const m = s.killer[ply][k];
      if (valid(m.from) && valid(m.to) && (p.board[m.from] & side) && m.to !== lastTo &&
          !(p.board[m.to] & side) && (p.board[m.to] || remaining >= 0) && txcPseudo(p, m.from, m.to)) {
        if (tryMove(s, side, ply, remaining, m, 1)) return;
      }
      if (k === 0) s.stage[ply]++;
    }
  }
  s.stage[ply] += 2;
  const enemy = side ^ 48;
  // 先吃将/车，再吃其余子（按被吃子价值倒序）
  for (let id = enemy; id < enemy + 3; ++id) {
    if (capturesTo(s, side, ply, remaining, p.square[id])) return;
  }
  if (remaining < -2 && s.stage[ply] >= 0) {
    const from = s.history[ply].move.to;
    if (from !== lastTo) {
      for (let id = enemy + 3; id < enemy + 16; ++id) {
        const to = p.square[id];
        if (to !== lastTo && txcPseudo(p, from, to) &&
            tryMove(s, side, ply, remaining, { from, to }, 2)) return;
      }
    }
    return;
  }
  for (let id = enemy + 3; id < enemy + 16; ++id) {
    if (capturesTo(s, side, ply, remaining, p.square[id])) return;
  }
  if (remaining < 0 && s.stage[ply] >= 0) return;
  // 安静着法，保持原版顺序
  for (let id = side; id < side + 16; ++id) {
    const from = p.square[id];
    if (!valid(from)) continue;
    for (let i = direction_index[id - 16]; directions[i]; ++i) {
      const step = signed8(directions[i]);
      let to = from;
      do {
        to += step;
        if (!valid(to) || p.board[to]) break;
        if (txcPseudo(p, from, to) &&
            tryMove(s, side, ply, remaining, { from, to }, 0)) return;
      } while ((id & 15) >= 1 && (id & 15) <= 4);
    }
  }
}

function node(s: SearchState, side: number, ply: number, remaining: number): void {
  nodeBody(s, side, ply, remaining);
}

/** $869C：根节点先试上一轮主变化，再遍历根着法。 */
function rootPass(s: SearchState, moves: TxcMove[], remaining: number): void {
  const side = s.position.side;
  s.stage[0] = -1;
  s.value[0] = side === FC_RED ? 0x1000 : 0xf000;
  s.followPv = 0;
  s.already[0] = { ...NO_MOVE };
  const best = s.pv[0][0];
  if (valid(best.from)) {
    s.followPv = 1;
    tryMove(s, side, 0, remaining, best, 1);
    s.already[0] = best;
  }
  for (const m of moves) tryMove(s, side, 0, remaining, m, 1);
}

/** $8597：迭代加深 + 50 单位窄窗口；depth 为原版菜单档位 1~4。 */
export function txcSearch(p: TxcPosition, depth: number): TxcResult {
  let result: TxcResult = { move: { ...NO_MOVE }, score: p.score, depth: 0, nodes: 0 };
  if (depth < 1 || depth > 4) return result;
  const s = emptyState(p);
  const moves = txcGenerate(p);
  if (moves.length < 2) {
    if (moves.length) result.move = moves[0];
    return result;
  }
  s.bound[1] = p.side === FC_RED ? 0x0f00 : 0xf100;
  s.bound[0] = p.side === FC_RED ? 0xf100 : 0x0f00;
  for (let iteration = 0; iteration < depth; ++iteration) {
    const before = s.bound[1];
    rootPass(s, moves, iteration);
    if (before === s.bound[1]) {
      s.bound[1] = p.side === FC_RED ? 0x0f00 : 0xf100;
      s.bound[0] = p.side === FC_RED ? 0xf100 : 0x0f00;
      rootPass(s, moves, iteration);
    }
    result = {
      move: { ...s.pv[0][0] },
      score: s.value[0] - 32768,
      depth: iteration + 1,
      nodes: s.nodes,
    };
    s.bound[1] = mask16(s.value[0] + (p.side === FC_RED ? -50 : 50));
  }
  return result;
}

/** FC 坐标 file*12+rank（红方底线 rank=0）转本项目坐标 row*9+col（row 0 为黑方底线）。 */
export function fcSquareToSquare(sq: number): number {
  return (9 - (sq % 12)) * 9 + Math.floor(sq / 12);
}

/** 本项目坐标转 FC 坐标。 */
export function squareToFcSquare(sq: number): number {
  return (sq % 9) * 12 + (9 - Math.floor(sq / 9));
}

/**
 * 用 FC 原版算法为当前棋盘选点。难度对应原版档位：小孩 2 / 大人 3 / 老头 4。
 * 若原版搜索无着（罕见边界局面），回退到常规合法着法列表首项。
 */
export function chooseFcMove(board: Board, side: Color, depth: number): { move: Move; score: number; nodes: number } {
  const p = txcFromFen(toFen(board, side));
  const r = txcSearch(p, depth);
  if (!valid(r.move.from) || !valid(r.move.to)) {
    const fallback = legalMoves(board, side);
    if (fallback.length === 0) throw new Error('当前无合法走法，游戏已结束');
    return { move: fallback[0], score: r.score, nodes: r.nodes };
  }
  const from = fcSquareToSquare(r.move.from);
  const to = fcSquareToSquare(r.move.to);
  const legal = legalMoves(board, side);
  const found = legal.find(m => m.from === from && m.to === to);
  if (found) return { move: found, score: r.score, nodes: r.nodes };
  return { move: legal[0], score: r.score, nodes: r.nodes };
}

export { RED, BLACK, EMPTY };
