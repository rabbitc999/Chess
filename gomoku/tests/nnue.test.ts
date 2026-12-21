import { describe, expect, it } from 'vitest';
import { evaluateNnue, parseNnue, FEATURES, L1 } from '../src/nnue';
import { trainedNnue } from '../src/ai';
import { BLACK, WHITE, idx, CELLS, EMPTY } from '../src/types';

/** 构造一个全空棋盘（测试辅助函数） */
const emptyBoard = () => new Uint8Array(CELLS).fill(EMPTY);

// NNUE 权重解析与评估符号一致性的单元测试
describe('五子棋 NNUE 评估网络', () => {
  it('解析打包权重中的 nnue 字段', () => {
    const net = trainedNnue();
    expect(net).not.toBeNull();
    expect(net!.featureWeights.length).toBe(FEATURES * L1);
    expect(net!.featureBias.length).toBe(L1);
  });

  it('空棋盘评估接近 0', () => {
    const net = trainedNnue();
    if (!net) return;
    expect(Math.abs(evaluateNnue(emptyBoard(), BLACK, net))).toBeLessThan(1000);
  });

  it('己方多子时对应视角占优', () => {
    const net = trainedNnue();
    if (!net) return;
    const b = emptyBoard();
    b[idx(7, 7)] = BLACK;
    b[idx(7, 8)] = BLACK;
    b[idx(0, 0)] = WHITE;
    expect(evaluateNnue(b, BLACK, net)).toBeGreaterThan(evaluateNnue(emptyBoard(), BLACK, net));
  });

  it('缺少 nnue 字段返回 null', () => {
    expect(parseNnue('{"weights":[1]}')).toBeNull();
  });
});
