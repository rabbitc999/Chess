import { describe, expect, it } from 'vitest';
import { sideAfterMoves, winnerLabel } from '../src/session.js';
import { BLACK, RED } from '../src/types.js';

describe('对局会话流程（红先）', () => {
  /** 红方先手，手数每增加 1 交换一次走方。 */
  it('红棋先手，交替落子', () => {
    expect(sideAfterMoves(0)).toBe(RED);
    expect(sideAfterMoves(1)).toBe(BLACK);
    expect(sideAfterMoves(2)).toBe(RED);
  });

  /** 胜负文案只写胜方颜色与结束原因，不带「你 / AI」括号，和棋单独显示。 */
  it('胜负文案只写胜方颜色与结束原因', () => {
    expect(winnerLabel(RED, RED, 'checkmate')).toBe('红方获胜 · 将死');
    expect(winnerLabel(BLACK, RED, 'stalemate')).toBe('黑方获胜 · 困毙');
    expect(winnerLabel(RED, null, 'checkmate')).toBe('红方获胜 · 将死');
    expect(winnerLabel(null, RED, 'draw')).toBe('和棋（自然限着）');
  });
});
