"use strict";
(() => {
  var __defProp = Object.defineProperty;
  var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
  var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);

  // models/rl-weights.json
  var rl_weights_default = {
    version: 1,
    game: "go",
    weights: [11.83736, 4.281045, 0.525978, 5.472279, -1.17505, -2.901751, 1.900424, 2.063593],
    komi: 6.5
  };

  // src/types.ts
  var N = 19;
  var PASS = -1;
  var EMPTY = 0;
  var BLACK = 1;
  var WHITE = 2;
  function opposite(c) {
    return c === BLACK ? WHITE : BLACK;
  }
  function rc(pos) {
    if (pos < 0 || pos >= N * N) return [-1, -1];
    return [Math.floor(pos / N), pos % N];
  }
  function emptyBoard() {
    return new Array(N * N).fill(EMPTY);
  }
  function stoneName(c) {
    return c === BLACK ? "黑棋" : "白棋";
  }

  // src/engine.ts
  function groupAndLiberties(board, pos) {
    const color = board[pos];
    if (color === EMPTY || pos < 0 || pos >= N * N) return { stones: [], liberties: [] };
    const seen = /* @__PURE__ */ new Set([pos]);
    const stones = [];
    const libs = /* @__PURE__ */ new Set();
    const stack = [pos];
    const r = Math.floor(pos / N), c = pos % N;
    while (stack.length) {
      const p = stack.pop();
      stones.push(p);
      const pr = Math.floor(p / N), pc = p % N;
      const around = [];
      if (pr > 0) around.push(p - N);
      if (pr < N - 1) around.push(p + N);
      if (pc > 0) around.push(p - 1);
      if (pc < N - 1) around.push(p + 1);
      for (const q of around) {
        if (board[q] === EMPTY) libs.add(q);
        else if (board[q] === color && !seen.has(q)) {
          seen.add(q);
          stack.push(q);
        }
      }
    }
    return { stones, liberties: [...libs] };
  }
  function playMove(board, pos, side) {
    if (pos === PASS) return { board: board.slice(), captured: [], koPoint: -1 };
    if (pos < 0 || pos >= N * N || board[pos] !== EMPTY) return null;
    const next = board.slice();
    next[pos] = side;
    const opp = opposite(side);
    const captured = [];
    const done = /* @__PURE__ */ new Set();
    const r = Math.floor(pos / N), c = pos % N;
    const around = [];
    if (r > 0) around.push(pos - N);
    if (r < N - 1) around.push(pos + N);
    if (c > 0) around.push(pos - 1);
    if (c < N - 1) around.push(pos + 1);
    for (const q of around) {
      if (board[q] !== opp || done.has(q)) continue;
      const g = groupAndLiberties(next, q);
      for (const s of g.stones) done.add(s);
      if (g.liberties.length === 0) {
        for (const s of g.stones) {
          next[s] = EMPTY;
          captured.push(s);
        }
      }
    }
    const own = groupAndLiberties(next, pos);
    if (own.liberties.length === 0 && captured.length === 0) return null;
    const koPoint = captured.length === 1 && own.liberties.length === 1 ? captured[0] : -1;
    return { board: next, captured, koPoint };
  }
  var KOMI = 6.5;
  function scoreBoard(board, dead = /* @__PURE__ */ new Set()) {
    const eff = board.slice();
    for (const p of dead) if (eff[p] !== EMPTY) eff[p] = EMPTY;
    let black = 0, white = 0;
    for (let p = 0; p < eff.length; p++) {
      if (eff[p] === BLACK) black++;
      else if (eff[p] === WHITE) white++;
    }
    const seen = new Uint8Array(N * N);
    for (let p = 0; p < eff.length; p++) {
      if (eff[p] !== EMPTY || seen[p]) continue;
      const region = [];
      const stack = [p];
      seen[p] = 1;
      let touchB = false, touchW = false;
      while (stack.length) {
        const q = stack.pop();
        region.push(q);
        const qr = Math.floor(q / N), qc = q % N;
        const around = [];
        if (qr > 0) around.push(q - N);
        if (qr < N - 1) around.push(q + N);
        if (qc > 0) around.push(q - 1);
        if (qc < N - 1) around.push(q + 1);
        for (const a of around) {
          if (eff[a] === EMPTY) {
            if (!seen[a]) {
              seen[a] = 1;
              stack.push(a);
            }
          } else if (eff[a] === BLACK) touchB = true;
          else if (eff[a] === WHITE) touchW = true;
        }
      }
      if (touchB && !touchW) black += region.length;
      else if (touchW && !touchB) white += region.length;
    }
    const whiteTotal = white + KOMI;
    const winner = black > whiteTotal ? BLACK : whiteTotal > black ? 2 : 0;
    return { black, white: whiteTotal, winner, margin: Math.abs(black - whiteTotal) };
  }
  function candidates(board) {
    let any = false;
    for (let p = 0; p < board.length; p++) if (board[p] !== EMPTY) {
      any = true;
      break;
    }
    if (!any) return [3 * N + 3, 9 * N + 9, 15 * N + 15];
    const out = [];
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      const p = r * N + c;
      if (board[p] !== EMPTY) continue;
      let near = false;
      for (let dr = -2; dr <= 2 && !near; dr++) for (let dc = -2; dc <= 2; dc++) {
        const nr = r + dr, nc = c + dc;
        if (nr < 0 || nr >= N || nc < 0 || nc >= N) continue;
        if (board[nr * N + nc] !== EMPTY) {
          near = true;
          break;
        }
      }
      if (near) out.push(p);
    }
    if (out.length) return out;
    for (let p = 0; p < board.length; p++) if (board[p] === EMPTY) out.push(p);
    return out;
  }
  function features(board, side, pos, result) {
    const opp = opposite(side);
    const [r, c] = rc(pos);
    let friends = 0, enemies = 0, empties = 0;
    const rr = Math.floor(pos / N), cc = pos % N;
    const around = [];
    if (rr > 0) around.push(pos - N);
    if (rr < N - 1) around.push(pos + N);
    if (cc > 0) around.push(pos - 1);
    if (cc < N - 1) around.push(pos + 1);
    for (const q of around) {
      if (board[q] === side) friends++;
      else if (board[q] === opp) enemies++;
      else empties++;
    }
    const own = groupAndLiberties(result.board, pos);
    let atariOpp = 0;
    for (const q of around) if (board[q] === opp) {
      const g = groupAndLiberties(result.board, q);
      if (g.liberties.length === 1) atariOpp++;
    }
    const center = 1 - (Math.abs(r - 9) + Math.abs(c - 9)) / 18;
    const score = scoreBoard(result.board);
    const lead = side === BLACK ? score.black - score.white : score.white - score.black;
    return [
      Math.min(result.captured.length, 8) / 8,
      Math.min(own.liberties.length, 8) / 8,
      friends / 4,
      Math.min(atariOpp, 4) / 4,
      Math.max(0, center),
      own.liberties.length <= 1 ? 1 : 0,
      empties / 4,
      Math.max(-1, Math.min(1, lead / 40))
    ];
  }

  // src/ai.ts
  var BACKEND_URL = "http://127.0.0.1:18083";
  var SPECTATOR_NOISE = { easy: 4, medium: 1.5, hard: 0.35 };
  var DEFAULT_WEIGHTS = [10, 3, 1.5, 4, 0.8, -3, 0.5, 2];
  var weights = DEFAULT_WEIGHTS.slice();
  try {
    const w = rl_weights_default.weights;
    if (Array.isArray(w) && w.length === DEFAULT_WEIGHTS.length) weights = w.slice();
  } catch {
  }
  function levelLabel(level2) {
    return level2 === "easy" ? "简单" : level2 === "medium" ? "中等" : "困难";
  }
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = a + 1831565813 >>> 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function dot(a, b) {
    let s = 0;
    for (let i = 0; i < Math.min(a.length, b.length); i++) s += a[i] * b[i];
    return s;
  }
  var CONFIG = {
    easy: { topK: 10, noise: 4, depth: 0 },
    medium: { topK: 4, noise: 1.5, depth: 0 },
    hard: { topK: 1, noise: 0.35, depth: 1 }
  };
  function evaluate(board, side, pos, cfg, rng) {
    const res = playMove(board, pos, side);
    if (!res) return -1e9;
    let score = dot(features(board, side, pos, res), weights) + (rng() - 0.5) * 2 * cfg.noise;
    if (cfg.depth > 0) {
      const opp = opposite(side);
      let best = -1e9;
      for (const q of candidates(res.board)) {
        const reply = playMove(res.board, q, opp);
        if (!reply) continue;
        const v = dot(features(res.board, opp, q, reply), weights);
        if (v > best) best = v;
      }
      if (best > -1e8) score -= best * 0.35;
    }
    return score;
  }
  function chooseMoveSync(board, side, level2 = "medium", seed = (Date.now() ^ board.length * 2654435761) >>> 0, noiseOverride) {
    const started = performance.now();
    const cfg = { ...CONFIG[level2] };
    if (noiseOverride !== void 0) cfg.noise = noiseOverride;
    const rng = mulberry32(seed);
    const list = candidates(board);
    const scored = [];
    let nodes = 0;
    for (const pos of list) {
      const score = evaluate(board, side, pos, cfg, rng);
      nodes++;
      if (score > -1e8) scored.push({ pos, score });
    }
    if (!scored.length) {
      return { pos: PASS, score: 0, nodes, ms: performance.now() - started, engine: "ts" };
    }
    scored.sort((a, b) => b.score - a.score);
    const pick = scored[Math.floor(rng() * Math.min(cfg.topK, scored.length))];
    return { pos: pick.pos, score: pick.score, nodes, ms: performance.now() - started, engine: "ts" };
  }
  var backendReady = null;
  async function detectBackend(force = false) {
    if (backendReady !== null && !force) return backendReady;
    try {
      const res = await fetch(`${BACKEND_URL}/health`, { signal: AbortSignal.timeout(700) });
      backendReady = res.ok;
    } catch {
      backendReady = false;
    }
    return backendReady;
  }
  async function chooseMove(board, side, level2 = "medium", seed, noiseOverride) {
    const fallback = () => chooseMoveSync(board, side, level2, seed, noiseOverride);
    if (!await detectBackend()) return fallback();
    try {
      const res = await fetch(`${BACKEND_URL}/move`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ board, side, level: level2, seed, noise: noiseOverride }),
        signal: AbortSignal.timeout(4e3)
      });
      if (!res.ok) return fallback();
      const data = await res.json();
      if (typeof data.pos !== "number") return fallback();
      return {
        pos: data.pos,
        score: data.score ?? 0,
        nodes: data.nodes ?? 1,
        ms: 0,
        engine: "rust"
      };
    } catch {
      return fallback();
    }
  }

  // src/session.ts
  var GoSession = class {
    constructor() {
      __publicField(this, "board", emptyBoard());
      __publicField(this, "side", BLACK);
      __publicField(this, "history", []);
      __publicField(this, "captures", { 1: 0, 2: 0 });
      __publicField(this, "ko", null);
      __publicField(this, "passes", 0);
      __publicField(this, "over", false);
      __publicField(this, "dead", /* @__PURE__ */ new Set());
      __publicField(this, "lastMove", -1);
    }
    reset() {
      this.board = emptyBoard();
      this.side = BLACK;
      this.history = [];
      this.captures = { 1: 0, 2: 0 };
      this.ko = null;
      this.passes = 0;
      this.over = false;
      this.dead = /* @__PURE__ */ new Set();
      this.lastMove = -1;
    }
    /** 返回非法原因，合法时落子并返回 null */
    play(pos) {
      if (this.over) return "本局已结束";
      if (pos !== PASS && (pos < 0 || pos >= this.board.length || this.board[pos] !== 0)) return "这里已有棋子";
      if (pos === this.ko?.pos && this.side === this.ko.side) return "劫争：不能立即回提";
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
      if (!res) return "禁止自杀：落子后没有气";
      this.history.push({
        board: this.board.slice(),
        side: this.side,
        pos,
        captured: res.captured.length,
        koPoint: res.koPoint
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
    undo() {
      const entry = this.history.pop();
      if (!entry) return false;
      this.board = entry.board;
      this.side = entry.side;
      this.captures[entry.side] -= entry.captured;
      this.ko = null;
      this.over = false;
      this.dead = /* @__PURE__ */ new Set();
      this.passes = 0;
      this.lastMove = -1;
      for (let i = this.history.length - 1; i >= 0; i--) {
        const h = this.history[i];
        if (h.pos !== PASS) {
          this.lastMove = h.pos;
          break;
        }
        if (h.pos === PASS && i === this.history.length - 1) continue;
      }
      for (let i = this.history.length - 1; i >= 0; i--) {
        if (this.history[i].pos === PASS) this.passes++;
        else break;
      }
      return true;
    }
    toggleDead(pos) {
      if (!this.over || pos < 0 || pos >= this.board.length || this.board[pos] === 0) return false;
      if (this.dead.has(pos)) this.dead.delete(pos);
      else this.dead.add(pos);
      return true;
    }
    result() {
      return this.over ? scoreBoard(this.board, this.dead) : null;
    }
    /** AI 是否需要虚着：对方刚虚着且自己领先时接受终局 */
    shouldAiPass() {
      if (this.passes === 0) return false;
      const s = scoreBoard(this.board, this.dead);
      const lead = this.side === BLACK ? s.black - s.white : s.white - s.black;
      return lead > 0;
    }
    status() {
      const s = this.result();
      if (s) {
        const winner = s.winner === 0 ? "和棋" : `${stoneName(s.winner)}胜 ${s.margin} 目`;
        return `${winner}（黑 ${s.black} 目 / 白 ${s.white} 目）`;
      }
      return `${stoneName(this.side)}行棋`;
    }
  };

  // src/main.ts
  var canvas = document.getElementById("board");
  var ctx = canvas.getContext("2d");
  var statusBox = document.getElementById("status");
  var statusText = document.getElementById("statusText");
  var toast = document.getElementById("toast");
  var hintBtn = document.getElementById("hint");
  var showResultBtn = document.getElementById("showResult");
  var markDeadBtn = document.getElementById("markDead");
  var capBlack = document.getElementById("capBlack");
  var capWhite = document.getElementById("capWhite");
  var engineTag = document.getElementById("engineTag");
  var session = new GoSession();
  var PAD = 30;
  var STEP = (canvas.width - PAD * 2) / 18;
  var mode = "human";
  var playerColor = BLACK;
  var level = "medium";
  var autoIntervalMs = 1e3;
  var gameId = 0;
  var thinking = false;
  var hintPos = -1;
  var autoPlaying = false;
  var autoTimer;
  var fastForwarding = false;
  var marking = false;
  var engine = "ts";
  var stepLabel = () => autoIntervalMs === 500 ? "半秒" : "1 秒";
  var px = (c) => PAD + c * STEP;
  function showToast(msg) {
    toast.textContent = msg;
    toast.classList.add("show");
    window.setTimeout(() => toast.classList.remove("show"), 1600);
  }
  function setStatus(text, kind = "") {
    statusText.textContent = text;
    statusBox.querySelector(".dot").className = `dot ${kind}`;
  }
  function drawStone(x, y, color, radius, dead) {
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
    if (dead) {
      ctx.strokeStyle = color === BLACK ? "#ff8a8a" : "#c0392b";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x - radius * 0.6, y - radius * 0.6);
      ctx.lineTo(x + radius * 0.6, y + radius * 0.6);
      ctx.moveTo(x + radius * 0.6, y - radius * 0.6);
      ctx.lineTo(x - radius * 0.6, y + radius * 0.6);
      ctx.stroke();
    }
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
    for (let i = 0; i < 19; i++) {
      ctx.moveTo(px(0), px(i));
      ctx.lineTo(px(18), px(i));
      ctx.moveTo(px(i), px(0));
      ctx.lineTo(px(i), px(18));
    }
    ctx.stroke();
    ctx.strokeStyle = "rgba(70,45,20,.9)";
    ctx.lineWidth = 2;
    ctx.strokeRect(px(0), px(0), px(18) - px(0), px(18) - px(0));
    ctx.fillStyle = "rgba(60,40,18,.85)";
    for (const r of [3, 9, 15]) for (const c of [3, 9, 15]) {
      ctx.beginPath();
      ctx.arc(px(c), px(r), 3, 0, Math.PI * 2);
      ctx.fill();
    }
    const radius = STEP * 0.46;
    for (let p = 0; p < session.board.length; p++) {
      if (session.board[p] === 0) continue;
      const [r, c] = rc(p);
      drawStone(px(c), px(r), session.board[p], radius, session.dead.has(p));
    }
    if (session.lastMove >= 0 && session.board[session.lastMove] !== 0) {
      const [r, c] = rc(session.lastMove);
      ctx.beginPath();
      ctx.arc(px(c), px(r), radius * 0.25, 0, Math.PI * 2);
      ctx.fillStyle = session.board[session.lastMove] === BLACK ? "#ffd166" : "#c0392b";
      ctx.fill();
    }
    if (hintPos >= 0 && session.board[hintPos] === 0) {
      const [r, c] = rc(hintPos);
      ctx.strokeStyle = "#2d7ff9";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(px(c), px(r), radius * 0.9, 0, Math.PI * 2);
      ctx.stroke();
    }
    capBlack.textContent = String(session.captures[BLACK]);
    capWhite.textContent = String(session.captures[WHITE]);
    if (engineTag) {
      engineTag.textContent = engine === "rust" ? "Rust" : "TS";
      engineTag.className = `engine ${engine === "rust" ? "" : "ts"}`;
    }
    markDeadBtn.disabled = !session.over;
    markDeadBtn.textContent = marking ? "结束标记" : "标记死子";
    canvas.style.cursor = marking ? "crosshair" : "pointer";
  }
  function nextSeed() {
    return (Date.now() ^ gameId * 2654435761 ^ session.history.length * 2246822507) >>> 0;
  }
  function levelFor() {
    if (mode === "ai") {
      const all = ["easy", "medium", "hard"];
      return all[Math.floor(Math.random() * all.length)];
    }
    return level;
  }
  function updateModeUI() {
    document.querySelectorAll(".human-only").forEach((el) => el.classList.toggle("hidden", mode === "ai"));
    document.querySelectorAll(".ai-only").forEach((el) => el.classList.toggle("hidden", mode !== "ai"));
  }
  function stopAuto() {
    if (autoTimer !== void 0) {
      clearTimeout(autoTimer);
      autoTimer = void 0;
    }
    autoPlaying = false;
  }
  function scheduleAuto() {
    if (mode !== "ai" || !autoPlaying || session.over || autoTimer !== void 0) return;
    autoTimer = window.setTimeout(() => {
      autoTimer = void 0;
      void aiTurn();
    }, autoIntervalMs);
  }
  function finishGame() {
    stopAuto();
    marking = false;
    const result = session.result();
    setStatus(result ? `${session.status()}` : "本局结束", "over");
    showToast("对局结束：可标记死子后重新结算，或新开一局");
    render();
  }
  async function aiTurn() {
    if (session.over || thinking) return;
    const myGame = gameId;
    const mover = session.side;
    const lv = levelFor();
    thinking = true;
    setStatus(mode === "ai" ? `${mover === BLACK ? "黑棋" : "白棋"} AI 正在思考…` : "AI 正在思考…", "wait");
    await new Promise((res) => setTimeout(res, mode === "ai" ? 40 : 120));
    try {
      if (myGame !== gameId) return;
      if (session.shouldAiPass()) {
        const err2 = session.play(PASS);
        if (err2) {
          showToast(err2);
          return;
        }
        hintPos = -1;
        render();
        if (session.over) {
          finishGame();
          return;
        }
        setStatus(`AI 选择虚着，${session.side === BLACK ? "黑棋" : "白棋"}行棋`, "wait");
        if (mode === "ai") scheduleAuto();
        return;
      }
      const result = await chooseMove(session.board, mover, lv, nextSeed(), SPECTATOR_NOISE[lv]);
      if (myGame !== gameId) return;
      engine = result.engine;
      let err = session.play(result.pos);
      if (err && result.pos !== PASS) err = session.play(PASS);
      if (err) {
        showToast(err);
        return;
      }
      hintPos = -1;
      render();
      if (session.over) {
        finishGame();
        return;
      }
      if (mode === "ai") {
        setStatus(`${session.side === BLACK ? "黑棋" : "白棋"} AI 将在 ${stepLabel()}后行棋`, "wait");
        scheduleAuto();
      } else {
        setStatus("轮到你落子");
      }
    } catch (e) {
      console.error(e);
      stopAuto();
      setStatus("AI 出错，请重开一局", "over");
    } finally {
      if (myGame === gameId) thinking = false;
    }
  }
  function resetGame(message) {
    gameId++;
    stopAuto();
    session.reset();
    thinking = false;
    hintPos = -1;
    marking = false;
    fastForwarding = false;
    autoPlaying = mode === "ai";
    updateModeUI();
    if (mode === "ai") {
      setStatus(`AI 对战：黑棋 AI 将在 ${stepLabel()}后行棋`, "wait");
      render();
      scheduleAuto();
    } else if (playerColor === WHITE) {
      setStatus("AI（黑棋）先手，正在思考…", "wait");
      render();
      void aiTurn();
    } else {
      setStatus("黑棋行棋");
      render();
    }
    showToast(message);
  }
  canvas.addEventListener("click", (ev) => {
    const rect = canvas.getBoundingClientRect();
    const x = (ev.clientX - rect.left) * canvas.width / rect.width;
    const y = (ev.clientY - rect.top) * canvas.height / rect.height;
    const c = Math.round((x - PAD) / STEP);
    const r = Math.round((y - PAD) / STEP);
    if (r < 0 || r >= 19 || c < 0 || c >= 19) return;
    if (Math.abs(x - px(c)) > STEP * 0.6 || Math.abs(y - px(r)) > STEP * 0.6) return;
    const pos = r * 19 + c;
    if (marking && session.over) {
      if (session.toggleDead(pos)) {
        render();
        setStatus(session.status(), "over");
      }
      return;
    }
    if (mode !== "human" || session.over || thinking || session.side !== playerColor) return;
    const err = session.play(pos);
    if (err) {
      showToast(err);
      return;
    }
    hintPos = -1;
    render();
    if (session.over) {
      finishGame();
      return;
    }
    setStatus("AI 正在思考…", "wait");
    void aiTurn();
  });
  document.querySelectorAll(".level[data-mode]").forEach((el) => {
    el.addEventListener("click", () => {
      mode = el.dataset.mode === "ai" ? "ai" : "human";
      document.querySelectorAll(".level[data-mode]").forEach((x) => x.classList.toggle("active", x === el));
      resetGame(mode === "ai" ? `AI 对战开始，每 ${stepLabel()}落一子` : "切换为人机对战");
    });
  });
  document.querySelectorAll(".level[data-color]").forEach((el) => {
    el.addEventListener("click", () => {
      playerColor = el.dataset.color === "white" ? WHITE : BLACK;
      document.querySelectorAll(".level[data-color]").forEach((x) => x.classList.toggle("active", x === el));
      resetGame(playerColor === BLACK ? "你执黑，先行落子" : "你执白，AI 执黑先手");
    });
  });
  document.querySelectorAll(".level[data-level]").forEach((el) => {
    el.addEventListener("click", () => {
      level = el.dataset.level;
      document.querySelectorAll(".level[data-level]").forEach((x) => x.classList.toggle("active", x === el));
      showToast(`难度已切换为「${levelLabel(level)}」`);
    });
  });
  document.querySelectorAll(".level[data-speed]").forEach((el) => {
    el.addEventListener("click", () => {
      autoIntervalMs = el.dataset.speed === "500" ? 500 : 1e3;
      document.querySelectorAll(".level[data-speed]").forEach((x) => x.classList.toggle("active", x === el));
      if (mode === "ai" && autoPlaying && !session.over && autoTimer !== void 0) {
        clearTimeout(autoTimer);
        autoTimer = void 0;
        scheduleAuto();
      }
      showToast(`落子速度：${stepLabel()} / 步`);
    });
  });
  document.getElementById("newGame").addEventListener("click", () => {
    resetGame(mode === "ai" ? "AI 对战重新开始" : "新开一局");
  });
  document.getElementById("undo").addEventListener("click", () => {
    if (thinking) return;
    stopAuto();
    let count = 0;
    while (session.history.length && count < 4) {
      session.undo();
      count++;
      if (mode === "human" && session.side === playerColor) break;
    }
    if (!count) {
      showToast("还没有可悔的棋");
      return;
    }
    marking = false;
    hintPos = -1;
    render();
    setStatus(session.status());
    showToast(`已悔 ${count} 手`);
  });
  document.getElementById("pass").addEventListener("click", () => {
    if (mode === "ai") {
      showToast("AI 对战中不能手动虚着");
      return;
    }
    if (session.over || thinking || session.side !== playerColor) return;
    const err = session.play(PASS);
    if (err) {
      showToast(err);
      return;
    }
    hintPos = -1;
    render();
    if (session.over) {
      finishGame();
      return;
    }
    setStatus("AI 正在思考…", "wait");
    void aiTurn();
  });
  hintBtn.addEventListener("click", async () => {
    if (mode !== "human" || session.over || thinking) return;
    thinking = true;
    setStatus("正在计算提示…", "wait");
    try {
      const r = await chooseMove(session.board, session.side, level, nextSeed(), 0);
      engine = r.engine;
      hintPos = r.pos;
      render();
      if (r.pos === PASS) showToast("AI 建议虚着");
      else {
        const [row, col] = rc(r.pos);
        showToast(`建议落在第 ${row + 1} 行 第 ${col + 1} 列`);
      }
      setStatus(session.status());
    } finally {
      thinking = false;
    }
  });
  markDeadBtn.addEventListener("click", () => {
    if (!session.over) return;
    marking = !marking;
    render();
    showToast(marking ? "点击棋子标记为死子（再点取消）" : "已结束死子标记");
  });
  async function fastForwardToEnd() {
    if (mode !== "ai" || fastForwarding) return;
    if (session.over) resetGame("新棋局推演中");
    fastForwarding = true;
    const myGame = gameId;
    if (autoTimer !== void 0) {
      clearTimeout(autoTimer);
      autoTimer = void 0;
    }
    autoPlaying = false;
    setStatus("正在推演最终棋局…", "wait");
    let guard = 0;
    try {
      while (myGame === gameId && !session.over && guard++ < 400) {
        const mover = session.side;
        const lv = levelFor();
        if (session.shouldAiPass()) {
          session.play(PASS);
          render();
          if (session.over) break;
          continue;
        }
        const result = await chooseMove(session.board, mover, lv, nextSeed(), SPECTATOR_NOISE[lv]);
        if (myGame !== gameId) return;
        engine = result.engine;
        if (session.play(result.pos)) session.play(PASS);
        render();
        await new Promise((r) => setTimeout(r, 0));
      }
      if (myGame === gameId && session.over) finishGame();
    } catch (e) {
      console.error(e);
      setStatus("推演出错，请重试", "over");
    } finally {
      if (myGame === gameId) fastForwarding = false;
    }
  }
  showResultBtn.addEventListener("click", () => {
    void fastForwardToEnd();
  });
  void detectBackend(true).then((ok) => {
    engine = ok ? "rust" : "ts";
    render();
  });
  updateModeUI();
  render();
})();
