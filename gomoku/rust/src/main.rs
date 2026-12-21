use gomoku_backend::eval::{load_weights, Weights};
use gomoku_backend::http::serve;
use gomoku_backend::rl::{train, TrainConfig};
use gomoku_backend::search::{search, SearchConfig};
use gomoku_backend::types::*;

/// 读取命令行参数：找到 name 后的下一个值，缺失则用 default
fn arg(name: &str, default: &str) -> String {
    let args: Vec<String> = std::env::args().collect();
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1))
        .cloned()
        .unwrap_or_else(|| default.to_string())
}

/// 打印命令行用法（serve / train / train-nnue / train-stream / simulate / move）
fn usage() {
    println!("用法：");
    println!("  gomoku serve --port 18082 --weights models/rl-weights.json");
    println!("  gomoku train --games 2000 --min-plies 50 --target-plies 90 --init default --out models/rl-weights.json");
    println!("  gomoku move --level easy|medium|hard --moves 112,113,121");
    println!("  gomoku simulate --games 100 --weights models/rl-weights.json");
}

/// 程序入口：按第一个参数分发到 serve / train / train-nnue / train-stream / simulate / move
fn main() {
    let cmd = std::env::args().nth(1).unwrap_or_else(|| "serve".into());
    match cmd.as_str() {
        "serve" => {
            let port: u16 = arg("--port", "18082").parse().unwrap_or(18082);
            if let Err(e) = serve(port, &arg("--weights", "models/rl-weights.json")) {
                eprintln!("[HTTP] 服务启动失败: {}", e);
                std::process::exit(1);
            }
        }
        "train" => {
            let cfg = TrainConfig {
                games: arg("--games", "1500").parse().unwrap_or(1500),
                max_plies: arg("--max-plies", "180").parse().unwrap_or(180),
                target_plies: arg("--target-plies", "90").parse().unwrap_or(90),
                min_plies: arg("--min-plies", "50").parse().unwrap_or(50),
                seed: arg("--seed", "20261218").parse().unwrap_or(20261218),
                init: arg("--init", "default"),
                out: arg("--out", "models/rl-weights.json"),
            };
            let report = train(&cfg);
            println!(
                "[摘要] 局数 {} | 初始 {:.1}% | 复核 {:.1}% | 平均 {:.1} 手 | 最短 {} 手",
                report.games, report.win_rate_before * 100.0,
                report.win_rate_after * 100.0, report.avg_plies, report.min_plies
            );
        }
        "train-nnue" => {
            let cfg = gomoku_backend::train_nnue::TrainConfig {
                games: arg("--games", "300").parse().unwrap_or(300),
                max_plies: arg("--max-plies", "160").parse().unwrap_or(160),
                seed: arg("--seed", "20261218").parse().unwrap_or(20261218),
                out: arg("--out", "models/rl-weights.json"),
                init_from: arg("--init-from", ""),
            };
            let report = gomoku_backend::train_nnue::train(&cfg);
            println!("[摘要] NNUE {} 局 | {} 样本 | MSE {:.4} -> {:.4} | 输出 {}",
                report.games, report.samples, report.mse_before, report.mse_after, report.out);
        }
        "train-stream" => {
            let cfg = gomoku_backend::train_nnue::TrainConfig {
                games: arg("--games", "300").parse().unwrap_or(300),
                max_plies: arg("--max-plies", "160").parse().unwrap_or(160),
                seed: arg("--seed", "20261218").parse().unwrap_or(20261218),
                out: arg("--out", "models/rl-weights.json"),
                init_from: arg("--init-from", ""),
            };
            let chunk: u32 = arg("--chunk", "200").parse().unwrap_or(200);
            let epochs: usize = arg("--epochs", "3").parse().unwrap_or(3);
            let ckpt: u32 = arg("--ckpt", "10000").parse().unwrap_or(10000);
            let report = gomoku_backend::train_nnue::train_stream(&cfg, chunk, epochs, ckpt);
            println!("[摘要] 流式 NNUE {} 局 | {} 样本 | MSE {:.4} -> {:.4} | 输出 {}",
                report.games, report.samples, report.mse_before, report.mse_after, report.out);
        }
        "simulate" => {
            let weights = load_weights(&arg("--weights", "models/rl-weights.json"));
            let games: usize = arg("--games", "100").parse().unwrap_or(100);
            let seed: u64 = arg("--seed", "20261218").parse().unwrap_or(20261218);
            let noise_scale: f64 = arg("--noise-scale", "1.0").parse().unwrap_or(1.0);
            let min_ply: usize = arg("--min-ply", "50").parse().unwrap_or(50);
            let target_ply: usize = arg("--target-ply", "80").parse().unwrap_or(80);
            let s = gomoku_backend::search::simulate_ai_games_with_tempo(
                &weights, games, seed, noise_scale, min_ply, target_ply,
            );
            println!(
                "[模拟] {} 局 | 平均 {:.1} 手 | 最短 {} | 最长 {} | 低于50手 {} | 黑 {} 白 {} 和 {}",
                s.games, s.avg_plies, s.min_plies, s.max_plies,
                s.short_games, s.black_wins, s.white_wins, s.draws
            );
        }
        "move" => {
            let weights: Weights = load_weights(&arg("--weights", "models/rl-weights.json"));
            let mut board = vec![EMPTY; CELLS];
            let mut side = BLACK;
            let moves = arg("--moves", "");
            if !moves.is_empty() {
                for p in moves.split(',').filter_map(|s| s.trim().parse::<usize>().ok()) {
                    if p < CELLS && board[p] == EMPTY {
                        board[p] = side;
                        side = opposite(side);
                    }
                }
            }
            let level = arg("--level", "medium");
            let cfg = SearchConfig::for_level(&level);
            let r = search(&board, side, &weights, &cfg);
            let (row, col) = rc(r.pos);
            println!("{{\"pos\":{},\"row\":{},\"col\":{},\"score\":{:.1},\"nodes\":{},\"depth\":{},\"ms\":{}}}",
                     r.pos, row, col, r.score, r.nodes, r.depth, r.ms);
        }
        _ => usage(),
    }
}
