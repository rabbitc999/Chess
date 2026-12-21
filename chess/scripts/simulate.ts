// 前端 TS 引擎对战手数模拟（与浏览器一致：统一最强搜索，无噪声、无节奏限制）
import { initialBoard, doMove } from '../src/board.js';
import { Engine } from '../src/search.js';
import { legalMoves, gameStatus } from '../src/moves.js';
import { trainedWeights } from '../src/ai.js';
import { BLACK, RED, Color, EMPTY } from '../src/types.js';

/**
 * 批量模拟前端 TS 引擎的自我对战，统计手数分布与胜负比例。
 * 双方统一使用同一套权重和 3 层搜索，无噪声、无随机采样、无节奏限制；
 * seed 仅用于可复现的随机数发生器（当前搜索本身不使用随机性）。
 * @param games 模拟局数
 * @param seed 随机种子
 */
function simulate(games: number, seed: number) {
  const w = trainedWeights();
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
      const engine = new Engine(w);
      const res = engine.search(board, side, {
        weights: w, maxDepth: 3, timeLimitMs: 0,
      });
      const legal = legalMoves(board, side);
      const mv = legal.find(m => m.from === res.move.from && m.to === res.move.to) ?? legal[0];
      // 吃子重置自然限着计数，否则累加半回合；达到 120 由 gameStatus 判和
      halfmove = doMove(board, mv) !== EMPTY ? 0 : halfmove + 1;
      side = side === RED ? BLACK : RED;
      plies++;
      // 纯技术性死循环安全阀（非节奏控制）
      if (plies >= 600) { draw++; break; }
    }
    total += plies; min = Math.min(min, plies); max = Math.max(max, plies);
    if (plies < 50) short++;
  }
  console.log(`[TS模拟] ${games} 局 | 平均 ${(total / games).toFixed(1)} 手 | 最短 ${min} | 最长 ${max} | 短局(<50) ${short} | 红 ${rw} 黑 ${bw} 和 ${draw}`);
}

const games = Number(process.argv[2] ?? 60);
simulate(games, 20261218);
