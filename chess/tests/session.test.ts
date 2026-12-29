import { describe, expect, it } from 'vitest';
import { sideAfterMoves, undoCount, winnerLabel } from '../src/session.js';
import { BLACK, RED } from '../src/types.js';

describe('对局会话流程（红先）', () => {
  /** 红方先手，手数每增加 1 交换一次走方。 */
  it('红棋先手，交替落子', () => {
    expect(sideAfterMoves(0)).toBe(RED);
    expect(sideAfterMoves(1)).toBe(BLACK);
    expect(sideAfterMoves(2)).toBe(RED);
  });

  /** 对局未结束的人机模式应回退「玩家一手 + AI 应手」共两手。 */
  it('对局中悔棋弹两手，人机模式', () => {
    expect(undoCount(RED, 6, false, null)).toBe(2);
    expect(undoCount(BLACK, 5, false, null)).toBe(2);
  });

  /** 玩家赢时只撤自己的最后一手，AI 赢时仍需撤两手回到玩家回合。 */
  it('玩家获胜只悔一手，AI 获胜悔两手', () => {
    expect(undoCount(RED, 7, true, RED)).toBe(1);
    expect(undoCount(RED, 8, true, BLACK)).toBe(2);
  });

  /** AI 对战固定撤两手，但历史不足时用历史长度截断。 */
  it('AI 对战模式固定悔两手，且不超过历史长度', () => {
    expect(undoCount(null, 8, false, null)).toBe(2);
    expect(undoCount(null, 1, false, null)).toBe(1);
  });

  /** 胜负文案只写胜方颜色与结束原因，不带「你 / AI」括号，和棋单独显示。 */
  it('胜负文案只写胜方颜色与结束原因', () => {
    expect(winnerLabel(RED, RED, 'checkmate')).toBe('红方获胜 · 将死');
    expect(winnerLabel(BLACK, RED, 'stalemate')).toBe('黑方获胜 · 困毙');
    expect(winnerLabel(RED, null, 'checkmate')).toBe('红方获胜 · 将死');
    expect(winnerLabel(null, RED, 'draw')).toBe('和棋（自然限着）');
  });
});
