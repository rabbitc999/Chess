import { scoreBoard, playMove, groupAndLiberties, Score } from './engine.js';
import { BLACK, Board, Color, PASS, emptyBoard, opposite, stoneName } from './types.js';

export interface HistoryEntry {
  board: Board;
  side: Color;
  pos: number;
  captured: number;
  koPoint: number;
}

/** 一局围棋的完整状态，支持虚着、劫争、悔棋与死子标记 */
export class GoSession {
  board: Board = emptyBoard();
  side: Color = BLACK;
  history: HistoryEntry[] = [];
  captures: Record<Color, number> = { 1: 0, 2: 0 };
  ko: { pos: number; side: Color } | null = null;
  passes = 0;
  over = false;
  dead = new Set<number>();
  lastMove = -1;

  reset(): void {
    this.board = emptyBoard();
    this.side = BLACK;
    this.history = [];
    this.captures = { 1: 0, 2: 0 };
    this.ko = null;
    this.passes = 0;
    this.over = false;
    this.dead = new Set();
    this.lastMove = -1;
  }

  /** 返回非法原因，合法时落子并返回 null */
  play(pos: number): string | null {
    if (this.over) return '本局已结束';
    if (pos !== PASS && (pos < 0 || pos >= this.board.length || this.board[pos] !== 0)) return '这里已有棋子';
    if (pos === this.ko?.pos && this.side === this.ko.side) return '劫争：不能立即回提';
    if (pos === PASS) {
      this.history.push({ board: this.board.slice(), side: this.side, pos: PASS, captured: 0, koPoint: -1 });
      this.passes++;
      this.ko = null;
      this.lastMove = -1;
      if (this.passes >= 2) this.over = true;
      this.side = opposite(this.side);
      return null;
    }
    const res = playMove(this.board, pos, this.side);
    if (!res) return '禁止自杀：落子后没有气';
    this.history.push({
      board: this.board.slice(), side: this.side, pos,
      captured: res.captured.length, koPoint: res.koPoint,
    });
    this.board = res.board;
    this.captures[this.side] += res.captured.length;
    this.ko = res.koPoint >= 0 ? { pos: res.koPoint, side: opposite(this.side) } : null;
    this.passes = 0;
    this.lastMove = pos;
    this.dead.delete(pos);
    this.side = opposite(this.side);
    return null;
  }

  undo(): boolean {
    const entry = this.history.pop();
    if (!entry) return false;
    this.board = entry.board;
    this.side = entry.side;
    this.captures[entry.side] -= entry.captured;
    this.ko = null;
    this.over = false;
    this.dead = new Set();
    this.passes = 0;
    this.lastMove = -1;
    for (let i = this.history.length - 1; i >= 0; i--) {
      const h = this.history[i];
      if (h.pos !== PASS) { this.lastMove = h.pos; break; }
      if (h.pos === PASS && i === this.history.length - 1) continue;
    }
    // 重新计算连续虚着数
    for (let i = this.history.length - 1; i >= 0; i--) {
      if (this.history[i].pos === PASS) this.passes++;
      else break;
    }
    return true;
  }

  toggleDead(pos: number): boolean {
    if (!this.over || pos < 0 || pos >= this.board.length || this.board[pos] === 0) return false;
    if (this.dead.has(pos)) this.dead.delete(pos);
    else this.dead.add(pos);
    return true;
  }

  result(): Score | null {
    return this.over ? scoreBoard(this.board, this.dead) : null;
  }

  /** AI 是否需要虚着：对方刚虚着且自己领先时接受终局 */
  shouldAiPass(): boolean {
    if (this.passes === 0) return false;
    const s = scoreBoard(this.board, this.dead);
    const lead = this.side === BLACK ? s.black - s.white : s.white - s.black;
    return lead > 0;
  }

  status(): string {
    const s = this.result();
    if (s) {
      const winner = s.winner === 0 ? '和棋' : `${stoneName(s.winner)}胜 ${s.margin} 目`;
      return `${winner}（黑 ${s.black} 目 / 白 ${s.white} 目）`;
    }
    return `${stoneName(this.side)}行棋`;
  }
}

/** 判断提子后自己是否只剩一口气（用于界面提示） */
export function inAtari(board: Board, pos: number): boolean {
  const g = groupAndLiberties(board, pos);
  return g.stones.length > 0 && g.liberties.length === 1;
}
