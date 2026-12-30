// FC《中国象棋 [TXC]》1991 原版 AI 引擎的 TypeScript 移植与缺陷修正版。
// 算法与数值表来自 eric-wen-dev-it/txc-chess-engine（MIT 许可）对 ROM 的逆向还原，
// 原版棋力计算入口为 CPU $8597，菜单档位 2/3/4 对应小孩/大人/老头。
// 修正了原版汇编的三处遗留缺陷：$A23C 未先置进位的 SBC、$B1BC/$B544 误用格号作为
// ordering_index、memset 清零使 NO_MOVE 与合法格 0 混淆。因此搜索节点数不再与原版逐节点一致。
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
/** FC 菜单档位：小孩 = 2 层、大人 = 3 层、老头 = 4 层（最高档）。 */
export type Difficulty = 'child' | 'adult' | 'oldman';
export const DIFFICULTY_DEPTH: Record<Difficulty, number> = { child: 2, adult: 3, oldman: 4 };

/** 棋子类别编号，对应棋子 ID 低 4 位的分组。 */
const KING = 0;
const ROOK = 1;
const CANNON = 2;
const HORSE = 3;
const ADVISOR = 4;
const ELEPHANT = 5;
const PAWN = 6;

/** 走法排序类别，决定回退筛选与杀手着法过滤的适用范围。 */
const QUIET_MOVE = 0;
const NORMAL_MOVE = 1;
const CAPTURE_MOVE = 2;
const PRINCIPAL_VARIATION_MOVE = 3;

export interface TxcMove { from: number; to: number }
export interface PastMove { move: TxcMove; capturedPiece: number }
export interface TxcPosition {
  /** FC 的 108 格棋盘（file * 12 + rank，每列含 2 个边界格）；255 表示不可达格。 */
  board: Uint8Array;
  /** 32 个原始棋子 ID（16~47）的所在格；255 表示已被吃。 */
  squareOfPiece: Uint8Array;
  /** 当前行棋方：16 红 / 32 黑。 */
  sideToMove: number;
  /** 红方减黑方的静态位置分（原版 $8000 为零点的无符号偏移另计）。 */
  score: number;
  /** 最近两手着法，用于回退着法筛选。 */
  recentMoves: [PastMove, PastMove];
}
export interface TxcUndo {
  move: TxcMove;
  movedPiece: number;
  capturedPiece: number;
  score: number;
  recentMoves: [PastMove, PastMove];
}
export interface TxcResult { bestMove: TxcMove; score: number; depth: number; nodes: number }

/** 空着法：起止格均不可达，用于区分「无着法」与起点格 0。 */
const NO_MOVE: TxcMove = { from: 255, to: 255 };
const ZERO_SCORE_OFFSET = 32768;
const SIDE_FLIP = 0x30;
const MAX_LEGAL_MOVES = 80;
const MAX_SEARCH_PLY = 12;
const MAX_PRINCIPAL_VARIATION_PLY = 8;

const toUint16 = (value: number): number => value & 0xffff;
const isValidSquare = (square: number): boolean => square >= 0 && square < 108 && square % 12 < 10;
const isSameMove = (left: TxcMove, right: TxcMove): boolean =>
  left.from === right.from && left.to === right.to;
/** 把 0~255 的字节按有符号 8 位解释，用于取得原版步进方向。 */
const toSignedByte = (value: number): number => value & 0x80 ? value - 256 : value;
/** 原版以 $8000 为零点、红方求大黑方求小，故按行棋方比较 16 位分值。 */
const isBetterForSide = (sideToMove: number, candidate: number, current: number): boolean =>
  sideToMove === FC_RED ? candidate > current : candidate < current;
const meetsThresholdForSide = (sideToMove: number, candidate: number, threshold: number): boolean =>
  sideToMove === FC_RED ? candidate >= threshold : candidate <= threshold;

/** 棋子 ID 低 4 位对应的类别：0 将、1~2 车、3~4 炮、5~6 马、7~8 士、9~10 象、11~15 兵。 */
function pieceKind(pieceId: number): number {
  const lowBits = pieceId & 15;
  if (lowBits === KING) return KING;
  if (lowBits <= 2) return ROOK;
  if (lowBits <= 4) return CANNON;
  if (lowBits <= 6) return HORSE;
  if (lowBits <= 8) return ADVISOR;
  if (lowBits <= 10) return ELEPHANT;
  return PAWN;
}

/** $8886：按 32 个原始棋子 ID 累加位置评分表，红方加、黑方减。 */
export function txcEvaluate(position: TxcPosition): number {
  let totalScore = 0;
  for (let pieceId = 16; pieceId < 48; ++pieceId) {
    const square = position.squareOfPiece[pieceId];
    if (isValidSquare(square)) {
      totalScore += (pieceId < 32 ? 1 : -1) * piece_square[pieceId - 16][square];
    }
  }
  return totalScore;
}

/** $8049-$80FE：原版表格驱动的伪合法走法判定，含蹩马腿、塞象眼、炮架与九宫限制。 */
export function txcPseudo(position: TxcPosition, fromSquare: number, toSquare: number): number {
  if (!isValidSquare(fromSquare) || !isValidSquare(toSquare)) return 0;
  const movingPiece = position.board[fromSquare];
  const capturedPiece = position.board[toSquare];
  if (movingPiece < 16 || movingPiece >= 48 || (movingPiece & capturedPiece & SIDE_FLIP)) return 0;
  const squareDelta = (toSquare - fromSquare) & 0xff;
  if (piece_mask[movingPiece - 16] & delta_mask[squareDelta]) return 0;
  const stepDelta = toSignedByte(step_table[squareDelta]);
  switch (pieceKind(movingPiece)) {
    case KING:
      if (capturedPiece !== (movingPiece ^ SIDE_FLIP)) {
        return !(square_mask[toSquare] & (movingPiece < 32 ? 1 : 16)) ? 1 : 0;
      }
      // 两将照面时可直吃对方将帅
      // fall through
    case ROOK:
      for (let cursor = toSquare - stepDelta; cursor !== fromSquare; cursor -= stepDelta) {
        if (!isValidSquare(cursor) || position.board[cursor]) return 0;
      }
      return 1;
    case CANNON: {
      let screenCount = 0;
      for (let cursor = toSquare - stepDelta; cursor !== fromSquare; cursor -= stepDelta) {
        if (!isValidSquare(cursor)) return 0;
        if (position.board[cursor]) screenCount++;
      }
      return screenCount === (capturedPiece !== 0 ? 1 : 0) ? 1 : 0;
    }
    case HORSE:
      return position.board[(fromSquare + stepDelta) & 0xff] ? 0 : 1;
    case ADVISOR:
      return !(destination_mask[toSquare] & 16) ? 1 : 0;
    case ELEPHANT:
      return !(destination_mask[toSquare] & 32) && !position.board[(fromSquare + stepDelta) & 0xff] ? 1 : 0;
    default:
      return !(destination_mask[toSquare] & (movingPiece < 32 ? 64 : 128)) ? 1 : 0;
  }
}

/** $8555：检查己方将帅是否被对方任一棋子攻击（含飞将）。 */
export function txcInCheck(position: TxcPosition, sideToMove: number): boolean {
  const kingSquare = position.squareOfPiece[sideToMove];
  if (!isValidSquare(kingSquare)) return true;
  const opponentSide = sideToMove ^ SIDE_FLIP;
  for (let pieceId = opponentSide; pieceId < opponentSide + 16; ++pieceId) {
    const fromSquare = position.squareOfPiece[pieceId];
    if (isValidSquare(fromSquare) && txcPseudo(position, fromSquare, kingSquare)) return true;
  }
  return false;
}

/** $B89C/$B97E：增量维护位置分、吃子与撤销，保留原版按行棋方选符号的行为。 */
export function txcMake(position: TxcPosition, move: TxcMove): TxcUndo {
  const movingPiece = position.board[move.from];
  const capturedPiece = position.board[move.to];
  const scoreSign = position.sideToMove === FC_RED ? 1 : -1;
  const undo: TxcUndo = {
    move: { from: move.from, to: move.to },
    movedPiece: movingPiece,
    capturedPiece,
    score: position.score,
    recentMoves: [
      { move: { ...position.recentMoves[0].move }, capturedPiece: position.recentMoves[0].capturedPiece },
      { move: { ...position.recentMoves[1].move }, capturedPiece: position.recentMoves[1].capturedPiece },
    ],
  };
  position.recentMoves[0] = position.recentMoves[1];
  position.recentMoves[1] = { move: { from: move.from, to: move.to }, capturedPiece };
  if (movingPiece) {
    position.score += scoreSign * (
      piece_square[movingPiece - 16][move.to] - piece_square[movingPiece - 16][move.from]
    );
  }
  if (capturedPiece) {
    position.score += scoreSign * piece_square[capturedPiece - 16][move.to];
    position.squareOfPiece[capturedPiece] = 255;
  }
  position.board[move.to] = movingPiece;
  position.board[move.from] = 0;
  if (movingPiece) position.squareOfPiece[movingPiece] = move.to;
  position.sideToMove ^= SIDE_FLIP;
  return undo;
}

export function txcUnmake(position: TxcPosition, undo: TxcUndo): void {
  position.sideToMove ^= SIDE_FLIP;
  position.score = undo.score;
  position.recentMoves[0] = undo.recentMoves[0];
  position.recentMoves[1] = undo.recentMoves[1];
  position.board[undo.move.from] = undo.movedPiece;
  position.board[undo.move.to] = undo.capturedPiece;
  if (undo.movedPiece) position.squareOfPiece[undo.movedPiece] = undo.move.from;
  if (undo.capturedPiece) position.squareOfPiece[undo.capturedPiece] = undo.move.to;
}

/** $8701：按原版棋子与方向顺序生成合法着法，含直接吃将捷径与 80 着上限。 */
export function txcGenerate(position: TxcPosition): TxcMove[] {
  const legalMovesList: TxcMove[] = [];
  const sideToMove = position.sideToMove;
  const opponentSide = sideToMove ^ SIDE_FLIP;
  if (!isValidSquare(position.squareOfPiece[sideToMove])) return legalMovesList;
  // 可直接吃将时立即返回该着法
  for (let pieceId = sideToMove; pieceId < sideToMove + 16; ++pieceId) {
    const fromSquare = position.squareOfPiece[pieceId];
    const kingSquare = position.squareOfPiece[opponentSide];
    if (txcPseudo(position, fromSquare, kingSquare)) {
      return [{ from: fromSquare, to: kingSquare }];
    }
  }
  for (let pieceId = sideToMove; pieceId < sideToMove + 16; ++pieceId) {
    const fromSquare = position.squareOfPiece[pieceId];
    if (!isValidSquare(fromSquare)) continue;
    for (let i = direction_index[pieceId - 16]; directions[i]; ++i) {
      const stepDelta = toSignedByte(directions[i]);
      let toSquare = fromSquare;
      do {
        toSquare += stepDelta;
        if (!isValidSquare(toSquare)) break;
        if (txcPseudo(position, fromSquare, toSquare)) {
          const move = { from: fromSquare, to: toSquare };
          const undo = txcMake(position, move);
          const isLegal = !txcInCheck(position, sideToMove);
          txcUnmake(position, undo);
          if (isLegal) {
            legalMovesList.push(move);
            if (legalMovesList.length === MAX_LEGAL_MOVES) return legalMovesList;
          }
        }
      } while (pieceKind(pieceId) === ROOK || pieceKind(pieceId) === CANNON);
    }
  }
  return legalMovesList;
}

/** 解析 FEN 到 FC 的 108 格棋盘；同类棋子按从右往左分配原始 ID（$E1FD）。 */
export function txcFromFen(fen: string): TxcPosition {
  const position: TxcPosition = {
    board: new Uint8Array(256).fill(255),
    squareOfPiece: new Uint8Array(48).fill(255),
    sideToMove: FC_RED,
    score: 0,
    // 修正 memset 清零缺陷：初始着法置为 NO_MOVE，避免格 0 被当作有效着法参与回退判定
    recentMoves: [
      { move: { ...NO_MOVE }, capturedPiece: 0 },
      { move: { ...NO_MOVE }, capturedPiece: 0 },
    ],
  };
  for (let file = 0; file < 9; ++file) {
    for (let rank = 0; rank < 10; ++rank) position.board[file * 12 + rank] = 0;
  }
  const pieceCounts = Array.from({ length: 2 }, () => new Array(7).fill(0));
  const kindBaseIds = [0, 1, 3, 5, 7, 9, 11];
  const kindLimits = [1, 2, 2, 2, 2, 2, 5];
  const letterToKind: Record<string, number> = {
    k: KING, r: ROOK, c: CANNON, n: HORSE, h: HORSE,
    a: ADVISOR, b: ELEPHANT, e: ELEPHANT, p: PAWN,
  };
  const fenParts = fen.trim().split(/\s+/);
  const rows = fenParts[0].split('/');
  if (rows.length !== 10) throw new Error('FEN 应有 10 行');
  let row = 0, file = 0;
  for (const rowText of rows) {
    for (const character of rowText) {
      if (character === '/') throw new Error('FEN 格式错误');
      if (character >= '1' && character <= '9') {
        file += Number(character);
        if (file > 9) throw new Error('FEN 行过长');
        continue;
      }
      const lowercase = character.toLowerCase();
      const kind = letterToKind[lowercase];
      if (kind === undefined) throw new Error(`非法 FEN 字符 ${character}`);
      const teamIndex = character === lowercase ? 1 : 0;
      if (file >= 9 || pieceCounts[teamIndex][kind] >= kindLimits[kind]) {
        throw new Error('FEN 棋子数量非法');
      }
      const pieceId = 16 + teamIndex * 16 + kindBaseIds[kind] + pieceCounts[teamIndex][kind]++;
      const square = file * 12 + (9 - row);
      position.board[square] = pieceId;
      position.squareOfPiece[pieceId] = square;
      file++;
    }
    if (file !== 9) throw new Error('FEN 行长度错误');
    file = 0;
    row++;
  }
  position.sideToMove = fenParts[1] === 'b' ? FC_BLACK : FC_RED;
  // 同类棋子原始 ID 从右往左编号，使棋子 ID 与走法生成顺序一致
  const initialSquares = position.squareOfPiece.slice();
  for (let teamIndex = 0; teamIndex < 2; ++teamIndex) {
    for (let kind = 0; kind < 7; ++kind) {
      const count = pieceCounts[teamIndex][kind];
      for (let n = 0; n < count; ++n) {
        const pieceId = 16 + teamIndex * 16 + kindBaseIds[kind] + n;
        const originalId = 16 + teamIndex * 16 + kindBaseIds[kind] + count - 1 - n;
        position.squareOfPiece[pieceId] = initialSquares[originalId];
        position.board[position.squareOfPiece[pieceId]] = pieceId;
      }
    }
  }
  position.score = txcEvaluate(position);
  return position;
}

// ---- 原版搜索核心：$8597-$B89A ----

/** 搜索过程的工作状态，索引均为当前搜索层 ply。 */
interface SearchState {
  position: TxcPosition;
  /** 各层的 alpha 窗口边界（16 位无符号分值）。 */
  alphaBounds: Uint16Array; // 14
  /** 各层目前找到的最佳分值。 */
  bestValues: Uint16Array; // 14
  /** 各层的主变化着法序列。 */
  principalVariations: TxcMove[][]; // [8][9]
  /** 各层已试过的着法，用于避免重复搜索。 */
  triedMoves: TxcMove[]; // 8
  /** 各层的双杀手着法。 */
  killerMoves: TxcMove[][]; // [8][2]
  /** 最近着法记录；moveHistory[ply + 2] 是 ply 处所走的着法。 */
  moveHistory: PastMove[]; // 15
  /** 各层的走法排序阶段标记。 */
  stage: Int8Array; // 14
  /** 是否优先试探上一轮主变化。 */
  followPrincipalVariation: number;
  /** 已访问的搜索节点数。 */
  nodes: number;
}

function createSearchState(position: TxcPosition): SearchState {
  // 修正 memset 清零缺陷：pv、triedMoves、moveHistory 全部以 NO_MOVE 初始化，
  // 避免 valid(0) 为真时把零值误当作有效着法影响 PV 试探与回退筛选。
  const state: SearchState = {
    position,
    alphaBounds: new Uint16Array(14),
    bestValues: new Uint16Array(14),
    principalVariations: Array.from({ length: MAX_PRINCIPAL_VARIATION_PLY },
      () => Array.from({ length: 9 }, () => ({ ...NO_MOVE }))),
    triedMoves: Array.from({ length: MAX_PRINCIPAL_VARIATION_PLY }, () => ({ ...NO_MOVE })),
    killerMoves: Array.from({ length: MAX_PRINCIPAL_VARIATION_PLY },
      () => [{ ...NO_MOVE }, { ...NO_MOVE }]),
    moveHistory: Array.from({ length: 15 }, () => ({ move: { ...NO_MOVE }, capturedPiece: 0 })),
    stage: new Int8Array(14),
    followPrincipalVariation: 0,
    nodes: 0,
  };
  for (let i = 0; i < 2; ++i) {
    state.moveHistory[i] = {
      move: { ...position.recentMoves[i].move },
      capturedPiece: position.recentMoves[i].capturedPiece,
    };
  }
  return state;
}

/** $B1FB/$B583：两层回退着法筛选，返回「是否剪枝」与用于排序的层索引。 */
function checkReversal(
  state: SearchState, sideToMove: number, ply: number, move: TxcMove,
): [boolean, number] {
  const previousMove = state.moveHistory[ply];
  const lastMove = state.moveHistory[ply + 1];
  const position = state.position;
  if (move.from !== previousMove.move.to || move.to !== previousMove.move.from ||
      previousMove.capturedPiece || lastMove.capturedPiece) return [false, ply];
  const lastPiece = position.board[lastMove.move.to];
  if (lastPiece < 16 || lastPiece >= 48) return [false, ply];
  const mask = piece_mask[lastPiece - 16] & 0xc8;
  if (mask && !(mask & 0x80)) {
    if (((lastMove.move.to - lastMove.move.from) & 0xff) === (sideToMove === FC_RED ? 1 : 255)) {
      return [false, ply];
    }
  } else if (mask & 0x80) {
    const stepDelta = toSignedByte(step_table[(lastMove.move.from - lastMove.move.to) & 0xff]);
    if (position.board[(lastMove.move.to + stepDelta) & 0xff]) return [false, ply];
  }
  if (sideToMove === FC_RED
    ? state.alphaBounds[ply + 1] >= 0x8000
    : state.alphaBounds[ply + 1] < 0x8000) return [true, ply];
  // 临时把对方上一手棋子放回原格，测试旧格是否受攻击
  position.board[lastMove.move.from] = lastPiece;
  position.board[lastMove.move.to] = 0;
  const isAttacked = txcPseudo(position, move.from, lastMove.move.from);
  position.board[lastMove.move.to] = lastPiece;
  position.board[lastMove.move.from] = 0;
  // 修正 $B1BC/$B544：排序层索引应为当前搜索层 ply，而非遗留的格号
  return [Boolean(isAttacked), ply];
}

/** $B27F/$B607：试走一步、按空窗或全窗口递归搜索，并更新 PV 与杀手着法。 */
function tryMoveInSearch(
  state: SearchState, sideToMove: number, ply: number, remainingDepth: number,
  move: TxcMove, moveCategory: number,
): boolean {
  if ((moveCategory === QUIET_MOVE || moveCategory === CAPTURE_MOVE) && ply < 8 &&
      (isSameMove(move, state.killerMoves[ply][0]) ||
        isSameMove(move, state.killerMoves[ply][1]))) return false;
  let orderingPly = ply;
  if (moveCategory === QUIET_MOVE || moveCategory === NORMAL_MOVE) {
    const [shouldReject, checkedPly] = checkReversal(state, sideToMove, ply, move);
    orderingPly = checkedPly;
    if (shouldReject) return false;
  }
  let useScoutWindow = false;
  if (orderingPly < 7 && isValidSquare(state.triedMoves[orderingPly].from)) {
    if (isSameMove(move, state.triedMoves[orderingPly])) return false;
    useScoutWindow = meetsThresholdForSide(
      sideToMove, state.bestValues[orderingPly], state.alphaBounds[orderingPly + 1],
    );
  }
  const position = state.position;
  const undo = txcMake(position, move);
  state.moveHistory[ply + 2] = { move, capturedPiece: undo.capturedPiece };
  if (state.stage[ply] < -16 && state.moveHistory[ply + 1].move.to !== move.to &&
      isValidSquare(position.squareOfPiece[sideToMove ^ SIDE_FLIP]) &&
      txcPseudo(position, state.moveHistory[ply + 1].move.to, position.squareOfPiece[sideToMove])) {
    txcUnmake(position, undo);
    return false;
  }
  if (useScoutWindow) {
    state.alphaBounds[orderingPly + 2] = toUint16(
      state.alphaBounds[orderingPly + 1] + (sideToMove === FC_RED ? 1 : -1),
    );
    searchNode(state, sideToMove ^ SIDE_FLIP, ply + 1, remainingDepth);
    if (!isBetterForSide(sideToMove, state.bestValues[ply + 1], state.alphaBounds[ply + 1])) {
      txcUnmake(position, undo);
      return false;
    }
  }
  state.alphaBounds[ply + 2] = state.alphaBounds[ply];
  searchNode(state, sideToMove ^ SIDE_FLIP, ply + 1, remainingDepth);
  txcUnmake(position, undo);
  if (!isBetterForSide(sideToMove, state.bestValues[ply + 1], state.bestValues[ply])) return false;
  state.bestValues[ply] = state.bestValues[ply + 1];
  if (ply < 7) {
    state.principalVariations[ply][0] = move;
    let index = 0;
    do {
      state.principalVariations[ply][index + 1] = state.principalVariations[ply + 1][index];
      index++;
    } while (isValidSquare(state.principalVariations[ply + 1][index - 1].from) && index < 7 - ply);
  }
  if (!isBetterForSide(sideToMove, state.bestValues[ply], state.alphaBounds[ply + 1])) return false;
  if (!meetsThresholdForSide(sideToMove, state.bestValues[ply], state.alphaBounds[ply])) {
    state.alphaBounds[ply + 1] = state.bestValues[ply];
    return false;
  }
  if (ply < 8 && state.stage[ply] >= 0) {
    if (!state.stage[ply]) state.killerMoves[ply][1] = state.killerMoves[ply][0];
    if (!state.stage[ply] || !isValidSquare(state.killerMoves[ply][0].from)) {
      state.killerMoves[ply][0] = move;
    } else {
      state.killerMoves[ply][1] = move;
    }
  }
  return true;
}

/** $8DC7/$903B：按己方棋子 ID 倒序尝试吃指定目标格。 */
function tryCapturesOnSquare(
  state: SearchState, sideToMove: number, ply: number, remainingDepth: number, toSquare: number,
): boolean {
  if (!isValidSquare(toSquare)) return false;
  for (let pieceId = sideToMove + 15; pieceId >= sideToMove; --pieceId) {
    const fromSquare = state.position.squareOfPiece[pieceId];
    if (txcPseudo(state.position, fromSquare, toSquare) &&
        tryMoveInSearch(state, sideToMove, ply, remainingDepth,
          { from: fromSquare, to: toSquare }, CAPTURE_MOVE)) return true;
  }
  return false;
}

/** $92AF/$A211：红黑两路合并的搜索节点，按 PV、回吃、杀手、吃子、安静着法顺序尝试。 */
function searchNode(
  state: SearchState, sideToMove: number, ply: number, remainingDepth: number,
): void {
  const position = state.position;
  state.nodes++;
  const currentEvaluation = (): number => toUint16(position.score + ZERO_SCORE_OFFSET);
  if (ply >= MAX_SEARCH_PLY) {
    state.bestValues[ply] = currentEvaluation();
    return;
  }
  if (ply < 8) state.principalVariations[ply][0] = { ...NO_MOVE };
  if (!isValidSquare(position.squareOfPiece[sideToMove])) {
    // 修正 $A23C 的 SBC 未先置进位：将帅被吃时给出明确的败局分，
    // 不再保留上轮遗留的低字节，仍按 ply 区分获胜快慢。
    const highByte = sideToMove === FC_RED ? ply + 32 : 223 - ply;
    state.bestValues[ply] = toUint16((highByte << 8) | (sideToMove === FC_RED ? 0 : 0xff));
    return;
  }
  state.bestValues[ply] = sideToMove === FC_RED ? 0x1000 : 0xf000;
  const lastDestination = state.moveHistory[ply + 1].move.to;
  if (txcPseudo(position, lastDestination, position.squareOfPiece[sideToMove])) {
    state.stage[ply] = -32; // 被将军：选择性延伸，不减少剩余深度
  } else {
    --remainingDepth;
    if (remainingDepth < 0) {
      const staticValue = currentEvaluation();
      if (isBetterForSide(sideToMove, staticValue, state.alphaBounds[ply + 1])) {
        if (meetsThresholdForSide(sideToMove, staticValue, state.alphaBounds[ply])) {
          state.bestValues[ply] = staticValue;
          return;
        }
        state.alphaBounds[ply + 1] = staticValue;
      }
      state.bestValues[ply] = staticValue;
    }
    state.stage[ply] = -1;
  }
  if (ply < 7) {
    state.triedMoves[ply] = { ...NO_MOVE };
    if (state.followPrincipalVariation) {
      const previousPvMove = state.principalVariations[0][ply];
      if (!isValidSquare(previousPvMove.from)) state.followPrincipalVariation = 0;
      else {
        if (tryMoveInSearch(state, sideToMove, ply, remainingDepth,
          previousPvMove, PRINCIPAL_VARIATION_MOVE)) return;
        state.triedMoves[ply] = previousPvMove;
      }
    }
  }
  // 回吃上一手落子
  for (let pieceId = sideToMove; pieceId < sideToMove + 16; ++pieceId) {
    const fromSquare = position.squareOfPiece[pieceId];
    if (txcPseudo(position, fromSquare, lastDestination) &&
        tryMoveInSearch(state, sideToMove, ply, remainingDepth,
          { from: fromSquare, to: lastDestination }, PRINCIPAL_VARIATION_MOVE)) return;
  }
  // 双杀手着法
  if (ply < 8 && isValidSquare(state.killerMoves[ply][0].from)) {
    for (let killerIndex = 0; killerIndex < 2; ++killerIndex) {
      const killerMove = state.killerMoves[ply][killerIndex];
      if (isValidSquare(killerMove.from) && isValidSquare(killerMove.to) &&
          (position.board[killerMove.from] & sideToMove) && killerMove.to !== lastDestination &&
          !(position.board[killerMove.to] & sideToMove) &&
          (position.board[killerMove.to] || remainingDepth >= 0) &&
          txcPseudo(position, killerMove.from, killerMove.to)) {
        if (tryMoveInSearch(state, sideToMove, ply, remainingDepth,
          killerMove, NORMAL_MOVE)) return;
      }
      if (killerIndex === 0) state.stage[ply]++;
    }
  }
  state.stage[ply] += 2;
  const opponentSide = sideToMove ^ SIDE_FLIP;
  // 先吃将/车，再吃其余子（按被吃子价值倒序）
  for (let pieceId = opponentSide; pieceId < opponentSide + 3; ++pieceId) {
    if (tryCapturesOnSquare(state, sideToMove, ply, remainingDepth,
      position.squareOfPiece[pieceId])) return;
  }
  if (remainingDepth < -2 && state.stage[ply] >= 0) {
    const fromSquare = state.moveHistory[ply].move.to;
    if (fromSquare !== lastDestination) {
      for (let pieceId = opponentSide + 3; pieceId < opponentSide + 16; ++pieceId) {
        const toSquare = position.squareOfPiece[pieceId];
        if (toSquare !== lastDestination && txcPseudo(position, fromSquare, toSquare) &&
            tryMoveInSearch(state, sideToMove, ply, remainingDepth,
              { from: fromSquare, to: toSquare }, CAPTURE_MOVE)) return;
      }
    }
    return;
  }
  for (let pieceId = opponentSide + 3; pieceId < opponentSide + 16; ++pieceId) {
    if (tryCapturesOnSquare(state, sideToMove, ply, remainingDepth,
      position.squareOfPiece[pieceId])) return;
  }
  if (remainingDepth < 0 && state.stage[ply] >= 0) return;
  // 安静着法，保持原版顺序
  for (let pieceId = sideToMove; pieceId < sideToMove + 16; ++pieceId) {
    const fromSquare = position.squareOfPiece[pieceId];
    if (!isValidSquare(fromSquare)) continue;
    for (let i = direction_index[pieceId - 16]; directions[i]; ++i) {
      const stepDelta = toSignedByte(directions[i]);
      let toSquare = fromSquare;
      do {
        toSquare += stepDelta;
        if (!isValidSquare(toSquare) || position.board[toSquare]) break;
        if (txcPseudo(position, fromSquare, toSquare) &&
            tryMoveInSearch(state, sideToMove, ply, remainingDepth,
              { from: fromSquare, to: toSquare }, QUIET_MOVE)) return;
      } while (pieceKind(pieceId) === ROOK || pieceKind(pieceId) === CANNON);
    }
  }
}

/** $869C：根节点先试上一轮主变化，再遍历根着法。 */
function searchRoot(state: SearchState, rootMoves: TxcMove[], remainingDepth: number): void {
  const sideToMove = state.position.sideToMove;
  state.stage[0] = -1;
  state.bestValues[0] = sideToMove === FC_RED ? 0x1000 : 0xf000;
  state.followPrincipalVariation = 0;
  state.triedMoves[0] = { ...NO_MOVE };
  const previousBest = state.principalVariations[0][0];
  if (isValidSquare(previousBest.from)) {
    state.followPrincipalVariation = 1;
    tryMoveInSearch(state, sideToMove, 0, remainingDepth, previousBest, NORMAL_MOVE);
    state.triedMoves[0] = previousBest;
  }
  for (const move of rootMoves) {
    tryMoveInSearch(state, sideToMove, 0, remainingDepth, move, NORMAL_MOVE);
  }
}

/** $8597：迭代加深 + 50 单位窄窗口；depth 为原版菜单档位 1~4。 */
export function txcSearch(position: TxcPosition, depth: number): TxcResult {
  let result: TxcResult = { bestMove: { ...NO_MOVE }, score: position.score, depth: 0, nodes: 0 };
  if (depth < 1 || depth > 4) return result;
  const state = createSearchState(position);
  const rootMoves = txcGenerate(position);
  if (rootMoves.length < 2) {
    if (rootMoves.length) result.bestMove = rootMoves[0];
    return result;
  }
  const resetBounds = (): void => {
    state.alphaBounds[1] = position.sideToMove === FC_RED ? 0x0f00 : 0xf100;
    state.alphaBounds[0] = position.sideToMove === FC_RED ? 0xf100 : 0x0f00;
  };
  resetBounds();
  for (let iteration = 0; iteration < depth; ++iteration) {
    const previousBound = state.alphaBounds[1];
    searchRoot(state, rootMoves, iteration);
    if (previousBound === state.alphaBounds[1]) {
      resetBounds();
      searchRoot(state, rootMoves, iteration);
    }
    result = {
      bestMove: { ...state.principalVariations[0][0] },
      score: state.bestValues[0] - ZERO_SCORE_OFFSET,
      depth: iteration + 1,
      nodes: state.nodes,
    };
    state.alphaBounds[1] = toUint16(
      state.bestValues[0] + (position.sideToMove === FC_RED ? -50 : 50),
    );
  }
  return result;
}

/** FC 坐标 file * 12 + rank（红方底线 rank = 0）转本项目坐标 row * 9 + col（row 0 为黑方底线）。 */
export function fcSquareToSquare(square: number): number {
  return (9 - (square % 12)) * 9 + Math.floor(square / 12);
}

/** 本项目坐标转 FC 坐标。 */
export function squareToFcSquare(square: number): number {
  return (square % 9) * 12 + (9 - Math.floor(square / 9));
}

/**
 * 用 FC 原版算法为当前棋盘选点。难度对应原版档位：小孩 2 / 大人 3 / 老头 4。
 * 若原版搜索无着（罕见边界局面），回退到常规合法着法列表首项。
 */
export function chooseFcMove(board: Board, side: Color, depth: number): { move: Move; score: number; nodes: number } {
  const position = txcFromFen(toFen(board, side));
  const result = txcSearch(position, depth);
  if (!isValidSquare(result.bestMove.from) || !isValidSquare(result.bestMove.to)) {
    const fallbackMoves = legalMoves(board, side);
    if (fallbackMoves.length === 0) throw new Error('当前无合法走法，游戏已结束');
    return { move: fallbackMoves[0], score: result.score, nodes: result.nodes };
  }
  const from = fcSquareToSquare(result.bestMove.from);
  const to = fcSquareToSquare(result.bestMove.to);
  const legalMovesList = legalMoves(board, side);
  const matchingMove = legalMovesList.find(m => m.from === from && m.to === to);
  if (matchingMove) return { move: matchingMove, score: result.score, nodes: result.nodes };
  return { move: legalMovesList[0], score: result.score, nodes: result.nodes };
}

export { RED, BLACK, EMPTY };
