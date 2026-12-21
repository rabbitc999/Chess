// 对局状态机测试：交替行棋、劫争限制、虚着终局、悔棋与死子标记
import { describe, expect, it } from 'vitest';
import { GoSession } from '../src/session.js';
import { BLACK, EMPTY, PASS, WHITE, idx, neighbors } from '../src/types.js';

describe('围棋对局状态', () => {
  /** 新局应为黑先、空历史、未终局，因此 result() 为 null */
  it('新局黑先', () => {
    const s = new GoSession();
    expect(s.side).toBe(BLACK);
    expect(s.history).toHaveLength(0);
    expect(s.result()).toBeNull();
  });

  /** 每次落子后行棋方交替，lastMove 指向刚落的那一手 */
  it('落子交替并更新最后一步', () => {
    const s = new GoSession();
    expect(s.play(idx(9, 9))).toBeNull();
    expect(s.side).toBe(WHITE);
    expect(s.lastMove).toBe(idx(9, 9));
    expect(s.play(idx(9, 10))).toBeNull();
    expect(s.side).toBe(BLACK);
  });

  /** 占点不能被重复落子；形成劫后禁止被提方立即回提 */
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

  /** 连续两次虚着结束对局，此后才能标记死子并结算 */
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

  /** 悔棋应撤销终局标志并恢复棋盘、行棋方与历史长度 */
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

  /** 对方虚着后己方领先，AI 应接受终局而不再落子 */
  it('AI 领先时接受对手虚着', () => {
    const s = new GoSession();
    s.board[idx(0, 0)] = WHITE; // 白棋占优
    s.play(PASS); // 黑虚着，轮到白
    expect(s.side).toBe(WHITE);
    expect(s.shouldAiPass()).toBe(true);
  });
});

