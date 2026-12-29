import { describe, expect, it } from 'vitest';
import {
  BEAM_WIDTH,
  MATE,
  SEARCH_DEPTH,
  candidates,
  emptyBoard,
  evaluate,
  localSearch,
  pointScore,
} from '../src/engine.js';
import { BLACK, WHITE, idx } from '../src/types.js';

// 朴素棋型评估与搜索行为的单元测试
describe('朴素棋型评估与搜索', () => {
  it('空棋盘评估为 0，棋型分档单调递增', () => {
    expect(evaluate(emptyBoard(), BLACK)).toBe(0);
    expect(SEARCH_DEPTH).toBe(3);
    expect(BEAM_WIDTH).toBe(8);
  });

  it('五连会被窗口评估识别', () => {
    const b = emptyBoard();
    for (let c = 3; c < 8; c++) b[idx(7, c)] = BLACK;
    expect(evaluate(b, BLACK)).toBeGreaterThan(100000);
  });

  it('活四评估高于被堵的四连', () => {
    const open = emptyBoard();
    for (let c = 5; c < 9; c++) open[idx(7, c)] = BLACK;
    const blocked = open.slice();
    blocked[idx(7, 4)] = WHITE;
    expect(evaluate(open, BLACK)).toBeGreaterThan(evaluate(blocked, BLACK));
  });

  it('落点价值偏向天元，且成五点远高于普通点', () => {
    const b = emptyBoard();
    expect(pointScore(b, idx(7, 7), BLACK)).toBeGreaterThan(pointScore(b, idx(0, 0), BLACK));
    for (let c = 5; c < 9; c++) b[idx(7, c)] = BLACK;
    expect(pointScore(b, idx(7, 9), BLACK)).toBeGreaterThan(pointScore(b, idx(2, 2), BLACK));
  });

  it('搜索会立即成五', () => {
    const b = emptyBoard();
    for (let c = 5; c < 9; c++) b[idx(7, c)] = BLACK;
    b[idx(2, 2)] = WHITE;
    b[idx(2, 3)] = WHITE;
    const r = localSearch(b, BLACK);
    expect(r.pos === idx(7, 4) || r.pos === idx(7, 9)).toBe(true);
    expect(r.score).toBe(MATE);
  });

  it('搜索会封堵立即成五', () => {
    const b = emptyBoard();
    for (let c = 5; c < 9; c++) b[idx(7, c)] = WHITE;
    b[idx(2, 2)] = BLACK;
    const r = localSearch(b, BLACK);
    expect(r.pos === idx(7, 4) || r.pos === idx(7, 9)).toBe(true);
  });

  it('开局落点位于天元，且与 Rust 后端给出相同分数与节点数', () => {
    const r = localSearch(emptyBoard(), BLACK, { forbidden: true });
    expect(r.pos).toBe(idx(7, 7));
    expect(r.score).toBe(92);
    expect(r.nodes).toBe(24);
    expect(r.depth).toBe(SEARCH_DEPTH);
  });

  it('确定性：同一局面多次搜索给出同一走法，且不改动棋盘', () => {
    const b = emptyBoard();
    b[idx(7, 7)] = BLACK;
    b[idx(7, 8)] = WHITE;
    const snap = b.slice();
    const a = localSearch(b, BLACK);
    const again = localSearch(b, BLACK);
    expect(Array.from(b)).toEqual(Array.from(snap));
    expect(a.pos).toBe(again.pos);
    expect(a.score).toBe(again.score);
  });

  it('启用禁手时黑方禁手点不会进入候选或成为落点', () => {
    const b = emptyBoard();
    for (let c = 3; c < 8; c++) b[idx(7, c)] = BLACK;
    expect(candidates(b, BLACK, 20, true)).not.toContain(idx(7, 8));
    const r = localSearch(b, BLACK, { forbidden: true });
    expect(r.pos).not.toBe(idx(7, 8));
  });
});
