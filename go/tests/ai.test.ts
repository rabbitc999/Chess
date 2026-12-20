import { describe, expect, it } from 'vitest';
import { chooseMoveSync, currentWeights, levelLabel } from '../src/ai.js';
import { BLACK, emptyBoard, idx } from '../src/types.js';

describe('围棋 AI', () => {
  it('加载 8 维训练权重', () => {
    expect(currentWeights()).toHaveLength(8);
  });

  it('相同种子给出相同走法', () => {
    const board = emptyBoard();
    board[idx(9, 9)] = BLACK;
    const a = chooseMoveSync(board, 2, 'medium', 1234, 0);
    const b = chooseMoveSync(board, 2, 'medium', 1234, 0);
    expect(a.pos).toBe(b.pos);
    expect(a.score).toBe(b.score);
  });

  it('困难档评估节点不少于简单档', () => {
    const board = emptyBoard();
    const easy = chooseMoveSync(board, BLACK, 'easy', 7, 0);
    const hard = chooseMoveSync(board, BLACK, 'hard', 7, 0);
    expect(hard.nodes).toBeGreaterThanOrEqual(easy.nodes);
  });

  it('走法合法且非空', () => {
    const r = chooseMoveSync(emptyBoard(), BLACK, 'hard', 99, 0);
    expect(r.pos).toBeGreaterThanOrEqual(0);
    expect(r.pos).toBeLessThan(361);
  });

  it('难度标签', () => {
    expect(levelLabel('easy')).toBe('简单');
    expect(levelLabel('hard')).toBe('困难');
  });
});
