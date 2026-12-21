/** NNUE 评估网络（与 Rust 后端同构）：稀疏特征 -> 累加器 -> SCReLU -> 输出 */
import { Board, Color, EMPTY, RED, typeOf, colorOf, rowOf, colOf } from './types.js';

/** 隐层神经元数；轻量网络保证浏览器也能实时评估。 */
export const L1 = 32;
/** SCReLU 的量化/饱和上界：超过 QA 后梯度为 0，避免大激活值放大噪声。 */
export const QA = 16;
/** 特征总数 = 14 类（己方 7 + 对方 7）× 90 格。 */
export const FEATURES = 1260;

/** 与 Rust 后端同构的 NNUE 网络参数，全部用 Float32 存储以贴近训练产物。 */
export interface NnueNetwork {
  /** 特征到隐层的权重矩阵，按 [特征索引 * L1 + 神经元] 展平 */
  featureWeights: Float32Array; // [FEATURES * L1]
  /** 隐层偏置，每个隐层单元一份 */
  featureBias: Float32Array;    // [L1]
  /** 隐层到输出的权重，把两侧激活差聚合成局面分 */
  outputWeights: Float32Array;  // [L1]
  /** 输出偏置 */
  outputBias: number;
}

/**
 * SCReLU 激活：先把 x 截断到 [0, QA]，再平方除以 QA。
 * 相比普通 ReLU 保留二次项，能表达更锐利的局面差异；截断则限制数值范围。
 * @param x 累加器原始值
 * @returns 激活后的值
 */
function screlu(x: number): number {
  const c = Math.max(0, Math.min(QA, x));
  return (c * c) / QA;
}

/**
 * 从权重 JSON 文本中解析 nnue 字段；不存在或数组长度不符返回 null。
 * 这里用字符串定位而非 JSON.parse，是因为调用方可能直接传入整个打包权重文本，
 * 只需提取需要的几个数组即可，避免为大 JSON 建立完整对象树。
 * @param text 含（或不含）`nnue` 字段的权重 JSON 文本
 * @returns 解析出的网络；字段缺失/不完整时为 null
 */
export function parseNnue(text: string): NnueNetwork | null {
  const at = text.indexOf('"nnue"');
  if (at < 0) return null;
  const section = text.slice(at);
  /**
   * 读取指定键后面的第一个 `[...]` 并转成有限数字数组；找不到返回 null。
   * @param key JSON 键名
   * @returns 解析出的数字数组或 null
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
   * 读取指定键后面的一个十进制标量（允许负号与小数）；找不到返回 null。
   * @param key JSON 键名
   * @returns 解析出的数字或 null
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
 * 棋盘 -> (红方视角特征, 黑方视角特征)。
 * 特征索引 = 相对视角的棋子类别(0~13) × 90 + 格号；黑方视角把行镜像为 9-row，
 * 于是两侧共用同一个坐标系，且己方棋子总是落在 0~6 类。
 * @param board 当前棋盘
 * @returns 两个视角各自的活跃特征索引列表
 */
function activeFeatures(board: Board): [number[], number[]] {
  const red: number[] = [];
  const black: number[] = [];
  for (let sq = 0; sq < 90; sq++) {
    const p = board[sq];
    if (p === EMPTY) continue;
    const color = colorOf(p);
    const ty = typeOf(p);
    const row = rowOf(sq);
    const col = colOf(sq);
    const sqRed = row * 9 + col;
    const sqBlack = (9 - row) * 9 + col;
    const relRed = color === RED ? ty - 1 : 7 + ty - 1;
    const relBlack = color === 1 ? ty - 1 : 7 + ty - 1;
    red.push(relRed * 90 + sqRed);
    black.push(relBlack * 90 + sqBlack);
  }
  return [red, black];
}

/**
 * 评估棋盘，返回 side 视角分数（兵=1）。
 * 两侧累加器都从 featureBias 出发累加活跃特征的权重，输出取两侧 SCReLU 之差，
 * 天然满足红黑视角反对称，无需额外镜像棋盘。
 * @param board 待评估棋盘
 * @param side 评估视角
 * @param net 已加载的 NNUE 网络
 * @returns 该方视角的局面分
 */
export function evaluateNnue(board: Board, side: Color, net: NnueNetwork): number {
  const [red, black] = activeFeatures(board);
  const a = new Float32Array(net.featureBias);
  const b = new Float32Array(net.featureBias);
  const fw = net.featureWeights;
  for (const f of red) {
    const base = f * L1;
    for (let i = 0; i < L1; i++) a[i] += fw[base + i];
  }
  for (const f of black) {
    const base = f * L1;
    for (let i = 0; i < L1; i++) b[i] += fw[base + i];
  }
  let v = net.outputBias;
  for (let i = 0; i < L1; i++) {
    v += net.outputWeights[i] * (screlu(a[i]) - screlu(b[i]));
  }
  return side === RED ? v : -v;
}

/**
 * 搜索用分数（centipawn 量级）：与线性评估一样把兵=1 放大 1000 倍后取整。
 * @param board 待评估棋盘
 * @param side 评估视角
 * @param net 已加载的 NNUE 网络
 * @returns 搜索可直接比较的整数分数
 */
export function evaluateNnueCp(board: Board, side: Color, net: NnueNetwork): number {
  return Math.round(evaluateNnue(board, side, net) * 1000);
}
