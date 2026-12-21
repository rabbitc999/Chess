// 浏览器内置 AI 的回归测试：验证权重配置、搜索确定性与走法合法性
import { describe, expect, it } from 'vitest';
import { chooseMoveSync, currentWeights, TOP_K, SEARCH_DEPTH } from '../src/ai.js';
import { BLACK, emptyBoard, idx } from '../src/types.js';

describe('围棋 AI', () => {
  /** 权重文件应提供与特征维度一致的 8 个线性系数 */
  it('加载 8 维训练权重', () => {
    expect(currentWeights()).toHaveLength(8);
  });

  /** 选点配置为 topK=1、5 层搜索，不再按难度分档 */
  it('统一最强选点配置（无难度分档）', () => {
    expect(TOP_K).toBe(1);
    expect(SEARCH_DEPTH).toBe(5);
  });

  /** 同一局面重复搜索应得到完全相同的落点和分数，确保无隐藏随机性 */
  it('相同局面给出确定性走法（无噪声、无随机采样）', () => {
    const board = emptyBoard();
    board[idx(9, 9)] = BLACK;
    const a = chooseMoveSync(board, 2);
    const b = chooseMoveSync(board, 2);
    expect(a.pos).toBe(b.pos);
    expect(a.score).toBe(b.score);
  });

  /** 空棋盘上必须给出一个合法索引，而不是 PASS 或越界值 */
  it('走法合法且非空', () => {
    const r = chooseMoveSync(emptyBoard(), BLACK);
    expect(r.pos).toBeGreaterThanOrEqual(0);
    expect(r.pos).toBeLessThan(361);
  });
});
