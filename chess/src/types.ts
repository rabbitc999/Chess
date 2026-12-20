/** 红方 = 0，黑方 = 1 */
export const RED = 0 as const;
export const BLACK = 1 as const;
export type Color = typeof RED | typeof BLACK;

export const EMPTY = 0;

/** 棋子类型（1~7），红子编码为 1~7，黑子编码为 9~15 */
export const KING = 1;
export const ADVISOR = 2;
export const ELEPHANT = 3;
export const HORSE = 4;
export const ROOK = 5;
export const CANNON = 6;
export const SOLDIER = 7;
export type PieceType = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export const PIECE_NAMES: Record<number, string> = {
  [RED + KING]: '帅', [RED + ADVISOR]: '仕', [RED + ELEPHANT]: '相',
  [RED + HORSE]: '马', [RED + ROOK]: '车', [RED + CANNON]: '炮', [RED + SOLDIER]: '兵',
  [BLACK * 8 + KING]: '将', [BLACK * 8 + ADVISOR]: '士', [BLACK * 8 + ELEPHANT]: '象',
  [BLACK * 8 + HORSE]: '马', [BLACK * 8 + ROOK]: '车', [BLACK * 8 + CANNON]: '炮', [BLACK * 8 + SOLDIER]: '卒',
};

export type Board = Uint8Array;

export interface Move {
  from: number;
  to: number;
  /** 被吃掉的棋子编码，0 表示未吃子 */
  capture: number;
}

export type GameResult = {
  over: boolean;
  /** null 表示和棋，否则为胜方颜色 */
  winner: Color | null;
  reason: 'checkmate' | 'stalemate' | 'draw' | '';
};

export const opposite = (c: Color): Color => (c === RED ? BLACK : RED);
export const colorOf = (piece: number): Color => (piece === EMPTY ? RED : ((piece >> 3) as Color));
export const typeOf = (piece: number): PieceType => (piece & 7) as PieceType;
export const makePiece = (color: Color, type: PieceType): number => (color === RED ? type : type + 8);
export const inBoard = (row: number, col: number): boolean =>
  row >= 0 && row < 10 && col >= 0 && col < 9;
export const rc = (row: number, col: number): number => row * 9 + col;
export const rowOf = (sq: number): number => (sq / 9) | 0;
export const colOf = (sq: number): number => sq % 9;

/** 九宫范围：黑方 row 0~2，红方 row 7~9，col 均为 3~5 */
export function inPalace(color: Color, row: number, col: number): boolean {
  return col >= 3 && col <= 5 && (color === BLACK ? (row >= 0 && row <= 2) : (row >= 7 && row <= 9));
}

/** 是否已过河。红方过河 row<=4，黑方过河 row>=5 */
export function crossedRiver(color: Color, row: number): boolean {
  return color === RED ? row <= 4 : row >= 5;
}
