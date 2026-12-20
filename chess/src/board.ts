import {
  BLACK, Board, Color, EMPTY, Move, RED, opposite, rc, rowOf,
} from './types.js';

const LETTERS = 'KABNRCP';
const LETTER_TO_TYPE: Record<string, number> = { K: 1, A: 2, B: 3, N: 4, R: 5, C: 6, P: 7 };

/** 初始局面：row0 为黑方底线，row9 为红方底线 */
export function initialBoard(): Board {
  const b = new Uint8Array(90);
  const back = [5, 4, 3, 2, 1, 2, 3, 4, 5]; // 车马象士将士象马车（红）
  for (let col = 0; col < 9; col++) {
    b[rc(0, col)] = back[col] + 8;          // 黑方底线
    b[rc(9, col)] = back[col];              // 红方底线
  }
  b[rc(2, 1)] = 14; b[rc(2, 7)] = 14;       // 黑炮
  b[rc(7, 1)] = 6;  b[rc(7, 7)] = 6;        // 红炮
  for (const col of [0, 2, 4, 6, 8]) {
    b[rc(3, col)] = 15;                     // 黑卒
    b[rc(6, col)] = 7;                      // 红兵
  }
  return b;
}

/** 从简化的象棋 FEN 还原局面，例如 "rnbakabnr/..." 大写红、小写黑，末段 w/b */
export function fromFen(fen: string): { board: Board; side: Color } {
  const [placement, active = 'w'] = fen.trim().split(/\s+/);
  const board = new Uint8Array(90);
  const rows = placement.split('/');
  if (rows.length !== 10) throw new Error(`非法 FEN（应有 10 行）：${fen}`);
  rows.forEach((rowText, row) => {
    let col = 0;
    for (const ch of rowText) {
      if (/^[1-9]$/.test(ch)) { col += Number(ch); continue; }
      const upper = ch.toUpperCase();
      const type = LETTER_TO_TYPE[upper];
      if (!type || col > 8) throw new Error(`非法 FEN 字符：${ch}`);
      board[rc(row, col)] = ch === upper ? type : type + 8;
      col++;
    }
  });
  return { board, side: active === 'b' ? BLACK : RED };
}

/** 导出 FEN，便于测试与调试 */
export function toFen(board: Board, side: Color = RED): string {
  const rows: string[] = [];
  for (let row = 0; row < 10; row++) {
    let text = '', empty = 0;
    for (let col = 0; col < 9; col++) {
      const p = board[rc(row, col)];
      if (p === EMPTY) { empty++; continue; }
      if (empty) { text += empty; empty = 0; }
      const ch = LETTERS[(p & 7) - 1];
      text += (p >> 3) === RED ? ch : ch.toLowerCase();
    }
    if (empty) text += empty;
    rows.push(text);
  }
  return `${rows.join('/')} ${side === RED ? 'w' : 'b'}`;
}

export function findKing(board: Board, color: Color): number {
  const king = color === RED ? 1 : 9;
  return board.indexOf(king);
}

/** 将两个将帅在同一直线上且中间无遮挡视为“照面” */
export function kingsFacing(board: Board): boolean {
  const redKing = findKing(board, RED);
  const blackKing = findKing(board, BLACK);
  if (redKing < 0 || blackKing < 0) return false;
  if (redKing % 9 !== blackKing % 9) return false;
  const from = Math.min(redKing, blackKing) + 9;
  const to = Math.max(redKing, blackKing);
  for (let sq = from; sq < to; sq += 9) if (board[sq] !== EMPTY) return false;
  return true;
}

/** 就地落子/撤销，返回被吃子，供搜索高频调用 */
export function doMove(board: Board, move: Move): number {
  const captured = board[move.to];
  board[move.to] = board[move.from];
  board[move.from] = EMPTY;
  return captured;
}

export function undoMove(board: Board, move: Move, captured: number): void {
  board[move.from] = board[move.to];
  board[move.to] = captured;
}

/** 判断某方棋子是否攻击目标格（含飞将）。用于将军判定，比生成全部走法更快。 */
export function isSquareAttacked(board: Board, target: number, by: Color): boolean {
  const tRow = rowOf(target), tCol = target % 9;

  // 车 / 将（直线）
  const rook = by === RED ? 5 : 13;
  const king = by === RED ? 1 : 9;
  const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  for (const [dr, dc] of dirs) {
    let r = tRow + dr, c = tCol + dc, screen = false;
    while (r >= 0 && r < 10 && c >= 0 && c < 9) {
      const p = board[rc(r, c)];
      if (!screen) {
        if (p !== EMPTY) {
          if (p === rook) return true;
          if (p === king && !screen) return true; // 将帅照面也算攻击
          screen = true;
        }
      } else {
        if (p !== EMPTY) {
          const cannon = by === RED ? 6 : 14;
          if (p === cannon) return true; // 炮隔一子吃
          break;
        }
      }
      r += dr; c += dc;
    }
  }

  // 马（蹩马腿）
  const horse = by === RED ? 4 : 12;
  const horseMoves: [number, number, number, number][] = [
    [-2, -1, -1, 0], [-2, 1, -1, 0], [2, -1, 1, 0], [2, 1, 1, 0],
    [-1, -2, 0, -1], [1, -2, 0, -1], [-1, 2, 0, 1], [1, 2, 0, 1],
  ];
  for (const [dr, dc, lr, lc] of horseMoves) {
    const r = tRow + dr, c = tCol + dc;
    if (r < 0 || r > 9 || c < 0 || c > 8) continue;
    if (board[rc(tRow + lr, tCol + lc)] !== EMPTY) continue;
    if (board[rc(r, c)] === horse) return true;
  }

  // 兵/卒
  const soldier = by === RED ? 7 : 15;
  const forward = by === RED ? -1 : 1; // 从目标格反推：红兵从下往上打
  const sr = tRow - forward;
  if (sr >= 0 && sr < 10 && board[rc(sr, tCol)] === soldier) return true;
  const crossed = by === RED ? tRow <= 4 : tRow >= 5;
  if (crossed) {
    for (const dc of [-1, 1]) {
      const c = tCol + dc;
      if (c >= 0 && c < 9 && board[rc(tRow, c)] === soldier) return true;
    }
  }

  // 士 / 象 / 帅（斜向贴身）
  const advisor = by === RED ? 2 : 10;
  const elephant = by === RED ? 3 : 11;
  for (const dr of [-1, 1]) {
    for (const dc of [-1, 1]) {
      const r = tRow + dr, c = tCol + dc;
      if (r < 0 || r > 9 || c < 0 || c > 8) continue;
      const p = board[rc(r, c)];
      if (p === advisor || p === king) return true;
      const er = tRow + dr * 2, ec = tCol + dc * 2;
      if (er < 0 || er > 9 || ec < 0 || ec > 8) continue;
      if (board[rc(tRow + dr, tCol + dc)] === EMPTY && board[rc(er, ec)] === elephant) return true;
    }
  }
  return false;
}

export function inCheck(board: Board, color: Color): boolean {
  const kingSq = findKing(board, color);
  if (kingSq < 0) return true; // 将帅被吃即视为失败
  if (kingsFacing(board)) return true;
  return isSquareAttacked(board, kingSq, opposite(color));
}
