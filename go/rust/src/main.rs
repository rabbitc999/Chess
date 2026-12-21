use igo_backend::eval::{load_weights, Weights};
use igo_backend::http::serve;
use igo_backend::rl::{simulate, train};
use std::env;

/// 从命令行参数中取某个选项的值，形如 `--port 18083`。
/// # Arguments
/// * `args` - 完整参数列表
/// * `key` - 选项名
fn arg(args: &[String], key: &str) -> Option<String> {
    args.iter().position(|a| a == key).and_then(|i| args.get(i + 1)).cloned()
}

/// 命令行入口，按第一个参数分派到 serve / train / train-nnue / train-stream / simulate / weights。
fn main() {
    let args: Vec<String> = env::args().collect();
    let command = args.get(1).map(|s| s.as_str()).unwrap_or("serve");
    // 未指定命令时默认启动 HTTP 服务，便于一键启动脚本省略子命令
    match command {
        "serve" => {
            let port = arg(&args, "--port").and_then(|s| s.parse().ok()).unwrap_or(18083);
            let weights = arg(&args, "--weights").unwrap_or_else(|| "models/rl-weights.json".into());
            if let Err(e) = serve(port, &weights) {
                eprintln!("[HTTP] 启动失败: {}", e);
                std::process::exit(1);
            }
        }
        "train" => {
            let games = arg(&args, "--games").and_then(|s| s.parse().ok()).unwrap_or(600usize);
            let zero = arg(&args, "--init").map(|s| s == "zero").unwrap_or(false);
            let out = arg(&args, "--out").unwrap_or_else(|| "models/rl-weights.json".into());
            match train(games, zero, &out) {
                Ok(summary) => println!("[训练完成] {}", summary.to_json()),
                Err(e) => { eprintln!("[训练失败] {}", e); std::process::exit(1); }
            }
        }
        // 一次性训练：全部样本先入内存再统一做 Adam 更新
        "train-nnue" => {
            let cfg = igo_backend::train_nnue::TrainConfig {
                games: arg(&args, "--games").and_then(|s| s.parse().ok()).unwrap_or(200),
                seed: arg(&args, "--seed").and_then(|s| s.parse().ok()).unwrap_or(20261218),
                out: arg(&args, "--out").unwrap_or_else(|| "models/rl-weights.json".into()),
                init_from: arg(&args, "--init-from").unwrap_or_default(),
            };
            let report = igo_backend::train_nnue::train(&cfg);
            println!("[摘要] NNUE {} 局 | {} 样本 | MSE {:.4} -> {:.4} | 输出 {}",
                report.games, report.samples, report.mse_before, report.mse_after, report.out);
        }
        // 流式训练：分批采样与更新，内存占用与总对局数无关
        "train-stream" => {
            let cfg = igo_backend::train_nnue::TrainConfig {
                games: arg(&args, "--games").and_then(|s| s.parse().ok()).unwrap_or(200),
                seed: arg(&args, "--seed").and_then(|s| s.parse().ok()).unwrap_or(20261218),
                out: arg(&args, "--out").unwrap_or_else(|| "models/rl-weights.json".into()),
                init_from: arg(&args, "--init-from").unwrap_or_default(),
            };
            let chunk: u32 = arg(&args, "--chunk").and_then(|s| s.parse().ok()).unwrap_or(200);
            let epochs: usize = arg(&args, "--epochs").and_then(|s| s.parse().ok()).unwrap_or(3);
            let ckpt: u32 = arg(&args, "--ckpt").and_then(|s| s.parse().ok()).unwrap_or(10000);
            let report = igo_backend::train_nnue::train_stream(&cfg, chunk, epochs, ckpt);
            println!("[摘要] 流式 NNUE {} 局 | {} 样本 | MSE {:.4} -> {:.4} | 输出 {}",
                report.games, report.samples, report.mse_before, report.mse_after, report.out);
        }
        "simulate" => {
            let games = arg(&args, "--games").and_then(|s| s.parse().ok()).unwrap_or(30usize);
            let s = simulate(games);
            println!(
                "[模拟] {} 局，平均 {:.1} 手，最短 {} 手，最长 {} 手",
                s.games, s.avg_plies, s.min_plies, s.max_plies
            );
        }
        "weights" => {
            let path = arg(&args, "--in").unwrap_or_else(|| "models/rl-weights.json".into());
            let w: Weights = load_weights(&path);
            println!("{}", w.to_json());
        }
        other => {
            eprintln!("未知命令: {}，可用: serve | train | simulate | weights", other);
            std::process::exit(1);
        }
    }
}
