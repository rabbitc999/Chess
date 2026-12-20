import { describe, expect, it } from 'vitest';
import { chooseMoveSync, currentWeights, TOP_K, SEARCH_DEPTH } from '../src/ai.js';
import { BLACK, emptyBoard, idx } from '../src/types.js';

describe('围棋 AI', () => {
  it('加载 8 维训练权重', () => {
    expect(currentWeights()).toHaveLength(8);
  });

  it('统一最强选点配置（无难度分档）', () => {
    expect(TOP_K).toBe(1);
    expect(SEARCH_DEPTH).toBe(5);
  });

  it('相同局面给出确定性走法（无噪声、无随机采样）', () => {
    const board = emptyBoard();
    board[idx(9, 9)] = BLACK;
    const a = chooseMoveSync(board, 2);
    const b = chooseMoveSync(board, 2);
    expect(a.pos).toBe(b.pos);
    expect(a.score).toBe(b.score);
  });

  it('走法合法且非空', () => {
    const r = chooseMoveSync(emptyBoard(), BLACK);
    expect(r.pos).toBeGreaterThanOrEqual(0);
    expect(r.pos).toBeLessThan(361);
  });
});
