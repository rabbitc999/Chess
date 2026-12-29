"use strict";
(() => {
  // src/types.ts
  var N = 15;
  var CELLS = N * N;
  var EMPTY = 0;
  var BLACK = 1;
  var WHITE = 2;
  var idx = (r, c) => r * N + c;
  var rc = (p) => [Math.floor(p / N), p % N];
  var opposite = (c) => c === BLACK ? WHITE : BLACK;
  var inBoard = (r, c) => r >= 0 && r < N && c >= 0 && c < N;

  // src/forbidden.ts
  var DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];
  function lineAt(board2, r, c, dr, dc) {
    const coords = [];
    let rr = r, cc = c;
    while (inBoard(rr - dr, cc - dc)) {
      rr -= dr;
      cc -= dc;
    }
    while (inBoard(rr, cc)) {
      coords.push(idx(rr, cc));
      rr += dr;
      cc += dc;
    }
    const values = [BLACK === 1 ? 2 : 1, ...coords.map((p) => board2[p]), BLACK === 1 ? 2 : 1];
    return { values, at: 1 + coords.findIndex((p) => p === idx(r, c)) };
  }
  function setAt(values, i, color) {
    const next = values.slice();
    next[i] = color;
    return next;
  }
  function runLength(values, i, color) {
    let n = 1;
    for (let k = i - 1; k >= 0 && values[k] === color; k--) n++;
    for (let k = i + 1; k < values.length && values[k] === color; k++) n++;
    return n;
  }
  function hasFour(values, at, color) {
    for (let d = -4; d <= 4; d++) {
      if (d === 0) continue;
      const i = at + d;
      if (i < 1 || i >= values.length - 1 || values[i] !== EMPTY) continue;
      const after = setAt(values, i, color);
      const run = runLength(after, at, color);
      if (run === 5) return true;
    }
    return false;
  }
  function isOpenFour(values, at, color) {
    const run = runLength(values, at, color);
    if (run !== 4) return false;
    let start = at, end = at;
    while (start > 0 && values[start - 1] === color) start--;
    while (end < values.length - 1 && values[end + 1] === color) end++;
    return values[start - 1] === EMPTY && values[end + 1] === EMPTY;
  }
  function hasThree(values, at, color) {
    for (let d = -3; d <= 3; d++) {
      if (d === 0) continue;
      const i = at + d;
      if (i < 1 || i >= values.length - 1 || values[i] !== EMPTY) continue;
      const after = setAt(values, i, color);
      if (runLength(after, at, color) < 3) continue;
      if (isOpenFour(after, i, color)) return true;
    }
    return false;
  }
  function forbiddenKind(board2, pos, color) {
    if (color !== BLACK || pos < 0 || pos >= CELLS || board2[pos] !== EMPTY) return null;
    const work = board2.slice();
    work[pos] = BLACK;
    const [r, c] = rc(pos);
    let fourDirs = 0;
    let threeDirs = 0;
    for (const [dr, dc] of DIRS) {
      const line = lineAt(work, r, c, dr, dc);
      if (runLength(line.values, line.at, BLACK) >= 6) return "overline";
      if (hasFour(line.values, line.at, BLACK)) fourDirs++;
      else if (hasThree(line.values, line.at, BLACK)) threeDirs++;
    }
    if (fourDirs >= 2) return "double-four";
    if (threeDirs >= 2) return "double-three";
    return null;
  }
  function forbiddenLabel(kind) {
    return kind === "overline" ? "长连禁手" : kind === "double-four" ? "四四禁手" : "三三禁手";
  }
  function isForbidden(board2, pos, color) {
    return forbiddenKind(board2, pos, color) !== null;
  }

  // src/engine.ts
  var DIRS2 = [[0, 1], [1, 0], [1, 1], [1, -1]];
  var WINDOW_SCORE = [0, 1, 20, 300, 5e3, 1e5];
  var MATE = 1e6;
  var INF = 1e12;
  var SEARCH_DEPTH = 3;
  var BEAM_WIDTH = 8;
  function emptyBoard() {
    return new Uint8Array(CELLS);
  }
  function winnerAt(board2, pos, color) {
    const [r, c] = rc(pos);
    for (const [dr, dc] of DIRS2) {
      let count = 1;
      for (let s = 1; s < 5; s++) {
        const rr = r + dr * s, cc = c + dc * s;
        if (!inBoard(rr, cc) || board2[idx(rr, cc)] !== color) break;
        count++;
      }
      for (let s = 1; s < 5; s++) {
        const rr = r - dr * s, cc = c - dc * s;
        if (!inBoard(rr, cc) || board2[idx(rr, cc)] !== color) break;
        count++;
      }
      if (count >= 5) return true;
    }
    return false;
  }
  function boardWinner(board2) {
    for (let p = 0; p < CELLS; p++) {
      const v = board2[p];
      if (v !== EMPTY && winnerAt(board2, p, v)) return v;
    }
    return 0;
  }
  function isFull(board2) {
    for (let p = 0; p < CELLS; p++) if (board2[p] === EMPTY) return false;
    return true;
  }
  function gameOver(board2, lastMove2) {
    if (lastMove2 !== void 0 && board2[lastMove2] !== EMPTY) {
      const v = board2[lastMove2];
      if (winnerAt(board2, lastMove2, v)) return v;
    }
    const w = boardWinner(board2);
    if (w !== 0) return w;
    if (isFull(board2)) return 0;
    return null;
  }
  function stoneCount(board2, r, c, color, dr, dc) {
    let n = 0, rr = r + dr, cc = c + dc;
    while (inBoard(rr, cc) && board2[idx(rr, cc)] === color) {
      n++;
      rr += dr;
      cc += dc;
    }
    return n;
  }
  function isWinningMove(board2, pos, color) {
    if (board2[pos] !== EMPTY) return false;
    const [r, c] = rc(pos);
    for (const [dr, dc] of DIRS2) {
      const n = 1 + stoneCount(board2, r, c, color, dr, dc) + stoneCount(board2, r, c, color, -dr, -dc);
      if (n >= 5) return true;
    }
    return false;
  }
  function nearbyCells(board2) {
    const marked = new Uint8Array(CELLS);
    let any = false;
    for (let p = 0; p < CELLS; p++) {
      if (board2[p] === EMPTY) continue;
      any = true;
      const [r, c] = rc(p);
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
        if (inBoard(r + dr, c + dc)) marked[idx(r + dr, c + dc)] = 1;
      }
    }
    if (!any) return [idx(7, 7)];
    const out = [];
    for (let p = 0; p < CELLS; p++) if (marked[p] && board2[p] === EMPTY) out.push(p);
    return out;
  }
  var LINES = (() => {
    const out = [];
    for (let r = 0; r < N; r++) out.push(Array.from({ length: N }, (_, c) => idx(r, c)));
    for (let c = 0; c < N; c++) out.push(Array.from({ length: N }, (_, r) => idx(r, c)));
    for (let s = 0; s < 2 * N - 1; s++) {
      const line = [];
      for (let r = 0; r < N; r++) {
        const c = s - r;
        if (c >= 0 && c < N) line.push(idx(r, c));
      }
      out.push(line);
    }
    for (let d = 0; d < 2 * N - 1; d++) {
      const line = [];
      for (let r = 0; r < N; r++) {
        const c = r + d - (N - 1);
        if (c >= 0 && c < N) line.push(idx(r, c));
      }
      out.push(line);
    }
    return out;
  })();
  function evaluate(board2, side2) {
    const opp = opposite(side2);
    let score = 0;
    for (const line of LINES) {
      for (let i = 0; i + 5 <= line.length; i++) {
        let mine = 0, theirs = 0;
        for (let k = 0; k < 5; k++) {
          const v = board2[line[i + k]];
          if (v === side2) mine++;
          else if (v === opp) theirs++;
        }
        if (mine > 0 && theirs === 0) score += WINDOW_SCORE[mine];
        else if (theirs > 0 && mine === 0) score -= WINDOW_SCORE[theirs];
      }
    }
    return score;
  }
  function pointScore(board2, pos, color) {
    if (board2[pos] !== EMPTY) return 0;
    const [r, c] = rc(pos);
    const opp = opposite(color);
    let score = 14 - Math.abs(r - 7) - Math.abs(c - 7);
    for (const [dr, dc] of DIRS2) {
      const line = [];
      for (let d = -4; d <= 4; d++) {
        const rr = r + dr * d, cc = c + dc * d;
        line.push(inBoard(rr, cc) ? board2[idx(rr, cc)] : opp);
      }
      line[4] = color;
      for (let start = 0; start <= 4; start++) {
        let mine = 0, blocked = false;
        for (let k = 0; k < 5; k++) {
          const v = line[start + k];
          if (v === opp) {
            blocked = true;
            break;
          }
          if (v === color) mine++;
        }
        if (!blocked) score += WINDOW_SCORE[mine];
      }
    }
    return score;
  }
  function localScore(board2, pos, color) {
    const opp = opposite(color);
    return pointScore(board2, pos, color) * 10 + pointScore(board2, pos, opp) * 9;
  }
  function legalMove(board2, pos, color, forbidden2) {
    return !(forbidden2 && color === BLACK && isForbidden(board2, pos, color));
  }
  function candidates(board2, color, limit, forbidden2 = false) {
    const opp = opposite(color);
    const scored = [];
    for (const p of nearbyCells(board2)) {
      if (!legalMove(board2, p, color, forbidden2)) continue;
      const s = isWinningMove(board2, p, color) ? 1e9 : isWinningMove(board2, p, opp) && legalMove(board2, p, opp, forbidden2) ? 9e8 : localScore(board2, p, color);
      scored.push([s, p]);
    }
    scored.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
    return scored.slice(0, limit).map((x) => x[1]);
  }
  function localSearch(board2, side2, options = {}) {
    const start = performance.now();
    const depth = options.depth ?? SEARCH_DEPTH;
    const width = options.width ?? BEAM_WIDTH;
    const forbidden2 = options.forbidden ?? false;
    const opp = opposite(side2);
    const work = board2.slice();
    let nodes = 0;
    const negamax = (player, d, alpha0, beta, ply) => {
      nodes++;
      if (d <= 0) return evaluate(work, player);
      let alpha = alpha0;
      const moves2 = candidates(work, player, width, forbidden2);
      if (!moves2.length) return evaluate(work, player);
      let best = -INF;
      for (const p of moves2) {
        if (isWinningMove(work, p, player)) {
          best = MATE - ply;
          break;
        }
        work[p] = player;
        const score = -negamax(opposite(player), d - 1, -beta, -alpha, ply + 1);
        work[p] = EMPTY;
        if (score > best) best = score;
        if (score > alpha) alpha = score;
        if (alpha >= beta) break;
      }
      return best;
    };
    const near = nearbyCells(work);
    const win = near.find((p) => legalMove(work, p, side2, forbidden2) && isWinningMove(work, p, side2));
    if (win !== void 0) {
      return { pos: win, score: MATE, nodes: 0, depth: 0, ms: Math.round(performance.now() - start), engine: "ts" };
    }
    const block = near.find((p) => legalMove(work, p, opp, forbidden2) && isWinningMove(work, p, opp));
    if (block !== void 0) {
      return { pos: block, score: MATE - 1, nodes: 0, depth: 0, ms: Math.round(performance.now() - start), engine: "ts" };
    }
    const moves = candidates(work, side2, width, forbidden2);
    let bestPos = moves[0] ?? idx(7, 7);
    let bestScore = -INF;
    for (const p of moves) {
      work[p] = side2;
      const score = -negamax(opp, depth - 1, -INF, INF, 1);
      work[p] = EMPTY;
      if (score > bestScore) {
        bestScore = score;
        bestPos = p;
      }
    }
    return {
      pos: bestPos,
      score: bestScore === -INF ? evaluate(work, side2) : bestScore,
      nodes,
      depth,
      ms: Math.round(performance.now() - start),
      engine: "ts"
    };
  }

  // src/ai.ts
  var BACKEND_URL = "http://127.0.0.1:18082";
  var backendState = null;
  async function withTimeout(promise, ms) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), ms);
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      if (timer !== void 0) clearTimeout(timer);
    }
  }
  async function detectBackend(force = false) {
    if (backendState !== null && !force) return backendState;
    try {
      const res = await withTimeout(fetch(`${BACKEND_URL}/health`), 700);
      backendState = res.ok && (await res.json()).engine === "rust";
    } catch {
      backendState = false;
    }
    return backendState;
  }
  async function chooseMove(board2, side2, forbidden2 = false) {
    if (await detectBackend()) {
      try {
        const res = await withTimeout(fetch(`${BACKEND_URL}/move`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ board: Array.from(board2), side: side2, forbidden: forbidden2 })
        }), 8e3);
        if (res.ok) {
          const data = await res.json();
          if (Number.isInteger(data.pos) && data.pos >= 0 && data.pos < 225 && board2[data.pos] === 0 && !(forbidden2 && side2 === 1 && isForbidden(board2, data.pos, side2))) {
            return { pos: data.pos, score: data.score, nodes: data.nodes, depth: data.depth, ms: data.ms, engine: "rust" };
          }
        }
      } catch {
        backendState = false;
      }
    }
    return localSearch(board2, side2, { depth: SEARCH_DEPTH, width: BEAM_WIDTH, forbidden: forbidden2 });
  }

  // src/session.ts
  function sideAfterMoves(n) {
    return n % 2 === 0 ? BLACK : WHITE;
  }
  function undoCount(player, historyLength, finished2, winner2) {
    const count = !finished2 ? 2 : winner2 === player ? 1 : 2;
    return Math.min(count, historyLength);
  }
  function winnerLabel(winner2, player) {
    if (winner2 === 0) return "和棋：棋盘已满";
    return `${winner2 === BLACK ? "黑棋" : "白棋"}获胜`;
  }
  function resultSummary(winner2, plies) {
    const result = winner2 === 0 ? "和棋：棋盘已满" : `${winner2 === BLACK ? "黑棋" : "白棋"}获胜`;
    return `${result} · 共 ${plies} 手`;
  }

  // src/main.ts
  var canvas = document.getElementById("board");
  var ctx = canvas.getContext("2d");
  var statusBox = document.getElementById("status");
  var statusText = document.getElementById("statusText");
  var toast = document.getElementById("toast");
  var hintBtn = document.getElementById("hint");
  var showResultBtn = document.getElementById("showResult");
  var statsBody = document.getElementById("statsBody");
  var PAD = 30;
  var STEP = (canvas.width - PAD * 2) / (N - 1);
  var autoIntervalMs = 1e3;
  var board = emptyBoard();
  var history = [];
  var mode = "human";
  var playerColor = BLACK;
  var side = BLACK;
  var forbidden = true;
  var winner = null;
  var gameId = 0;
  var finished = false;
  var thinking = false;
  var hintPos = -1;
  var lastMove = -1;
  var autoPlaying = false;
  var autoTimer;
  var fastForwarding = false;
  var stoneName = (c) => c === BLACK ? "黑棋" : "白棋";
  var stepLabel = () => autoIntervalMs === 500 ? "半秒" : "1 秒";
  function px(c) {
    return PAD + c * STEP;
  }
  var finishedGames = 0;
  var totalMoves = 0;
  var minMoves = Infinity;
  var maxMoves = 0;
  function renderStats() {
    if (!statsBody) return;
    if (finishedGames === 0) {
      statsBody.textContent = "尚无结束的对局";
      return;
    }
    statsBody.innerHTML = `已结束 <b>${finishedGames}</b> 局 · 平均 <b>${(totalMoves / finishedGames).toFixed(1)}</b> 手 · 最短 <b>${minMoves}</b> · 最长 <b>${maxMoves}</b>`;
  }
  function recordFinishedGame(moves) {
    finishedGames++;
    totalMoves += moves;
    minMoves = Math.min(minMoves, moves);
    maxMoves = Math.max(maxMoves, moves);
    renderStats();
  }
  function showToast(msg) {
    toast.textContent = msg;
    toast.classList.add("show");
    window.setTimeout(() => toast.classList.remove("show"), 1600);
  }
  function setStatus(text, kind = "") {
    statusText.textContent = text;
    statusBox.querySelector(".dot").className = `dot ${kind}`;
  }
  function drawStone(x, y, color, radius) {
    const grad = ctx.createRadialGradient(x - radius * 0.35, y - radius * 0.35, radius * 0.1, x, y, radius);
    if (color === BLACK) {
      grad.addColorStop(0, "#5c6670");
      grad.addColorStop(0.45, "#1c242b");
      grad.addColorStop(1, "#05090d");
    } else {
      grad.addColorStop(0, "#ffffff");
      grad.addColorStop(0.6, "#e8e8e4");
      grad.addColorStop(1, "#aab0b5");
    }
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = color === BLACK ? "rgba(0,0,0,.6)" : "rgba(120,120,120,.5)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  function render() {
    const size = canvas.width;
    const bg = ctx.createLinearGradient(0, 0, size, size);
    bg.addColorStop(0, "#e9c98f");
    bg.addColorStop(0.5, "#dfb979");
    bg.addColorStop(1, "#d3a85f");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = "rgba(70,45,20,.72)";
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    for (let i = 0; i < N; i++) {
      ctx.moveTo(px(0), px(i));
      ctx.lineTo(px(N - 1), px(i));
      ctx.moveTo(px(i), px(0));
      ctx.lineTo(px(i), px(N - 1));
    }
    ctx.stroke();
    ctx.strokeStyle = "rgba(70,45,20,.9)";
    ctx.lineWidth = 2;
    ctx.strokeRect(px(0), px(0), px(N - 1) - px(0), px(N - 1) - px(0));
    ctx.fillStyle = "rgba(60,40,18,.85)";
    for (const r of [3, 7, 11]) for (const c of [3, 7, 11]) {
      ctx.beginPath();
      ctx.arc(px(c), px(r), 3, 0, Math.PI * 2);
      ctx.fill();
    }
    const radius = STEP * 0.43;
    for (let p = 0; p < board.length; p++) {
      if (board[p] === EMPTY) continue;
      const [r, c] = rc(p);
      drawStone(px(c), px(r), board[p], radius);
    }
    if (lastMove >= 0 && board[lastMove] !== EMPTY) {
      const [r, c] = rc(lastMove);
      ctx.beginPath();
      ctx.arc(px(c), px(r), radius * 0.28, 0, Math.PI * 2);
      ctx.fillStyle = board[lastMove] === BLACK ? "#ffd166" : "#c0392b";
      ctx.fill();
    }
    if (hintPos >= 0 && board[hintPos] === EMPTY) {
      const [r, c] = rc(hintPos);
      ctx.strokeStyle = "#2d7ff9";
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
  function updateStats(_nodes = 0, _ms = 0) {
  }
  function updateModeUI() {
    document.querySelectorAll(".human-only").forEach((el) => el.classList.toggle("hidden", mode === "ai"));
    document.querySelectorAll(".ai-only").forEach((el) => el.classList.toggle("hidden", mode !== "ai"));
    if (mode === "ai") renderStats();
  }
  function stopAuto() {
    if (autoTimer !== void 0) {
      clearTimeout(autoTimer);
      autoTimer = void 0;
    }
    autoPlaying = false;
  }
  function scheduleAuto() {
    if (mode !== "ai" || !autoPlaying || finished || autoTimer !== void 0) return;
    autoTimer = window.setTimeout(() => {
      autoTimer = void 0;
      void aiTurn();
    }, autoIntervalMs);
  }
  async function aiTurn() {
    if (finished || thinking) return;
    const myGame = gameId;
    const mover = side;
    thinking = true;
    setStatus(mode === "ai" ? `${stoneName(mover)} AI 正在思考…` : "AI 正在思考…", "wait");
    await new Promise((res) => setTimeout(res, mode === "ai" ? 60 : 180));
    try {
      if (myGame !== gameId) return;
      const result = await chooseMove(board, mover, forbidden);
      if (myGame !== gameId) return;
      if (board[result.pos] !== EMPTY || forbidden && mover === BLACK && forbiddenKind(board, result.pos, mover)) {
        const fallback = board.findIndex((v) => v === EMPTY && !(forbidden && mover === BLACK && forbiddenKind(board, v, mover)));
        if (fallback >= 0) result.pos = fallback;
      }
      board[result.pos] = mover;
      history.push(result.pos);
      lastMove = result.pos;
      side = mode === "ai" ? opposite(mover) : playerColor;
      updateStats(result.nodes, result.ms);
      const over = gameOver(board, result.pos);
      render();
      if (over !== null) {
        finished = true;
        winner = over;
        if (mode === "ai") {
          stopAuto();
          recordFinishedGame(history.length);
        }
        setStatus(
          mode === "ai" ? over === 0 ? "和棋：棋盘已满" : `${stoneName(over)}获胜` : winnerLabel(over, playerColor),
          "over"
        );
        showToast(mode === "ai" ? "本局结束，可新开一局" : over === playerColor ? "恭喜，你赢了！" : "AI 获胜，再来一局？");
      } else if (mode === "ai") {
        setStatus(`${stoneName(side)} AI 将在 ${stepLabel()}后落子`, "wait");
        scheduleAuto();
      } else {
        setStatus("轮到你落子");
      }
    } catch (e) {
      console.error(e);
      if (mode === "ai") stopAuto();
      setStatus("AI 出错，请重开一局", "over");
    } finally {
      if (myGame === gameId) thinking = false;
    }
  }
  function resetGame(message) {
    gameId++;
    if (autoTimer !== void 0) {
      clearTimeout(autoTimer);
      autoTimer = void 0;
    }
    board = emptyBoard();
    history = [];
    side = BLACK;
    winner = null;
    finished = false;
    thinking = false;
    hintPos = -1;
    lastMove = -1;
    autoPlaying = mode === "ai";
    updateStats();
    updateModeUI();
    if (mode === "ai") {
      setStatus(`AI 对战：黑棋 AI 将在 ${stepLabel()}后落子`, "wait");
      render();
      scheduleAuto();
    } else if (playerColor === WHITE) {
      setStatus("AI（黑棋）先手，正在思考…", "wait");
      render();
      void aiTurn();
    } else {
      setStatus("轮到你落子");
      render();
    }
    showToast(message);
  }
  canvas.addEventListener("click", (ev) => {
    if (mode !== "human" || finished || thinking || side !== playerColor) return;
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
      if (kind) {
        showToast(`禁手：${forbiddenLabel(kind)}，请改下别处`);
        return;
      }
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
      setStatus(winnerLabel(over, playerColor), "over");
    } else {
      setStatus("AI 正在思考…", "wait");
      void aiTurn();
    }
  });
  document.querySelectorAll(".level[data-mode]").forEach((el) => {
    el.addEventListener("click", () => {
      mode = el.dataset.mode === "ai" ? "ai" : "human";
      document.querySelectorAll(".level[data-mode]").forEach((x) => x.classList.toggle("active", x === el));
      resetGame(mode === "ai" ? `AI 对战开始，双方每 ${stepLabel()}落一子` : "切换为人机对战");
    });
  });
  document.querySelectorAll(".level[data-forbidden]").forEach((el) => {
    el.addEventListener("click", () => {
      forbidden = el.dataset.forbidden === "on";
      document.querySelectorAll(".level[data-forbidden]").forEach((x) => x.classList.toggle("active", x === el));
      resetGame(forbidden ? "禁手规则已开启：黑方禁用三三 / 四四 / 长连" : "禁手规则已关闭");
    });
  });
  document.querySelectorAll(".level[data-color]").forEach((el) => {
    el.addEventListener("click", () => {
      playerColor = el.dataset.color === "white" ? WHITE : BLACK;
      document.querySelectorAll(".level[data-color]").forEach((x) => x.classList.toggle("active", x === el));
      resetGame(playerColor === BLACK ? "你执黑，先手落子" : "你执白，AI 执黑先手");
    });
  });
  document.getElementById("newGame").addEventListener("click", () => {
    resetGame(mode === "ai" ? "AI 对战重新开始" : playerColor === BLACK ? "新开一局，你执黑先行" : "新开一局，AI 执黑先手");
  });
  document.getElementById("undo").addEventListener("click", () => {
    if (thinking) return;
    if (history.length === 0) {
      showToast("还没有可悔的棋");
      return;
    }
    if (mode === "ai") stopAuto();
    gameId++;
    const times = mode === "ai" ? Math.min(2, history.length) : undoCount(playerColor, history.length, finished, winner);
    for (let i = 0; i < times && history.length > 0; i++) {
      board[history.pop()] = EMPTY;
    }
    side = sideAfterMoves(history.length);
    winner = null;
    finished = false;
    lastMove = history.length ? history[history.length - 1] : -1;
    hintPos = -1;
    render();
    if (mode === "ai") {
      setStatus("AI 对战已暂停，点击「继续」恢复", "wait");
    } else if (side !== playerColor) {
      setStatus("AI 正在思考…", "wait");
      void aiTurn();
    } else {
      setStatus("轮到你落子");
    }
    showToast(`已悔 ${times} 手`);
  });
  hintBtn.addEventListener("click", async () => {
    if (mode !== "human" || finished || thinking) return;
    thinking = true;
    setStatus("正在计算提示…", "wait");
    try {
      const r = await chooseMove(board, side, forbidden);
      hintPos = r.pos;
      updateStats(r.nodes, r.ms);
      showToast(`建议落在第 ${rc(r.pos)[0] + 1} 行 第 ${rc(r.pos)[1] + 1} 列`);
      setStatus(side === playerColor ? "轮到你落子" : "AI 正在思考…");
      render();
    } finally {
      thinking = false;
    }
  });
  async function fastForwardToEnd() {
    if (mode !== "ai" || fastForwarding) return;
    if (finished) resetGame("新棋局推演中");
    fastForwarding = true;
    const myGame = gameId;
    if (autoTimer !== void 0) {
      clearTimeout(autoTimer);
      autoTimer = void 0;
    }
    autoPlaying = false;
    setStatus("正在推演最终棋局…", "wait");
    const maxPlies = N * N;
    let guard = 0;
    try {
      while (myGame === gameId && !finished && guard++ < maxPlies) {
        const mover = side;
        const result = await chooseMove(board, mover, forbidden);
        if (myGame !== gameId) return;
        if (board[result.pos] !== EMPTY || forbidden && mover === BLACK && forbiddenKind(board, result.pos, mover)) {
          const fallback = board.findIndex((v) => v === EMPTY && !(forbidden && mover === BLACK && forbiddenKind(board, v, mover)));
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
        await new Promise((r) => setTimeout(r, 0));
      }
      if (myGame === gameId && finished) {
        recordFinishedGame(history.length);
        const label = winner === 0 || winner === null ? "和棋：棋盘已满" : resultSummary(winner, history.length);
        setStatus(label, "over");
        showToast(winner === 0 || winner === null ? "和棋" : `${stoneName(winner)}获胜`);
      }
    } catch (e) {
      console.error(e);
      setStatus("推演出错，请重试", "over");
    } finally {
      if (myGame === gameId) fastForwarding = false;
    }
  }
  document.querySelectorAll(".level[data-speed]").forEach((el) => {
    el.addEventListener("click", () => {
      autoIntervalMs = el.dataset.speed === "500" ? 500 : 1e3;
      document.querySelectorAll(".level[data-speed]").forEach((x) => x.classList.toggle("active", x === el));
      if (mode === "ai" && autoPlaying && !finished && !fastForwarding && autoTimer !== void 0) {
        clearTimeout(autoTimer);
        autoTimer = void 0;
        scheduleAuto();
      }
      showToast(`落子速度：${stepLabel()} / 步`);
    });
  });
  showResultBtn.addEventListener("click", () => {
    void fastForwardToEnd();
  });
  void detectBackend(true);
  updateModeUI();
  render();
})();
