import { describe, expect, it } from 'vitest';
import { evaluateNnue, parseNnue, FEATURES, L1 } from '../src/nnue';
import { trainedNnue } from '../src/ai';
import { emptyBoard, BLACK, WHITE } from '../src/types';

describe('围棋 NNUE 评估网络', () => {
  it('解析打包权重中的 nnue 字段', () => {
    const net = trainedNnue();
    expect(net).not.toBeNull();
    expect(net!.featureWeights.length).toBe(FEATURES * L1);
    expect(net!.featureBias.length).toBe(L1);
  });

  it('空棋盘评估接近 0', () => {
    const net = trainedNnue();
    if (!net) return;
    expect(Math.abs(evaluateNnue(emptyBoard(), BLACK, net))).toBeLessThan(2);
  });

  it('黑棋多子时黑方视角占优', () => {
    const net = trainedNnue();
    if (!net) return;
    const b = emptyBoard();
    b[180] = BLACK;
    b[181] = BLACK;
    b[0] = WHITE;
    expect(evaluateNnue(b, BLACK, net)).toBeGreaterThan(evaluateNnue(emptyBoard(), BLACK, net));
  });

  it('缺少 nnue 字段返回 null', () => {
    expect(parseNnue('{"weights":[1,2]}')).toBeNull();
  });
});
