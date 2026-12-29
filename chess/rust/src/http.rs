//! 零依赖的最小 HTTP/1.1 JSON 服务（仅用于本机 127.0.0.1 与前端通信）
//!
//! 提供 GET /health 探活、POST /move 求着与 OPTIONS 预检。
//! 请求解析全部走安全切片与 Option/Result 传播，非法请求只会得到 4xx 响应，不会使服务崩溃。

use crate::engine::from_fen;
use crate::txc::choose_fc_move;
use crate::types::*;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;

/// 单个请求体允许的最大字节数（64 KiB），防止超长 Content-Length 造成过大内存分配。
const MAX_BODY: usize = 1 << 16;

/// 后端状态：FC 原版引擎无需加载训练权重或模型文件。
pub struct Backend;

impl Backend {
    pub fn load() -> Self {
        println!("[backend] 已装载 FC《中国象棋》原版 AI（老头难度，4 层搜索）");
        Backend
    }

    /// 解析 FEN 后按指定档位跑一次 FC 原版搜索，返回含走法与统计的 JSON 字符串。
    fn best_move(&self, fen: &str, depth: i32) -> Result<String, String> {
        let (board, side) = from_fen(fen)?;
        let (mv, score, nodes) = match choose_fc_move(&board, side, depth) {
            Some(v) => v,
            None => return Err("无合法走法（对局已结束）".into()),
        };
        Ok(format!(
            "{{\"from\":{},\"to\":{},\"score\":{},\"depth\":{},\"nodes\":{},\"backend\":\"rust\"}}",
            mv.from, mv.to, score, depth, nodes))
    }
}

/// 从 JSON 请求体中读取指定键的字符串值；处理 `\"` 转义，遇到结束引号即返回。
fn json_string(body: &str, key: &str) -> Option<String> {
    let needle = format!("\"{}\"", key);
    let pos = body.find(&needle)?;
    let rest = body.get(pos + needle.len()..)?;
    let colon = rest.find(':')?;
    let rest = rest.get(colon + 1..)?.trim_start();
    if !rest.starts_with('"') { return None; }
    let mut out = String::new();
    let mut escaped = false;
    for ch in rest.get(1..)?.chars() {
        if escaped { out.push(ch); escaped = false; continue; }
        if ch == '\\' { escaped = true; continue; }
        if ch == '"' { return Some(out); }
        out.push(ch);
    }
    None
}

/// 从 JSON 请求体中读取指定键的无符号整数；只收集连续数字，解析失败返回 None。
fn json_u64(body: &str, key: &str) -> Option<u64> {
    let needle = format!("\"{}\"", key);
    let pos = body.find(&needle)?;
    let rest = body.get(pos + needle.len()..)?;
    let colon = rest.find(':')?;
    let text: String = rest.get(colon + 1..)?.trim_start().chars()
        .take_while(|c| c.is_ascii_digit()).collect();
    text.parse().ok()
}

/// 解析难度档位：小孩=2 / 大人=3 / 老头=4（默认老头）。
fn parse_depth(body: &str) -> i32 {
    if let Some(s) = json_string(body, "difficulty") {
        return match s.as_str() {
            "child" => 2, "adult" => 3, _ => 4,
        };
    }
    json_u64(body, "depth").map(|d| d.clamp(1, 4) as i32).unwrap_or(4)
}

/// 写 HTTP/1.1 响应：JSON 类型 + Content-Length。
fn reply(stream: &mut TcpStream, status: &str, body: &str) {
    let headers = format!(
        "HTTP/1.1 {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Content-Type\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nConnection: close\r\n\r\n",
        status, body.as_bytes().len());
    let _ = stream.write_all(headers.as_bytes());
    let _ = stream.write_all(body.as_bytes());
    let _ = stream.flush();
}

/// 处理单个连接：按行读请求头取 Content-Length，再读 JSON 请求体（上限 64 KiB）。
fn handle(stream: &mut TcpStream, backend: &Arc<Backend>) {
    let mut reader = match stream.try_clone() {
        Ok(s) => BufReader::new(s),
        Err(_) => {
            reply(stream, "500 Internal Server Error", "{\"error\":\"stream clone failed\"}");
            return;
        }
    };

    let mut request_line = String::new();
    if reader.read_line(&mut request_line).is_err() { return; }
    let mut content_length = 0usize;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap_or(0) == 0 { break; }
        if line == "\r\n" || line == "\n" { break; }
        if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
            content_length = v.trim().parse::<usize>().unwrap_or(0).min(MAX_BODY);
        }
    }

    let mut body = vec![0u8; content_length];
    if !body.is_empty() { let _ = reader.read_exact(&mut body); }
    let body = String::from_utf8_lossy(&body).to_string();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("/");

    if method == "OPTIONS" { reply(stream, "204 No Content", ""); return; }
    if method == "GET" && path.starts_with("/health") {
        reply(stream, "200 OK", "{\"ok\":true,\"backend\":\"rust\",\"engine\":\"fc-txc\",\"difficulty\":\"oldman\"}");
        return;
    }
    if method == "POST" && path.starts_with("/move") {
        let fen = json_string(&body, "fen").unwrap_or_else(|| crate::engine::to_fen(&crate::engine::initial_board(), RED));
        let depth = parse_depth(&body);
        match backend.best_move(&fen, depth) {
            Ok(json) => reply(stream, "200 OK", &json),
            Err(e) => reply(stream, "400 Bad Request", &format!("{{\"error\":\"{}\"}}", escape(&e))),
        }
        return;
    }
    reply(stream, "404 Not Found", "{\"error\":\"unknown endpoint\"}");
}

fn escape(s: &str) -> String { s.replace('\\', "\\\\").replace('"', "\\\"") }

/// 绑定 127.0.0.1 并逐连接处理请求；只监听回环地址，不对外网暴露接口。
pub fn serve(port: u16, backend: Arc<Backend>) -> std::io::Result<()> {
    let listener = TcpListener::bind(("127.0.0.1", port))?;
    println!("[backend] Rust 象棋 AI 服务已启动: http://127.0.0.1:{}/health", port);
    for stream in listener.incoming() {
        if let Ok(mut s) = stream { handle(&mut s, &backend); }
    }
    Ok(())
}
