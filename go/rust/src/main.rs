use igo_backend::http::serve;
use igo_backend::katago::KatagoEngine;
use igo_backend::types::*;
use std::env;
use std::path::{Path, PathBuf};

/// 从命令行参数中取某个选项的值，形如 `--port 18083`。
fn arg(args: &[String], key: &str) -> Option<String> {
    args.iter().position(|a| a == key).and_then(|i| args.get(i + 1)).cloned()
}

/// 解析 KataGo 相关资源路径：优先当前目录，其次从后端可执行文件向上找围棋项目根目录。
fn resource(rel: &str) -> String {
    let cwd = PathBuf::from(rel);
    if cwd.exists() { return cwd.to_string_lossy().into(); }
    if let Ok(exe) = env::current_exe() {
        let mut dir = exe.parent();
        for _ in 0..4 {
            if let Some(d) = dir {
                let candidate = d.join(rel);
                if candidate.exists() { return candidate.to_string_lossy().into(); }
                dir = d.parent();
            }
        }
    }
    Path::new(rel).to_string_lossy().into()
}

/// 命令行入口：serve（默认）启动 HTTP + KataGo，selftest 验证权重与开局选点。
fn main() {
    let args: Vec<String> = env::args().collect();
    let command = args.get(1).map(|s| s.as_str()).unwrap_or("serve");
    let exe = arg(&args, "--exe").unwrap_or_else(|| resource("models/katago/katago.exe"));
    let model = arg(&args, "--model").unwrap_or_else(|| resource("models/katago/g170-b6c96.bin.gz"));
    let config = arg(&args, "--config").unwrap_or_else(|| resource("models/katago/gtp.cfg"));
    match command {
        "serve" => {
            let port = arg(&args, "--port").and_then(|s| s.parse().ok()).unwrap_or(18083);
            if let Err(e) = serve(port, &exe, &model, &config) {
                eprintln!("[HTTP] 启动失败: {}", e);
                std::process::exit(1);
            }
        }
        "selftest" => {
            let engine = match KatagoEngine::start(&exe, &model, &config) {
                Ok(e) => e,
                Err(e) => { eprintln!("[selftest] KataGo 启动失败: {}", e); std::process::exit(1); }
            };
            let (pos, gtp) = match engine.genmove(&empty_board(), BLACK) {
                Ok(r) => r,
                Err(e) => { eprintln!("[selftest] 选点失败: {}", e); std::process::exit(1); }
            };
            println!("[selftest] KataGo g170-b6c96 开局选点 {} ({})", gtp, pos);
        }
        other => {
            eprintln!("未知命令: {}，可用: serve | selftest", other);
            std::process::exit(1);
        }
    }
}
