import {
  BLACK, Board, Color, EMPTY, Move, RED, opposite, rc, rowOf,
} from './types.js';

/** FEN 字母与棋子类型的对应；顺序即类型编码 1~7（帅仕相马车炮兵）。 */
const LETTERS = 'KABNRCP';
/** FEN 字母 -> 类型编码的反向表；解析 FEN 时用它避免分支判断。 */
const LETTER_TO_TYPE: Record<string, number> = { K: 1, A: 2, B: 3, N: 4, R: 5, C: 6, P: 7 };

/**
 * 初始局面：row0 为黑方底线，row9 为红方底线。
 * 棋子编码 = 类型(1~7) + 8×颜色，黑方在类型上加 8；兵/炮只放在可走的位置上。
 * @returns 32 子就位的 Uint8Array(90) 棋盘
 */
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

/**
 * 从简化的象棋 FEN 还原局面，例如 "rnbakabnr/..."：大写红、小写黑，末段 w/b 表示走方。
 * 数字表示连续空格；每行列数不得超过 9，多余字符视为非法 FEN。
 * @param fen 10 行棋子分布 + 走方的 FEN 字符串
 * @returns 棋盘与轮到走棋的一方
 */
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

/**
 * 导出 FEN，便于测试与调试，也是发给 Rust 后端的协议格式。
 * 用 `p & 7` 取类型字母、`p >> 3` 决定大小写，连续空格压缩为数字。
 * @param board 待导出的棋盘
 * @param side 写进 FEN 末段的走方，默认红方
 * @returns 与 fromFen 可逆的 FEN 字符串
 */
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

/**
 * 查找将帅所在格：将/帅类型固定为 1，红 1、黑 9（即 1 + 8）。
 * @param board 当前棋盘
 * @param color 要查找的一方
 * @returns 将帅的格索引；被吃掉时为 -1
 */
export function findKing(board: Board, color: Color): number {
  const king = color === RED ? 1 : 9;
  return board.indexOf(king);
}

/**
 * 将两个将帅在同一直线上且中间无遮挡视为“照面”——按规则双方都算被将。
 * 只允许同列（% 9 相等），然后沿列以 9 为步长检查中间是否有子。
 * @param board 当前棋盘
 * @returns 是否形成照面
 */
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

/**
 * 就地落子并返回被吃子，供搜索高频调用：不复制棋盘，靠配对调用 undoMove 复原。
 * @param board 会被原地修改的棋盘
 * @param move 要执行的走法（capture 字段只作记录，不参与落子）
 * @returns 目标格原本的棋子编码，撤销时原样放回
 */
export function doMove(board: Board, move: Move): number {
  const captured = board[move.to];
  board[move.to] = board[move.from];
  board[move.from] = EMPTY;
  return captured;
}

/**
 * 撤销 doMove：把起点恢复为刚落下的棋子，终点恢复为被吃子（可能为空）。
 * @param board 待复原的棋盘
 * @param move 刚才执行的走法
 * @param captured doMove 返回的被吃子编码
 */
export function undoMove(board: Board, move: Move, captured: number): void {
  board[move.from] = board[move.to];
  board[move.to] = captured;
}

/**
 * 判断某方棋子是否攻击目标格（含飞将）。用于将军判定，比生成全部走法更快。
 * 从目标格反向扫描：直线方向先遇到的一子可能是车/将，隔一子后遇到的才可能是炮；
 * 马需检查蹩马腿，兵需检查是否过河，士/象/帅只做贴身或田字中心的检查。
 * @param board 当前棋盘
 * @param target 被攻击的目标格
 * @param by 攻击方
 * @returns 该格是否受到攻击
 */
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

/**
 * 判断某方是否被将：将帅被吃或照面直接判将，否则检查对方是否攻击将帅所在格。
 * @param board 当前棋盘
 * @param color 被检查的一方
 * @returns 该方是否正处于被将状态
 */
export function inCheck(board: Board, color: Color): boolean {
  const kingSq = findKing(board, color);
  if (kingSq < 0) return true; // 将帅被吃即视为失败
  if (kingsFacing(board)) return true;
  return isSquareAttacked(board, kingSq, opposite(color));
}
