import { describe, expect, it } from 'vitest';
import { BLACK, EMPTY, N, PASS, emptyBoard, idx, neighbors, opposite, rc } from '../src/types.js';

describe('棋盘工具', () => {
  it('空棋盘为 361 个点', () => {
    const b = emptyBoard();
    expect(b).toHaveLength(N * N);
    expect(b.every(v => v === EMPTY)).toBe(true);
  });

  it('坐标与索引互转', () => {
    for (const [r, c] of [[0, 0], [3, 9], [18, 18]] as [number, number][]) {
      expect(rc(idx(r, c))).toEqual([r, c]);
    }
  });

  it('邻居数量：角 2 / 边 3 / 中 4', () => {
    expect(neighbors(idx(0, 0))).toHaveLength(2);
    expect(neighbors(idx(0, 5))).toHaveLength(3);
    expect(neighbors(idx(9, 9))).toHaveLength(4);
    expect(neighbors(PASS)).toHaveLength(0);
  });

  it('执棋交换与常量', () => {
    expect(opposite(BLACK)).toBe(2);
    expect(PASS).toBe(-1);
  });
});
