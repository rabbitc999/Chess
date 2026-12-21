/** NNUE 评估网络（与 Rust 后端同构）：稀疏特征 -> 累加器 -> SCReLU -> 输出 */
import { Board, Color, EMPTY, BLACK, N } from './types.js';

/** 棋盘交叉点总数，也是单一视角的特征基数 */
const CELLS = N * N;

/** 隐藏层宽度，需与训练出的权重文件一致 */
export const L1 = 32;
/** SCReLU 的饱和上限，平方后除以 QA 得到激活值 */
export const QA = 16;
/** 输入特征数：2 视角色 × 361 点 */
export const FEATURES = 722; // 2 视角色 × 361 点

/** 与 Rust 后端同构的 NNUE 网络参数，全部用 Float32Array 紧凑存储 */
export interface NnueNetwork {
  /** 输入到隐藏层的权重，形状 [FEATURES * L1] */
  featureWeights: Float32Array; // [FEATURES * L1]
  /** 隐藏层偏置，长度 L1 */
  featureBias: Float32Array;    // [L1]
  /** 隐藏层到输出的权重，长度 L1 */
  outputWeights: Float32Array;  // [L1]
  /** 输出标量偏置 */
  outputBias: number;
}

/**
 * SCReLU 激活：先截断到 [0, QA] 再平方归一化。
 * 相比普通 ReLU 保留平方项的非线性，同时因截断避免累加器溢出。
 * @param x 累加器值
 * @returns 激活值，范围 [0, QA]
 */
function screlu(x: number): number {
  const c = Math.max(0, Math.min(QA, x));
  return (c * c) / QA;
}

/**
 * 从权重 JSON 文本中解析 nnue 字段。
 * 手写扫描而非 JSON.parse，是因为权重文件可能同时含其他字段且体积很大；
 * 维度不符或字段缺失时返回 null，调用方退回纯线性评估。
 * @param text 权重文件的完整文本
 * @returns 解析后的网络，或 null
 */
export function parseNnue(text: string): NnueNetwork | null {
  const at = text.indexOf('"nnue"');
  if (at < 0) return null;
  const section = text.slice(at);
  const array = (key: string): number[] | null => {
    const needle = `"${key}"`;
    const i = section.indexOf(needle);
    if (i < 0) return null;
    const start = section.indexOf('[', i);
    const end = section.indexOf(']', start);
    if (start < 0 || end < 0) return null;
    return section.slice(start + 1, end).split(',').map(s => Number(s.trim())).filter(n => Number.isFinite(n));
  };
  const scalar = (key: string): number | null => {
    const needle = `"${key}"`;
    const i = section.indexOf(needle);
    if (i < 0) return null;
    const rest = section.slice(i + needle.length).replace(/^\s*:\s*/, '');
    const m = rest.match(/^-?\d+(?:\.\d+)?/);
    return m ? Number(m[0]) : null;
  };
  const fw = array('feature_weights');
  const fb = array('feature_bias');
  const ow = array('output_weights');
  if (!fw || !fb || !ow) return null;
  if (fw.length !== FEATURES * L1 || fb.length !== L1 || ow.length !== L1) return null;
  return {
    featureWeights: Float32Array.from(fw),
    featureBias: Float32Array.from(fb),
    outputWeights: Float32Array.from(ow),
    outputBias: scalar('output_bias') ?? 0,
  };
}

/**
 * 棋盘 -> (黑方视角特征, 白方视角特征)。
 * 每个非空格子产生一个特征索引：视角色(0=己方,1=对方)×361 + 点位。
 * 白方视角把行镜像到 (18-r,c)，使两套视角共用同一坐标系，便于对称训练。
 * @param board 当前棋盘
 * @returns 黑方与白方各自的活跃特征索引数组
 */
function activeFeatures(board: Board): [number[], number[]] {
  const black: number[] = [];
  const white: number[] = [];
  for (let p = 0; p < CELLS; p++) {
    const v = board[p];
    if (v === EMPTY) continue;
    const r = Math.floor(p / N);
    const c = p % N;
    const pBlack = r * N + c;
    const pWhite = (N - 1 - r) * N + c;
    const ownBlack = v === BLACK ? 0 : 1;
    const ownWhite = v === 2 ? 0 : 1;
    black.push(ownBlack * 361 + pBlack);
    white.push(ownWhite * 361 + pWhite);
  }
  return [black, white];
}

/**
 * 评估棋盘，返回 side 视角分数（目）。
 * 双视角累加器从偏置出发累加活跃特征权重，再用 SCReLU 之差接输出层；
 * 网络输出是黑方视角，白方视角取负即可。
 * @param board 当前棋盘
 * @param side 需要分数的行棋方
 * @param net 已解析的 NNUE 网络
 * @returns side 视角的局面分
 */
export function evaluateNnue(board: Board, side: Color, net: NnueNetwork): number {
  const [black, white] = activeFeatures(board);
  const a = new Float32Array(net.featureBias);
  const b = new Float32Array(net.featureBias);
  const fw = net.featureWeights;
  for (const f of black) {
    const base = f * L1;
    for (let i = 0; i < L1; i++) a[i] += fw[base + i];
  }
  for (const f of white) {
    const base = f * L1;
    for (let i = 0; i < L1; i++) b[i] += fw[base + i];
  }
  let v = net.outputBias;
  for (let i = 0; i < L1; i++) {
    v += net.outputWeights[i] * (screlu(a[i]) - screlu(b[i]));
  }
  return side === BLACK ? v : -v;
}
