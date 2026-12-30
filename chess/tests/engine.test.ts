import { describe, expect, it } from 'vitest';
import {
  chooseMoveSync,
  DEFAULT_DIFFICULTY,
  DIFFICULTY_DEPTH,
  DIFFICULTY_LABEL,
  normalizeDifficulty,
} from '../src/ai';
import { doMove, fromFen, initialBoard, toFen, undoMove } from '../src/board';
import { legalMoves } from '../src/moves';
import { fcSquareToSquare, squareToFcSquare, txcEvaluate, txcFromFen, txcGenerate, txcSearch } from '../src/txc';
import { BLACK, RED, rc } from '../src/types';

const START_FEN = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w';
const fb = (fen: string) => fromFen(fen).board;

describe('FC 原版坐标与难度档位', () => {
  it('FC 坐标与项目坐标互转可逆，开局炮位映射正确', () => {
    for (let sq = 0; sq < 90; sq++) expect(fcSquareToSquare(squareToFcSquare(sq))).toBe(sq);
    // FC 红炮 h2 = file 7 rank 2，对应项目 row 7 col 7
    expect(fcSquareToSquare(7 * 12 + 2)).toBe(rc(7, 7));
    expect(squareToFcSquare(rc(7, 7))).toBe(7 * 12 + 2);
  });

  it('菜单档位小孩/大人/老头对应 2/3/4 层，默认老头', () => {
    expect(DIFFICULTY_DEPTH).toEqual({ child: 2, adult: 3, oldman: 4 });
    expect(DEFAULT_DIFFICULTY).toBe('oldman');
    expect(DIFFICULTY_LABEL.oldman).toBe('老头');
    expect(normalizeDifficulty('child')).toBe('child');
    expect(normalizeDifficulty(undefined)).toBe('oldman');
    expect(normalizeDifficulty('unknown')).toBe('oldman');
  });

  it('FC 初始局面有 44 个合法走法，评分对称', () => {
    expect(txcGenerate(txcFromFen(START_FEN)).length).toBe(44);
    expect(txcEvaluate(txcFromFen(START_FEN))).toBe(0);
    expect(legalMoves(initialBoard(), RED).length).toBe(44);
    expect(legalMoves(initialBoard(), BLACK).length).toBe(44);
  });
});

describe('FC 修正版搜索基线', () => {
  /**
   * 修正原版汇编三处遗留缺陷后的初始局面基线：h2e2，分数 0，17099 节点。
   * 原版 txc.exe 为 18644 节点；修正后与 Rust 后端保持一致。
   */
  it('老头难度（4 层）给出稳定的最优着法、分数与节点数', () => {
    const r = txcSearch(txcFromFen(START_FEN), 4);
    expect(r.bestMove.from).toBe(7 * 12 + 2);
    expect(r.bestMove.to).toBe(4 * 12 + 2);
    expect(r.score).toBe(0);
    expect(r.depth).toBe(4);
    expect(r.nodes).toBe(17099);
  });

  it('1~3 层搜索节点数基线不变', () => {
    const expected = [
      { depth: 1, score: 10, nodes: 78 },
      { depth: 2, score: 0, nodes: 459 },
      { depth: 3, score: 10, nodes: 2762 },
    ];
    for (const e of expected) {
      const r = txcSearch(txcFromFen(START_FEN), e.depth);
      expect(r.score).toBe(e.score);
      expect(r.nodes).toBe(e.nodes);
      expect(r.bestMove.from).toBe(7 * 12 + 2);
      expect(r.bestMove.to).toBe(4 * 12 + 2);
    }
  });

  it('浏览器选点接口默认老头难度并返回红炮 h2 平 e2', () => {
    const mv = chooseMoveSync(initialBoard(), RED);
    expect(mv.from).toBe(rc(7, 7));
    expect(mv.to).toBe(rc(7, 4));
    expect(legalMoves(initialBoard(), RED).some(m => m.from === mv.from && m.to === mv.to)).toBe(true);
  });

  it('各档位选点均返回合法走法', () => {
    const b = initialBoard();
    for (const d of ['child', 'adult', 'oldman'] as const) {
      const mv = chooseMoveSync(b, RED, d);
      expect(legalMoves(b, RED).some(m => m.from === mv.from && m.to === mv.to)).toBe(true);
    }
  });
});

describe('战术与规则回归', () => {
  /** 白送的车应被 FC 搜索吃掉。 */
  it('老头 AI 会吃掉白送的黑车', () => {
    const b = fb('4k4/9/9/9/9/R3r4/9/9/9/3K5 w');
    const capture = legalMoves(b, RED).find(m => m.from === rc(5, 0) && m.to === rc(5, 4));
    expect(capture).toBeDefined();
    const mv = chooseMoveSync(b, RED);
    expect(mv.from).toBe(capture!.from);
    expect(mv.to).toBe(capture!.to);
  });

  it('一步将死局面能选出将死着法', () => {
    const b = fb('R3k4/3R5/9/9/9/9/9/9/9/3K5 w');
    const mates = legalMoves(b, RED).filter(m => {
      const c = doMove(b, m);
      const dead = legalMoves(b, BLACK).length === 0;
      undoMove(b, m, c);
      return dead;
    });
    expect(mates.length).toBeGreaterThan(0);
    const mv = chooseMoveSync(b, RED);
    expect(mates.some(m => m.from === mv.from && m.to === mv.to)).toBe(true);
  });

  it('FEN 与后端通信格式一致', () => {
    expect(toFen(initialBoard(), RED)).toBe(START_FEN);
  });
});
