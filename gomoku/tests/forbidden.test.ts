import { describe, expect, it } from 'vitest';
import { forbiddenKind, isForbidden } from '../src/forbidden.js';
import { BLACK, WHITE, idx } from '../src/types.js';
import { emptyBoard } from '../src/engine.js';

// 黑方长连、双四、双三禁手判定的单元测试
describe('五子棋禁手', () => {
  it('黑方长连禁手，白方长连合法', () => {
    const board = emptyBoard();
    for (const c of [3, 4, 5, 6, 7]) board[idx(7, c)] = BLACK;
    expect(forbiddenKind(board, idx(7, 8), BLACK)).toBe('overline');
    expect(forbiddenKind(board, idx(7, 8), WHITE)).toBeNull();
  });

  it('黑方双四禁手', () => {
    const board = emptyBoard();
    for (const p of [
      idx(7, 5), idx(7, 6), idx(7, 8),
      idx(5, 7), idx(6, 7), idx(8, 7),
    ]) board[p] = BLACK;
    expect(forbiddenKind(board, idx(7, 7), BLACK)).toBe('double-four');
  });

  it('黑方双三禁手', () => {
    const board = emptyBoard();
    for (const p of [idx(7, 6), idx(7, 8), idx(6, 7), idx(8, 7)]) board[p] = BLACK;
    expect(forbiddenKind(board, idx(7, 7), BLACK)).toBe('double-three');
  });

  it('普通活三不是禁手', () => {
    const board = emptyBoard();
    board[idx(7, 6)] = BLACK;
    board[idx(7, 8)] = BLACK;
    expect(isForbidden(board, idx(7, 7), BLACK)).toBe(false);
  });

  it('已占用位置不判禁手', () => {
    const board = emptyBoard();
    board[idx(7, 7)] = BLACK;
    expect(forbiddenKind(board, idx(7, 7), BLACK)).toBeNull();
  });
});
