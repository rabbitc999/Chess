import { describe, expect, it } from 'vitest';
import { evaluateNnue, parseNnue, FEATURES, L1 } from '../src/nnue';
import { trainedNnue } from '../src/ai';
import { initialBoard } from '../src/board';
import { RED, BLACK, rc } from '../src/types';

describe('NNUE 评估网络', () => {
  /** 打包权重应包含完整网络，三个数组的长度分别符合 L1 与 FEATURES × L1。 */
  it('解析打包权重中的 nnue 字段', () => {
    const net = trainedNnue();
    expect(net).not.toBeNull();
    expect(net!.featureWeights.length).toBe(FEATURES * L1);
    expect(net!.featureBias.length).toBe(L1);
    expect(net!.outputWeights.length).toBe(L1);
  });

  /** 对称开局的 NNUE 评估应接近 0，验证双视角差分设计的对称性。 */
  it('对称开局红黑视角接近 0', () => {
    const net = trainedNnue();
    if (!net) return;
    const v = evaluateNnue(initialBoard(), RED, net);
    expect(Math.abs(v)).toBeLessThan(0.5);
  });

  /** 凭空多一车时红方分数上升、黑方视角为负，验证网络学到子力价值。 */
  it('多一个车的局面红方占优、黑方为负', () => {
    const net = trainedNnue();
    if (!net) return;
    const b = initialBoard();
    b[rc(5, 5)] = 5; // 红车
    expect(evaluateNnue(b, RED, net)).toBeGreaterThan(evaluateNnue(initialBoard(), RED, net));
    expect(evaluateNnue(b, BLACK, net)).toBeLessThan(0);
  });

  /** 权重里没有 nnue 字段时解析应安全返回 null，供前端回退到线性评估。 */
  it('空 nnue 字段返回 null', () => {
    expect(parseNnue('{"material":[0]}')).toBeNull();
  });
});
