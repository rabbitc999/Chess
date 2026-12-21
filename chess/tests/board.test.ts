import { describe, expect, it } from 'vitest';
import { doMove, findKing, fromFen, inCheck, initialBoard, kingsFacing, toFen, undoMove } from '../src/board';
import { BLACK, RED, rc } from '../src/types';

/** 标准初始局面的 FEN，作为棋盘编码与后端协议的基准。 */
const START = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w';

describe('棋盘表示', () => {
  /** 验证初始棋子数量、FEN 输出以及双方将帅的坐标。 */
  it('初始局面共 32 颗棋子且 FEN 正确', () => {
    const b = initialBoard();
    let count = 0;
    for (const p of b) if (p !== 0) count++;
    expect(count).toBe(32);
    expect(toFen(b, RED)).toBe(START);
    expect(findKing(b, RED)).toBe(rc(9, 4));
    expect(findKing(b, BLACK)).toBe(rc(0, 4));
  });

  /** 验证 FEN 解析/生成可逆，并正确读取走方标记 w/b。 */
  it('FEN 解析与生成可往返', () => {
    const { board, side } = fromFen(START);
    expect(side).toBe(RED);
    expect(toFen(board, side)).toBe(START);
    const { board: b2, side: s2 } = fromFen(START.replace(' w', ' b'));
    expect(s2).toBe(BLACK);
    expect(toFen(b2, s2)).toBe(START.replace(' w', ' b'));
  });

  /** 验证将帅同列无遮挡时双方都被将，中间有子则解除照面。 */
  it('将帅照面视为被将', () => {
    const { board } = fromFen('4k4/9/9/9/9/9/9/9/9/4K4 w');
    expect(kingsFacing(board)).toBe(true);
    expect(inCheck(board, RED)).toBe(true);
    expect(inCheck(board, BLACK)).toBe(true);
    const { board: blocked } = fromFen('4k4/9/9/9/4P4/9/9/9/9/4K4 w');
    expect(kingsFacing(blocked)).toBe(false);
    expect(inCheck(blocked, RED)).toBe(false);
  });

  /** 验证搜索用做/撤销走法能把棋盘精确复原（包括被吃子）。 */
  it('doMove/undoMove 完全可逆', () => {
    const b = initialBoard();
    const from = rc(6, 0), to = rc(5, 0);
    const snapshot = b.slice();
    const captured = doMove(b, { from, to, capture: b[to] });
    expect(b[to]).toBe(snapshot[from]);
    expect(b[from]).toBe(0);
    undoMove(b, { from, to, capture: b[to] }, captured);
    expect(Array.from(b)).toEqual(Array.from(snapshot));
  });
});
