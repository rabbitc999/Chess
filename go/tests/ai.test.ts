// 围棋 AI 接口测试：手工棋形后端协议常量与浏览器内置引擎
import { describe, expect, it } from 'vitest';
import { BACKEND_URL, chooseMoveSync } from '../src/ai.js';
import { BLACK, emptyBoard, idx, PASS } from '../src/types.js';

describe('围棋 AI（手工棋形后端 + 浏览器内置）', () => {
  it('后端地址指向本地 18083 端口', () => {
    expect(BACKEND_URL).toBe('http://127.0.0.1:18083');
  });

  /** 浏览器内置引擎返回与后端一致的手工棋形选点 */
  it('空棋盘落点合法且标记 fallback', () => {
    const r = chooseMoveSync(emptyBoard(), BLACK);
    expect(r.engine).toBe('fallback');
    expect(r.pos).toBeGreaterThanOrEqual(0);
    expect(r.pos).toBeLessThan(361);
    expect(r.score).toBeGreaterThan(0);
  });

  it('相同局面兜底确定性一致', () => {
    const board = emptyBoard();
    board[idx(9, 9)] = BLACK;
    const a = chooseMoveSync(board, 2);
    const b = chooseMoveSync(board, 2);
    expect(a.pos).toBe(b.pos);
    expect(a.score).toBe(b.score);
  });

  it('无可落点时返回虚着 PASS', () => {
    const board = new Array(361).fill(BLACK);
    expect(chooseMoveSync(board, 2).pos).toBe(PASS);
  });
});
