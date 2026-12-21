import { BLACK, Color, WHITE } from './types.js';

/**
 * 走了 n 手后轮到谁：开局永远黑棋先手，之后黑白交替。
 * @param n 已走手数
 * @returns 当前应落子的颜色
 */
export function sideAfterMoves(n: number): Color {
  return n % 2 === 0 ? BLACK : WHITE;
}

/**
 * 悔棋时应弹出的手数：
 * - 正在对局：弹掉「玩家最后一手 + AI 应手」共 2 手
 * - 已结束：若是玩家赢（最后一手是玩家下的）只弹 1 手，否则仍弹 2 手
 * 最后用 historyLength 截断，避免弹出超过实际手数。
 * @param player 玩家执子颜色
 * @param historyLength 当前历史手数
 * @param finished 对局是否已结束
 * @param winner 胜方，0 为和棋，null 为未分胜负
 * @returns 应弹出的手数
 */
export function undoCount(player: Color, historyLength: number, finished: boolean, winner: Color | 0 | null): number {
  const count = !finished ? 2 : winner === player ? 1 : 2;
  return Math.min(count, historyLength);
}

/**
 * 生成胜负状态文案，标明是"你"还是"AI"获胜（人机对战用）。
 * @param winner 胜方颜色，0 为和棋
 * @param player 玩家执子颜色
 * @returns 用于状态栏的中文文案
 */
export function winnerLabel(winner: Color | 0, player: Color): string {
  if (winner === 0) return '和棋：棋盘已满';
  const who = winner === player ? '你' : 'AI';
  return `${winner === BLACK ? '黑棋' : '白棋'}（${who}）获胜`;
}

/**
 * 生成 AI 对战终局结果文案（双方都是 AI）：胜方颜色 + 总手数。
 * @param winner 胜方颜色，0 为和棋
 * @param plies 本局总手数
 * @returns 用于状态栏的中文文案
 */
export function resultSummary(winner: Color | 0, plies: number): string {
  const result = winner === 0
    ? '和棋：棋盘已满'
    : `${winner === BLACK ? '黑棋' : '白棋'}（AI）获胜`;
  return `${result} · 共 ${plies} 手`;
}
