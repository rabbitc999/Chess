import { chooseMove, detectBackend } from './ai.js';
import { forbiddenKind, forbiddenLabel } from './forbidden.js';
import { emptyBoard, gameOver } from './engine.js';
import { resultSummary, sideAfterMoves, undoCount, winnerLabel } from './session.js';
import { BLACK, Board, Color, EMPTY, N, opposite, rc, WHITE } from './types.js';

// ---- DOM ----
const canvas = document.getElementById('board') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const statusBox = document.getElementById('status')!;
const statusText = document.getElementById('statusText')!;
const toast = document.getElementById('toast')!;
const hintBtn = document.getElementById('hint') as HTMLButtonElement;
const showResultBtn = document.getElementById('showResult') as HTMLButtonElement;
const statsBody = document.getElementById('statsBody');

const PAD = 30;
const STEP = (canvas.width - PAD * 2) / (N - 1);
let autoIntervalMs = 1000; // AI 对战落子间隔：1000ms（1 秒）或 500ms（半秒）

let board: Board = emptyBoard();
let history: number[] = [];
let mode: 'human' | 'ai' = 'human';
let playerColor: Color = BLACK;
let side: Color = BLACK;
let forbidden = true; // 黑方三三 / 四四 / 长连禁手，默认开启
let winner: Color | 0 | null = null;
let gameId = 0;
let finished = false;
let thinking = false;
let hintPos = -1;
let lastMove = -1;
let autoPlaying = false;
let autoTimer: number | undefined;
let fastForwarding = false; // 显示结果时的快速推演进行中

/**
 * 把颜色转成中文棋子名。
 * @param c 棋子颜色
 * @returns '黑棋' 或 '白棋'
 */
const stoneName = (c: Color): string => (c === BLACK ? '黑棋' : '白棋');
/**
 * 把落子间隔转成中文时间文案。
 * @returns '半秒' 或 '1 秒'
 */
const stepLabel = (): string => (autoIntervalMs === 500 ? '半秒' : '1 秒');

/**
 * 把列号换算成画布像素 x 坐标（PAD 为边距，STEP 为格距）。
 * @param c 列号
 * @returns 像素 x 坐标
 */
function px(c: number): number { return PAD + c * STEP; }

// AI 对战手数统计：不设上限，仅累计并展示
let finishedGames = 0;
let totalMoves = 0;
let minMoves = Infinity;
let maxMoves = 0;
/**
 * 把累计的 AI 对战统计渲染到统计面板（无数据时显示提示）。
 */
function renderStats(): void {
  if (!statsBody) return;
  if (finishedGames === 0) { statsBody.textContent = '尚无结束的对局'; return; }
  statsBody.innerHTML = `已结束 <b>${finishedGames}</b> 局 · 平均 <b>${(totalMoves / finishedGames).toFixed(1)}</b> 手`
    + ` · 最短 <b>${minMoves}</b> · 最长 <b>${maxMoves}</b>`;
}
/**
 * 记录一局已结束的 AI 对战手数，更新累计统计并刷新面板。
 * @param moves 该局总手数
 */
function recordFinishedGame(moves: number): void {
  finishedGames++;
  totalMoves += moves;
  minMoves = Math.min(minMoves, moves);
  maxMoves = Math.max(maxMoves, moves);
  renderStats();
}

/**
 * 显示一条短暂提示（toast），1.6 秒后自动淡出。
 * @param msg 提示文案
 */
function showToast(msg: string): void {
  toast.textContent = msg;
  toast.classList.add('show');
  window.setTimeout(() => toast.classList.remove('show'), 1600);
}

/**
 * 更新状态栏文案与指示灯样式（'' 常态 / wait 等待 / over 结束）。
 * @param text 状态文案
 * @param kind 指示灯类型
 */
function setStatus(text: string, kind: '' | 'wait' | 'over' = ''): void {
  statusText.textContent = text;
  statusBox.querySelector('.dot')!.className = `dot ${kind}`;
}

/**
 * 在画布 (x,y) 处画一颗棋子：用径向渐变模拟黑白子的立体高光与阴影。
 * @param x 像素 x 坐标
 * @param y 像素 y 坐标
 * @param color 棋子颜色
 * @param radius 半径
 */
function drawStone(x: number, y: number, color: Color, radius: number): void {
  const grad = ctx.createRadialGradient(x - radius * 0.35, y - radius * 0.35, radius * 0.1, x, y, radius);
  if (color === BLACK) {
    grad.addColorStop(0, '#5c6670');
    grad.addColorStop(0.45, '#1c242b');
    grad.addColorStop(1, '#05090d');
  } else {
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.6, '#e8e8e4');
    grad.addColorStop(1, '#aab0b5');
  }
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = color === BLACK ? 'rgba(0,0,0,.6)' : 'rgba(120,120,120,.5)';
  ctx.lineWidth = 1;
  ctx.stroke();
}

/**
 * 重绘整个棋盘：木纹背景、网格线与星位、所有棋子、最后落点标记与提示圈。
 * 每次局面变化后调用，画布是唯一的界面呈现。
 */
function render(): void {
  const size = canvas.width;
  const bg = ctx.createLinearGradient(0, 0, size, size);
  bg.addColorStop(0, '#e9c98f');
  bg.addColorStop(0.5, '#dfb979');
  bg.addColorStop(1, '#d3a85f');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = 'rgba(70,45,20,.72)';
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  for (let i = 0; i < N; i++) {
    ctx.moveTo(px(0), px(i));
    ctx.lineTo(px(N - 1), px(i));
    ctx.moveTo(px(i), px(0));
    ctx.lineTo(px(i), px(N - 1));
  }
  ctx.stroke();

  ctx.strokeStyle = 'rgba(70,45,20,.9)';
  ctx.lineWidth = 2;
  ctx.strokeRect(px(0), px(0), px(N - 1) - px(0), px(N - 1) - px(0));

  ctx.fillStyle = 'rgba(60,40,18,.85)';
  // 九个星位：行/列取 3、7、11（含天元 7,7），用于定位棋盘
  for (const r of [3, 7, 11]) for (const c of [3, 7, 11]) {
    ctx.beginPath();
    ctx.arc(px(c), px(r), 3, 0, Math.PI * 2);
    ctx.fill();
  }

  const radius = STEP * 0.43;
  for (let p = 0; p < board.length; p++) {
    if (board[p] === EMPTY) continue;
    const [r, c] = rc(p);
    drawStone(px(c), px(r), board[p] as Color, radius);
  }

  if (lastMove >= 0 && board[lastMove] !== EMPTY) {
    const [r, c] = rc(lastMove);
    ctx.beginPath();
    ctx.arc(px(c), px(r), radius * 0.28, 0, Math.PI * 2);
    ctx.fillStyle = board[lastMove] === BLACK ? '#ffd166' : '#c0392b';
    ctx.fill();
  }

  if (hintPos >= 0 && board[hintPos] === EMPTY) {
    const [r, c] = rc(hintPos);
    ctx.strokeStyle = '#2d7ff9';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(px(c), px(r), radius * 0.9, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(px(c) - radius * 0.4, px(r));
    ctx.lineTo(px(c) + radius * 0.4, px(r));
    ctx.moveTo(px(c), px(r) - radius * 0.4);
    ctx.lineTo(px(c), px(r) + radius * 0.4);
    ctx.stroke();
  }

}

/**
 * 占位实现：原统计面板已移除，保留空函数以兼容现有调用点。
 * @param _nodes 搜索节点数（已忽略）
 * @param _ms 搜索耗时（已忽略）
 */
function updateStats(_nodes = 0, _ms = 0): void {
  // 统计面板已移除，保留空实现以兼容调用点
}

/**
 * 根据当前模式切换界面元素的显示：人机模式显示 .human-only，AI 对战显示 .ai-only。
 */
function updateModeUI(): void {
  document.querySelectorAll<HTMLElement>('.human-only').forEach(el => el.classList.toggle('hidden', mode === 'ai'));
  document.querySelectorAll<HTMLElement>('.ai-only').forEach(el => el.classList.toggle('hidden', mode !== 'ai'));
  if (mode === 'ai') renderStats();
}

/**
 * 停止自动对战：清除待触发的定时器并关闭自动播放标志。
 */
function stopAuto(): void {
  if (autoTimer !== undefined) { clearTimeout(autoTimer); autoTimer = undefined; }
  autoPlaying = false;
}

/**
 * 安排下一手 AI 自动落子（仅 AI 对战模式、未结束且无待触发定时器时生效）。
 * 用 setTimeout 而非轮询，间隔由 autoIntervalMs 决定。
 */
function scheduleAuto(): void {
  if (mode !== 'ai' || !autoPlaying || finished || autoTimer !== undefined) return;
  autoTimer = window.setTimeout(() => {
    autoTimer = undefined;
    void aiTurn();
  }, autoIntervalMs);
}

/**
 * 执行一手 AI 落子：思考 -> 选点 -> 校验合法性 -> 落子 -> 判定胜负 -> 状态更新。
 * 用 myGame 快照比对 gameId，防止重开/悔棋后旧的异步结果污染当前对局。
 */
async function aiTurn(): Promise<void> {
  if (finished || thinking) return;
  // 快照局号：await 期间若开新局，gameId 会变化，借此丢弃过期结果
  const myGame = gameId;
  const mover = side;
  thinking = true;
  setStatus(mode === 'ai' ? `${stoneName(mover)} AI 正在思考…` : 'AI 正在思考…', 'wait');
  await new Promise(res => setTimeout(res, mode === 'ai' ? 60 : 180));
  try {
    if (myGame !== gameId) return;
    const result = await chooseMove(board, mover, forbidden);
    if (myGame !== gameId) return;
    // 兜底：若引擎返回占用点或黑方禁手点，改选第一个合法空点
    if (board[result.pos] !== EMPTY
      || (forbidden && mover === BLACK && forbiddenKind(board, result.pos, mover))) {
      const fallback = board.findIndex(v => v === EMPTY
        && !(forbidden && mover === BLACK && forbiddenKind(board, v, mover)));
      if (fallback >= 0) result.pos = fallback;
    }
    board[result.pos] = mover;
    history.push(result.pos);
    lastMove = result.pos;
    side = mode === 'ai' ? opposite(mover) : playerColor;
    updateStats(result.nodes, result.ms);
    const over = gameOver(board, result.pos);
    render();
    if (over !== null) {
      finished = true;
      winner = over;
      if (mode === 'ai') { stopAuto(); recordFinishedGame(history.length); }
      setStatus(
        mode === 'ai'
          ? (over === 0 ? '和棋：棋盘已满' : `${stoneName(over)}获胜`)
          : winnerLabel(over, playerColor),
        'over',
      );
      showToast(mode === 'ai' ? '本局结束，可新开一局' : (over === playerColor ? '恭喜，你赢了！' : 'AI 获胜，再来一局？'));
    } else if (mode === 'ai') {
      setStatus(`${stoneName(side)} AI 将在 ${stepLabel()}后落子`, 'wait');
      scheduleAuto();
    } else {
      setStatus('轮到你落子');
    }
  } catch (e) {
    console.error(e);
    if (mode === 'ai') stopAuto();
    setStatus('AI 出错，请重开一局', 'over');
  } finally {
    if (myGame === gameId) thinking = false;
  }
}

/**
 * 开新局；人机模式下玩家执白则 AI 先走，AI 对战模式下双方自动轮流走。
 * gameId 自增使所有进行中的异步 AI 回合失效。
 * @param message 开局时显示的提示文案
 */
function resetGame(message: string): void {
  gameId++;
  if (autoTimer !== undefined) { clearTimeout(autoTimer); autoTimer = undefined; }
  board = emptyBoard();
  history = [];
  side = BLACK;
  winner = null;
  finished = false;
  thinking = false;
  hintPos = -1;
  lastMove = -1;
  autoPlaying = mode === 'ai';
  updateStats();
  updateModeUI();

  if (mode === 'ai') {
    setStatus(`AI 对战：黑棋 AI 将在 ${stepLabel()}后落子`, 'wait');
    render();
    scheduleAuto();
  } else if (playerColor === WHITE) {
    setStatus('AI（黑棋）先手，正在思考…', 'wait');
    render();
    void aiTurn();
  } else {
    setStatus('轮到你落子');
    render();
  }
  showToast(message);
}

/**
 * 棋盘点击：把像素坐标换算成行列，校验空点与禁手后落子，随后触发 AI 应手。
 */
canvas.addEventListener('click', ev => {
  if (mode !== 'human' || finished || thinking || side !== playerColor) return;
  const rect = canvas.getBoundingClientRect();
  const x = (ev.clientX - rect.left) * canvas.width / rect.width;
  const y = (ev.clientY - rect.top) * canvas.height / rect.height;
  const c = Math.round((x - PAD) / STEP);
  const r = Math.round((y - PAD) / STEP);
  if (r < 0 || r >= N || c < 0 || c >= N) return;
  const pos = r * N + c;
  if (board[pos] !== EMPTY) return;
  if (Math.abs(x - px(c)) > STEP * 0.6 || Math.abs(y - px(r)) > STEP * 0.6) return;
  if (forbidden && playerColor === BLACK) {
    const kind = forbiddenKind(board, pos, BLACK);
    if (kind) { showToast(`禁手：${forbiddenLabel(kind)}，请改下别处`); return; }
  }

  board[pos] = playerColor;
  history.push(pos);
  lastMove = pos;
  hintPos = -1;
  side = opposite(playerColor);
  const over = gameOver(board, pos);
  render();
  if (over !== null) {
    finished = true;
    winner = over;
    setStatus(winnerLabel(over, playerColor), 'over');
  } else {
    setStatus('AI 正在思考…', 'wait');
    void aiTurn();
  }
});

document.querySelectorAll<HTMLElement>('.level[data-mode]').forEach(el => {
  el.addEventListener('click', () => {
    mode = el.dataset.mode === 'ai' ? 'ai' : 'human';
    document.querySelectorAll('.level[data-mode]').forEach(x => x.classList.toggle('active', x === el));
    resetGame(mode === 'ai' ? `AI 对战开始，双方每 ${stepLabel()}落一子` : '切换为人机对战');
  });
});

/**
 * 禁手开关：切换黑方三三/四四/长连禁手规则并重开对局。
 */
document.querySelectorAll<HTMLElement>('.level[data-forbidden]').forEach(el => {
  el.addEventListener('click', () => {
    forbidden = el.dataset.forbidden === 'on';
    document.querySelectorAll('.level[data-forbidden]').forEach(x => x.classList.toggle('active', x === el));
    resetGame(forbidden ? '禁手规则已开启：黑方禁用三三 / 四四 / 长连' : '禁手规则已关闭');
  });
});

document.querySelectorAll<HTMLElement>('.level[data-color]').forEach(el => {
  el.addEventListener('click', () => {
    playerColor = el.dataset.color === 'white' ? WHITE : BLACK;
    document.querySelectorAll('.level[data-color]').forEach(x => x.classList.toggle('active', x === el));
    resetGame(playerColor === BLACK ? '你执黑，先手落子' : '你执白，AI 执黑先手');
  });
});

document.getElementById('newGame')!.addEventListener('click', () => {
  resetGame(mode === 'ai' ? 'AI 对战重新开始' : (playerColor === BLACK ? '新开一局，你执黑先行' : '新开一局，AI 执黑先手'));
});

/**
 * 悔棋：弹出玩家与 AI 各一手（人机模式按 undoCount 决定），重置状态并按需触发 AI。
 */
document.getElementById('undo')!.addEventListener('click', () => {
  if (thinking) return;
  if (history.length === 0) { showToast('还没有可悔的棋'); return; }
  if (mode === 'ai') stopAuto();
  gameId++;
  const times = mode === 'ai'
    ? Math.min(2, history.length)
    : undoCount(playerColor, history.length, finished, winner);
  for (let i = 0; i < times && history.length > 0; i++) {
    board[history.pop()!] = EMPTY;
  }
  side = sideAfterMoves(history.length);
  winner = null;
  finished = false;
  lastMove = history.length ? history[history.length - 1] : -1;
  hintPos = -1;
  render();
  if (mode === 'ai') {
    setStatus('AI 对战已暂停，点击「继续」恢复', 'wait');
  } else if (side !== playerColor) {
    setStatus('AI 正在思考…', 'wait');
    void aiTurn();
  } else {
    setStatus('轮到你落子');
  }
  showToast(`已悔 ${times} 手`);
});

/**
 * 提示按钮：用最强搜索算出建议落点，在当前棋盘上画圈提示（不真正落子）。
 */
hintBtn.addEventListener('click', async () => {
  if (mode !== 'human' || finished || thinking) return;
  thinking = true;
  setStatus('正在计算提示…', 'wait');
  try {
    const r = await chooseMove(board, side, forbidden);
    hintPos = r.pos;
    updateStats(r.nodes, r.ms);
    showToast(`建议落在第 ${rc(r.pos)[0] + 1} 行 第 ${rc(r.pos)[1] + 1} 列`);
    setStatus(side === playerColor ? '轮到你落子' : 'AI 正在思考…');
    render();
  } finally {
    thinking = false;
  }
});

/**
 * 显示结果：让双方 AI 立即连续落子，快进到终局并停在该结果上。
 * 每步 await 让出主线程以刷新画面，guard 限制最多 N*N 步防止死循环。
 */
async function fastForwardToEnd(): Promise<void> {
  if (mode !== 'ai' || fastForwarding) return;
  // 已结束则先自动开新局再推演，方便连续观看多盘结果
  if (finished) resetGame('新棋局推演中');
  fastForwarding = true;
  const myGame = gameId;
  if (autoTimer !== undefined) { clearTimeout(autoTimer); autoTimer = undefined; }
  autoPlaying = false;
  setStatus('正在推演最终棋局…', 'wait');

  const maxPlies = N * N;
  let guard = 0;
  try {
    while (myGame === gameId && !finished && guard++ < maxPlies) {
      const mover = side;
      const result = await chooseMove(board, mover, forbidden);
      if (myGame !== gameId) return;
      if (board[result.pos] !== EMPTY
        || (forbidden && mover === BLACK && forbiddenKind(board, result.pos, mover))) {
        const fallback = board.findIndex(v => v === EMPTY
          && !(forbidden && mover === BLACK && forbiddenKind(board, v, mover)));
        if (fallback < 0) break;
        result.pos = fallback;
      }
      board[result.pos] = mover;
      history.push(result.pos);
      lastMove = result.pos;
      side = opposite(mover);
      const over = gameOver(board, result.pos);
      render();
      if (over !== null) {
        finished = true;
        winner = over;
        break;
      }
      await new Promise(r => setTimeout(r, 0)); // 让出主线程以刷新画面
    }
    if (myGame === gameId && finished) {
      recordFinishedGame(history.length);
      const label = winner === 0 || winner === null ? '和棋：棋盘已满' : resultSummary(winner, history.length);
      setStatus(label, 'over');
      showToast(winner === 0 || winner === null ? '和棋' : `${stoneName(winner as Color)}获胜`);
    }
  } catch (e) {
    console.error(e);
    setStatus('推演出错，请重试', 'over');
  } finally {
    if (myGame === gameId) fastForwarding = false;
  }
}

// 落子速度切换：改变间隔并对正在运行的对局立即生效
document.querySelectorAll<HTMLElement>('.level[data-speed]').forEach(el => {
  el.addEventListener('click', () => {
    autoIntervalMs = el.dataset.speed === '500' ? 500 : 1000;
    document.querySelectorAll('.level[data-speed]').forEach(x => x.classList.toggle('active', x === el));
    if (mode === 'ai' && autoPlaying && !finished && !fastForwarding && autoTimer !== undefined) {
      clearTimeout(autoTimer);
      autoTimer = undefined;
      scheduleAuto();
    }
    showToast(`落子速度：${stepLabel()} / 步`);
  });
});

showResultBtn.addEventListener('click', () => { void fastForwardToEnd(); });

void detectBackend(true);
updateModeUI();
render();
