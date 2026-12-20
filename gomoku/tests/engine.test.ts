import { describe, expect, it } from 'vitest';
import { WEIGHTS } from '../src/ai.js';
import { emptyBoard, evaluate, extractOne, localSearch } from '../src/engine.js';
import { BLACK, WHITE, idx } from '../src/types.js';

describe('评估与搜索', () => {
  it('权重包含 16 维且五连权重最高', () => {
    expect(WEIGHTS.length).toBe(16);
    expect(WEIGHTS[0]).toBeGreaterThan(WEIGHTS[1]);
    expect(WEIGHTS[8]).toBeLessThan(0);
  });

  it('五连会被特征提取识别', () => {
    const b = emptyBoard();
    for (let c = 3; c < 8; c++) b[idx(7, c)] = BLACK;
    expect(extractOne(b, BLACK)[0]).toBeGreaterThanOrEqual(1);
  });

  it('活四评估高于被堵的四连', () => {
    const open = emptyBoard();
    for (let c = 5; c < 9; c++) open[idx(7, c)] = BLACK;
    const blocked = open.slice();
    blocked[idx(7, 4)] = WHITE;
    expect(evaluate(open, BLACK, WEIGHTS)).toBeGreaterThan(evaluate(blocked, BLACK, WEIGHTS));
  });

  it('搜索会立即成五', () => {
    const b = emptyBoard();
    for (let c = 5; c < 9; c++) b[idx(7, c)] = BLACK;
    b[idx(2, 2)] = WHITE;
    b[idx(2, 3)] = WHITE;
    const r = localSearch(b, BLACK, WEIGHTS, 2, 0);
    expect(r.pos === idx(7, 4) || r.pos === idx(7, 9)).toBe(true);
  });

  it('搜索会封堵立即成五', () => {
    const b = emptyBoard();
    for (let c = 5; c < 9; c++) b[idx(7, c)] = WHITE;
    b[idx(2, 2)] = BLACK;
    const r = localSearch(b, BLACK, WEIGHTS, 2, 0);
    expect(r.pos === idx(7, 4) || r.pos === idx(7, 9)).toBe(true);
  });

  it('开局落点位于中心区域', () => {
    const r = localSearch(emptyBoard(), BLACK, WEIGHTS, 2, 0);
    expect(r.pos).toBe(idx(7, 7));
  });

  it('相同种子可复现，不同种子在噪声下能产生不同走法', () => {
    // 构造中心对称的开放局面，让前 4 名候选分数接近，便于噪声改变选点
    const b = emptyBoard();
    b[idx(7, 7)] = BLACK;
    b[idx(7, 8)] = WHITE;
    const a = localSearch(b, BLACK, WEIGHTS, 1, 1.0, 123);
    const again = localSearch(b, BLACK, WEIGHTS, 1, 1.0, 123);
    expect(a.pos).toBe(again.pos); // 同种子必须一致

    const seen = new Set<number>();
    for (let s = 1; s <= 24; s++) seen.add(localSearch(b, BLACK, WEIGHTS, 1, 1.0, s * 2654435761).pos);
    expect(seen.size).toBeGreaterThan(1); // 不同种子应走出不同点
  });

  it('AI 对战节奏控制在解禁前不会提前成五', () => {
    const b = emptyBoard();
    for (let c = 5; c < 9; c++) b[idx(7, c)] = BLACK;
    b[idx(2, 2)] = WHITE;
    const early = localSearch(b, BLACK, WEIGHTS, 2, 0, 1, {
      aiOnly: true, ply: 10, minWinPly: 50, targetWinPly: 80,
    });
    expect(early.pos === idx(7, 4) || early.pos === idx(7, 9)).toBe(false);
    const late = localSearch(b, BLACK, WEIGHTS, 2, 0, 1, {
      aiOnly: true, ply: 80, minWinPly: 50, targetWinPly: 80,
    });
    expect(late.pos === idx(7, 4) || late.pos === idx(7, 9)).toBe(true);
  });

  it('零噪声时种子不影响走法（确定性最优）', () => {
    const b = emptyBoard();
    b[idx(7, 7)] = BLACK;
    const a = localSearch(b, BLACK, WEIGHTS, 2, 0, 111);
    const z = localSearch(b, BLACK, WEIGHTS, 2, 0, 999);
    expect(a.pos).toBe(z.pos);
  });
});
