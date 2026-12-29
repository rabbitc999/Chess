use gomoku_backend::http::serve;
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

/// 打印命令行用法
fn usage() {
    println!("用法：");
    println!("  gomoku serve --port 18082");
    println!("  gomoku move --moves 112,113,121 [--forbidden]");
}

/// 程序入口：按第一个参数分发到 serve / move
fn main() {
    let cmd = std::env::args().nth(1).unwrap_or_else(|| "serve".into());
    match cmd.as_str() {
        "serve" => {
            let port: u16 = arg("--port", "18082").parse().unwrap_or(18082);
            if let Err(e) = serve(port) {
                eprintln!("[HTTP] 服务启动失败: {}", e);
                std::process::exit(1);
            }
        }
        "move" => {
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
            let cfg = SearchConfig {
                forbidden: std::env::args().any(|a| a == "--forbidden"),
                ..SearchConfig::default()
            };
            let r = search(&board, side, &cfg);
            let (row, col) = rc(r.pos);
            println!("{{\"pos\":{},\"row\":{},\"col\":{},\"score\":{},\"nodes\":{},\"depth\":{},\"ms\":{}}}",
                     r.pos, row, col, r.score, r.nodes, r.depth, r.ms);
        }
        _ => usage(),
    }
}
