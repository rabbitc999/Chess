/** NNUE 评估网络（与 Rust 后端同构）：稀疏特征 -> 累加器 -> SCReLU -> 输出 */
import { Board, Color, EMPTY, BLACK, N } from './types.js';

/** 隐藏层（累加器）维度 */
export const L1 = 32;
/** SCReLU 的饱和上限，用于把累加值裁剪到 [0,QA] 后平方 */
export const QA = 16;
/** 输入特征总数：2 视角色 × 225 点 */
export const FEATURES = 450; // 2 视角色 × 225 点

/** NNUE 网络参数：特征权重/偏置、输出权重/偏置（与 Rust 后端同构） */
export interface NnueNetwork {
  featureWeights: Float32Array; // [FEATURES * L1]
  featureBias: Float32Array;    // [L1]
  outputWeights: Float32Array;  // [L1]
  outputBias: number;
}

/**
 * SCReLU 激活：把 x 裁剪到 [0,QA] 后平方再除以 QA。
 * 相比 ReLU 保留更多梯度信息，是 NNUE 常用激活函数。
 * @param x 累加器值
 * @returns 激活值
 */
function screlu(x: number): number {
  const c = Math.max(0, Math.min(QA, x));
  return (c * c) / QA;
}

/**
 * 从权重 JSON 文本中解析 nnue 字段；字段缺失、数组长度不符或数值非法都返回 null。
 * 用字符串查找而非 JSON.parse 是为了容忍权重文件中额外的字段与格式。
 * @param text 权重 JSON 文本
 * @returns 解析好的网络或 null
 */
export function parseNnue(text: string): NnueNetwork | null {
  const at = text.indexOf('"nnue"');
  if (at < 0) return null;
  const section = text.slice(at);
  /**
   * 从 JSON 片段中按 key 抽取数字数组。
   * @param key 字段名
   * @returns 数值数组；找不到或解析失败返回 null
   */
  const array = (key: string): number[] | null => {
    const needle = `"${key}"`;
    const i = section.indexOf(needle);
    if (i < 0) return null;
    const start = section.indexOf('[', i);
    const end = section.indexOf(']', start);
    if (start < 0 || end < 0) return null;
    return section.slice(start + 1, end).split(',').map(s => Number(s.trim())).filter(n => Number.isFinite(n));
  };
  /**
   * 从 JSON 片段中按 key 抽取一个标量数字。
   * @param key 字段名
   * @returns 数值；找不到或解析失败返回 null
   */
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
 * 棋盘 -> (黑方视角活跃特征, 白方视角活跃特征)。
 * 每个特征 = 视角色(0=己, 1=对方) × 225 + 该视角下的点索引；
 * 白方视角把行 r 镜像为 14-r，使双方共用同一套权重。
 * @param board 当前棋盘
 * @returns 两个视角各自的活跃特征下标数组
 */
function activeFeatures(board: Board): [number[], number[]] {
  const black: number[] = [];
  const white: number[] = [];
  const CELLS = N * N;
  for (let p = 0; p < CELLS; p++) {
    const v = board[p];
    if (v === EMPTY) continue;
    const r = Math.floor(p / N);
    const c = p % N;
    const pBlack = r * N + c;
    const pWhite = (N - 1 - r) * N + c;
    const ownBlack = v === BLACK ? 0 : 1;
    const ownWhite = v === 2 ? 0 : 1;
    black.push(ownBlack * 225 + pBlack);
    white.push(ownWhite * 225 + pWhite);
  }
  return [black, white];
}

/**
 * 评估棋盘，返回 side 视角分数（与线性评估同量级，约 ±12000）。
 * 双视角累加器分别累加活跃特征权重，相减后经 SCReLU 与输出权重点积；
 * 白方视角取负号，保证返回值始终以 side 为正方向。
 * @param board 当前棋盘
 * @param side 观察方颜色
 * @param net NNUE 网络
 * @returns side 视角的局面分
 */
export function evaluateNnue(board: Board, side: Color, net: NnueNetwork): number {
  const [black, white] = activeFeatures(board);
  // 两个累加器各从 featureBias 出发，分别累加黑方/白方视角的活跃特征权重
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
  // 双视角相减得到"先手方优势"，再经输出层线性组合 + 放大到线性评估量级
  let v = net.outputBias;
  for (let i = 0; i < L1; i++) {
    v += net.outputWeights[i] * (screlu(a[i]) - screlu(b[i]));
  }
  const scaled = v * 1000;
  // 网络给出的是黑方视角，白方视角需取负
  return side === BLACK ? scaled : -scaled;
}
