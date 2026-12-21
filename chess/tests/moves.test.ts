import { describe, expect, it } from 'vitest';
import { fromFen, inCheck } from '../src/board';
import { gameStatus, legalMoves, pseudoMoves } from '../src/moves';
import { BLACK, RED, rc } from '../src/types';

/** 测试辅助：从 FEN 中取出棋盘，忽略走方。 */
const fb = (fen: string) => fromFen(fen).board;

describe('走法生成', () => {
  /** 标准开局双方应各有 44 个走法，伪合法与过滤后数量一致。 */
  it('初始局面双方各 44 个合法走法', () => {
    const b = fb('rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w');
    expect(pseudoMoves(b, RED).length).toBe(44);
    expect(legalMoves(b, RED).length).toBe(44);
    expect(legalMoves(b, BLACK).length).toBe(44);
  });

  /** 马腿被占时禁止对应方向跳马，其他方向仍然可行。 */
  it('马被蹩腿时不能跳', () => {
    const b = fb('4k4/9/9/9/4r4/4N4/9/9/9/3K5 w');
    const ms = legalMoves(b, RED).filter(m => m.from === rc(5, 4));
    expect(ms.some(m => m.to === rc(3, 3) || m.to === rc(3, 5))).toBe(false);
    expect(ms.some(m => m.to === rc(7, 3))).toBe(true);
  });

  /** 象不能过河，且象眼被塞时不能飞到对应田字格。 */
  it('象眼被塞且不能过河', () => {
    const b = fb('4k4/9/9/9/9/B8/9/9/9/3K5 w');
    const ms = legalMoves(b, RED).filter(m => m.from === rc(5, 0));
    expect(ms.some(m => m.to === rc(7, 2))).toBe(true);
    expect(ms.some(m => m.to === rc(3, 2))).toBe(false);
    const blocked = fb('4k4/9/9/9/9/9/1P7/B8/9/3K5 w');
    expect(legalMoves(blocked, RED).filter(m => m.from === rc(7, 0)).some(m => m.to === rc(5, 2))).toBe(false);
  });

  /** 炮吃子必须恰好隔一个炮架：紧邻和隔两子都不能吃。 */
  it('炮必须隔一个炮架才能吃子', () => {
    const b = fb('4k4/9/4r4/9/4P4/4C4/9/9/9/3K5 w');
    const ms = legalMoves(b, RED).filter(m => m.from === rc(5, 4));
    expect(ms.some(m => m.to === rc(2, 4))).toBe(true);
    expect(ms.some(m => m.to === rc(4, 4))).toBe(false);
    expect(ms.some(m => m.to === rc(1, 4))).toBe(false);
  });

  /** 兵过河前只能直进，过河后允许横走，但不能后退。 */
  it('兵过河前不能横走，过河后可以', () => {
    const before = fb('4k4/9/9/9/9/9/4P4/9/9/3K5 w');
    const ms1 = legalMoves(before, RED).filter(m => m.from === rc(6, 4));
    expect(ms1.some(m => m.to === rc(5, 4))).toBe(true);
    expect(ms1.some(m => m.to === rc(6, 5))).toBe(false);
    const after = fb('4k4/9/9/9/4P4/9/9/9/9/3K5 w');
    const ms2 = legalMoves(after, RED).filter(m => m.from === rc(4, 4));
    expect(ms2.some(m => m.to === rc(4, 5))).toBe(true);
    expect(ms2.some(m => m.to === rc(3, 4))).toBe(true);
  });

  /** 士与帅的所有走法终点都必须落在九宫范围内。 */
  it('士与帅不得出九宫', () => {
    const b = fb('4k4/9/9/9/9/9/9/4A4/9/3K5 w');
    for (const m of legalMoves(b, RED).filter(m => m.from === rc(7, 4))) {
      const r = Math.floor(m.to / 9), c = m.to % 9;
      expect(c).toBeGreaterThanOrEqual(3);
      expect(c).toBeLessThanOrEqual(5);
      expect(r).toBeGreaterThanOrEqual(7);
    }
  });

  /** 逐个试走所有合法着法，验证不会造成自将或照面。 */
  it('legalMoves 保证走后不自将（含飞将）', () => {
    const b = fb('4k4/9/9/9/9/9/9/9/4R4/3K4 w');
    const moves = legalMoves(b, RED);
    for (const m of moves) {
      const captured = b[m.to];
      b[m.to] = b[m.from]; b[m.from] = 0;
      expect(inCheck(b, RED)).toBe(false);
      b[m.from] = b[m.to]; b[m.to] = captured;
    }
    expect(moves.length).toBeGreaterThan(0);
  });

  /** 将死局面应判负并给出 checkmate 原因，胜方为对方。 */
  it('双车将死判定：无合法走法判负', () => {
    const b = fb('R3k4/3R5/9/9/9/9/9/9/9/3K5 b');
    expect(legalMoves(b, BLACK).length).toBe(0);
    const st = gameStatus(b, BLACK);
    expect(st.over).toBe(true);
    expect(st.winner).toBe(RED);
    expect(st.reason).toBe('checkmate');
  });

  /** perft(2) 计数校验：初始局面两步的总走法数应为标准值 1920。 */
  it('perft(2) 与规则一致（无异常走法）', () => {
    const b = fb('rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w');
    let total = 0;
    for (const m of legalMoves(b, RED)) {
      const captured = b[m.to];
      b[m.to] = b[m.from]; b[m.from] = 0;
      total += legalMoves(b, BLACK).length;
      b[m.from] = b[m.to]; b[m.to] = captured;
    }
    // 标准中国象棋初始局面 perft(2) = 1920
    expect(total).toBe(1920);
  });
});
