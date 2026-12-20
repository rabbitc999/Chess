import weightsData from '../models/rl-weights.json';
import { candidates, features, playMove } from './engine.js';
import { BLACK, Board, Color, Level, PASS, opposite } from './types.js';

export const BACKEND_URL = 'http://127.0.0.1:18083';
export const SPECTATOR_NOISE: Record<Level, number> = { easy: 4.0, medium: 1.5, hard: 0.35 };

export interface MoveResult {
  pos: number;
  score: number;
  nodes: number;
  ms: number;
  engine: 'rust' | 'ts';
}

const DEFAULT_WEIGHTS: number[] = [10.0, 3.0, 1.5, 4.0, 0.8, -3.0, 0.5, 2.0];
let weights: number[] = DEFAULT_WEIGHTS.slice();
try {
  const w = (weightsData as { weights?: number[] }).weights;
  if (Array.isArray(w) && w.length === DEFAULT_WEIGHTS.length) weights = w.slice();
} catch { /* 使用内置权重 */ }

export function currentWeights(): number[] { return weights.slice(); }
export function levelLabel(level: Level): string {
  return level === 'easy' ? '简单' : level === 'medium' ? '中等' : '困难';
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) s += a[i] * b[i];
  return s;
}

interface Config { topK: number; noise: number; depth: number }
const CONFIG: Record<Level, Config> = {
  easy: { topK: 10, noise: 4.0, depth: 0 },
  medium: { topK: 4, noise: 1.5, depth: 0 },
  hard: { topK: 1, noise: 0.35, depth: 1 },
};

/** 评估某手；depth>0 时考虑对手的最优应手 */
function evaluate(board: Board, side: Color, pos: number, cfg: Config, rng: () => number): number {
  const res = playMove(board, pos, side);
  if (!res) return -1e9;
  let score = dot(features(board, side, pos, res), weights) + (rng() - 0.5) * 2 * cfg.noise;
  if (cfg.depth > 0) {
    const opp = opposite(side);
    let best = -1e9;
    for (const q of candidates(res.board)) {
      const reply = playMove(res.board, q, opp);
      if (!reply) continue;
      const v = dot(features(res.board, opp, q, reply), weights);
      if (v > best) best = v;
    }
    if (best > -1e8) score -= best * 0.35;
  }
  return score;
}

export function chooseMoveSync(
  board: Board, side: Color, level: Level = 'medium',
  seed = (Date.now() ^ (board.length * 0x9E3779B1)) >>> 0,
  noiseOverride?: number,
): MoveResult {
  const started = performance.now();
  const cfg = { ...CONFIG[level] };
  if (noiseOverride !== undefined) cfg.noise = noiseOverride;
  const rng = mulberry32(seed);
  const list = candidates(board);
  const scored: { pos: number; score: number }[] = [];
  let nodes = 0;
  for (const pos of list) {
    const score = evaluate(board, side, pos, cfg, rng);
    nodes++;
    if (score > -1e8) scored.push({ pos, score });
  }
  if (!scored.length) {
    return { pos: PASS, score: 0, nodes, ms: performance.now() - started, engine: 'ts' };
  }
  scored.sort((a, b) => b.score - a.score);
  const pick = scored[Math.floor(rng() * Math.min(cfg.topK, scored.length))];
  return { pos: pick.pos, score: pick.score, nodes, ms: performance.now() - started, engine: 'ts' };
}

let backendReady: boolean | null = null;

export async function detectBackend(force = false): Promise<boolean> {
  if (backendReady !== null && !force) return backendReady;
  try {
    const res = await fetch(`${BACKEND_URL}/health`, { signal: AbortSignal.timeout(700) });
    backendReady = res.ok;
  } catch { backendReady = false; }
  return backendReady!;
}

export async function chooseMove(
  board: Board, side: Color, level: Level = 'medium',
  seed?: number, noiseOverride?: number,
): Promise<MoveResult> {
  const fallback = () => chooseMoveSync(board, side, level, seed, noiseOverride);
  if (!(await detectBackend())) return fallback();
  try {
    const res = await fetch(`${BACKEND_URL}/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ board, side, level, seed, noise: noiseOverride }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return fallback();
    const data = await res.json() as { pos?: number; score?: number; nodes?: number };
    if (typeof data.pos !== 'number') return fallback();
    return {
      pos: data.pos,
      score: data.score ?? 0,
      nodes: data.nodes ?? 1,
      ms: 0,
      engine: 'rust',
    };
  } catch { return fallback(); }
}

void BLACK;
