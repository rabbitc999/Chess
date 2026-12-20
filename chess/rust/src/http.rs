//! 零依赖的最小 HTTP/1.1 JSON 服务（仅用于本机 127.0.0.1 与前端通信）

use crate::engine::{from_fen, to_fen};
use crate::eval::{build_pst, weights_from_json, Weights};
use crate::rl::{train, TrainConfig};
use crate::search::{make_rng, Engine, Pacing};
use crate::types::*;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;

pub struct Backend {
    pub weights: Weights,
    pub pst: [[f64; 90]; 8],
    pub trained: bool,
}

impl Backend {
    pub fn load(weight_path: &str) -> Self {
        let (weights, trained) = match std::fs::read_to_string(weight_path)
            .ok().and_then(|s| weights_from_json(&s)) {
            Some(w) => { println!("[backend] 已加载强化学习权重: {}", weight_path); (w, true) }
            None => { println!("[backend] 未找到训练权重，使用默认启发式权重"); (crate::eval::default_weights(), false) }
        };
        Backend { weights, pst: build_pst(), trained }
    }

    fn best_move(&self, fen: &str, level: &str, ply: Option<usize>,
                 ai_only: bool, min_win_ply: usize, target_win_ply: usize) -> Result<String, String> {
        let (mut board, side) = from_fen(fen)?;
        let (depth, noise, temperature) = match level {
            "easy" => (1, 140, 0.0),
            "medium" => (2, 25, 0.0),
            _ => (3, 0, 0.0),
        };
        let seed = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.subsec_nanos() as u64 ^ d.as_secs()).unwrap_or(42);
        let mut rng = make_rng(seed);
        let mut engine = Engine::new(&self.weights, &self.pst);
        engine.set_time_limit(3000);
        if ai_only {
            engine.set_pacing(Some(Pacing {
                ply: ply.unwrap_or(0),
                min_win_ply,
                target_win_ply,
            }));
        }
        match engine.search(&mut board, side, depth, noise, temperature, &mut rng) {
            Some(r) => Ok(format!("{{\"from\":{},\"to\":{},\"score\":{},\"depth\":{},\"nodes\":{},\"backend\":\"rust\"}}",
                r.mv.from, r.mv.to, r.score, r.depth, r.nodes)),
            None => Err("无合法走法（对局已结束）".into()),
        }
    }
}

fn json_string(body: &str, key: &str) -> Option<String> {
    let needle = format!("\"{}\"", key);
    let pos = body.find(&needle)?;
    let rest = &body[pos + needle.len()..];
    let colon = rest.find(':')?;
    let rest = rest[colon + 1..].trim_start();
    if !rest.starts_with('"') { return None; }
    let mut out = String::new();
    let mut escaped = false;
    for ch in rest[1..].chars() {
        if escaped { out.push(ch); escaped = false; continue; }
        if ch == '\\' { escaped = true; continue; }
        if ch == '"' { return Some(out); }
        out.push(ch);
    }
    None
}

fn json_u64(body: &str, key: &str) -> Option<u64> {
    let needle = format!("\"{}\"", key);
    let pos = body.find(&needle)?;
    let rest = &body[pos + needle.len()..];
    let colon = rest.find(':')?;
    let text: String = rest[colon + 1..].trim_start().chars()
        .take_while(|c| c.is_ascii_digit()).collect();
    text.parse().ok()
}

fn has_field(body: &str, key: &str) -> bool {
    body.contains(&format!("\"{}\"", key))
}

fn json_bool(body: &str, key: &str) -> Option<bool> {
    let needle = format!("\"{}\"", key);
    let pos = body.find(&needle)?;
    let rest = &body[pos + needle.len()..];
    let colon = rest.find(':')?;
    let rest = rest[colon + 1..].trim_start();
    if rest.starts_with("true") { Some(true) }
    else if rest.starts_with("false") { Some(false) }
    else { None }
}

fn reply(stream: &mut TcpStream, status: &str, body: &str) {
    let headers = format!(
        "HTTP/1.1 {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Content-Type\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nConnection: close\r\n\r\n",
        status, body.as_bytes().len());
    let _ = stream.write_all(headers.as_bytes());
    let _ = stream.write_all(body.as_bytes());
    let _ = stream.flush();
}

fn handle(stream: &mut TcpStream, backend: &Arc<Backend>) {
    let mut reader = BufReader::new(stream.try_clone().expect("clone stream"));
    let mut request_line = String::new();
    if reader.read_line(&mut request_line).is_err() { return; }
    let mut content_length = 0usize;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap_or(0) == 0 { break; }
        if line == "\r\n" || line == "\n" { break; }
        if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
            content_length = v.trim().parse().unwrap_or(0);
        }
    }
    let mut body = vec![0u8; content_length.min(1 << 20)];
    if !body.is_empty() { let _ = reader.read_exact(&mut body); }
    let body = String::from_utf8_lossy(&body).to_string();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("/");

    if method == "OPTIONS" { reply(stream, "204 No Content", ""); return; }
    if method == "GET" && path.starts_with("/health") {
        reply(stream, "200 OK", &format!(
            "{{\"ok\":true,\"backend\":\"rust\",\"trained\":{},\"version\":\"1.0.0\"}}", backend.trained));
        return;
    }
    if method == "POST" && path.starts_with("/move") {
        let fen = json_string(&body, "fen").unwrap_or_else(|| to_fen(&crate::engine::initial_board(), RED));
        let level = json_string(&body, "level").unwrap_or_else(|| "medium".into());
        let ply = json_u64(&body, "ply").map(|v| v as usize);
        let ai_only = json_bool(&body, "aiOnly").unwrap_or(false);
        let min_win_ply = json_u64(&body, "minWinPly").unwrap_or(50) as usize;
        let target_win_ply = json_u64(&body, "targetWinPly").unwrap_or(80) as usize;
        match backend.best_move(&fen, &level, ply, ai_only, min_win_ply, target_win_ply) {
            Ok(json) => reply(stream, "200 OK", &json),
            Err(e) => reply(stream, "400 Bad Request", &format!("{{\"error\":\"{}\"}}", escape(&e))),
        }
        return;
    }
    if method == "POST" && path.starts_with("/train") {
        let games = json_u64(&body, "games").unwrap_or(200) as u32;
        let out = json_string(&body, "out").unwrap_or_else(|| "models/rl-weights.json".into());
        let cfg = TrainConfig { games, out, ..TrainConfig::default() };
        let report = train(&cfg, None);
        reply(stream, "200 OK", &format!(
            "{{\"ok\":true,\"games\":{},\"initial_win_rate\":{:.4},\"final_win_rate\":{:.4}}}",
            report.games, report.initial_win_rate, report.final_win_rate));
        return;
    }
    reply(stream, "404 Not Found", "{\"error\":\"unknown endpoint\"}");
}

fn escape(s: &str) -> String { s.replace('\\', "\\\\").replace('"', "\\\"") }

pub fn serve(port: u16, backend: Arc<Backend>) {
    let listener = TcpListener::bind(("127.0.0.1", port))
        .unwrap_or_else(|e| panic!("端口 {} 绑定失败: {}", port, e));
    println!("[backend] Rust 象棋 AI 服务已启动: http://127.0.0.1:{}/health", port);
    for stream in listener.incoming() {
        if let Ok(mut s) = stream { handle(&mut s, &backend); }
    }
}
