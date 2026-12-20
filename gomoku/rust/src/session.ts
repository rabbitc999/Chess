import { BLACK, Color, WHITE } from './types.js';

/** 走了 n 手后轮到谁：开局永远黑棋先手 */
export function sideAfterMoves(n: number): Color {
  return n % 2 === 0 ? BLACK : WHITE;
}

/**
 * 悔棋时应弹出的手数：
 * - 正在对局：弹掉「玩家最后一手 + AI 应手」共 2 手
 * - 已结束：若是玩家赢（最后一手是玩家下的）只弹 1 手，否则仍弹 2 手
 */
export function undoCount(player: Color, historyLength: number, finished: boolean, winner: Color | 0 | null): number {
  const count = !finished ? 2 : winner === player ? 1 : 2;
  return Math.min(count, historyLength);
}

/** 状态文案：区分玩家与 AI */
export function winnerLabel(winner: Color | 0, player: Color): string {
  if (winner === 0) return '和棋：棋盘已满';
  const who = winner === player ? '你' : 'AI';
  return `${winner === BLACK ? '黑棋' : '白棋'}（${who}）获胜`;
}

/** AI 对战终局结果文案（双方都是 AI）：谁赢了 / 和棋 */
export function resultSummary(winner: Color | 0, plies: number): string {
  const result = winner === 0
    ? '和棋：棋盘已满'
    : `${winner === BLACK ? '黑棋' : '白棋'}（AI）获胜`;
  return `${result} · 共 ${plies} 手`;
}
