import { describe, expect, it } from 'vitest';
import { sideAfterMoves, undoCount, winnerLabel } from '../src/session.js';
import { BLACK, RED } from '../src/types.js';

describe('对局会话流程（红先）', () => {
  it('红棋先手，交替落子', () => {
    expect(sideAfterMoves(0)).toBe(RED);
    expect(sideAfterMoves(1)).toBe(BLACK);
    expect(sideAfterMoves(2)).toBe(RED);
  });

  it('对局中悔棋弹两手，人机模式', () => {
    expect(undoCount(RED, 6, false, null)).toBe(2);
    expect(undoCount(BLACK, 5, false, null)).toBe(2);
  });

  it('玩家获胜只悔一手，AI 获胜悔两手', () => {
    expect(undoCount(RED, 7, true, RED)).toBe(1);
    expect(undoCount(RED, 8, true, BLACK)).toBe(2);
  });

  it('AI 对战模式固定悔两手，且不超过历史长度', () => {
    expect(undoCount(null, 8, false, null)).toBe(2);
    expect(undoCount(null, 1, false, null)).toBe(1);
  });

  it('胜负文案区分玩家与 AI', () => {
    expect(winnerLabel(RED, RED, 'checkmate')).toContain('你');
    expect(winnerLabel(BLACK, RED, 'stalemate')).toContain('AI');
    expect(winnerLabel(RED, null, 'checkmate')).toContain('AI');
    expect(winnerLabel(null, RED, 'draw')).toContain('和棋');
  });
});
