import { describe, expect, it } from 'vitest';
import { GoSession } from '../src/session.js';
import { BLACK, EMPTY, PASS, WHITE, idx, neighbors } from '../src/types.js';

describe('围棋对局状态', () => {
  it('新局黑先', () => {
    const s = new GoSession();
    expect(s.side).toBe(BLACK);
    expect(s.history).toHaveLength(0);
    expect(s.result()).toBeNull();
  });

  it('落子交替并更新最后一步', () => {
    const s = new GoSession();
    expect(s.play(idx(9, 9))).toBeNull();
    expect(s.side).toBe(WHITE);
    expect(s.lastMove).toBe(idx(9, 9));
    expect(s.play(idx(9, 10))).toBeNull();
    expect(s.side).toBe(BLACK);
  });

  it('重复落子与劫争限制生效', () => {
    const s = new GoSession();
    s.play(idx(9, 9));
    expect(s.play(idx(9, 9))).toBe('这里已有棋子');
    const p = idx(9, 9);
    const q = idx(9, 10);
    s.board[p] = BLACK;
    for (const n of neighbors(p)) if (n !== q) s.board[n] = WHITE;
    for (const n of neighbors(q)) if (n !== p) s.board[n] = BLACK;
    s.side = WHITE;
    expect(s.play(q)).toBeNull();
    expect(s.ko?.side).toBe(BLACK);
    s.side = BLACK;
    expect(s.play(s.ko!.pos)).toBe('劫争：不能立即回提');
  });

  it('两次虚着后终局并可标记死子', () => {
    const s = new GoSession();
    s.play(PASS);
    s.play(PASS);
    expect(s.over).toBe(true);
    expect(s.result()).not.toBeNull();
    s.board[0] = BLACK;
    expect(s.toggleDead(0)).toBe(true);
    expect(s.dead.has(0)).toBe(true);
  });

  it('悔棋恢复棋盘、提子与终局状态', () => {
    const s = new GoSession();
    const p = idx(9, 9);
    s.play(p);
    s.play(PASS);
    s.play(PASS);
    expect(s.over).toBe(true);
    expect(s.undo()).toBe(true);
    expect(s.over).toBe(false);
    expect(s.board[p]).toBe(BLACK);
    expect(s.history).toHaveLength(2);
  });

  it('AI 领先时接受对手虚着', () => {
    const s = new GoSession();
    s.board[idx(0, 0)] = WHITE; // 白棋占优
    s.play(PASS); // 黑虚着，轮到白
    expect(s.side).toBe(WHITE);
    expect(s.shouldAiPass()).toBe(true);
  });
});

