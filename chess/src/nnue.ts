/** NNUE 评估网络（与 Rust 后端同构）：稀疏特征 -> 累加器 -> SCReLU -> 输出 */
import { Board, Color, EMPTY, RED, typeOf, colorOf, rowOf, colOf } from './types.js';

export const L1 = 32;
export const QA = 16;
export const FEATURES = 1260;

export interface NnueNetwork {
  featureWeights: Float32Array; // [FEATURES * L1]
  featureBias: Float32Array;    // [L1]
  outputWeights: Float32Array;  // [L1]
  outputBias: number;
}

function screlu(x: number): number {
  const c = Math.max(0, Math.min(QA, x));
  return (c * c) / QA;
}

/** 从权重 JSON 中解析 nnue 字段；不存在或不完整返回 null */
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

/** 棋盘 -> (红方视角特征, 黑方视角特征) */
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

/** 评估棋盘，返回 side 视角分数（兵=1） */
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

/** 搜索用分数（centipawn 量级） */
export function evaluateNnueCp(board: Board, side: Color, net: NnueNetwork): number {
  return Math.round(evaluateNnue(board, side, net) * 1000);
}
