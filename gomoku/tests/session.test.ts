import { describe, expect, it } from 'vitest';
import { resultSummary, sideAfterMoves, undoCount, winnerLabel } from '../src/session.js';
import { BLACK, WHITE } from '../src/types.js';

// 行棋方交替、悔棋手数与胜负文案的单元测试
describe('对局流程', () => {
  it('第 0 手黑先，之后交替', () => {
    expect(sideAfterMoves(0)).toBe(BLACK);
    expect(sideAfterMoves(1)).toBe(WHITE);
    expect(sideAfterMoves(2)).toBe(BLACK);
  });

  it('对局中悔棋弹掉玩家与 AI 各一手', () => {
    expect(undoCount(BLACK, 4, false, null)).toBe(2);
    expect(undoCount(WHITE, 3, false, null)).toBe(2);
  });

  it('玩家获胜时只弹掉自己的最后一手', () => {
    expect(undoCount(BLACK, 5, true, BLACK)).toBe(1);
    expect(undoCount(WHITE, 4, true, WHITE)).toBe(1);
  });

  it('AI 获胜时仍弹掉两手', () => {
    expect(undoCount(BLACK, 4, true, WHITE)).toBe(2);
    expect(undoCount(WHITE, 5, true, BLACK)).toBe(2);
  });

  it('悔棋手数不超过已有手数', () => {
    expect(undoCount(WHITE, 1, false, null)).toBe(1);
  });

  it('胜负文案标明玩家或 AI', () => {
    expect(winnerLabel(BLACK, BLACK)).toBe('黑棋（你）获胜');
    expect(winnerLabel(WHITE, BLACK)).toBe('白棋（AI）获胜');
    expect(winnerLabel(0, WHITE)).toBe('和棋：棋盘已满');
  });

  it('AI 对战结果摘要含胜方与手数', () => {
    expect(resultSummary(BLACK, 45)).toBe('黑棋（AI）获胜 · 共 45 手');
    expect(resultSummary(WHITE, 60)).toContain('白棋');
    expect(resultSummary(0, 225)).toContain('和棋');
  });
});
