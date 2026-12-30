import { chooseMove, detectBackend } from './ai.js';
import { PASS } from './types.js';
import { GoSession } from './session.js';
import { BLACK, Color, WHITE, opposite, rc } from './types.js';

const canvas = document.getElementById('board') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const statusBox = document.getElementById('status')!;
const statusText = document.getElementById('statusText')!;
const toast = document.getElementById('toast')!;
const hintBtn = document.getElementById('hint') as HTMLButtonElement;
const showResultBtn = document.getElementById('showResult') as HTMLButtonElement;
const markDeadBtn = document.getElementById('markDead') as HTMLButtonElement;
const capBlack = document.getElementById('capBlack')!;
const capWhite = document.getElementById('capWhite')!;
const engineTag = document.getElementById('engineTag');
const statsBody = document.getElementById('statsBody');

const session = new GoSession();
const PAD = 30;
const STEP = (canvas.width - PAD * 2) / 18;
let mode: 'human' | 'ai' = 'human';
let playerColor: Color = BLACK;
let autoIntervalMs = 1000;
let gameId = 0;
let thinking = false;
let hintPos = -1;
let autoPlaying = false;
let autoTimer: number | undefined;
let fastForwarding = false;
let marking = false;
let engine: 'heuristic' | 'fallback' = 'fallback';

/** AI 自动落子间隔的中文描述 */
const stepLabel = () => (autoIntervalMs === 500 ? '半秒' : '1 秒');
/** 列号转画布像素 x 坐标 */
const px = (c: number) => PAD + c * STEP;

// AI 对战手数统计：不设上限，仅累计并展示
let finishedGames = 0;
let totalMoves = 0;
let minMoves = Infinity;
let maxMoves = 0;
/**
 * 刷新 AI 对战的手数统计面板；尚未有结束对局时显示占位文案。
 * 统计只累计不设上限，便于长期观察引擎表现。
 */
function renderStats(): void {
  if (!statsBody) return;
  if (finishedGames === 0) { statsBody.textContent = '尚无结束的对局'; return; }
  statsBody.innerHTML = `已结束 <b>${finishedGames}</b> 局 · 平均 <b>${(totalMoves / finishedGames).toFixed(1)}</b> 手`
    + ` · 最短 <b>${minMoves}</b> · 最长 <b>${maxMoves}</b>`;
}
/**
 * 记录一局 AI 对战的结束信息，更新局数、平均/最短/最长手数。
 * @param moves 本局总手数，取历史长度
 */
function recordFinishedGame(moves: number): void {
  finishedGames++;
  totalMoves += moves;
  minMoves = Math.min(minMoves, moves);
  maxMoves = Math.max(maxMoves, moves);
  renderStats();
}

/**
 * 显示短暂提示条，1.6 秒后自动淡出，避免打断棋局操作。
 * @param msg 提示文案
 */
function showToast(msg: string): void {
  toast.textContent = msg;
  toast.classList.add('show');
  window.setTimeout(() => toast.classList.remove('show'), 1600);
}

/**
 * 更新状态栏文字与圆点样式，wait/over 分别对应思考中与终局。
 * @param text 状态文案
 * @param kind 状态类别，默认普通
 */
function setStatus(text: string, kind: '' | 'wait' | 'over' = ''): void {
  statusText.textContent = text;
  statusBox.querySelector('.dot')!.className = `dot ${kind}`;
}

/**
 * 在画布上画一颗棋子：渐变模拟立体感，死子叠加红色叉号以便结算前辨认。
 * @param x 中心像素 x
 * @param y 中心像素 y
 * @param color 棋子颜色
 * @param radius 半径
 * @param dead 是否已被标记为死子
 */
function drawStone(x: number, y: number, color: Color, radius: number, dead: boolean): void {
  const grad = ctx.createRadialGradient(x - radius * 0.35, y - radius * 0.35, radius * 0.1, x, y, radius);
  if (color === BLACK) {
    grad.addColorStop(0, '#5c6670'); grad.addColorStop(0.45, '#1c242b'); grad.addColorStop(1, '#05090d');
  } else {
    grad.addColorStop(0, '#ffffff'); grad.addColorStop(0.6, '#e8e8e4'); grad.addColorStop(1, '#aab0b5');
  }
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = color === BLACK ? 'rgba(0,0,0,.6)' : 'rgba(120,120,120,.5)';
  ctx.lineWidth = 1;
  ctx.stroke();
  if (dead) {
    ctx.strokeStyle = color === BLACK ? '#ff8a8a' : '#c0392b';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x - radius * 0.6, y - radius * 0.6);
    ctx.lineTo(x + radius * 0.6, y + radius * 0.6);
    ctx.moveTo(x + radius * 0.6, y - radius * 0.6);
    ctx.lineTo(x - radius * 0.6, y + radius * 0.6);
    ctx.stroke();
  }
}

/**
 * 重绘整块棋盘：木纹背景、19 路网格、星位、棋子、最后一手与提示标记。
 * 同时刷新提子数、引擎标签和死子标记按钮状态；任何状态变更后都应调用。
 */
function render(): void {
  const size = canvas.width;
  const bg = ctx.createLinearGradient(0, 0, size, size);
  bg.addColorStop(0, '#e9c98f'); bg.addColorStop(0.5, '#dfb979'); bg.addColorStop(1, '#d3a85f');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = 'rgba(70,45,20,.72)';
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  for (let i = 0; i < 19; i++) {
    ctx.moveTo(px(0), px(i)); ctx.lineTo(px(18), px(i));
    ctx.moveTo(px(i), px(0)); ctx.lineTo(px(i), px(18));
  }
  ctx.stroke();
  ctx.strokeStyle = 'rgba(70,45,20,.9)';
  ctx.lineWidth = 2;
  ctx.strokeRect(px(0), px(0), px(18) - px(0), px(18) - px(0));
  ctx.fillStyle = 'rgba(60,40,18,.85)';
  for (const r of [3, 9, 15]) for (const c of [3, 9, 15]) {
    ctx.beginPath(); ctx.arc(px(c), px(r), 3, 0, Math.PI * 2); ctx.fill();
  }

  const radius = STEP * 0.46;
  for (let p = 0; p < session.board.length; p++) {
    if (session.board[p] === 0) continue;
    const [r, c] = rc(p);
    drawStone(px(c), px(r), session.board[p] as Color, radius, session.dead.has(p));
  }
  if (session.lastMove >= 0 && session.board[session.lastMove] !== 0) {
    const [r, c] = rc(session.lastMove);
    ctx.beginPath();
    ctx.arc(px(c), px(r), radius * 0.25, 0, Math.PI * 2);
    ctx.fillStyle = session.board[session.lastMove] === BLACK ? '#ffd166' : '#c0392b';
    ctx.fill();
  }
  if (hintPos >= 0 && session.board[hintPos] === 0) {
    const [r, c] = rc(hintPos);
    ctx.strokeStyle = '#2d7ff9'; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(px(c), px(r), radius * 0.9, 0, Math.PI * 2); ctx.stroke();
  }
  capBlack.textContent = String(session.captures[BLACK]);
  capWhite.textContent = String(session.captures[WHITE]);
  if (engineTag) {
    engineTag.textContent = engine === 'heuristic' ? '手工棋形 · 后端' : '手工棋形 · 浏览器';
    engineTag.className = `engine ${engine === 'heuristic' ? '' : 'ts'}`;
  }
  markDeadBtn.disabled = !session.over;
  markDeadBtn.textContent = marking ? '结束标记' : '标记死子';
  canvas.style.cursor = marking ? 'crosshair' : 'pointer';
}

/** 按当前模式切换「人机对战 / AI 对战」专属按钮的显示，并刷新统计面板 */
function updateModeUI(): void {
  document.querySelectorAll<HTMLElement>('.human-only').forEach(el => el.classList.toggle('hidden', mode === 'ai'));
  document.querySelectorAll<HTMLElement>('.ai-only').forEach(el => el.classList.toggle('hidden', mode !== 'ai'));
  if (mode === 'ai') renderStats();
}

/** 停止自动落子定时器，并清除自动对战标志 */
function stopAuto(): void {
  if (autoTimer !== undefined) { clearTimeout(autoTimer); autoTimer = undefined; }
  autoPlaying = false;
}

/**
 * 安排下一次 AI 自动落子。只在 AI 对战模式、未终局且没有待执行定时器时生效。
 * 用 setTimeout 而非 setInterval，便于在思考耗时变化时自然衔接。
 */
function scheduleAuto(): void {
  if (mode !== 'ai' || !autoPlaying || session.over || autoTimer !== undefined) return;
  autoTimer = window.setTimeout(() => { autoTimer = undefined; void aiTurn(); }, autoIntervalMs);
}

/** 终局收尾：停止自动落子、记录统计、展示胜负结果并进入死子标记阶段 */
function finishGame(): void {
  stopAuto();
  marking = false;
  if (mode === 'ai') recordFinishedGame(session.history.length);
  const result = session.result();
  setStatus(result ? `${session.status()}` : '本局结束', 'over');
  showToast('对局结束：可标记死子后重新结算，或新开一局');
  render();
}

/**
 * 执行一次 AI 回合：先判断是否可以接受虚着终局，再调用选点接口并落子。
 * gameId 用于作废「新开一局」后仍在途的旧回合，避免旧结果落到新棋盘上。
 * 若引擎给出的着法非法则退化为虚着，保证流程不中断。
 */
async function aiTurn(): Promise<void> {
  if (session.over || thinking) return;
  const myGame = gameId;
  const mover = session.side;
  thinking = true;
  setStatus(mode === 'ai' ? `${mover === BLACK ? '黑棋' : '白棋'} AI 正在思考…` : 'AI 正在思考…', 'wait');
  await new Promise(res => setTimeout(res, mode === 'ai' ? 40 : 120));
  try {
    // 等待选点期间可能已开新局，旧结果必须丢弃
    if (myGame !== gameId) return;
    if (session.shouldAiPass()) {
      const err = session.play(PASS);
      if (err) { showToast(err); return; }
      hintPos = -1;
      render();
      if (session.over) { finishGame(); return; }
      setStatus(`AI 选择虚着，${session.side === BLACK ? '黑棋' : '白棋'}行棋`, 'wait');
      if (mode === 'ai') scheduleAuto();
      return;
    }
    const result = await chooseMove(session.board, mover);
    if (myGame !== gameId) return;
    engine = result.engine;
    let err = session.play(result.pos);
    // 引擎偶尔会给出非法点（如忽略劫争），退化为虚着而不是卡住回合
    if (err && result.pos !== PASS) err = session.play(PASS);
    if (err) { showToast(err); return; }
    hintPos = -1;
    render();
    if (session.over) { finishGame(); return; }
    if (mode === 'ai') {
      setStatus(`${session.side === BLACK ? '黑棋' : '白棋'} AI 将在 ${stepLabel()}后行棋`, 'wait');
      scheduleAuto();
    } else {
      setStatus('轮到你落子');
    }
  } catch (e) {
    console.error(e);
    stopAuto();
    setStatus('AI 出错，请重开一局', 'over');
  } finally {
    if (myGame === gameId) thinking = false;
  }
}

/**
 * 开新局：递增 gameId 使在途的 AI 请求失效，重置会话并按模式安排先手。
 * @param message 开局时弹出的提示文案
 */
function resetGame(message: string): void {
  gameId++;
  stopAuto();
  session.reset();
  thinking = false;
  hintPos = -1;
  marking = false;
  fastForwarding = false;
  autoPlaying = mode === 'ai';
  updateModeUI();
  if (mode === 'ai') {
    setStatus(`AI 对战：黑棋 AI 将在 ${stepLabel()}后行棋`, 'wait');
    render();
    scheduleAuto();
  } else if (playerColor === WHITE) {
    setStatus('AI（黑棋）先手，正在思考…', 'wait');
    render();
    void aiTurn();
  } else {
    setStatus('黑棋行棋');
    render();
  }
  showToast(message);
}

canvas.addEventListener('click', ev => {
  // CSS 可能缩放画布，先把鼠标坐标换算回画布内部像素再定位最近交叉点
  const rect = canvas.getBoundingClientRect();
  const x = (ev.clientX - rect.left) * canvas.width / rect.width;
  const y = (ev.clientY - rect.top) * canvas.height / rect.height;
  const c = Math.round((x - PAD) / STEP);
  const r = Math.round((y - PAD) / STEP);
  if (r < 0 || r >= 19 || c < 0 || c >= 19) return;
  // 距离最近交叉点太远视为点空白处，避免误落子
  if (Math.abs(x - px(c)) > STEP * 0.6 || Math.abs(y - px(r)) > STEP * 0.6) return;
  const pos = r * 19 + c;

  if (marking && session.over) {
    if (session.toggleDead(pos)) { render(); setStatus(session.status(), 'over'); }
    return;
  }
  if (mode !== 'human' || session.over || thinking || session.side !== playerColor) return;
  const err = session.play(pos);
  if (err) { showToast(err); return; }
  hintPos = -1;
  render();
  if (session.over) { finishGame(); return; }
  setStatus('AI 正在思考…', 'wait');
  void aiTurn();
});

document.querySelectorAll<HTMLElement>('.level[data-mode]').forEach(el => {
  el.addEventListener('click', () => {
    mode = el.dataset.mode === 'ai' ? 'ai' : 'human';
    document.querySelectorAll('.level[data-mode]').forEach(x => x.classList.toggle('active', x === el));
    resetGame(mode === 'ai' ? `AI 对战开始，每 ${stepLabel()}落一子` : '切换为人机对战');
  });
});

document.querySelectorAll<HTMLElement>('.level[data-color]').forEach(el => {
  el.addEventListener('click', () => {
    playerColor = el.dataset.color === 'white' ? WHITE : BLACK;
    document.querySelectorAll('.level[data-color]').forEach(x => x.classList.toggle('active', x === el));
    resetGame(playerColor === BLACK ? '你执黑，先行落子' : '你执白，AI 执黑先手');
  });
});

document.querySelectorAll<HTMLElement>('.level[data-speed]').forEach(el => {
  el.addEventListener('click', () => {
    autoIntervalMs = el.dataset.speed === '500' ? 500 : 1000;
    document.querySelectorAll('.level[data-speed]').forEach(x => x.classList.toggle('active', x === el));
    if (mode === 'ai' && autoPlaying && !session.over && autoTimer !== undefined) {
      clearTimeout(autoTimer); autoTimer = undefined; scheduleAuto();
    }
    showToast(`落子速度：${stepLabel()} / 步`);
  });
});

document.getElementById('newGame')!.addEventListener('click', () => {
  resetGame(mode === 'ai' ? 'AI 对战重新开始' : '新开一局');
});

document.getElementById('undo')!.addEventListener('click', () => {
  if (thinking) return;
  stopAuto();
  let count = 0;
  while (session.history.length && count < 4) {
    session.undo(); count++;
    if (mode === 'human' && session.side === playerColor) break;
  }
  if (!count) { showToast('还没有可悔的棋'); return; }
  marking = false;
  hintPos = -1;
  render();
  setStatus(session.status());
  showToast(`已悔 ${count} 手`);
});

document.getElementById('pass')!.addEventListener('click', () => {
  if (mode === 'ai') { showToast('AI 对战中不能手动虚着'); return; }
  if (session.over || thinking || session.side !== playerColor) return;
  const err = session.play(PASS);
  if (err) { showToast(err); return; }
  hintPos = -1;
  render();
  if (session.over) { finishGame(); return; }
  setStatus('AI 正在思考…', 'wait');
  void aiTurn();
});

hintBtn.addEventListener('click', async () => {
  if (mode !== 'human' || session.over || thinking) return;
  thinking = true;
  setStatus('正在计算提示…', 'wait');
  try {
    const r = await chooseMove(session.board, session.side);
    engine = r.engine;
    hintPos = r.pos;
    render();
    if (r.pos === PASS) showToast('AI 建议虚着');
    else {
      const [row, col] = rc(r.pos);
      showToast(`建议落在第 ${row + 1} 行 第 ${col + 1} 列`);
    }
    setStatus(session.status());
  } finally { thinking = false; }
});

markDeadBtn.addEventListener('click', () => {
  if (!session.over) return;
  marking = !marking;
  render();
  showToast(marking ? '点击棋子标记为死子（再点取消）' : '已结束死子标记');
});

/**
 * 快速推演至终局：在 AI 对战模式下连续自行走完剩余对局，每步让出事件循环以刷新界面。
 * 用 400 步硬上限兜底，防止异常局面导致死循环。
 */
async function fastForwardToEnd(): Promise<void> {
  if (mode !== 'ai' || fastForwarding) return;
  if (session.over) resetGame('新棋局推演中');
  fastForwarding = true;
  const myGame = gameId;
  if (autoTimer !== undefined) { clearTimeout(autoTimer); autoTimer = undefined; }
  autoPlaying = false;
  setStatus('正在推演最终棋局…', 'wait');
  let guard = 0;
  try {
    while (myGame === gameId && !session.over && guard++ < 400) {
      const mover = session.side;
      if (session.shouldAiPass()) {
        session.play(PASS);
        render();
      } else {
        const result = await chooseMove(session.board, mover);
        if (myGame !== gameId) return;
        engine = result.engine;
        if (session.play(result.pos)) session.play(PASS);
        render();
      }
      if (myGame !== gameId || session.over) break;
      await new Promise(r => setTimeout(r, 0));
    }
    if (myGame === gameId && session.over) finishGame();
  } catch (e) {
    console.error(e);
    setStatus('推演出错，请重试', 'over');
  } finally {
    if (myGame === gameId) fastForwarding = false;
  }
}

showResultBtn.addEventListener('click', () => { void fastForwardToEnd(); });

void detectBackend(true).then(ok => { engine = ok ? 'heuristic' : 'fallback'; render(); });
updateModeUI();
render();
void opposite;
