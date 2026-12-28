use std::sync::Arc;
use xiangqi_backend::eval::{build_pst, default_weights, evaluate_red, extract_features};
use xiangqi_backend::http::{serve, Backend};
use xiangqi_backend::moves::{legal_moves, pseudo_moves};
use xiangqi_backend::rl::{train, TrainConfig};
use xiangqi_backend::search::{Engine, MATE};
use xiangqi_backend::types::*;
use xiangqi_backend::engine::{from_fen, initial_board, to_fen};

/// 读取命令行参数：找到 `name` 后取下一项，缺失或非命令行参数时用 `default`。
fn arg(name: &str, default: &str) -> String {
    let args: Vec<String> = std::env::args().collect();
    args.iter().position(|a| a == name)
        .and_then(|i| args.get(i + 1)).cloned().unwrap_or_else(|| default.into())
}

/// 命令行入口：按第一个参数分派 serve / train / train-nnue / train-stream / simulate / bench / selftest。
/// 各子命令的参数都有默认值，解析失败时静默回退到默认值。
fn main() {
    let cmd = std::env::args().nth(1).unwrap_or_else(|| "serve".into());
    match cmd.as_str() {
        "serve" => {
            let port: u16 = arg("--port", "18081").parse().unwrap_or(18081);
            let path = arg("--weights", "models/rl-weights.json");
            if let Err(e) = serve(port, Arc::new(Backend::load(&path))) {
                eprintln!("[HTTP] 服务启动失败: {}", e);
                std::process::exit(1);
            }
        }
        "train" => {
            let games: u32 = arg("--games", "300").parse().unwrap_or(300);
            let cfg = TrainConfig { games, out: arg("--out", "models/rl-weights.json"), init: arg("--init", "zero"),
                seed: arg("--seed", "20261218").parse().unwrap_or(20261218),
                ..TrainConfig::default() };
            let report = train(&cfg, None);
            println!("\n训练摘要: {} 局, {} 步, 胜率 {:.1}% -> {:.1}%",
                report.games, report.plies, report.initial_win_rate * 100.0, report.final_win_rate * 100.0);
        }
        "train-nnue" => {
            let games: u32 = arg("--games", "300").parse().unwrap_or(300);
            let cfg = xiangqi_backend::train_nnue::TrainConfig {
                games,
                max_plies: arg("--max-plies", "160").parse().unwrap_or(160),
                seed: arg("--seed", "20261218").parse().unwrap_or(20261218),
                out: arg("--out", "models/rl-weights.json"),
                init_from: arg("--init-from", ""),
            };
            let report = xiangqi_backend::train_nnue::train(&cfg);
            println!("\n[摘要] NNUE {} 局 | {} 样本 | MSE {:.4} -> {:.4} | 输出 {}",
                report.games, report.samples, report.mse_before, report.mse_after, report.out);
        }
        "train-stream" => {
            let games: u32 = arg("--games", "300").parse().unwrap_or(300);
            let cfg = xiangqi_backend::train_nnue::TrainConfig {
                games,
                max_plies: arg("--max-plies", "160").parse().unwrap_or(160),
                seed: arg("--seed", "20261218").parse().unwrap_or(20261218),
                out: arg("--out", "models/rl-weights.json"),
                init_from: arg("--init-from", ""),
            };
            let chunk: u32 = arg("--chunk", "200").parse().unwrap_or(200);
            let epochs: usize = arg("--epochs", "3").parse().unwrap_or(3);
            let ckpt: u32 = arg("--ckpt", "10000").parse().unwrap_or(10000);
            let report = xiangqi_backend::train_nnue::train_stream(&cfg, chunk, epochs, ckpt);
            println!("\n[摘要] 流式 NNUE {} 局 | {} 样本 | MSE {:.4} -> {:.4} | 输出 {}",
                report.games, report.samples, report.mse_before, report.mse_after, report.out);
        }
        "simulate" => {
            let games: usize = arg("--games", "100").parse().unwrap_or(100);
            let seed: u64 = arg("--seed", "20261218").parse().unwrap_or(20261218);
            let out = arg("--out", "models/rl-weights.json");
            let weights = xiangqi_backend::eval::weights_from_json(
                &std::fs::read_to_string(&out).unwrap_or_default()
            ).unwrap_or_else(default_weights);
            let pst = build_pst();
            let s = xiangqi_backend::search::simulate_ai_games(&weights, &pst, games, seed);
            println!(
                "[模拟] {} 局 | 平均 {:.1} 手 | 最短 {} | 最长 {} | 短局(<50) {} | 红 {} 黑 {} 和 {}",
                s.games, s.avg_plies, s.min_plies, s.max_plies, s.short_games,
                s.red_wins, s.black_wins, s.draws);
        }
        "bench" => {
            let w = default_weights();
            let pst = build_pst();
            let mut b = initial_board();
            let mut engine = Engine::new(&w, &pst);
            let start = std::time::Instant::now();
            let mut rng = xiangqi_backend::search::make_rng(7);
            for _ in 0..20 {
                if let Some(r) = engine.search(&mut b, RED, 3, 0, 0.0, &mut rng) {
                    xiangqi_backend::engine::do_move(&mut b, r.mv);
                    let _ = engine.search(&mut b, BLACK, 3, 0, 0.0, &mut rng).map(|r| {
                        xiangqi_backend::engine::do_move(&mut b, r.mv);
                    });
                }
            }
            println!("[bench] 20 回合搜索耗时 {:?}", start.elapsed());
        }
        "selftest" => {
            let (b, side) = from_fen(&to_fen(&initial_board(), RED)).unwrap();
            let mut b = b;
            let n = legal_moves(&mut b, side).len();
            let f = extract_features(&b, &build_pst());
            println!("[selftest] 初始局面合法走法 {} 个, 特征值之和 {:.4}, 红方评估 {:.4}, MATE={}",
                n, f.iter().sum::<f64>(), evaluate_red(&b, &default_weights(), &build_pst()), MATE);
            println!("[selftest] 伪合法走法 {} 个", pseudo_moves(&b, RED).len());
        }
        _ => {
            eprintln!("用法: xiangqi <serve|train|bench|selftest> [--port N] [--games N] [--out PATH] [--weights PATH]");
            std::process::exit(2);
        }
    }
}

