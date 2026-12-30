use std::sync::Arc;
use xiangqi_backend::engine::{do_move, from_fen, initial_board, to_fen};
use xiangqi_backend::http::{serve, Backend};
use xiangqi_backend::moves::{game_status, legal_moves};
use xiangqi_backend::txc::{choose_fc_move, txc_from_board, txc_generate, txc_make, txc_search, TxcMove};
use xiangqi_backend::types::*;

/// 读取命令行参数：找到 `name` 后取下一项，缺失或非命令行参数时用 `default`。
fn arg(name: &str, default: &str) -> String {
    let args: Vec<String> = std::env::args().collect();
    args.iter().position(|a| a == name)
        .and_then(|i| args.get(i + 1)).cloned().unwrap_or_else(|| default.into())
}

/// 命令行入口：按第一个参数分派 serve / search / simulate / bench / selftest。
fn main() {
    let cmd = std::env::args().nth(1).unwrap_or_else(|| "serve".into());
    match cmd.as_str() {
        "serve" => {
            let port: u16 = arg("--port", "18081").parse().unwrap_or(18081);
            if let Err(e) = serve(port, Arc::new(Backend::load())) {
                eprintln!("[HTTP] 服务启动失败: {}", e);
                std::process::exit(1);
            }
        }
        "search" => {
            let fen = arg("--fen", "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w");
            let depth: i32 = arg("--depth", "4").parse().unwrap_or(4).clamp(1, 4);
            let (board, side) = from_fen(&fen).unwrap_or_else(|e| { eprintln!("{}", e); std::process::exit(2); });
            let mut p = txc_from_board(&board, side);
            for text in arg("--moves", "").split_whitespace() {
                if text.len() != 4 { eprintln!("非法着法 {}", text); std::process::exit(2); }
                let from = ('a'..='i').position(|c| c == text.chars().next().unwrap());
                let to = ('a'..='i').position(|c| c == text.chars().nth(2).unwrap());
                let (Some(f), Some(t), Some(r), Some(d)) = (from, to,
                    text.chars().nth(1).unwrap().to_digit(10), text.chars().nth(3).unwrap().to_digit(10))
                else { eprintln!("非法着法 {}", text); std::process::exit(2); };
                let mv = TxcMove {
                    from: (f * 12 + r as usize) as u8,
                    to: (t * 12 + d as usize) as u8,
                };
                let legal = txc_generate(&mut p);
                if !legal.contains(&mv) { eprintln!("非法着法 {}", text); std::process::exit(2); }
                txc_make(&mut p, mv);
            }
            let r = txc_search(&mut p, depth);
            println!("bestmove {}{}{}{} score_red {} depth {} nodes {}",
                r.best_move.from / 12, r.best_move.from % 12, r.best_move.to / 12, r.best_move.to % 12, r.score, r.depth, r.nodes);
        }
        "simulate" => {
            let games: usize = arg("--games", "100").parse().unwrap_or(100);
            let depth: i32 = arg("--depth", "4").parse().unwrap_or(4).clamp(1, 4);
            let mut red_wins = 0usize;
            let mut black_wins = 0usize;
            let mut draws = 0usize;
            let mut total_plies = 0usize;
            let mut shortest = usize::MAX;
            let mut longest = 0usize;
            for _ in 0..games {
                let mut b = initial_board();
                let mut side = RED;
                let mut halfmove = 0u32;
                let mut plies = 0usize;
                loop {
                    let st = game_status(&mut b, side, halfmove);
                    if st.over {
                        match st.winner {
                            Some(RED) => red_wins += 1,
                            Some(BLACK) => black_wins += 1,
                            None => draws += 1,
                            _ => {}
                        }
                        break;
                    }
                    let (mv, _, _) = match choose_fc_move(&b, side, depth) {
                        Some(v) => v,
                        None => { draws += 1; break; }
                    };
                    halfmove = if do_move(&mut b, mv) != EMPTY { 0 } else { halfmove + 1 };
                    side = opposite(side);
                    plies += 1;
                    if plies >= 600 { draws += 1; break; }
                }
                total_plies += plies;
                shortest = shortest.min(plies);
                longest = longest.max(plies);
            }
            println!(
                "[模拟] FC 引擎 {} 局（{} 层）| 平均 {:.1} 手 | 最短 {} | 最长 {} | 红 {} 黑 {} 和 {}",
                games, depth, total_plies as f64 / games as f64, shortest, longest,
                red_wins, black_wins, draws);
        }
        "bench" => {
            let mut b = initial_board();
            let start = std::time::Instant::now();
            for i in 0..20 {
                if let Some((mv, _, _)) = choose_fc_move(&b, RED, 4) {
                    do_move(&mut b, mv);
                }
                if let Some((mv, _, _)) = choose_fc_move(&b, BLACK, 4) {
                    do_move(&mut b, mv);
                }
                if i == 0 { println!("[bench] 首回合用时 {:?}", start.elapsed()); }
            }
            println!("[bench] 20 回合 FC 老头难度搜索总耗时 {:?}", start.elapsed());
        }
        "selftest" => {
            let (b, side) = from_fen(&to_fen(&initial_board(), RED)).unwrap();
            let mut p = txc_from_board(&b, side);
            let n = txc_generate(&mut p).len();
            let r = txc_search(&mut p, 4);
            println!("[selftest] 原版初始局面合法走法 {} 个, FC 4 层最优着法 {}{}->{}{}, score_red {}, nodes {}",
                n, r.best_move.from / 12, r.best_move.from % 12, r.best_move.to / 12, r.best_move.to % 12, r.score, r.nodes);
            println!("[selftest] 本项目 90 格合法走法 {} 个", legal_moves(&mut b.clone(), side).len());
        }
        _ => {
            eprintln!("用法: xiangqi <serve|search|simulate|bench|selftest> [--port N] [--games N] [--depth 1..4] [--fen FEN] [--moves ...]");
            std::process::exit(2);
        }
    }
}
