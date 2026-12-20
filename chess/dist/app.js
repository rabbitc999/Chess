"use strict";
(() => {
  var __defProp = Object.defineProperty;
  var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
  var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);

  // src/types.ts
  var RED = 0;
  var BLACK = 1;
  var EMPTY = 0;
  var KING = 1;
  var ADVISOR = 2;
  var ELEPHANT = 3;
  var HORSE = 4;
  var ROOK = 5;
  var CANNON = 6;
  var SOLDIER = 7;
  var PIECE_NAMES = {
    [RED + KING]: "\u5E05",
    [RED + ADVISOR]: "\u4ED5",
    [RED + ELEPHANT]: "\u76F8",
    [RED + HORSE]: "\u9A6C",
    [RED + ROOK]: "\u8F66",
    [RED + CANNON]: "\u70AE",
    [RED + SOLDIER]: "\u5175",
    [BLACK * 8 + KING]: "\u5C06",
    [BLACK * 8 + ADVISOR]: "\u58EB",
    [BLACK * 8 + ELEPHANT]: "\u8C61",
    [BLACK * 8 + HORSE]: "\u9A6C",
    [BLACK * 8 + ROOK]: "\u8F66",
    [BLACK * 8 + CANNON]: "\u70AE",
    [BLACK * 8 + SOLDIER]: "\u5352"
  };
  var opposite = (c) => c === RED ? BLACK : RED;
  var colorOf = (piece) => piece === EMPTY ? RED : piece >> 3;
  var typeOf = (piece) => piece & 7;
  var inBoard = (row, col) => row >= 0 && row < 10 && col >= 0 && col < 9;
  var rc = (row, col) => row * 9 + col;
  var rowOf = (sq) => sq / 9 | 0;
  var colOf = (sq) => sq % 9;
  function inPalace(color, row, col) {
    return col >= 3 && col <= 5 && (color === BLACK ? row >= 0 && row <= 2 : row >= 7 && row <= 9);
  }
  function crossedRiver(color, row) {
    return color === RED ? row <= 4 : row >= 5;
  }

  // src/board.ts
  var LETTERS = "KABNRCP";
  function initialBoard() {
    const b = new Uint8Array(90);
    const back = [5, 4, 3, 2, 1, 2, 3, 4, 5];
    for (let col = 0; col < 9; col++) {
      b[rc(0, col)] = back[col] + 8;
      b[rc(9, col)] = back[col];
    }
    b[rc(2, 1)] = 14;
    b[rc(2, 7)] = 14;
    b[rc(7, 1)] = 6;
    b[rc(7, 7)] = 6;
    for (const col of [0, 2, 4, 6, 8]) {
      b[rc(3, col)] = 15;
      b[rc(6, col)] = 7;
    }
    return b;
  }
  function toFen(board2, side2 = RED) {
    const rows = [];
    for (let row = 0; row < 10; row++) {
      let text = "", empty = 0;
      for (let col = 0; col < 9; col++) {
        const p = board2[rc(row, col)];
        if (p === EMPTY) {
          empty++;
          continue;
        }
        if (empty) {
          text += empty;
          empty = 0;
        }
        const ch = LETTERS[(p & 7) - 1];
        text += p >> 3 === RED ? ch : ch.toLowerCase();
      }
      if (empty) text += empty;
      rows.push(text);
    }
    return `${rows.join("/")} ${side2 === RED ? "w" : "b"}`;
  }
  function findKing(board2, color) {
    const king = color === RED ? 1 : 9;
    return board2.indexOf(king);
  }
  function kingsFacing(board2) {
    const redKing = findKing(board2, RED);
    const blackKing = findKing(board2, BLACK);
    if (redKing < 0 || blackKing < 0) return false;
    if (redKing % 9 !== blackKing % 9) return false;
    const from = Math.min(redKing, blackKing) + 9;
    const to = Math.max(redKing, blackKing);
    for (let sq = from; sq < to; sq += 9) if (board2[sq] !== EMPTY) return false;
    return true;
  }
  function doMove(board2, move) {
    const captured = board2[move.to];
    board2[move.to] = board2[move.from];
    board2[move.from] = EMPTY;
    return captured;
  }
  function undoMove(board2, move, captured) {
    board2[move.from] = board2[move.to];
    board2[move.to] = captured;
  }
  function isSquareAttacked(board2, target, by) {
    const tRow = rowOf(target), tCol = target % 9;
    const rook = by === RED ? 5 : 13;
    const king = by === RED ? 1 : 9;
    const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    for (const [dr, dc] of dirs) {
      let r = tRow + dr, c = tCol + dc, screen = false;
      while (r >= 0 && r < 10 && c >= 0 && c < 9) {
        const p = board2[rc(r, c)];
        if (!screen) {
          if (p !== EMPTY) {
            if (p === rook) return true;
            if (p === king && !screen) return true;
            screen = true;
          }
        } else {
          if (p !== EMPTY) {
            const cannon = by === RED ? 6 : 14;
            if (p === cannon) return true;
            break;
          }
        }
        r += dr;
        c += dc;
      }
    }
    const horse = by === RED ? 4 : 12;
    const horseMoves = [
      [-2, -1, -1, 0],
      [-2, 1, -1, 0],
      [2, -1, 1, 0],
      [2, 1, 1, 0],
      [-1, -2, 0, -1],
      [1, -2, 0, -1],
      [-1, 2, 0, 1],
      [1, 2, 0, 1]
    ];
    for (const [dr, dc, lr, lc] of horseMoves) {
      const r = tRow + dr, c = tCol + dc;
      if (r < 0 || r > 9 || c < 0 || c > 8) continue;
      if (board2[rc(tRow + lr, tCol + lc)] !== EMPTY) continue;
      if (board2[rc(r, c)] === horse) return true;
    }
    const soldier = by === RED ? 7 : 15;
    const forward = by === RED ? -1 : 1;
    const sr = tRow - forward;
    if (sr >= 0 && sr < 10 && board2[rc(sr, tCol)] === soldier) return true;
    const crossed = by === RED ? tRow <= 4 : tRow >= 5;
    if (crossed) {
      for (const dc of [-1, 1]) {
        const c = tCol + dc;
        if (c >= 0 && c < 9 && board2[rc(tRow, c)] === soldier) return true;
      }
    }
    const advisor = by === RED ? 2 : 10;
    const elephant = by === RED ? 3 : 11;
    for (const dr of [-1, 1]) {
      for (const dc of [-1, 1]) {
        const r = tRow + dr, c = tCol + dc;
        if (r < 0 || r > 9 || c < 0 || c > 8) continue;
        const p = board2[rc(r, c)];
        if (p === advisor || p === king) return true;
        const er = tRow + dr * 2, ec = tCol + dc * 2;
        if (er < 0 || er > 9 || ec < 0 || ec > 8) continue;
        if (board2[rc(tRow + dr, tCol + dc)] === EMPTY && board2[rc(er, ec)] === elephant) return true;
      }
    }
    return false;
  }
  function inCheck(board2, color) {
    const kingSq = findKing(board2, color);
    if (kingSq < 0) return true;
    if (kingsFacing(board2)) return true;
    return isSquareAttacked(board2, kingSq, opposite(color));
  }

  // src/evaluation.ts
  function buildPst() {
    const tables = Array.from({ length: 8 }, () => new Array(90).fill(0));
    for (let row = 0; row < 10; row++) {
      for (let col = 0; col < 9; col++) {
        const sq = row * 9 + col;
        const center = 4 - Math.abs(col - 4);
        const advance = 9 - row;
        tables[1][sq] = 0;
        tables[2][sq] = 0;
        tables[3][sq] = 0;
        tables[4][sq] = center * 3 + advance * 0.6;
        tables[5][sq] = center * 2 + advance * 0.4;
        tables[6][sq] = center * 2 + (9 - Math.abs(row - 7)) * 0.4;
        tables[7][sq] = advance * 4 + center + (row <= 4 ? 12 : 0);
      }
    }
    return tables;
  }
  var PST = buildPst();
  function extractFeatures(board2) {
    const features = new Float64Array(14);
    for (let sq = 0; sq < 90; sq++) {
      const p = board2[sq];
      if (p === EMPTY) continue;
      const type = typeOf(p);
      const isRed = colorOf(p) === RED;
      const row = sq / 9 | 0, col = sq % 9;
      const idx = isRed ? sq : (9 - row) * 9 + col;
      const sign = isRed ? 1 : -1;
      features[type - 1] += sign / 16;
      features[7 + type - 1] += sign * PST[type][idx] / 100;
    }
    return features;
  }
  function evaluateRed(board2, w) {
    const f = extractFeatures(board2);
    let value = 0;
    for (let t = 1; t <= 7; t++) {
      value += w.material[t] * f[t - 1] + w.pst[t] * f[7 + t - 1];
    }
    return value;
  }
  function evaluateForSide(board2, w, side2) {
    const v = evaluateRed(board2, w);
    return Math.round((side2 === RED ? v : -v) * 1e3);
  }
  function normalizeWeights(w) {
    return {
      material: w.material.map((x) => Math.max(-20, Math.min(200, x))),
      pst: w.pst.map((x) => Math.max(-10, Math.min(10, x)))
    };
  }

  // src/moves.ts
  var ORTHO = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  function pseudoMoves(board2, color) {
    const moves = [];
    const forward = color === RED ? -1 : 1;
    const push = (from, to) => {
      if (to < 0 || to > 89) return;
      const target = board2[to];
      if (target !== EMPTY && colorOf(target) === color) return;
      moves.push({ from, to, capture: target });
    };
    for (let sq = 0; sq < 90; sq++) {
      const piece = board2[sq];
      if (piece === EMPTY || colorOf(piece) !== color) continue;
      const type = typeOf(piece);
      const row = rowOf(sq), col = colOf(sq);
      switch (type) {
        case KING: {
          for (const [dr, dc] of ORTHO) {
            const r = row + dr, c = col + dc;
            if (inPalace(color, r, c)) push(sq, rc(r, c));
          }
          const enemyKing = color === RED ? 9 : 1;
          for (let r = row + (color === RED ? -1 : 1); r >= 0 && r < 10; r += color === RED ? -1 : 1) {
            const target = rc(r, col);
            const p = board2[target];
            if (p === EMPTY) continue;
            if (p === enemyKing) moves.push({ from: sq, to: target, capture: p });
            break;
          }
          break;
        }
        case ADVISOR:
          for (const dr of [-1, 1]) for (const dc of [-1, 1]) {
            const r = row + dr, c = col + dc;
            if (inPalace(color, r, c)) push(sq, rc(r, c));
          }
          break;
        case ELEPHANT:
          for (const dr of [-2, 2]) for (const dc of [-2, 2]) {
            const r = row + dr, c = col + dc;
            if (!inBoard(r, c)) continue;
            if (color === RED ? r < 5 : r > 4) continue;
            if (board2[rc(row + dr / 2, col + dc / 2)] !== EMPTY) continue;
            push(sq, rc(r, c));
          }
          break;
        case HORSE: {
          const steps = [
            [-2, -1, -1, 0],
            [-2, 1, -1, 0],
            [2, -1, 1, 0],
            [2, 1, 1, 0],
            [-1, -2, 0, -1],
            [1, -2, 0, -1],
            [-1, 2, 0, 1],
            [1, 2, 0, 1]
          ];
          for (const [dr, dc, lr, lc] of steps) {
            const r = row + dr, c = col + dc;
            if (!inBoard(r, c)) continue;
            if (board2[rc(row + lr, col + lc)] !== EMPTY) continue;
            push(sq, rc(r, c));
          }
          break;
        }
        case ROOK:
          for (const [dr, dc] of ORTHO) {
            let r = row + dr, c = col + dc;
            while (inBoard(r, c)) {
              const target = rc(r, c);
              const p = board2[target];
              if (p === EMPTY) {
                push(sq, target);
              } else {
                if (colorOf(p) !== color) push(sq, target);
                break;
              }
              r += dr;
              c += dc;
            }
          }
          break;
        case CANNON:
          for (const [dr, dc] of ORTHO) {
            let r = row + dr, c = col + dc, hasScreen = false;
            while (inBoard(r, c)) {
              const target = rc(r, c);
              const p = board2[target];
              if (!hasScreen) {
                if (p === EMPTY) push(sq, target);
                else hasScreen = true;
              } else if (p !== EMPTY) {
                if (colorOf(p) !== color) push(sq, target);
                break;
              }
              r += dr;
              c += dc;
            }
          }
          break;
        case SOLDIER: {
          const r = row + forward;
          if (inBoard(r, col)) push(sq, rc(r, col));
          if (crossedRiver(color, row)) {
            for (const dc of [-1, 1]) {
              const c = col + dc;
              if (inBoard(row, c)) push(sq, rc(row, c));
            }
          }
          break;
        }
      }
    }
    return moves;
  }
  function legalMoves(board2, color) {
    const result = [];
    for (const move of pseudoMoves(board2, color)) {
      const captured = board2[move.to];
      board2[move.to] = board2[move.from];
      board2[move.from] = EMPTY;
      const ok = !inCheck(board2, color);
      board2[move.from] = board2[move.to];
      board2[move.to] = captured;
      if (ok) result.push(move);
    }
    return result;
  }
  function hasLegalMove(board2, color) {
    for (const move of pseudoMoves(board2, color)) {
      const captured = board2[move.to];
      board2[move.to] = board2[move.from];
      board2[move.from] = EMPTY;
      const ok = !inCheck(board2, color);
      board2[move.from] = board2[move.to];
      board2[move.to] = captured;
      if (ok) return true;
    }
    return false;
  }
  function gameStatus(board2, side2, halfmoveClock = 0) {
    if (hasLegalMove(board2, side2)) {
      if (halfmoveClock >= 120) return { over: true, winner: null, reason: "draw" };
      return { over: false, winner: null, reason: "" };
    }
    return { over: true, winner: opposite(side2), reason: inCheck(board2, side2) ? "checkmate" : "stalemate" };
  }
  function moveToChinese(board2, move) {
    const piece = board2[move.from];
    const name = {
      1: "\u5E05",
      2: "\u4ED5",
      3: "\u76F8",
      4: "\u9A6C",
      5: "\u8F66",
      6: "\u70AE",
      7: "\u5175",
      9: "\u5C06",
      10: "\u58EB",
      11: "\u8C61",
      12: "\u9A6C",
      13: "\u8F66",
      14: "\u70AE",
      15: "\u5352"
    }[piece] ?? "?";
    const color = colorOf(piece);
    const fromCol = colOf(move.from), toCol = colOf(move.to);
    const num = color === RED ? 9 - fromCol : fromCol + 1;
    const cn = ["\u4E00", "\u4E8C", "\u4E09", "\u56DB", "\u4E94", "\u516D", "\u4E03", "\u516B", "\u4E5D"];
    const dr = rowOf(move.to) - rowOf(move.from);
    const verb = dr === 0 ? "\u5E73" : color === RED ? dr < 0 ? "\u8FDB" : "\u9000" : dr > 0 ? "\u8FDB" : "\u9000";
    const target = verb === "\u5E73" ? cn[color === RED ? 9 - toCol : toCol] : cn[color === RED ? 9 - toCol : toCol];
    return `${name}${num}${verb}${target}`;
  }

  // src/search.ts
  var MATE = 1e5;
  function rng(seed) {
    return () => {
      seed |= 0;
      seed = seed + 1831565813 | 0;
      let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  var rand = rng(12648430);
  var ZOBRIST = Array.from({ length: 90 }, () => Array.from({ length: 16 }, () => Math.floor(rand() * 4294967296)));
  var SIDE_KEY = Math.floor(rand() * 4294967296);
  function hashBoard(board2, side2) {
    let hi = 0, lo = 0;
    for (let sq = 0; sq < 90; sq++) {
      const p = board2[sq];
      if (p === EMPTY) continue;
      const key = ZOBRIST[sq][p];
      hi = (hi ^ key) >>> 0;
      lo = lo + key + Math.imul(key, key >>> 7) >>> 0;
    }
    if (side2 === BLACK) {
      hi ^= SIDE_KEY;
      lo ^= SIDE_KEY >>> 3;
    }
    return (hi >>> 12) * 4294967296 + lo;
  }
  var PIECE_VALUE = [0, 1e3, 20, 20, 45, 90, 45, 10];
  function moveOrderScore(move) {
    if (move.capture === EMPTY) return 0;
    return PIECE_VALUE[typeOf(move.capture)] * 10;
  }
  var EXACT = 0;
  var LOWER = 1;
  var UPPER = 2;
  var Engine = class {
    constructor(weights) {
      __publicField(this, "weights");
      __publicField(this, "tt", /* @__PURE__ */ new Map());
      __publicField(this, "nodes", 0);
      __publicField(this, "stopTime", 0);
      this.weights = weights;
    }
    clear() {
      this.tt.clear();
    }
    setTimeLimit(ms) {
      this.stopTime = Date.now() + ms;
    }
    timeUp() {
      return this.stopTime > 0 && Date.now() >= this.stopTime;
    }
    quiesce(board2, side2, alpha, beta, ply, qdepth) {
      this.nodes++;
      const stand = evaluateForSide(board2, this.weights, side2);
      if (stand >= beta) return beta;
      if (stand > alpha) alpha = stand;
      if (qdepth <= 0 || this.timeUp()) return alpha;
      const moves = legalMoves(board2, side2).filter((m) => m.capture !== EMPTY);
      moves.sort((a, b) => moveOrderScore(b) - moveOrderScore(a));
      for (const move of moves) {
        const captured = doMove(board2, move);
        const score = -this.quiesce(board2, side2 === RED ? BLACK : RED, -beta, -alpha, ply + 1, qdepth - 1);
        undoMove(board2, move, captured);
        if (score >= beta) return beta;
        if (score > alpha) alpha = score;
      }
      return alpha;
    }
    negamax(board2, side2, depth, alpha, beta, ply) {
      this.nodes++;
      if (this.timeUp()) return evaluateForSide(board2, this.weights, side2);
      const key = hashBoard(board2, side2);
      const hit = this.tt.get(key);
      if (hit && hit.depth >= depth) {
        if (hit.flag === EXACT) return hit.score;
        if (hit.flag === LOWER && hit.score >= beta) return hit.score;
        if (hit.flag === UPPER && hit.score <= alpha) return hit.score;
      }
      const moves = legalMoves(board2, side2);
      if (moves.length === 0) return -MATE + ply;
      if (depth <= 0) return this.quiesce(board2, side2, alpha, beta, ply, 3);
      moves.sort((a, b) => {
        if (hit?.move && (a.from === hit.move.from && a.to === hit.move.to)) return -1;
        if (hit?.move && (b.from === hit.move.from && b.to === hit.move.to)) return 1;
        return moveOrderScore(b) - moveOrderScore(a);
      });
      const originalAlpha = alpha;
      let best = -Infinity, bestMove = null;
      for (const move of moves) {
        const captured = doMove(board2, move);
        const score = -this.negamax(board2, side2 === RED ? BLACK : RED, depth - 1, -beta, -alpha, ply + 1);
        undoMove(board2, move, captured);
        if (score > best) {
          best = score;
          bestMove = move;
        }
        if (score > alpha) alpha = score;
        if (alpha >= beta) break;
      }
      const flag = best <= originalAlpha ? UPPER : best >= beta ? LOWER : EXACT;
      this.tt.set(key, { depth, score: best, flag, move: bestMove });
      return best;
    }
    /** 某着法走完后对方是否无合法着法（将死/困毙，会立即结束对局） */
    endsGame(board2, side2, move) {
      const captured = doMove(board2, move);
      const noReply = legalMoves(board2, side2 === RED ? BLACK : RED).length === 0;
      undoMove(board2, move, captured);
      return noReply;
    }
    search(board2, side2, options) {
      this.tt.clear();
      this.nodes = 0;
      if (options.timeLimitMs && options.timeLimitMs > 0) this.setTimeLimit(options.timeLimitMs);
      else this.stopTime = 0;
      const random = options.random ?? Math.random;
      const rootMoves = legalMoves(board2, side2);
      if (rootMoves.length === 0) throw new Error("\u5F53\u524D\u65E0\u5408\u6CD5\u8D70\u6CD5\uFF0C\u6E38\u620F\u5DF2\u7ED3\u675F");
      const pace = options.pace;
      const paced = !!pace && pace.ply < pace.targetWinPly;
      const hardFilter = !!pace && pace.ply < pace.minWinPly;
      const ending = paced ? rootMoves.map((m) => this.endsGame(board2, side2, m)) : rootMoves.map(() => false);
      let chosen = rootMoves[0];
      for (let depth = 1; depth <= options.maxDepth; depth++) {
        let bestScore = -Infinity;
        const scored = [];
        rootMoves.sort((a, b) => (a.from === chosen.from && a.to === chosen.to ? -1 : 0) - (b.from === chosen.from && b.to === chosen.to ? -1 : 0));
        for (let mi = 0; mi < rootMoves.length; mi++) {
          const move = rootMoves[mi];
          if (hardFilter && ending[mi] && rootMoves.length > 1) continue;
          const captured = doMove(board2, move);
          const score = -this.negamax(board2, side2 === RED ? BLACK : RED, depth - 1, -MATE, MATE, 1);
          undoMove(board2, move, captured);
          const base = paced && ending[mi] ? -MATE : score;
          const noisy = base + (options.noise ? Math.round((random() - 0.5) * 2 * options.noise) : 0);
          scored.push({ move, score: noisy });
          if (noisy > bestScore) {
            bestScore = noisy;
            chosen = move;
          }
        }
        if (this.timeUp()) break;
        if (options.temperature && options.temperature > 0 && scored.length > 1) {
          const max = Math.max(...scored.map((s) => s.score));
          const weights = scored.map((s) => Math.exp((s.score - max) / options.temperature));
          const total = weights.reduce((a, b) => a + b, 0);
          let pick = random() * total;
          for (let i = 0; i < scored.length; i++) {
            pick -= weights[i];
            if (pick <= 0) {
              chosen = scored[i].move;
              break;
            }
          }
        }
        if (bestScore > MATE - 100) break;
      }
      if (paced && this.endsGame(board2, side2, chosen)) {
        const alt = rootMoves.find((m) => !this.endsGame(board2, side2, m));
        if (alt) chosen = alt;
      }
      return { move: chosen, score: 0, depth: options.maxDepth, nodes: this.nodes };
    }
  };

  // models/rl-weights.json
  var rl_weights_default = {
    material: [0, 0.2, 0.0984, 0.1296, 0.1696, 0.1892, 0.1615, 0.1123],
    pst: [0, 0, 0, 0, -0.0238, 0.0827, 0.1194, 0.7107],
    meta: { games: 1500, baseline_win_rate: 0.8384, algorithm: "actor-critic REINFORCE+TD" },
    tempo: { min_win_ply: 50, target_win_ply: 50, hard_stop_ply: 120 }
  };

  // src/ai.ts
  var LEVELS = {
    easy: {
      depth: 1,
      noise: 160,
      temperature: 0,
      timeLimitMs: 300,
      label: "\u7B80\u5355",
      desc: "\u7B80\u5355\uFF1A1 \u5C42\u641C\u7D22\uFF0C\u8F83\u5927\u968F\u673A\u6270\u52A8\uFF0C\u9002\u5408\u5165\u95E8\u3002"
    },
    medium: {
      depth: 2,
      noise: 30,
      temperature: 0,
      timeLimitMs: 900,
      label: "\u4E2D\u7B49",
      desc: "\u4E2D\u7B49\uFF1A2 \u5C42\u641C\u7D22 + \u8BAD\u7EC3\u6743\u91CD\uFF0C\u5E26\u5C11\u91CF\u968F\u673A\u6027\u3002"
    },
    hard: {
      depth: 3,
      noise: 0,
      temperature: 0,
      timeLimitMs: 4e3,
      label: "\u56F0\u96BE",
      desc: "\u56F0\u96BE\uFF1A3 \u5C42\u8FED\u4EE3\u52A0\u6DF1 + \u7F6E\u6362\u8868 + \u9759\u6001\u641C\u7D22\uFF0C\u5168\u529B\u5E94\u6218\u3002"
    }
  };
  var RUST_BACKEND_URL = "http://127.0.0.1:18081";
  var tempoRaw = rl_weights_default.tempo;
  var TEMPO = {
    minWinPly: tempoRaw?.min_win_ply ?? 50,
    targetWinPly: tempoRaw?.target_win_ply ?? 50,
    hardStopPly: tempoRaw?.hard_stop_ply ?? 120
  };
  function trainedWeights() {
    return normalizeWeights({
      material: [...rl_weights_default.material],
      pst: [...rl_weights_default.pst]
    });
  }
  async function probeBackend() {
    try {
      const res = await fetch(`${RUST_BACKEND_URL}/health`, { signal: AbortSignal.timeout(800) });
      return res.ok;
    } catch {
      return false;
    }
  }
  async function askRust(board2, side2, level2, aiOnly, ply) {
    try {
      const payload = { fen: toFen(board2, side2), level: level2 };
      if (aiOnly) {
        payload.aiOnly = true;
        payload.ply = ply;
        payload.minWinPly = TEMPO.minWinPly;
        payload.targetWinPly = TEMPO.targetWinPly;
      }
      const res = await fetch(`${RUST_BACKEND_URL}/move`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5e3)
      });
      if (!res.ok) return null;
      const data = await res.json();
      const legal2 = legalMoves(board2, side2);
      const found = legal2.find((m) => m.from === data.from && m.to === data.to);
      return found ?? null;
    } catch {
      return null;
    }
  }
  async function chooseMove(board2, side2, level2, preferRust, aiOnly = false, ply = 0) {
    if (preferRust) {
      const mv = await askRust(board2, side2, level2, aiOnly, ply);
      if (mv) return { move: mv, backend: "rust" };
    }
    const cfg = LEVELS[level2];
    const engine = new Engine(trainedWeights());
    const pace = aiOnly ? { ply, minWinPly: TEMPO.minWinPly, targetWinPly: TEMPO.targetWinPly } : void 0;
    const result = engine.search(board2, side2, {
      weights: trainedWeights(),
      maxDepth: cfg.depth,
      noise: cfg.noise,
      temperature: cfg.temperature,
      timeLimitMs: cfg.timeLimitMs,
      pace
    });
    return { move: result.move, backend: "typescript", nodes: result.nodes };
  }

  // src/session.ts
  function sideAfterMoves(n) {
    return n % 2 === 0 ? RED : BLACK;
  }
  function undoCount(player, historyLength, finished2, winner) {
    const count = !finished2 || player === null ? 2 : winner === player ? 1 : 2;
    return Math.min(count, historyLength);
  }
  var colorName = (c) => c === RED ? "\u7EA2\u65B9" : "\u9ED1\u65B9";
  function winnerLabel(winner, player, reason) {
    if (winner === null) return reason === "draw" ? "\u548C\u68CB\uFF08\u81EA\u7136\u9650\u7740\uFF09" : "\u548C\u68CB";
    const who = player === null ? "AI" : winner === player ? "\u4F60" : "AI";
    const how = reason === "stalemate" ? "\u56F0\u6BD9" : reason === "checkmate" ? "\u5C06\u6B7B" : reason === "limit" ? "\u6B65\u6570\u4E0A\u9650\u88C1\u51B3" : "";
    return `${colorName(winner)}\uFF08${who}\uFF09\u83B7\u80DC${how ? ` \xB7 ${how}` : ""}`;
  }

  // src/main.ts
  var canvas = document.getElementById("board");
  var ctx = canvas.getContext("2d");
  var statusBox = document.getElementById("status");
  var statusText = document.getElementById("statusText");
  var undoBtn = document.getElementById("undo");
  var newBtn = document.getElementById("newGame");
  var diffEl = document.getElementById("difficulty");
  var hintBtn = document.getElementById("hint");
  var showResultBtn = document.getElementById("showResult");
  var toast = document.getElementById("toast");
  var CELL = 56;
  var OX = 56;
  var OY = 58;
  var autoIntervalMs = 1e3;
  var NAMES = {
    1: "\u5E05",
    2: "\u4ED5",
    3: "\u76F8",
    4: "\u9A6C",
    5: "\u8F66",
    6: "\u70AE",
    7: "\u5175",
    9: "\u5C06",
    10: "\u58EB",
    11: "\u8C61",
    12: "\u9A6C",
    13: "\u8F66",
    14: "\u70AE",
    15: "\u5352"
  };
  var board = initialBoard();
  var side = RED;
  var selected = null;
  var legal = [];
  var mode = "human";
  var playerColor = RED;
  var level = "medium";
  var rustOnline = false;
  var busy = false;
  var finished = false;
  var gameWinner = null;
  var hintMove = null;
  var gameId = 0;
  var autoPlaying = false;
  var autoTimer;
  var fastForwarding = false;
  var history = [];
  var px = (col) => OX + col * CELL;
  var py = (row) => OY + row * CELL;
  var colorName2 = (c) => c === RED ? "\u7EA2\u68CB" : "\u9ED1\u68CB";
  var stepLabel = () => autoIntervalMs === 500 ? "\u534A\u79D2" : "1 \u79D2";
  function showToast(msg) {
    toast.textContent = msg;
    toast.classList.add("show");
    window.setTimeout(() => toast.classList.remove("show"), 1600);
  }
  function setStatus(text, kind = "") {
    statusText.innerHTML = text;
    statusBox.querySelector(".dot").className = `dot ${kind}`;
  }
  function draw() {
    ctx.fillStyle = "#e8c793";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = "#6b4a25";
    for (let r = 0; r < 10; r++) {
      ctx.beginPath();
      ctx.moveTo(px(0), py(r));
      ctx.lineTo(px(8), py(r));
      ctx.stroke();
    }
    for (let c = 0; c < 9; c++) {
      if (c === 0 || c === 8) {
        ctx.beginPath();
        ctx.moveTo(px(c), py(0));
        ctx.lineTo(px(c), py(9));
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.moveTo(px(c), py(0));
        ctx.lineTo(px(c), py(4));
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(px(c), py(5));
        ctx.lineTo(px(c), py(9));
        ctx.stroke();
      }
    }
    const diag = (r0, r1) => {
      ctx.beginPath();
      ctx.moveTo(px(3), py(r0));
      ctx.lineTo(px(5), py(r1));
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(px(5), py(r0));
      ctx.lineTo(px(3), py(r1));
      ctx.stroke();
    };
    diag(0, 2);
    diag(7, 9);
    ctx.fillStyle = "#7a562c";
    ctx.font = 'bold 24px "PingFang SC","Microsoft YaHei",serif';
    ctx.textBaseline = "middle";
    ctx.fillText("\u695A \u6CB3", px(1.4), py(4.5));
    ctx.fillText("\u6F22 \u754C", px(5.4), py(4.5));
    const marks = [
      [2, 1],
      [2, 7],
      [7, 1],
      [7, 7],
      [3, 0],
      [3, 2],
      [3, 4],
      [3, 6],
      [3, 8],
      [6, 0],
      [6, 2],
      [6, 4],
      [6, 6],
      [6, 8]
    ];
    for (const [r, c] of marks) {
      ctx.strokeStyle = "#6b4a25";
      ctx.lineWidth = 1;
      const x = px(c), y = py(r), d = 5, g = 3;
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
        const corners = [[x + sx * g, y + sy * (g + d)], [x + sx * (g + d), y + sy * g]];
        ctx.beginPath();
        ctx.moveTo(x + sx * g, y + sy * g);
        ctx.lineTo(corners[0][0], corners[0][1]);
        ctx.moveTo(x + sx * g, y + sy * g);
        ctx.lineTo(corners[1][0], corners[1][1]);
        ctx.stroke();
      }
    }
    if (selected !== null) {
      for (const m of legal) {
        const r = m.to / 9 | 0, c = m.to % 9;
        ctx.beginPath();
        ctx.fillStyle = board[m.to] === EMPTY ? "rgba(46,125,91,.45)" : "rgba(196,52,43,.35)";
        ctx.arc(px(c), py(r), board[m.to] === EMPTY ? 9 : 25, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.beginPath();
      ctx.strokeStyle = "#d9a441";
      ctx.lineWidth = 3;
      ctx.arc(px(selected % 9), py(selected / 9 | 0), 27, 0, Math.PI * 2);
      ctx.stroke();
    }
    for (let sq = 0; sq < 90; sq++) {
      const p = board[sq];
      if (p === EMPTY) continue;
      const x = px(sq % 9), y = py(sq / 9 | 0);
      ctx.beginPath();
      ctx.arc(x, y, 24, 0, Math.PI * 2);
      ctx.fillStyle = "#f7e9c9";
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = colorOf(p) === RED ? "#b5342b" : "#2b3038";
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, 19.5, 0, Math.PI * 2);
      ctx.lineWidth = 1;
      ctx.strokeStyle = "rgba(120,90,50,.45)";
      ctx.stroke();
      ctx.fillStyle = colorOf(p) === RED ? "#b5342b" : "#252b33";
      ctx.font = 'bold 26px "KaiTi","STKaiti","Microsoft YaHei",serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(NAMES[p], x, y + 1);
    }
    if (history.length) {
      const last = history[history.length - 1];
      for (const sq of [last.move.from, last.move.to]) {
        ctx.beginPath();
        ctx.strokeStyle = "#d9a441";
        ctx.lineWidth = 2;
        ctx.arc(px(sq % 9), py(sq / 9 | 0), 29, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    if (hintMove !== null) {
      for (const sq of [hintMove.from, hintMove.to]) {
        ctx.beginPath();
        ctx.strokeStyle = "#2d7ff9";
        ctx.lineWidth = 3;
        ctx.arc(px(sq % 9), py(sq / 9 | 0), 31, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }
  function renderMoves() {
  }
  function levelFor(_c) {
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
    if (mode !== "ai" || !autoPlaying || finished || autoTimer !== void 0) return;
    autoTimer = window.setTimeout(() => {
      autoTimer = void 0;
      void aiTurn();
    }, autoIntervalMs);
  }
  function resetGame(message) {
    gameId++;
    if (autoTimer !== void 0) {
      clearTimeout(autoTimer);
      autoTimer = void 0;
    }
    board = initialBoard();
    side = RED;
    selected = null;
    legal = [];
    busy = false;
    finished = false;
    gameWinner = null;
    hintMove = null;
    history = [];
    autoPlaying = mode === "ai";
    updateModeUI();
    draw();
    renderMoves();
    undoBtn.disabled = true;
    if (mode === "ai") {
      setStatus(`AI \u5BF9\u6218\uFF1A\u7EA2\u68CB AI \u5C06\u5728 ${stepLabel()}\u540E\u843D\u5B50`, "wait");
      scheduleAuto();
    } else if (playerColor === BLACK) {
      setStatus("AI\uFF08\u7EA2\u68CB\uFF09\u5148\u624B\uFF0C\u6B63\u5728\u601D\u8003\u2026", "wait");
      void aiTurn();
    } else {
      setStatus(`\u8F6E\u5230\u4F60\u843D\u5B50\uFF08\u7EA2\u68CB\uFF09`);
    }
    if (message) showToast(message);
  }
  function applyMove(move, mover) {
    const notation = moveToChinese(board, move);
    history.push({ board: board.slice(), move, notation, mover });
    doMove(board, move);
    side = sideAfterMoves(history.length);
    selected = null;
    legal = [];
    hintMove = null;
    draw();
    renderMoves();
    undoBtn.disabled = history.length < 2;
  }
  function checkEnd() {
    const st = gameStatus(board, side);
    if (!st.over && mode === "ai" && history.length >= TEMPO.hardStopPly) {
      const adv = evaluateForSide(board, trainedWeights(), RED);
      const verdict = adv > 30 ? RED : adv < -30 ? BLACK : null;
      finished = true;
      gameWinner = verdict;
      stopAuto();
      setStatus(winnerLabel(verdict, null, verdict === null ? "draw" : "limit"), "over");
      showToast(verdict === null ? "\u548C\u68CB\uFF08\u5230\u8FBE\u6B65\u6570\u4E0A\u9650\uFF09" : "\u672C\u5C40\u7ED3\u675F\uFF0C\u53EF\u65B0\u5F00\u4E00\u5C40");
      return true;
    }
    if (!st.over) return false;
    finished = true;
    gameWinner = st.winner;
    if (mode === "ai") stopAuto();
    const player = mode === "ai" ? null : playerColor;
    setStatus(winnerLabel(st.winner, player, st.reason), "over");
    showToast(st.winner === null ? "\u548C\u68CB" : "\u672C\u5C40\u7ED3\u675F\uFF0C\u53EF\u65B0\u5F00\u4E00\u5C40");
    return true;
  }
  async function aiTurn() {
    if (finished || busy) return;
    const myGame = gameId;
    const mover = side;
    busy = true;
    const useLevel = levelFor(mover);
    setStatus(mode === "ai" ? `${colorName2(mover)} AI \u601D\u8003\u4E2D\u2026` : "AI \u601D\u8003\u4E2D\u2026", "wait");
    await new Promise((r) => setTimeout(r, mode === "ai" ? 60 : 180));
    try {
      if (myGame !== gameId) return;
      const result = await chooseMove(
        board,
        mover,
        useLevel,
        rustOnline,
        mode === "ai",
        history.length
      );
      if (result.backend === "typescript" && rustOnline) rustOnline = false;
      if (myGame !== gameId) return;
      applyMove(result.move, mover);
      busy = false;
      if (checkEnd()) return;
      if (mode === "ai") {
        setStatus(`${colorName2(side)} AI \u5C06\u5728 ${stepLabel()}\u540E\u843D\u5B50`, "wait");
        scheduleAuto();
      } else {
        setStatus(`\u8F6E\u5230\u4F60\u843D\u5B50\uFF08${colorName2(side)}\uFF09`);
      }
    } catch (e) {
      console.error(e);
      if (mode === "ai") stopAuto();
      setStatus("AI \u51FA\u9519\uFF0C\u8BF7\u65B0\u5F00\u4E00\u5C40", "over");
    } finally {
      if (myGame === gameId) busy = false;
    }
  }
  canvas.addEventListener("click", (e) => {
    if (mode !== "human" || busy || finished || side !== playerColor) return;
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
        selected = sq;
        legal = legalMoves(board, playerColor).filter((m) => m.from === sq);
        draw();
      }
      return;
    }
    if (p !== EMPTY && colorOf(p) === playerColor) {
      selected = sq;
      legal = legalMoves(board, playerColor).filter((m) => m.from === sq);
      draw();
      return;
    }
    const move = legal.find((m) => m.to === sq);
    if (!move) {
      selected = null;
      legal = [];
      draw();
      return;
    }
    applyMove(move, playerColor);
    if (checkEnd()) return;
    void aiTurn();
  });
  document.querySelectorAll(".level[data-mode]").forEach((el) => {
    el.addEventListener("click", () => {
      mode = el.dataset.mode === "ai" ? "ai" : "human";
      document.querySelectorAll(".level[data-mode]").forEach((x) => x.classList.toggle("active", x === el));
      resetGame(mode === "ai" ? `AI \u5BF9\u6218\u5F00\u59CB\uFF0C\u53CC\u65B9\u6BCF ${stepLabel()}\u843D\u4E00\u5B50` : "\u5207\u6362\u4E3A\u4EBA\u673A\u5BF9\u6218");
    });
  });
  document.querySelectorAll(".level[data-color]").forEach((el) => {
    el.addEventListener("click", () => {
      playerColor = el.dataset.color === "black" ? BLACK : RED;
      document.querySelectorAll(".level[data-color]").forEach((x) => x.classList.toggle("active", x === el));
      resetGame(playerColor === RED ? "\u4F60\u6267\u7EA2\uFF0C\u5148\u624B\u843D\u5B50" : "\u4F60\u6267\u9ED1\uFF0CAI \u6267\u7EA2\u5148\u624B");
    });
  });
  document.querySelectorAll(".level[data-level]").forEach((el) => {
    el.addEventListener("click", () => {
      level = el.dataset.level;
      document.querySelectorAll(".level[data-level]").forEach((x) => x.classList.toggle("active", x === el));
      showToast(`\u96BE\u5EA6\u5DF2\u5207\u6362\u4E3A\u300C${LEVELS[level].label}\u300D`);
    });
  });
  newBtn.addEventListener("click", () => resetGame(mode === "ai" ? "AI \u5BF9\u6218\u91CD\u65B0\u5F00\u59CB" : "\u65B0\u5F00\u4E00\u5C40"));
  undoBtn.addEventListener("click", () => {
    if (busy || history.length === 0) return;
    if (mode === "ai") stopAuto();
    gameId++;
    const times = mode === "ai" ? Math.min(2, history.length) : undoCount(playerColor, history.length, finished, gameWinner);
    for (let i = 0; i < times && history.length > 0; i++) {
      const h = history.pop();
      board = h.board;
    }
    side = sideAfterMoves(history.length);
    finished = false;
    gameWinner = null;
    hintMove = null;
    selected = null;
    legal = [];
    draw();
    renderMoves();
    undoBtn.disabled = history.length < 2;
    if (mode === "ai") {
      setStatus("AI \u5BF9\u6218\u5DF2\u6682\u505C\uFF0C\u70B9\u51FB\u300C\u7EE7\u7EED\u300D\u6062\u590D", "wait");
    } else if (side !== playerColor) {
      setStatus("AI \u601D\u8003\u4E2D\u2026", "wait");
      void aiTurn();
    } else {
      setStatus(`\u8F6E\u5230\u4F60\u843D\u5B50\uFF08${colorName2(side)}\uFF09`);
    }
    showToast(`\u5DF2\u6094 ${times} \u624B`);
  });
  hintBtn.addEventListener("click", async () => {
    if (mode !== "human" || busy || finished) return;
    busy = true;
    setStatus("\u6B63\u5728\u8BA1\u7B97\u63D0\u793A\u2026", "wait");
    try {
      const r = await chooseMove(board, side, level, rustOnline);
      hintMove = r.move;
      draw();
      setStatus(`\u8F6E\u5230\u4F60\u843D\u5B50\uFF08${colorName2(side)}\uFF09`);
      showToast(`\u5EFA\u8BAE\u8D70\u6CD5\uFF1A${moveToChinese(board, r.move)}`);
    } finally {
      busy = false;
    }
  });
  document.querySelectorAll(".level[data-speed]").forEach((el) => {
    el.addEventListener("click", () => {
      autoIntervalMs = el.dataset.speed === "500" ? 500 : 1e3;
      document.querySelectorAll(".level[data-speed]").forEach((x) => x.classList.toggle("active", x === el));
      if (mode === "ai" && autoPlaying && !finished && !busy && !fastForwarding && autoTimer !== void 0) {
        clearTimeout(autoTimer);
        autoTimer = void 0;
        scheduleAuto();
      }
      showToast(`\u843D\u5B50\u901F\u5EA6\uFF1A${stepLabel()} / \u6B65`);
    });
  });
  async function fastForwardToEnd() {
    if (mode !== "ai" || fastForwarding) return;
    if (finished) resetGame();
    fastForwarding = true;
    const myGame = gameId;
    if (autoTimer !== void 0) {
      clearTimeout(autoTimer);
      autoTimer = void 0;
    }
    autoPlaying = false;
    setStatus("\u6B63\u5728\u63A8\u6F14\u6700\u7EC8\u68CB\u5C40\u2026", "wait");
    try {
      while (myGame === gameId && !finished) {
        const mover = side;
        const useLevel = levelFor(mover);
        const result = await chooseMove(board, mover, useLevel, rustOnline, true, history.length);
        if (myGame !== gameId) return;
        if (result.backend === "typescript" && rustOnline) rustOnline = false;
        applyMove(result.move, mover);
        if (checkEnd()) break;
        await new Promise((r) => setTimeout(r, 0));
      }
    } catch (e) {
      console.error(e);
      setStatus("\u63A8\u6F14\u51FA\u9519\uFF0C\u8BF7\u65B0\u5F00\u4E00\u5C40", "over");
    } finally {
      if (myGame === gameId) fastForwarding = false;
    }
  }
  showResultBtn.addEventListener("click", () => {
    void fastForwardToEnd();
  });
  (async () => {
    rustOnline = await probeBackend();
    resetGame();
  })();
})();
