import { describe, expect, it } from 'vitest';
import { boardWinner, emptyBoard, gameOver, winnerAt } from '../src/engine.js';
import { BLACK, WHITE, idx } from '../src/types.js';

// 棋盘创建、五连判定与终局判断的单元测试
describe('棋盘与胜负', () => {
  it('空棋盘没有胜方且未结束', () => {
    const b = emptyBoard();
    expect(boardWinner(b)).toBe(0);
    expect(gameOver(b)).toBeNull();
    expect(b.length).toBe(225);
  });

  it('四个方向都能判五连', () => {
    // 横、竖、正斜、反斜 four 方向各摆五子，验证 winnerAt 不漏方向
    const dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
    for (const [dr, dc] of dirs) {
      const b = emptyBoard();
      for (let k = 0; k < 5; k++) b[idx(7 + dr * k, 7 + dc * k)] = BLACK;
      expect(winnerAt(b, idx(7, 7), BLACK)).toBe(true);
      expect(boardWinner(b)).toBe(BLACK);
    }
  });

  it('四连不算赢，长连算赢', () => {
    const b = emptyBoard();
    for (let c = 5; c < 9; c++) b[idx(7, c)] = WHITE;
    expect(boardWinner(b)).toBe(0);
    b[idx(7, 9)] = WHITE;
    expect(boardWinner(b)).toBe(WHITE);
  });

  it('gameOver 接受最后落点并识别胜方', () => {
    const b = emptyBoard();
    for (let c = 5; c < 9; c++) b[idx(7, c)] = BLACK;
    const last = idx(7, 9);
    b[last] = BLACK;
    expect(gameOver(b, last)).toBe(BLACK);
  });
});
