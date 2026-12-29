import { chooseMove, DEFAULT_DIFFICULTY, DIFFICULTY_DEPTH, DIFFICULTY_LABEL, normalizeDifficulty, probeBackend, Difficulty } from './ai.js';
import { doMove, initialBoard } from './board.js';
import { gameStatus, legalMoves, moveToChinese } from './moves.js';
import { sideAfterMoves, undoCount, winnerLabel } from './session.js';
import { BLACK, Board, Color, EMPTY, Move, RED, colorOf, rc } from './types.js';

const canvas = document.getElementById('board') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const statusBox = document.getElementById('status')!;
const statusText = document.getElementById('statusText')!;
const undoBtn = document.getElementById('undo') as HTMLButtonElement;
const newBtn = document.getElementById('newGame') as HTMLButtonElement;
const hintBtn = document.getElementById('hint') as HTMLButtonElement;
const showResultBtn = document.getElementById('showResult') as HTMLButtonElement;
const statsBody = document.getElementById('statsBody')!;
const toast = document.getElementById('toast')!;

/** 棋盘绘制参数：格宽与左上角偏移（像素），逻辑坐标到画布坐标的换算都基于它们。 */
const CELL = 56, OX = 56, OY = 58;
let autoIntervalMs = 1000; // AI 对战落子间隔：1000ms（1 秒）或 500ms（半秒）
/** 棋子编码到汉字的映射，绘制棋子时按编码直接取字。 */
const NAMES: Record<number, string> = {
  1: '帅', 2: '仕', 3: '相', 4: '马', 5: '车', 6: '炮', 7: '兵',
  9: '将', 10: '士', 11: '象', 12: '马', 13: '车', 14: '炮', 15: '卒',
};

/** 对局模式：human 为人机对战（玩家执 playerColor），ai 为双方 AI 自动对战。 */
type Mode = 'human' | 'ai';
let board: Board = initialBoard();
let side: Color = RED;
let selected: number | null = null;
let legal: Move[] = [];
let mode: Mode = 'human';
let playerColor: Color = RED;
let difficulty: Difficulty = DEFAULT_DIFFICULTY;
let rustOnline = false;
let busy = false;
let finished = false;
let gameWinner: Color | null = null;
let hintMove: Move | null = null;
let gameId = 0;
let autoPlaying = false;
let autoTimer: number | undefined;
let fastForwarding = false; // 显示结果时的快速推演进行中
let history: { board: Board; move: Move; notation: string; mover: Color }[] = [];

// AI 对战步数统计：不设上限，仅累计并展示
let finishedGames = 0;
let totalPlies = 0;
let minPlies = Infinity;
let maxPlies = 0;
/**
 * 刷新 AI 对战统计面板：显示已结束局数、平均/最短/最长手数。
 * 统计只累计并展示，不设步数上限，也不干预对局进程。
 */
function renderStats(): void {
  if (finishedGames === 0) { statsBody.textContent = '尚无结束的对局'; return; }
  statsBody.innerHTML = `已结束 <b>${finishedGames}</b> 局 · 平均 <b>${(totalPlies / finishedGames).toFixed(1)}</b> 手`
    + ` · 最短 <b>${minPlies}</b> · 最长 <b>${maxPlies}</b>`;
}
/**
 * 把一局 AI 对战的手数并入累计统计，并立即刷新面板。
 * @param plies 该局实际落子数
 */
function recordFinishedGame(plies: number): void {
  finishedGames++;
  totalPlies += plies;
  minPlies = Math.min(minPlies, plies);
  maxPlies = Math.max(maxPlies, plies);
  renderStats();
}

/** 列号 -> 画布 x 坐标；绘制棋盘与点击命中判定共用。 */
const px = (col: number) => OX + col * CELL;
/** 行号 -> 画布 y 坐标；与 px 一起保证点击坐标换算和绘制一致。 */
const py = (row: number) => OY + row * CELL;
/** 颜色转界面称呼（红棋/黑棋）。 */
const colorName = (c: Color): string => (c === RED ? '红棋' : '黑棋');
/** 当前落子间隔的中文描述，供状态栏展示。 */
const stepLabel = (): string => (autoIntervalMs === 500 ? '半秒' : '1 秒');

/**
 * 短暂弹出提示条；1.6 秒后移除 show 类，多次调用会重置计时。
 * @param msg 提示文字
 */
function showToast(msg: string): void {
  toast.textContent = msg;
  toast.classList.add('show');
  window.setTimeout(() => toast.classList.remove('show'), 1600);
}

/**
 * 更新状态栏文字与圆点样式：wait 表示思考中，over 表示终局，空串为普通提示。
 * @param text 状态文字（支持 HTML）
 * @param kind 状态类型
 */
function setStatus(text: string, kind: '' | 'wait' | 'over' = ''): void {
  statusText.innerHTML = text;
  statusBox.querySelector('.dot')!.className = `dot ${kind}`;
}

/**
 * 重绘整块画布：先画棋盘线和九宫斜线，再画炮位/兵位标记、可落点与选中框，最后画棋子、最近一步和提示。
 * 采用全量重绘而非增量擦除，因为状态变化（选子、提示、悔棋）通常涉及多个位置。
 */
function draw(): void {
  ctx.fillStyle = '#e8c793';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = '#6b4a25';
  for (let r = 0; r < 10; r++) {
    ctx.beginPath(); ctx.moveTo(px(0), py(r)); ctx.lineTo(px(8), py(r)); ctx.stroke();
  }
  for (let c = 0; c < 9; c++) {
    if (c === 0 || c === 8) {
      ctx.beginPath(); ctx.moveTo(px(c), py(0)); ctx.lineTo(px(c), py(9)); ctx.stroke();
    } else {
      ctx.beginPath(); ctx.moveTo(px(c), py(0)); ctx.lineTo(px(c), py(4)); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(px(c), py(5)); ctx.lineTo(px(c), py(9)); ctx.stroke();
    }
  }
  /**
   * 画九宫斜线：从 (3,r0)-(5,r1) 与 (5,r0)-(3,r1) 两条对角线交叉。
   * @param r0 上边界行（黑方 0 / 红方 7）
   * @param r1 下边界行（黑方 2 / 红方 9）
   */
  const diag = (r0: number, r1: number) => {
    ctx.beginPath(); ctx.moveTo(px(3), py(r0)); ctx.lineTo(px(5), py(r1)); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(px(5), py(r0)); ctx.lineTo(px(3), py(r1)); ctx.stroke();
  };
  diag(0, 2); diag(7, 9);
  ctx.fillStyle = '#7a562c';
  ctx.font = 'bold 24px "PingFang SC","Microsoft YaHei",serif';
  ctx.textBaseline = 'middle';
  ctx.fillText('楚 河', px(1.4), py(4.5));
  ctx.fillText('漢 界', px(5.4), py(4.5));
  // 炮位与兵位的「十」字标记：只在特定交叉点绘制，且要避开河界方向
  const marks: [number, number][] = [[2, 1], [2, 7], [7, 1], [7, 7],
    [3, 0], [3, 2], [3, 4], [3, 6], [3, 8], [6, 0], [6, 2], [6, 4], [6, 6], [6, 8]];
  for (const [r, c] of marks) {
    ctx.strokeStyle = '#6b4a25'; ctx.lineWidth = 1;
    const x = px(c), y = py(r), d = 5, g = 3;
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
      const corners: [number, number][] = [[x + sx * g, y + sy * (g + d)], [x + sx * (g + d), y + sy * g]];
      ctx.beginPath();
      ctx.moveTo(x + sx * g, y + sy * g);
      ctx.lineTo(corners[0][0], corners[0][1]);
      ctx.moveTo(x + sx * g, y + sy * g);
      ctx.lineTo(corners[1][0], corners[1][1]);
      ctx.stroke();
    }
  }
  // 可落点提示
  if (selected !== null) {
    for (const m of legal) {
      const r = (m.to / 9) | 0, c = m.to % 9;
      ctx.beginPath();
      ctx.fillStyle = board[m.to] === EMPTY ? 'rgba(46,125,91,.45)' : 'rgba(196,52,43,.35)';
      ctx.arc(px(c), py(r), board[m.to] === EMPTY ? 9 : 25, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.beginPath();
    ctx.strokeStyle = '#d9a441'; ctx.lineWidth = 3;
    ctx.arc(px(selected % 9), py((selected / 9) | 0), 27, 0, Math.PI * 2);
    ctx.stroke();
  }
  // 棋子
  for (let sq = 0; sq < 90; sq++) {
    const p = board[sq];
    if (p === EMPTY) continue;
    const x = px(sq % 9), y = py((sq / 9) | 0);
    ctx.beginPath(); ctx.arc(x, y, 24, 0, Math.PI * 2);
    ctx.fillStyle = '#f7e9c9'; ctx.fill();
    ctx.lineWidth = 2.5; ctx.strokeStyle = colorOf(p) === RED ? '#b5342b' : '#2b3038'; ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y, 19.5, 0, Math.PI * 2);
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(120,90,50,.45)'; ctx.stroke();
    ctx.fillStyle = colorOf(p) === RED ? '#b5342b' : '#252b33';
    ctx.font = 'bold 26px "KaiTi","STKaiti","Microsoft YaHei",serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(NAMES[p], x, y + 1);
  }
  // 最近一步
  if (history.length) {
    const last = history[history.length - 1];
    for (const sq of [last.move.from, last.move.to]) {
      ctx.beginPath(); ctx.strokeStyle = '#d9a441'; ctx.lineWidth = 2;
      ctx.arc(px(sq % 9), py((sq / 9) | 0), 29, 0, Math.PI * 2); ctx.stroke();
    }
  }
  // 提示走法
  if (hintMove !== null) {
    for (const sq of [hintMove.from, hintMove.to]) {
      ctx.beginPath(); ctx.strokeStyle = '#2d7ff9'; ctx.lineWidth = 3;
      ctx.arc(px(sq % 9), py((sq / 9) | 0), 31, 0, Math.PI * 2); ctx.stroke();
    }
  }
}

/** 棋谱面板已移除，这里保留空实现以兼容原有调用点。 */
function renderMoves(): void { /* 棋谱面板已移除 */ }

/** 当前使用的引擎标签，用于区分 Rust 后端与浏览器内置引擎。 */
function backendTag(): string {
  return rustOnline ? 'Rust 后端' : '浏览器 TS 引擎';
}

/** 按当前模式切换人机/AI 专属按钮的可见性，AI 模式下顺带刷新统计。 */
function updateModeUI(): void {
  document.querySelectorAll<HTMLElement>('.human-only').forEach(el => el.classList.toggle('hidden', mode === 'ai'));
  document.querySelectorAll<HTMLElement>('.ai-only').forEach(el => el.classList.toggle('hidden', mode !== 'ai'));
  if (mode === 'ai') renderStats();
}

/** 停止 AI 自动对战定时器，并把 autoPlaying 置回 false。 */
function stopAuto(): void {
  if (autoTimer !== undefined) { clearTimeout(autoTimer); autoTimer = undefined; }
  autoPlaying = false;
}

/**
 * 安排下一次 AI 自动落子；只在 AI 模式、正在自动对战、未结束且没有挂起定时器时生效。
 * 用 gameId 之外的状态保护避免重复排队（autoTimer !== undefined）。
 */
function scheduleAuto(): void {
  if (mode !== 'ai' || !autoPlaying || finished || autoTimer !== undefined) return;
  autoTimer = window.setTimeout(() => {
    autoTimer = undefined;
    void aiTurn();
  }, autoIntervalMs);
}

/**
 * 新开一局：递增 gameId 使在途的异步 AI 结果失效，清空棋盘/历史/提示并重置所有状态。
 * 根据模式与执子颜色决定是等待玩家落子、立即让 AI 先手，还是开始自动对战。
 * @param message 可选的开局提示文字
 */
function resetGame(message?: string): void {
  gameId++;
  if (autoTimer !== undefined) { clearTimeout(autoTimer); autoTimer = undefined; }
  board = initialBoard();
  side = RED;
  selected = null; legal = []; busy = false; finished = false; gameWinner = null; hintMove = null; history = [];
  autoPlaying = mode === 'ai';
  updateModeUI();
  draw(); renderMoves();
  undoBtn.disabled = true;

  if (mode === 'ai') {
    setStatus(`AI 对战：红棋 AI 将在 ${stepLabel()}后落子`, 'wait');
    scheduleAuto();
  } else if (playerColor === BLACK) {
    setStatus('AI（红棋）先手，正在思考…', 'wait');
    void aiTurn();
  } else {
    setStatus(`轮到你落子（红棋）`);
  }
  if (message) showToast(message);
}

/**
 * 执行一步棋：先把走子前棋盘快照压入历史（供悔棋复原），再落子并切换到下一手。
 * 手数由历史长度推导，因此 side 不需要单独计数。
 * @param move 要落下的走法
 * @param mover 落子方
 */
function applyMove(move: Move, mover: Color): void {
  const notation = moveToChinese(board, move);
  history.push({ board: board.slice(), move, notation, mover });
  doMove(board, move);
  side = sideAfterMoves(history.length);
  selected = null; legal = []; hintMove = null;
  draw(); renderMoves();
  undoBtn.disabled = history.length < 2;
}

/**
 * 检查当前是否终局：若是则停掉自动对战、记录 AI 对战手数、展示胜负文案并弹提示。
 * @returns 是否已结束（调用方据此停止后续流程）
 */
function checkEnd(): boolean {
  const st = gameStatus(board, side);
  if (!st.over) return false;
  finished = true;
  gameWinner = st.winner;
  if (mode === 'ai') {
    stopAuto();
    recordFinishedGame(history.length);
  }
  const player = mode === 'ai' ? null : playerColor;
  setStatus(winnerLabel(st.winner, player, st.reason), 'over');
  showToast(st.winner === null ? '和棋' : '本局结束，可新开一局');
  return true;
}

/**
 * 异步让 AI 走一步：先延迟一点让界面有机会显示「思考中」，再调用统一选点接口并落子。
 * gameId 在等待/思考后都要复核，确保期间发生的新开一局或悔棋不会被旧结果覆盖；
 * 后端实际回退到 TS 时同步修正 rustOnline，后续不再徒劳请求后端。
 */
async function aiTurn(): Promise<void> {
  if (finished || busy) return;
  // 记录本次思考所属对局，中途新开/悔棋会使它失效
  const myGame = gameId;
  const mover = side;
  busy = true;
  setStatus(mode === 'ai' ? `${colorName(mover)} AI（${DIFFICULTY_LABEL[difficulty]}）思考中…`
    : `AI（${DIFFICULTY_LABEL[difficulty]}）思考中…`, 'wait');
  await new Promise(r => setTimeout(r, mode === 'ai' ? 60 : 180));
  try {
    if (myGame !== gameId) return;
    const result = await chooseMove(board, mover, rustOnline, difficulty);
    // 后端请求失败时框架已回退，需同步状态避免每步都超时等待
    if (result.backend === 'typescript' && rustOnline) rustOnline = false;
    if (myGame !== gameId) return;
    applyMove(result.move, mover);
    busy = false;
    if (checkEnd()) return;
    if (mode === 'ai') {
      setStatus(`${colorName(side)} AI 将在 ${stepLabel()}后落子`, 'wait');
      scheduleAuto();
    } else {
      setStatus(`轮到你落子（${colorName(side)}）`);
    }
  } catch (e) {
    console.error(e);
    if (mode === 'ai') stopAuto();
    setStatus('AI 出错，请新开一局', 'over');
  } finally {
    if (myGame === gameId) busy = false;
  }
}

/**
 * 画布点击：把屏幕坐标换算回行列，第一次点选子并列出其合法落点，第二次点落子。
 * 人机模式下且轮到玩家时才响应；点击圆心范围外（>26px）视为无效点击。
 */
canvas.addEventListener('click', (e) => {
  if (mode !== 'human' || busy || finished || side !== playerColor) return;
  const rect = canvas.getBoundingClientRect();
  const x = (e.clientX - rect.left) * (canvas.width / rect.width);
  const y = (e.clientY - rect.top) * (canvas.height / rect.height);
  const col = Math.round((x - OX) / CELL), row = Math.round((y - OY) / CELL);
  if (col < 0 || col > 8 || row < 0 || row > 9) return;
  if (Math.abs(px(col) - x) > 26 || Math.abs(py(row) - y) > 26) return;
  const sq = rc(row, col);
  const p = board[sq];
  if (selected === null) {
    if (p !== EMPTY && colorOf(p) === playerColor) {
      selected = sq; legal = legalMoves(board, playerColor).filter(m => m.from === sq); draw();
    }
    return;
  }
  if (p !== EMPTY && colorOf(p) === playerColor) {
    selected = sq; legal = legalMoves(board, playerColor).filter(m => m.from === sq); draw(); return;
  }
  const move = legal.find(m => m.to === sq);
  if (!move) { selected = null; legal = []; draw(); return; }
  applyMove(move, playerColor);
  if (checkEnd()) return;
  void aiTurn();
});

/** 模式切换按钮：人机对战 / AI 对战；切换后都按新模式重开一局。 */
document.querySelectorAll<HTMLElement>('.level[data-mode]').forEach(el => {
  el.addEventListener('click', () => {
    mode = el.dataset.mode === 'ai' ? 'ai' : 'human';
    document.querySelectorAll('.level[data-mode]').forEach(x => x.classList.toggle('active', x === el));
    resetGame(mode === 'ai' ? `AI 对战开始，双方每 ${stepLabel()}落一子` : '切换为人机对战');
  });
});

/** 执子颜色按钮：红先手，若选黑则由 AI 执红先走。 */
document.querySelectorAll<HTMLElement>('.level[data-color]').forEach(el => {
  el.addEventListener('click', () => {
    playerColor = el.dataset.color === 'black' ? BLACK : RED;
    document.querySelectorAll('.level[data-color]').forEach(x => x.classList.toggle('active', x === el));
    resetGame(playerColor === RED ? '你执红，先手落子' : '你执黑，AI 执红先手');
  });
});

/** FC 难度按钮：小孩 / 大人 / 老头，对应原版菜单 2 / 3 / 4 层搜索，默认老头。 */
document.querySelectorAll<HTMLElement>('.level[data-difficulty]').forEach(el => {
  el.addEventListener('click', () => {
    difficulty = normalizeDifficulty(el.dataset.difficulty);
    document.querySelectorAll('.level[data-difficulty]').forEach(x => x.classList.toggle('active', x === el));
    showToast(`AI 难度：${DIFFICULTY_LABEL[difficulty]}（FC 原版 ${DIFFICULTY_DEPTH[difficulty]} 层）`);
  });
});

/** 新开一局按钮：按当前模式给出不同提示。 */
newBtn.addEventListener('click', () => resetGame(mode === 'ai' ? 'AI 对战重新开始' : '新开一局'));

/**
 * 悔棋按钮：人机模式按 undoCount 弹 1~2 手（玩家胜只弹自己最后一手），AI 模式固定弹 2 手并暂停自动对战。
 * 直接把历史中保存的棋盘快照写回，避免逐手反算。
 */
undoBtn.addEventListener('click', () => {
  if (busy || history.length === 0) return;
  if (mode === 'ai') stopAuto();
  gameId++;
  const times = mode === 'ai'
    ? Math.min(2, history.length)
    : undoCount(playerColor, history.length, finished, gameWinner);
  for (let i = 0; i < times && history.length > 0; i++) {
    const h = history.pop()!;
    board = h.board;
  }
  side = sideAfterMoves(history.length);
  finished = false; gameWinner = null; hintMove = null; selected = null; legal = [];
  draw(); renderMoves();
  undoBtn.disabled = history.length < 2;
  if (mode === 'ai') {
    setStatus('AI 对战已暂停，点击「继续」恢复', 'wait');
  } else if (side !== playerColor) {
    setStatus('AI 思考中…', 'wait');
    void aiTurn();
  } else {
    setStatus(`轮到你落子（${colorName(side)}）`);
  }
  showToast(`已悔 ${times} 手`);
});

/** 提示按钮：调用与 AI 相同的选点逻辑，只高亮建议走法而不实际落子。 */
hintBtn.addEventListener('click', async () => {
  if (mode !== 'human' || busy || finished) return;
  busy = true;
  setStatus('正在计算提示…', 'wait');
  try {
    const r = await chooseMove(board, side, rustOnline, difficulty);
    hintMove = r.move;
    draw();
    setStatus(`轮到你落子（${colorName(side)}）`);
    showToast(`建议走法：${moveToChinese(board, r.move)}`);
  } finally {
    busy = false;
  }
});

// 落子速度切换：改变间隔并对正在运行的对局立即生效
document.querySelectorAll<HTMLElement>('.level[data-speed]').forEach(el => {
  el.addEventListener('click', () => {
    autoIntervalMs = el.dataset.speed === '500' ? 500 : 1000;
    document.querySelectorAll('.level[data-speed]').forEach(x => x.classList.toggle('active', x === el));
    // 若正在等待下一步，按新间隔重新计时
    if (mode === 'ai' && autoPlaying && !finished && !busy && !fastForwarding && autoTimer !== undefined) {
      clearTimeout(autoTimer);
      autoTimer = undefined;
      scheduleAuto();
    }
    showToast(`落子速度：${stepLabel()} / 步`);
  });
});

// 显示结果：让双方 AI 立即连续落子，快进到终局并停在该结果上
/**
 * 快进到终局：让双方 AI 连续落子，仅在每步之间让出一次主线程以刷新画面。
 * 若当前对局已结束，先自动开新局再推演；结束时停在当前结果上，而非立刻重开。
 */
async function fastForwardToEnd(): Promise<void> {
  if (mode !== 'ai' || fastForwarding) return;
  // 已结束则先自动开新局再推演，方便连续观看多盘结果
  if (finished) resetGame();
  fastForwarding = true;
  const myGame = gameId;
  if (autoTimer !== undefined) { clearTimeout(autoTimer); autoTimer = undefined; }
  autoPlaying = false;
  setStatus('正在推演最终棋局…', 'wait');

  try {
    while (myGame === gameId && !finished) {
      const mover = side;
      const result = await chooseMove(board, mover, rustOnline, difficulty);
      if (myGame !== gameId) return;
      if (result.backend === 'typescript' && rustOnline) rustOnline = false;
      applyMove(result.move, mover);
      if (checkEnd()) break; // checkEnd 已写入胜负状态（红方/黑方获胜）
      await new Promise(r => setTimeout(r, 0)); // 让出主线程以刷新画面
    }
  } catch (e) {
    console.error(e);
    setStatus('推演出错，请新开一局', 'over');
  } finally {
    if (myGame === gameId) fastForwarding = false;
  }
}

/** 显示结果按钮：触发快进推演，直到本局分出胜负。 */
showResultBtn.addEventListener('click', () => { void fastForwardToEnd(); });

/** 启动流程：先探测 Rust 后端，再按探测结果初始化第一局。 */
(async () => {
  rustOnline = await probeBackend();
  resetGame();
})();
