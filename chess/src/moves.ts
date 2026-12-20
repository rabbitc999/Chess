import { inCheck } from './board.js';
import {
  ADVISOR, BLACK, Board, CANNON, Color, crossedRiver, ELEPHANT, EMPTY,
  GameResult, HORSE, inBoard, inPalace, KING, Move, opposite, rc, RED,
  ROOK, SOLDIER, colOf, rowOf, typeOf, colorOf,
} from './types.js';

const ORTHO: [number, number][] = [[-1, 0], [1, 0], [0, -1], [0, 1]];

/** 生成某方的伪合法走法（未过滤自将） */
export function pseudoMoves(board: Board, color: Color): Move[] {
  const moves: Move[] = [];
  const forward = color === RED ? -1 : 1;

  const push = (from: number, to: number) => {
    if (to < 0 || to > 89) return; // 防御性边界检查
    const target = board[to];
    if (target !== EMPTY && colorOf(target) === color) return;
    moves.push({ from, to, capture: target });
  };

  for (let sq = 0; sq < 90; sq++) {
    const piece = board[sq];
    if (piece === EMPTY || colorOf(piece) !== color) continue;
    const type = typeOf(piece);
    const row = rowOf(sq), col = colOf(sq);

    switch (type) {
      case KING: {
        for (const [dr, dc] of ORTHO) {
          const r = row + dr, c = col + dc;
          if (inPalace(color, r, c)) push(sq, rc(r, c));
        }
        // 飞将：同列且中间无子时可直接吃掉对方将帅
        const enemyKing = color === RED ? 9 : 1;
        for (let r = row + (color === RED ? -1 : 1); r >= 0 && r < 10; r += color === RED ? -1 : 1) {
          const target = rc(r, col);
          const p = board[target];
          if (p === EMPTY) continue;
          if (p === enemyKing) moves.push({ from: sq, to: target, capture: p });
          break;
        }
        break;
      }
      case ADVISOR:
        for (const dr of [-1, 1]) for (const dc of [-1, 1]) {
          const r = row + dr, c = col + dc;
          if (inPalace(color, r, c)) push(sq, rc(r, c));
        }
        break;
      case ELEPHANT:
        for (const dr of [-2, 2]) for (const dc of [-2, 2]) {
          const r = row + dr, c = col + dc;
          if (!inBoard(r, c)) continue;
          if (color === RED ? r < 5 : r > 4) continue; // 象不过河
          if (board[rc(row + dr / 2, col + dc / 2)] !== EMPTY) continue; // 塞象眼
          push(sq, rc(r, c));
        }
        break;
      case HORSE: {
        const steps: [number, number, number, number][] = [
          [-2, -1, -1, 0], [-2, 1, -1, 0], [2, -1, 1, 0], [2, 1, 1, 0],
          [-1, -2, 0, -1], [1, -2, 0, -1], [-1, 2, 0, 1], [1, 2, 0, 1],
        ];
        for (const [dr, dc, lr, lc] of steps) {
          const r = row + dr, c = col + dc;
          if (!inBoard(r, c)) continue;
          if (board[rc(row + lr, col + lc)] !== EMPTY) continue; // 蹩马腿
          push(sq, rc(r, c));
        }
        break;
      }
      case ROOK:
        for (const [dr, dc] of ORTHO) {
          let r = row + dr, c = col + dc;
          while (inBoard(r, c)) {
            const target = rc(r, c);
            const p = board[target];
            if (p === EMPTY) { push(sq, target); }
            else {
              if (colorOf(p) !== color) push(sq, target);
              break;
            }
            r += dr; c += dc;
          }
        }
        break;
      case CANNON:
        for (const [dr, dc] of ORTHO) {
          let r = row + dr, c = col + dc, hasScreen = false;
          while (inBoard(r, c)) {
            const target = rc(r, c);
            const p = board[target];
            if (!hasScreen) {
              if (p === EMPTY) push(sq, target);
              else hasScreen = true;
            } else if (p !== EMPTY) {
              if (colorOf(p) !== color) push(sq, target); // 隔山打牛
              break;
            }
            r += dr; c += dc;
          }
        }
        break;
      case SOLDIER: {
        const r = row + forward;
        if (inBoard(r, col)) push(sq, rc(r, col));
        if (crossedRiver(color, row)) {
          for (const dc of [-1, 1]) {
            const c = col + dc;
            if (inBoard(row, c)) push(sq, rc(row, c));
          }
        }
        break;
      }
    }
  }
  return moves;
}

/** 合法走法：走完后己方将帅不能被将 */
export function legalMoves(board: Board, color: Color): Move[] {
  const result: Move[] = [];
  for (const move of pseudoMoves(board, color)) {
    const captured = board[move.to];
    board[move.to] = board[move.from];
    board[move.from] = EMPTY;
    const ok = !inCheck(board, color);
    board[move.from] = board[move.to];
    board[move.to] = captured;
    if (ok) result.push(move);
  }
  return result;
}

export function hasLegalMove(board: Board, color: Color): boolean {
  for (const move of pseudoMoves(board, color)) {
    const captured = board[move.to];
    board[move.to] = board[move.from];
    board[move.from] = EMPTY;
    const ok = !inCheck(board, color);
    board[move.from] = board[move.to];
    board[move.to] = captured;
    if (ok) return true;
  }
  return false;
}

/** 中国象棋中困毙同样判负 */
export function gameStatus(board: Board, side: Color, halfmoveClock = 0): GameResult {
  if (hasLegalMove(board, side)) {
    if (halfmoveClock >= 120) return { over: true, winner: null, reason: 'draw' };
    return { over: false, winner: null, reason: '' };
  }
  return { over: true, winner: opposite(side), reason: inCheck(board, side) ? 'checkmate' : 'stalemate' };
}

/** 走法转中文记谱（简易）：车二进一等 */
export function moveToChinese(board: Board, move: Move): string {
  const piece = board[move.from];
  const name = ({ 1: '帅', 2: '仕', 3: '相', 4: '马', 5: '车', 6: '炮', 7: '兵',
    9: '将', 10: '士', 11: '象', 12: '马', 13: '车', 14: '炮', 15: '卒' } as Record<number, string>)[piece] ?? '?';
  const color = colorOf(piece);
  const fromCol = colOf(move.from), toCol = colOf(move.to);
  const num = color === RED ? 9 - fromCol : fromCol + 1; // 红方从右往左数
  const cn = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
  const dr = rowOf(move.to) - rowOf(move.from);
  const verb = dr === 0 ? '平' : (color === RED ? (dr < 0 ? '进' : '退') : (dr > 0 ? '进' : '退'));
  const target = verb === '平' ? cn[color === RED ? 9 - toCol : toCol]
    : cn[color === RED ? 9 - toCol : toCol];
  return `${name}${num}${verb}${target}`;
}

export const moveKey = (m: Move): number => m.from * 90 + m.to;
