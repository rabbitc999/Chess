// 前端 TS 引擎对战手数模拟（与浏览器回退路径一致）
import { initialBoard, doMove } from '../src/board.js';
import { Engine } from '../src/search.js';
import { legalMoves, gameStatus } from '../src/moves.js';
import { trainedWeights, TEMPO, Level } from '../src/ai.js';
import { evaluateRed } from '../src/evaluation.js';
import { BLACK, RED, Color, EMPTY } from '../src/types.js';

const LEVELS: { level: Level; depth: number; noise: number }[] = [
  { level: 'easy', depth: 1, noise: 160 },
  { level: 'medium', depth: 2, noise: 30 },
  { level: 'hard', depth: 3, noise: 0 },
];

function simulate(games: number, seed: number) {
  const w = trainedWeights();
  let s = seed >>> 0;
  const rand = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 0x100000000; };
  let total = 0, min = Infinity, max = 0, short = 0;
  let rw = 0, bw = 0, draw = 0;

  for (let g = 0; g < games; g++) {
    const board = initialBoard();
    let side: Color = RED;
    let halfmove = 0;
    let plies = 0;
    while (true) {
      const st = gameStatus(board, side, halfmove);
      if (st.over) {
        if (st.winner === RED) rw++;
        else if (st.winner === BLACK) bw++;
        else draw++;
        break;
      }
      if (plies >= TEMPO.hardStopPly) {
        const adv = evaluateRed(board, w);
        if (adv > 0.03) rw++;
        else if (adv < -0.03) bw++;
        else draw++;
        break;
      }
      const cfg = LEVELS[Math.floor(rand() * LEVELS.length)];
      const engine = new Engine(w);
      const res = engine.search(board, side, {
        weights: w, maxDepth: cfg.depth, noise: cfg.noise, timeLimitMs: 0,
        pace: { ply: plies, minWinPly: TEMPO.minWinPly, targetWinPly: TEMPO.targetWinPly },
      });
      const legal = legalMoves(board, side);
      const mv = legal.find(m => m.from === res.move.from && m.to === res.move.to) ?? legal[0];
      halfmove = doMove(board, mv) !== EMPTY ? 0 : halfmove + 1;
      side = side === RED ? BLACK : RED;
      plies++;
      if (plies >= 600) { draw++; break; }
    }
    total += plies; min = Math.min(min, plies); max = Math.max(max, plies);
    if (plies < 50) short++;
  }
  console.log(`[TS模拟] ${games} 局 | 平均 ${(total / games).toFixed(1)} 手 | 最短 ${min} | 最长 ${max} | 短局(<50) ${short} | 红 ${rw} 黑 ${bw} 和 ${draw}`);
}

const games = Number(process.argv[2] ?? 60);
simulate(games, 20261218);
