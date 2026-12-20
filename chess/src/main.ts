import { chooseMove, LEVELS, Level, probeBackend, TEMPO } from './ai.js';
import { doMove, initialBoard } from './board.js';
import { evaluateForSide } from './evaluation.js';
import { gameStatus, legalMoves, moveToChinese } from './moves.js';
import { trainedWeights } from './ai.js';
import { sideAfterMoves, undoCount, winnerLabel } from './session.js';
import { BLACK, Board, Color, EMPTY, Move, RED, colorOf, rc } from './types.js';

const canvas = document.getElementById('board') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const statusBox = document.getElementById('status')!;
const statusText = document.getElementById('statusText')!;
const undoBtn = document.getElementById('undo') as HTMLButtonElement;
const newBtn = document.getElementById('newGame') as HTMLButtonElement;
const diffEl = document.getElementById('difficulty')!;
const hintBtn = document.getElementById('hint') as HTMLButtonElement;
const showResultBtn = document.getElementById('showResult') as HTMLButtonElement;
const toast = document.getElementById('toast')!;

const CELL = 56, OX = 56, OY = 58;
let autoIntervalMs = 1000; // AI 对战落子间隔：1000ms（1 秒）或 500ms（半秒）
const NAMES: Record<number, string> = {
  1: '帅', 2: '仕', 3: '相', 4: '马', 5: '车', 6: '炮', 7: '兵',
  9: '将', 10: '士', 11: '象', 12: '马', 13: '车', 14: '炮', 15: '卒',
};

type Mode = 'human' | 'ai';
let board: Board = initialBoard();
let side: Color = RED;
let selected: number | null = null;
let legal: Move[] = [];
let mode: Mode = 'human';
let playerColor: Color = RED;
let level: Level = 'medium';       // 人机模式 AI 难度（AI 对战时忽略，改用随机难度）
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

const px = (col: number) => OX + col * CELL;
const py = (row: number) => OY + row * CELL;
const colorName = (c: Color): string => (c === RED ? '红棋' : '黑棋');
const stepLabel = (): string => (autoIntervalMs === 500 ? '半秒' : '1 秒');

function showToast(msg: string): void {
  toast.textContent = msg;
  toast.classList.add('show');
  window.setTimeout(() => toast.classList.remove('show'), 1600);
}

function setStatus(text: string, kind: '' | 'wait' | 'over' = ''): void {
  statusText.innerHTML = text;
  statusBox.querySelector('.dot')!.className = `dot ${kind}`;
}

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

function renderMoves(): void { /* 棋谱面板已移除 */ }

function levelFor(_c: Color): Level {
  // AI 对战：每步随机选一档，且界面不显示难度；人机对战用玩家所选难度
  if (mode === 'ai') {
    const all: Level[] = ['easy', 'medium', 'hard'];
    return all[Math.floor(Math.random() * all.length)];
  }
  return level;
}

function backendTag(): string {
  return rustOnline ? 'Rust 后端' : '浏览器 TS 引擎';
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

function applyMove(move: Move, mover: Color): void {
  const notation = moveToChinese(board, move);
  history.push({ board: board.slice(), move, notation, mover });
  doMove(board, move);
  side = sideAfterMoves(history.length);
  selected = null; legal = []; hintMove = null;
  draw(); renderMoves();
  undoBtn.disabled = history.length < 2;
}

function checkEnd(): boolean {
  const st = gameStatus(board, side);
  // AI 对战：达到裁决上限仍未分胜负时，按局面评估判定胜负（保证对局不会过长）
  if (!st.over && mode === 'ai' && history.length >= TEMPO.hardStopPly) {
    const adv = evaluateForSide(board, trainedWeights(), RED);
    const verdict = adv > 30 ? RED : adv < -30 ? BLACK : null;
    finished = true;
    gameWinner = verdict;
    stopAuto();
    setStatus(winnerLabel(verdict, null, verdict === null ? 'draw' : 'limit'), 'over');
    showToast(verdict === null ? '和棋（到达步数上限）' : '本局结束，可新开一局');
    return true;
  }
  if (!st.over) return false;
  finished = true;
  gameWinner = st.winner;
  if (mode === 'ai') stopAuto();
  const player = mode === 'ai' ? null : playerColor;
  setStatus(winnerLabel(st.winner, player, st.reason), 'over');
  showToast(st.winner === null ? '和棋' : '本局结束，可新开一局');
  return true;
}

async function aiTurn(): Promise<void> {
  if (finished || busy) return;
  const myGame = gameId;
  const mover = side;
  busy = true;
  const useLevel = levelFor(mover);
  setStatus(mode === 'ai' ? `${colorName(mover)} AI 思考中…` : 'AI 思考中…', 'wait');
  await new Promise(r => setTimeout(r, mode === 'ai' ? 60 : 180));
  try {
    if (myGame !== gameId) return;
    const result = await chooseMove(board, mover, useLevel, rustOnline,
      mode === 'ai', history.length);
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

document.querySelectorAll<HTMLElement>('.level[data-mode]').forEach(el => {
  el.addEventListener('click', () => {
    mode = el.dataset.mode === 'ai' ? 'ai' : 'human';
    document.querySelectorAll('.level[data-mode]').forEach(x => x.classList.toggle('active', x === el));
    resetGame(mode === 'ai' ? `AI 对战开始，双方每 ${stepLabel()}落一子` : '切换为人机对战');
  });
});

document.querySelectorAll<HTMLElement>('.level[data-color]').forEach(el => {
  el.addEventListener('click', () => {
    playerColor = el.dataset.color === 'black' ? BLACK : RED;
    document.querySelectorAll('.level[data-color]').forEach(x => x.classList.toggle('active', x === el));
    resetGame(playerColor === RED ? '你执红，先手落子' : '你执黑，AI 执红先手');
  });
});

document.querySelectorAll<HTMLElement>('.level[data-level]').forEach(el => {
  el.addEventListener('click', () => {
    level = el.dataset.level as Level;
    document.querySelectorAll('.level[data-level]').forEach(x => x.classList.toggle('active', x === el));
    showToast(`难度已切换为「${LEVELS[level].label}」`);
  });
});

newBtn.addEventListener('click', () => resetGame(mode === 'ai' ? 'AI 对战重新开始' : '新开一局'));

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

hintBtn.addEventListener('click', async () => {
  if (mode !== 'human' || busy || finished) return;
  busy = true;
  setStatus('正在计算提示…', 'wait');
  try {
    const r = await chooseMove(board, side, level, rustOnline);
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
      const useLevel = levelFor(mover);
      const result = await chooseMove(board, mover, useLevel, rustOnline, true, history.length);
      if (myGame !== gameId) return;
      if (result.backend === 'typescript' && rustOnline) rustOnline = false;
      applyMove(result.move, mover);
      if (checkEnd()) break; // checkEnd 已写入胜负状态（红方/黑方 AI 获胜）
      await new Promise(r => setTimeout(r, 0)); // 让出主线程以刷新画面
    }
  } catch (e) {
    console.error(e);
    setStatus('推演出错，请新开一局', 'over');
  } finally {
    if (myGame === gameId) fastForwarding = false;
  }
}

showResultBtn.addEventListener('click', () => { void fastForwardToEnd(); });

(async () => {
  rustOnline = await probeBackend();
  resetGame();
})();
