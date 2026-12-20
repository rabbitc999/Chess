import { BLACK, Color, RED } from './types.js';

/** 走了 n 手后轮到谁：象棋红棋先手 */
export function sideAfterMoves(n: number): Color {
  return n % 2 === 0 ? RED : BLACK;
}

/**
 * 悔棋应弹出的手数。
 * - 人机对战：弹掉「玩家最后一手 + AI 应手」共 2 手；若玩家刚获胜只弹 1 手
 * - AI 对战：固定弹 2 手（player 传 null）
 */
export function undoCount(player: Color | null, historyLength: number, finished: boolean, winner: Color | null): number {
  const count = !finished || player === null ? 2 : winner === player ? 1 : 2;
  return Math.min(count, historyLength);
}

const colorName = (c: Color): string => (c === RED ? '红方' : '黑方');

/** 胜负文案：player 为 null 表示 AI 对战（双方都是 AI） */
export function winnerLabel(winner: Color | null, player: Color | null, reason: string): string {
  if (winner === null) return reason === 'draw' ? '和棋（自然限着）' : '和棋';
  const who = player === null ? 'AI' : winner === player ? '你' : 'AI';
  const how = reason === 'stalemate' ? '困毙' : reason === 'checkmate' ? '将死'
    : reason === 'limit' ? '步数上限裁决' : '';
  return `${colorName(winner)}（${who}）获胜${how ? ` · ${how}` : ''}`;
}
