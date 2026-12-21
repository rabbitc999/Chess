import { describe, expect, it } from 'vitest';
import { candidates, emptyBoard, isWinningMove, nearbyCells } from '../src/engine.js';
import { BLACK, WHITE, idx } from '../src/types.js';

// 候选落点生成与邻域筛选的单元测试
describe('候选点生成', () => {
  it('开局只考虑天元', () => {
    expect(candidates(emptyBoard(), BLACK, 10)).toEqual([idx(7, 7)]);
  });

  it('邻域只包含已有棋子附近的空点', () => {
    const b = emptyBoard();
    b[idx(0, 0)] = BLACK;
    const cells = nearbyCells(b);
    expect(cells).not.toContain(idx(0, 0));
    expect(cells).toContain(idx(2, 2));
    expect(cells).not.toContain(idx(7, 7));
  });

  it('成五点排在第一位', () => {
    const b = emptyBoard();
    for (let c = 5; c < 9; c++) b[idx(7, c)] = BLACK;
    b[idx(2, 2)] = WHITE;
    b[idx(2, 3)] = WHITE;
    const first = candidates(b, BLACK, 10)[0];
    expect(first === idx(7, 4) || first === idx(7, 9)).toBe(true);
    expect(isWinningMove(b, first, BLACK)).toBe(true);
  });

  it('优先封堵对方四连', () => {
    const b = emptyBoard();
    for (let c = 5; c < 9; c++) b[idx(7, c)] = WHITE;
    b[idx(2, 2)] = BLACK;
    const first = candidates(b, BLACK, 8)[0];
    expect(first === idx(7, 4) || first === idx(7, 9)).toBe(true);
  });

  it('不改动传入的棋盘', () => {
    const b = emptyBoard();
    for (let c = 5; c < 9; c++) b[idx(7, c)] = BLACK;
    const snap = b.slice();
    candidates(b, BLACK, 10);
    expect(Array.from(b)).toEqual(Array.from(snap));
  });
});
