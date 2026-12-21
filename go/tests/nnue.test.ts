// NNUE 评估网络测试：权重解析维度、空盘零点与颜色对称性
import { describe, expect, it } from 'vitest';
import { evaluateNnue, parseNnue, FEATURES, L1 } from '../src/nnue';
import { trainedNnue } from '../src/ai';
import { emptyBoard, BLACK, WHITE } from '../src/types';

describe('围棋 NNUE 评估网络', () => {
  /** 打包权重必须包含完整 NNUE 参数，且数组维度与常量一致 */
  it('解析打包权重中的 nnue 字段', () => {
    const net = trainedNnue();
    expect(net).not.toBeNull();
    expect(net!.featureWeights.length).toBe(FEATURES * L1);
    expect(net!.featureBias.length).toBe(L1);
  });

  /** 空盘双方特征相同、评估互相抵消，分数应接近 0 */
  it('空棋盘评估接近 0', () => {
    const net = trainedNnue();
    if (!net) return;
    expect(Math.abs(evaluateNnue(emptyBoard(), BLACK, net))).toBeLessThan(2);
  });

  /** 黑子多于白子时，黑方视角分数应高于空盘，验证特征符号正确 */
  it('黑棋多子时黑方视角占优', () => {
    const net = trainedNnue();
    if (!net) return;
    const b = emptyBoard();
    b[180] = BLACK;
    b[181] = BLACK;
    b[0] = WHITE;
    expect(evaluateNnue(b, BLACK, net)).toBeGreaterThan(evaluateNnue(emptyBoard(), BLACK, net));
  });

  /** 权重文件不含 nnue 字段时优雅降级，返回 null 让调用方使用线性评估 */
  it('缺少 nnue 字段返回 null', () => {
    expect(parseNnue('{"weights":[1,2]}')).toBeNull();
  });
});
