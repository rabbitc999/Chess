import { describe, expect, it } from 'vitest';
import { boardFromMoves, candidates, features, groupAndLiberties, playMove, scoreBoard } from '../src/engine.js';
import { BLACK, EMPTY, N, WHITE, emptyBoard, idx, neighbors } from '../src/types.js';

describe('围棋规则引擎', () => {
  it('提掉最后一气', () => {
    const board = emptyBoard();
    const target = idx(9, 9);
    const ns = neighbors(target);
    board[target] = WHITE;
    for (const q of ns.slice(0, 3)) board[q] = BLACK;
    const res = playMove(board, ns[3], BLACK)!;
    expect(res.captured).toContain(target);
    expect(res.board[target]).toBe(EMPTY);
  });

  it('禁止自杀', () => {
    const board = emptyBoard();
    const target = idx(9, 9);
    for (const q of neighbors(target)) board[q] = WHITE;
    expect(playMove(board, target, BLACK)).toBeNull();
  });

  it('虚着不改变棋盘', () => {
    const board = emptyBoard();
    board[0] = BLACK;
    const res = playMove(board, -1, WHITE)!;
    expect(res.board).toEqual(board);
    expect(res.captured).toHaveLength(0);
  });

  it('劫争产生禁止点', () => {
    const p = idx(9, 9);
    const q = idx(9, 10);
    const board = emptyBoard();
    board[p] = BLACK;
    for (const n of neighbors(p)) if (n !== q) board[n] = WHITE;
    for (const n of neighbors(q)) if (n !== p) board[n] = BLACK;
    const res = playMove(board, q, WHITE)!;
    expect(res.captured).toContain(p);
    expect(res.koPoint).toBe(p);
  });

  it('气与棋块计算', () => {
    const board = emptyBoard();
    board[idx(0, 0)] = BLACK;
    board[idx(0, 1)] = BLACK;
    const g = groupAndLiberties(board, idx(0, 0));
    expect(g.stones).toHaveLength(2);
    expect(g.liberties.length).toBeGreaterThan(0);
  });

  it('数子法计算地盘与贴目', () => {
    const board = emptyBoard();
    board[0] = BLACK;
    board[18] = WHITE;
    const s = scoreBoard(board);
    expect(s.black).toBe(1);
    expect(s.white).toBe(7.5);
    expect(s.winner).toBe(WHITE);
  });

  it('标记死子会改变结果', () => {
    const board = emptyBoard();
    board[0] = BLACK;
    const before = scoreBoard(board).black;
    const after = scoreBoard(board, new Set([0])).black;
    expect(after).toBeLessThan(before);
  });

  it('开局候选点为星位', () => {
    const c = candidates(emptyBoard());
    expect(c).toContain(idx(3, 3));
    expect(c).toContain(idx(9, 9));
  });

  it('特征为 8 维', () => {
    const board = emptyBoard();
    const res = playMove(board, idx(9, 9), BLACK)!;
    expect(features(board, BLACK, idx(9, 9), res)).toHaveLength(8);
  });

  it('从着法序列恢复棋盘', () => {
    const { board, side } = boardFromMoves([idx(9, 9), idx(9, 10), -1]);
    expect(board[idx(9, 9)]).toBe(BLACK);
    expect(board[idx(9, 10)]).toBe(WHITE);
    expect(side).toBe(WHITE);
  });
});
