// 棋盘基础工具测试：索引/坐标换算、邻居数量与常量约定
import { describe, expect, it } from 'vitest';
import { BLACK, EMPTY, N, PASS, emptyBoard, idx, neighbors, opposite, rc } from '../src/types.js';

describe('棋盘工具', () => {
  /** 标准棋盘应有 19×19 个交叉点且全部为空 */
  it('空棋盘为 361 个点', () => {
    const b = emptyBoard();
    expect(b).toHaveLength(N * N);
    expect(b.every(v => v === EMPTY)).toBe(true);
  });

  /** idx 与 rc 必须互逆，角点、星位与右下角都要覆盖 */
  it('坐标与索引互转', () => {
    for (const [r, c] of [[0, 0], [3, 9], [18, 18]] as [number, number][]) {
      expect(rc(idx(r, c))).toEqual([r, c]);
    }
  });

  /** 邻居数随位置变化：角 2、边 3、中 4；PASS 没有邻居 */
  it('邻居数量：角 2 / 边 3 / 中 4', () => {
    expect(neighbors(idx(0, 0))).toHaveLength(2);
    expect(neighbors(idx(0, 5))).toHaveLength(3);
    expect(neighbors(idx(9, 9))).toHaveLength(4);
    expect(neighbors(PASS)).toHaveLength(0);
  });

  /** 颜色交换与 PASS 哨兵值是与后端通信的协议约定 */
  it('执棋交换与常量', () => {
    expect(opposite(BLACK)).toBe(2);
    expect(PASS).toBe(-1);
  });
});
