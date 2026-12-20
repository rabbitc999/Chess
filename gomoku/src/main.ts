import { chooseMove, detectBackend, levelLabel } from './ai.js';
import { forbiddenKind, forbiddenLabel } from './forbidden.js';
import { emptyBoard, gameOver } from './engine.js';
import { resultSummary, sideAfterMoves, undoCount, winnerLabel } from './session.js';
import { BLACK, Board, Color, EMPTY, Level, N, opposite, rc, WHITE } from './types.js';

// ---- DOM ----
const canvas = document.getElementById('board') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const statusBox = document.getElementById('status')!;
const statusText = document.getElementById('statusText')!;
const toast = document.getElementById('toast')!;
const hintBtn = document.getElementById('hint') as HTMLButtonElement;
const showResultBtn = document.getElementById('showResult') as HTMLButtonElement;

const PAD = 30;
const STEP = (canvas.width - PAD * 2) / (N - 1);
let autoIntervalMs = 1000; // AI 对战落子间隔：1000ms（1 秒）或 500ms（半秒）

// 观赏性扰动：各档都在最优走法附近随机选，让每盘棋都不同。
// 人机对战与 AI 对战都会注入；提示功能仍用最优解，不参与扰动。
const SPECTATOR_NOISE: Record<Level, number> = { easy: 0.55, medium: 0.35, hard: 0.22 };

/** 每步生成不同的随机种子：时间 + 局号 + 步数，保证同一开局每盘走出不同棋 */
function nextSeed(): number {
  return (Date.now() ^ (gameId * 0x9E3779B1) ^ (history.length * 0x85EBCA6B)) >>> 0;
}

let board: Board = emptyBoard();
let history: number[] = [];
let mode: 'human' | 'ai' = 'human';
let playerColor: Color = BLACK;
let side: Color = BLACK;
let level: Level = 'medium';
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

const stoneName = (c: Color): string => (c === BLACK ? '黑棋' : '白棋');
const stepLabel = (): string => (autoIntervalMs === 500 ? '半秒' : '1 秒');

function px(c: number): number { return PAD + c * STEP; }

function showToast(msg: string): void {
  toast.textContent = msg;
  toast.classList.add('show');
  window.setTimeout(() => toast.classList.remove('show'), 1600);
}

function setStatus(text: string, kind: '' | 'wait' | 'over' = ''): void {
  statusText.textContent = text;
  statusBox.querySelector('.dot')!.className = `dot ${kind}`;
}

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

function updateStats(_nodes = 0, _ms = 0): void {
  // 统计面板已移除，保留空实现以兼容调用点
}

function levelFor(_color: Color): Level {
  // AI 对战：每步随机选一档难度，界面不显示；人机对战用玩家所选难度
  if (mode === 'ai') {
    const all: Level[] = ['easy', 'medium', 'hard'];
    return all[Math.floor(Math.random() * all.length)];
  }
  return level;
}

function updateModeUI(): void {
  document.querySelectorAll<HTMLElement>('.human-only').forEach(el => el.classList.toggle('hidden', mode === 'ai'));
  document.querySelectorAll<HTMLElement>('.ai-only').forEach(el => el.classList.toggle('hidden', mode !== 'ai'));
}

function stopAuto(): void {
  if (autoTimer !== undefined) { clearTimeout(autoTimer); autoTimer = undefined; }
  autoPlaying = false;
}

function scheduleAuto(): void {
  if (mode !== 'ai' || !autoPlaying || finished || autoTimer !== undefined) return;
  autoTimer = window.setTimeout(() => {
    autoTimer = undefined;
    void aiTurn();
  }, autoIntervalMs);
}

async function aiTurn(): Promise<void> {
  if (finished || thinking) return;
  const myGame = gameId;
  const mover = side;
  thinking = true;
  setStatus(mode === 'ai' ? `${stoneName(mover)} AI 正在思考…` : 'AI 正在思考…', 'wait');
  await new Promise(res => setTimeout(res, mode === 'ai' ? 60 : 180));
  try {
    if (myGame !== gameId) return;
    const moverLevel = levelFor(mover);
    // 人机对战与 AI 对战都注入动态种子 + 观赏性噪声，让每盘棋都不同
    const result = await chooseMove(
      board, mover, moverLevel, nextSeed(), SPECTATOR_NOISE[moverLevel],
      history.length, mode === 'ai', forbidden,
    );
    if (myGame !== gameId) return;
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
      if (mode === 'ai') stopAuto();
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

/** 开新局；人机模式下玩家执白则 AI 先走，AI 对战模式下双方自动轮流走 */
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

document.querySelectorAll<HTMLElement>('.level[data-level]').forEach(el => {
  el.addEventListener('click', () => {
    level = el.dataset.level as Level;
    document.querySelectorAll('.level[data-level]').forEach(x => x.classList.toggle('active', x === el));
    showToast(`难度已切换为「${levelLabel(level)}」`);
  });
});

document.getElementById('newGame')!.addEventListener('click', () => {
  resetGame(mode === 'ai' ? 'AI 对战重新开始' : (playerColor === BLACK ? '新开一局，你执黑先行' : '新开一局，AI 执黑先手'));
});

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

hintBtn.addEventListener('click', async () => {
  if (mode !== 'human' || finished || thinking) return;
  thinking = true;
  setStatus('正在计算提示…', 'wait');
  try {
    const r = await chooseMove(board, side, level, undefined, undefined, 0, false, forbidden);
    hintPos = r.pos;
    updateStats(r.nodes, r.ms);
    showToast(`建议落在第 ${rc(r.pos)[0] + 1} 行 第 ${rc(r.pos)[1] + 1} 列`);
    setStatus(side === playerColor ? '轮到你落子' : 'AI 正在思考…');
    render();
  } finally {
    thinking = false;
  }
});

/** 显示结果：让双方 AI 立即连续落子，快进到终局并停在该结果上 */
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
      const moverLevel = levelFor(mover);
      const result = await chooseMove(
        board, mover, moverLevel, nextSeed(), SPECTATOR_NOISE[moverLevel],
        history.length, mode === 'ai', forbidden,
      );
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
