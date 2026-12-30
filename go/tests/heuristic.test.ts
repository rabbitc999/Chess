// 手工棋形引擎测试：规则行为、确定性与前后端一致性基线
import { describe, expect, it } from 'vitest';
import { chooseHeuristicMove } from '../src/heuristic.js';
import { boardFromMoves } from '../src/engine.js';
import { BLACK, emptyBoard, idx, PASS, WHITE } from '../src/types.js';

const STAR = [idx(3, 3), idx(3, 15), idx(15, 3), idx(15, 15), idx(9, 9)];

describe('手工棋形引擎', () => {
  it('空棋盘开局优先占星位', () => {
    const r = chooseHeuristicMove(emptyBoard(), BLACK);
    expect(STAR).toContain(r.pos);
    expect(r.nodes).toBeGreaterThan(0);
  });

  it('能吃子时优先提子', () => {
    const board = emptyBoard();
    board[idx(9, 9)] = WHITE;
    board[idx(8, 9)] = BLACK;
    board[idx(10, 9)] = BLACK;
    board[idx(9, 8)] = BLACK;
    expect(chooseHeuristicMove(board, BLACK).pos).toBe(idx(9, 10));
  });

  it('相同局面选点完全确定', () => {
    const { board, side } = boardFromMoves([idx(3, 3), idx(15, 15), idx(3, 15)]);
    const a = chooseHeuristicMove(board, side);
    const b = chooseHeuristicMove(board, side);
    expect(a.pos).toBe(b.pos);
    expect(a.score).toBe(b.score);
  });

  it('棋盘无空点时返回虚着', () => {
    const board = new Array(361).fill(BLACK);
    expect(chooseHeuristicMove(board, WHITE).pos).toBe(PASS);
  });

  /** 与 Rust 后端 heuristic.rs 的 parity_cases 逐项一致 */
  it('与 Rust 后端在五个局面上的着法、评分与节点数完全一致', () => {
    const expected: { moves: number[]; pos: number; score: number; nodes: number }[] = [
      { moves: [], pos: 60, score: 38, nodes: 361 },
      { moves: [idx(3, 3)], pos: 72, score: 38, nodes: 360 },
      { moves: [idx(3, 3), idx(15, 15), idx(3, 15)], pos: 301, score: 39, nodes: 358 },
      { moves: [idx(9, 9), idx(8, 9), idx(9, 10), idx(10, 9), idx(9, 8)], pos: 288, score: 38, nodes: 356 },
      { moves: [idx(3, 3), idx(3, 4), idx(15, 15), idx(4, 3), idx(15, 16)], pos: 41, score: 68, nodes: 356 },
    ];
    for (const e of expected) {
      const { board, side } = boardFromMoves(e.moves);
      const r = chooseHeuristicMove(board, side);
      expect(r.pos, `pos for ${e.moves.join(',')}`).toBe(e.pos);
      expect(r.score, `score for ${e.moves.join(',')}`).toBe(e.score);
      expect(r.nodes, `nodes for ${e.moves.join(',')}`).toBe(e.nodes);
    }
  });
});
