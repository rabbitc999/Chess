import { Board, RED, Color, typeOf, colorOf, EMPTY } from './types.js';

/** 学习到的线性评估器权重。单位：特征已归一化，权重约等于“子力价值（兵=1）”。 */
export interface Weights {
  /** 索引 1~7：帅/仕/相/马/车/炮/兵 */
  material: number[];
  /** 索引 1~7：对应类型的位置奖励权重 */
  pst: number[];
}

export const DEFAULT_WEIGHTS: Weights = {
  material: [0, 100, 2, 2, 4.5, 9, 4.5, 1],
  pst: [0, 0, 1, 1, 1, 1, 1, 1],
};

/** 红方视角的位置表；黑方使用镜像行 (9-row)。数值为任意单位，学习时由 pst 权重缩放。 */
function buildPst(): number[][] {
  const tables: number[][] = Array.from({ length: 8 }, () => new Array(90).fill(0));
  for (let row = 0; row < 10; row++) {
    for (let col = 0; col < 9; col++) {
      const sq = row * 9 + col;
      const center = 4 - Math.abs(col - 4);
      const advance = 9 - row;
      tables[1][sq] = 0;                                   // 帅：安全感由搜索体现
      tables[2][sq] = 0;                                   // 仕
      tables[3][sq] = 0;                                   // 相
      tables[4][sq] = center * 3 + advance * 0.6;           // 马：中心与前压
      tables[5][sq] = center * 2 + advance * 0.4;           // 车：控制中心、略前压
      tables[6][sq] = center * 2 + (9 - Math.abs(row - 7)) * 0.4; // 炮：居中并保留架位
      tables[7][sq] = advance * 4 + center + (row <= 4 ? 12 : 0);  // 兵：过河奖励明显
    }
  }
  return tables;
}
export const PST = buildPst();

/**
 * 14 维特征（红方视角）：0~6 为各类型子力差/16，7~13 为各类型位置差/100。
 * 归一化到约 [-2, 2]，便于强化学习使用较小的学习率。
 */
export function extractFeatures(board: Board): Float64Array {
  const features = new Float64Array(14);
  for (let sq = 0; sq < 90; sq++) {
    const p = board[sq];
    if (p === EMPTY) continue;
    const type = typeOf(p);
    const isRed = colorOf(p) === RED;
    const row = (sq / 9) | 0, col = sq % 9;
    const idx = isRed ? sq : (9 - row) * 9 + col; // 黑方镜像到红方坐标
    const sign = isRed ? 1 : -1;
    features[type - 1] += sign / 16;
    features[7 + type - 1] += sign * PST[type][idx] / 100;
  }
  return features;
}

/** 红方视角的局面价值，约 [-2, 2] */
export function evaluateRed(board: Board, w: Weights): number {
  const f = extractFeatures(board);
  let value = 0;
  for (let t = 1; t <= 7; t++) {
    value += w.material[t] * f[t - 1] + w.pst[t] * f[7 + t - 1];
  }
  return value;
}

/** 指定方的局面价值（用于搜索的分数，单位：分） */
export function evaluateForSide(board: Board, w: Weights, side: Color): number {
  const v = evaluateRed(board, w);
  return Math.round((side === RED ? v : -v) * 1000);
}

export function normalizeWeights(w: Weights): Weights {
  return {
    material: w.material.map(x => Math.max(-20, Math.min(200, x))),
    pst: w.pst.map(x => Math.max(-10, Math.min(10, x))),
  };
}
