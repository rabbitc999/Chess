use igo_backend::heuristic::choose_heuristic_move;
use igo_backend::http::serve;
use igo_backend::types::*;
use std::env;

/// 从命令行参数中取某个选项的值，形如 `--port 18083`。
fn arg(args: &[String], key: &str) -> Option<String> {
    args.iter().position(|a| a == key).and_then(|i| args.get(i + 1)).cloned()
}

/// 命令行入口：serve（默认）启动 HTTP 服务，selftest 验证手工棋形引擎选点。
fn main() {
    let args: Vec<String> = env::args().collect();
    let command = args.get(1).map(|s| s.as_str()).unwrap_or("serve");
    match command {
        "serve" => {
            let port = arg(&args, "--port").and_then(|s| s.parse().ok()).unwrap_or(18083);
            if let Err(e) = serve(port) {
                eprintln!("[HTTP] 启动失败: {}", e);
                std::process::exit(1);
            }
        }
        "selftest" => {
            let result = choose_heuristic_move(&empty_board(), BLACK);
            println!("[selftest] 手工棋形引擎开局选点 {} (score {}, nodes {})",
                result.pos, result.score, result.nodes);
        }
        other => {
            eprintln!("未知命令: {}，可用: serve | selftest", other);
            std::process::exit(1);
        }
    }
}
