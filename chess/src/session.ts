import { BLACK, Color, RED } from './types.js';

/**
 * 走了 n 手后轮到谁：象棋红棋先手，所以偶数手后红走、奇数手后黑走。
 * @param n 已走的手数
 * @returns 当前应走的一方
 */
export function sideAfterMoves(n: number): Color {
  return n % 2 === 0 ? RED : BLACK;
}

/**
 * 悔棋应弹出的手数。
 * - 人机对战：弹掉「玩家最后一手 + AI 应手」共 2 手；若玩家刚获胜只弹 1 手
 * - AI 对战：固定弹 2 手（player 传 null）
 *
 * 最后再用历史长度截断，避免悔掉不存在的着法。
 * @param player 玩家执子颜色；null 表示双方都是 AI
 * @param historyLength 当前历史手数
 * @param finished 对局是否已结束
 * @param winner 胜方（和棋为 null）
 * @returns 实际应弹出的手数
 */
export function undoCount(player: Color | null, historyLength: number, finished: boolean, winner: Color | null): number {
  const count = !finished || player === null ? 2 : winner === player ? 1 : 2;
  return Math.min(count, historyLength);
}

/** 颜色到中文称呼，供胜负提示拼接。 */
const colorName = (c: Color): string => (c === RED ? '红方' : '黑方');

/**
 * 胜负文案：player 为 null 表示 AI 对战（双方都是 AI），此时获胜方统一写「AI」。
 * reason 里 stalemate 译作困毙、checkmate 译作将死、limit 为步数上限裁决。
 * @param winner 胜方；null 为和棋
 * @param player 玩家执子颜色；null 表示 AI 对战
 * @param reason 结束原因代码
 * @returns 展示在状态栏的中文文案
 */
export function winnerLabel(winner: Color | null, player: Color | null, reason: string): string {
  if (winner === null) return reason === 'draw' ? '和棋（自然限着）' : '和棋';
  const who = player === null ? 'AI' : winner === player ? '你' : 'AI';
  const how = reason === 'stalemate' ? '困毙' : reason === 'checkmate' ? '将死'
    : reason === 'limit' ? '步数上限裁决' : '';
  return `${colorName(winner)}（${who}）获胜${how ? ` · ${how}` : ''}`;
}
