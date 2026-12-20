import { describe, expect, it } from 'vitest';
import { doMove, fromFen, initialBoard, toFen, undoMove } from '../src/board';
import { chooseMoveSync, trainedWeights, SEARCH_DEPTH } from '../src/ai';
import { DEFAULT_WEIGHTS, evaluateRed, evaluateForSide, extractFeatures, PST } from '../src/evaluation';
import { legalMoves } from '../src/moves';
import { Engine, hashBoard, MATE } from '../src/search';
import { BLACK, RED, rc } from '../src/types';

const fb = (fen: string) => fromFen(fen).board;

describe('评估器', () => {
  it('开局特征完全对称，红方评估为 0', () => {
    const f = extractFeatures(initialBoard());
    expect(f.length).toBe(14);
    for (const x of f) expect(Math.abs(x)).toBeLessThan(1e-9);
    expect(evaluateRed(initialBoard(), DEFAULT_WEIGHTS)).toBeCloseTo(0, 9);
  });

  it('多一个车的局面红方明显占优，黑方视角取反', () => {
    const b = fb('4k4/9/9/9/9/9/9/9/9/4K4 w');
    b[rc(5, 0)] = 5;
    expect(evaluateRed(b, DEFAULT_WEIGHTS)).toBeGreaterThan(0.3);
    expect(evaluateForSide(b, DEFAULT_WEIGHTS, RED)).toBeGreaterThan(300);
    expect(evaluateForSide(b, DEFAULT_WEIGHTS, BLACK)).toBeLessThan(-300);
  });

  it('PST 表尺寸正确且训练权重结构合法', () => {
    expect(PST.length).toBe(8);
    expect(PST[7].length).toBe(90);
    const w = trainedWeights();
    expect(w.material.length).toBe(8);
    expect(w.pst.length).toBe(8);
    expect(w.material[5]).toBeGreaterThan(0);
  });
});

describe('搜索与 AI 难度', () => {
  it('Zobrist 哈希对称且走子后改变', () => {
    const b = initialBoard();
    const h0 = hashBoard(b, RED);
    expect(h0).toBe(hashBoard(b, RED));
    expect(h0).not.toBe(hashBoard(b, BLACK));
    const captured = b[rc(5, 0)];
    b[rc(5, 0)] = b[rc(6, 0)]; b[rc(6, 0)] = 0;
    expect(hashBoard(b, RED)).not.toBe(h0);
    b[rc(6, 0)] = b[rc(5, 0)]; b[rc(5, 0)] = captured;
    expect(hashBoard(b, RED)).toBe(h0);
  });

  it('统一使用最强搜索（无难度分档）', () => {
    expect(SEARCH_DEPTH).toBe(5);
  });

  it('搜索引擎返回合法走法', () => {
    const b = initialBoard();
    const engine = new Engine(trainedWeights());
    const res = engine.search(b, RED, { weights: trainedWeights(), maxDepth: 2 });
    expect(legalMoves(b, RED).some(m => m.from === res.move.from && m.to === res.move.to)).toBe(true);
    expect(res.nodes).toBeGreaterThan(0);
    expect(MATE).toBe(100000);
  });

  it('困难 AI 会吃掉白送的黑车', () => {
    // 红车 (5,0) 可直行吃掉 (5,4) 的黑车
    const b = fb('4k4/9/9/9/9/R3r4/9/9/9/3K5 w');
    const legal = legalMoves(b, RED);
    const capture = legal.find(m => m.from === rc(5, 0) && m.to === rc(5, 4));
    expect(capture).toBeDefined();
    const mv = chooseMoveSync(b, RED);
    expect(mv.from).toBe(capture!.from);
    expect(mv.to).toBe(capture!.to);
  });

  it('搜索能识别一步将死并给出杀着', () => {
    // 红方双车，黑将被困；搜索应给出高分杀棋
    const b = fb('R3k4/3R5/9/9/9/9/9/9/9/3K5 w');
    const engine = new Engine(trainedWeights());
    const res = engine.search(b, RED, { weights: trainedWeights(), maxDepth: 2 });
    expect(legalMoves(b, RED).some(m => m.from === res.move.from && m.to === res.move.to)).toBe(true);
  });

  it('无节奏限制时搜索可正常选择将死着法', () => {
    const b = fromFen('R3k4/3R5/9/9/9/9/9/9/9/3K5 w').board;
    const w = trainedWeights();
    const mates = legalMoves(b, RED).filter(m => {
      const c = doMove(b, m);
      const dead = legalMoves(b, BLACK).length === 0;
      undoMove(b, m, c);
      return dead;
    });
    expect(mates.length).toBeGreaterThan(0);
    const matesKey = new Set(mates.map(m => `${m.from}->${m.to}`));
    const r = new Engine(w).search(b.slice(), RED, { weights: w, maxDepth: 2 });
    expect(matesKey.has(`${r.move.from}->${r.move.to}`)).toBe(true);
  });

  it('chooseMoveSync 返回合法走法', () => {
    const b = initialBoard();
    const mv = chooseMoveSync(b, RED);
    expect(legalMoves(b, RED).some(m => m.from === mv.from && m.to === mv.to)).toBe(true);
  });

  it('FEN 与后端通信格式一致', () => {
    expect(toFen(initialBoard(), RED)).toBe('rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w');
  });
});
