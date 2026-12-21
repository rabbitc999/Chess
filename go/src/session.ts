import { scoreBoard, playMove, groupAndLiberties, Score } from './engine.js';
import { BLACK, Board, Color, PASS, emptyBoard, opposite, stoneName } from './types.js';

/** 一步棋之前的快照，用于悔棋时完整恢复局面 */
export interface HistoryEntry {
  /** 落子前的棋盘副本 */
  board: Board;
  /** 落子方 */
  side: Color;
  /** 落点索引，PASS 表示虚着 */
  pos: number;
  /** 本手提掉的子数 */
  captured: number;
  /** 本手形成的劫争禁止点，-1 表示无劫 */
  koPoint: number;
}

/** 一局围棋的完整状态，支持虚着、劫争、悔棋与死子标记 */
export class GoSession {
  /** 当前棋盘 */
  board: Board = emptyBoard();
  /** 下一手行棋方 */
  side: Color = BLACK;
  /** 逐步快照栈，栈顶为最近一步之前的状态 */
  history: HistoryEntry[] = [];
  /** 双方累计提子数 */
  captures: Record<Color, number> = { 1: 0, 2: 0 };
  /** 当前劫争：禁止某方在指定点立即回提 */
  ko: { pos: number; side: Color } | null = null;
  /** 连续虚着计数，达到 2 即终局 */
  passes = 0;
  /** 对局是否已结束 */
  over = false;
  /** 终局后被标记为死子的位置 */
  dead = new Set<number>();
  /** 最近一手落点，用于棋盘上高亮 */
  lastMove = -1;

  /** 清空所有状态，回到黑先的空棋盘 */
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

  /**
   * 落子或虚着，并同步更新提子、劫争与终局状态。
   * 劫争限制只针对刚被提子的一方，且在其下一次落子后自动解除。
   * 连续两次虚着直接终局，交由用户标记死子后再结算。
   * @param pos 落点索引或 PASS
   * @returns 非法时返回原因字符串，合法落子返回 null
   */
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

  /**
   * 悔一步棋：从快照恢复棋盘、行棋方与提子数，并清除终局和劫争状态。
   * 死子在悔棋后一律清空，因为原死子标记是针对旧棋盘做的。
   * 再从历史尾部倒推最近一个非虚着位置作为高亮，以及连续虚着数。
   * @returns 有历史可悔时返回 true
   */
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

  /**
   * 终局后切换某子的死子标记；空点、越界或未终局时忽略。
   * 死子会在数子时按提掉处理，从而修正粗略的中国数子法结果。
   * @param pos 待标记位置
   * @returns 标记发生切换返回 true
   */
  toggleDead(pos: number): boolean {
    if (!this.over || pos < 0 || pos >= this.board.length || this.board[pos] === 0) return false;
    if (this.dead.has(pos)) this.dead.delete(pos);
    else this.dead.add(pos);
    return true;
  }

  /**
   * 获取终局数子结果。
   * @returns 未终局返回 null，终局返回含死子修正的结算结果
   */
  result(): Score | null {
    return this.over ? scoreBoard(this.board, this.dead) : null;
  }

  /**
   * AI 是否需要虚着：对方刚虚着且自己领先时接受终局。
   * 这样可避免 AI 在已赢的局面继续落子拖延，也避免双方无意义地互填。
   * @returns 领先且存在连续虚着时返回 true
   */
  shouldAiPass(): boolean {
    if (this.passes === 0) return false;
    const s = scoreBoard(this.board, this.dead);
    const lead = this.side === BLACK ? s.black - s.white : s.white - s.black;
    return lead > 0;
  }

  /**
   * 生成状态栏文案：终局显示胜负与目数，进行中显示轮到谁行棋。
   * @returns 可直接展示的中文描述
   */
  status(): string {
    const s = this.result();
    if (s) {
      const winner = s.winner === 0 ? '和棋' : `${stoneName(s.winner)}胜 ${s.margin} 目`;
      return `${winner}（黑 ${s.black} 目 / 白 ${s.white} 目）`;
    }
    return `${stoneName(this.side)}行棋`;
  }
}

/**
 * 判断某子所在棋块是否只剩一口气（打吃），用于界面提示。
 * 空点与越界位置不构成棋块，返回 false。
 * @param board 当前棋盘
 * @param pos 待检查位置
 * @returns 只剩一气时返回 true
 */
export function inAtari(board: Board, pos: number): boolean {
  const g = groupAndLiberties(board, pos);
  return g.stones.length > 0 && g.liberties.length === 1;
}
