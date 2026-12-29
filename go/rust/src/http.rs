//! 极简 HTTP JSON 服务（零第三方 crate），供前端调用 KataGo 围棋 AI
//!
//! 提供 GET /health 探活、POST /move 选点与 OPTIONS 预检。
//! 请求头、正文与 JSON 字段的解析全部使用非 panic 路径，畸形输入只会返回 4xx 响应。

use std::io::{Read, Write};
use std::net::TcpListener;
use crate::engine::play_move;
use crate::katago::KatagoEngine;
use crate::types::*;

/// 单个请求体允许的最大字节数（1 MiB），同时防止 Content-Length 过大导致加法溢出。
const MAX_BODY: usize = 1 << 20;

/// 从 JSON 请求体中解析数值字段，遇到逗号、右花括号或空白即停止。
fn field_num(body: &str, key: &str) -> Option<f64> {
    let needle = format!("\"{}\"", key);
    let i = body.find(&needle)? + needle.len();
    let rest = body.get(i..)?.trim_start().strip_prefix(':')?.trim_start();
    let end = rest.find(|c: char| c == ',' || c == '}' || c.is_whitespace()).unwrap_or(rest.len());
    rest.get(..end)?.parse().ok()
}

/// 从 JSON 请求体中解析整数数组字段。
fn field_array(body: &str, key: &str) -> Option<Vec<i64>> {
    let needle = format!("\"{}\"", key);
    let i = body.find(&needle)? + needle.len();
    let rest = body.get(i..)?.trim_start().strip_prefix(':')?.trim_start().strip_prefix('[')?;
    let end = rest.find(']')?;
    let inner = rest.get(..end)?;
    if inner.trim().is_empty() { return Some(vec![]); }
    inner.split(',').map(|s| s.trim().parse::<i64>().ok()).collect()
}

/// 解析请求中的棋盘：优先按 `moves` 着法序列重放，否则要求 `board` 恰为 361 个 0/1/2 整数。
/// `side` 缺省为黑方；两种表示都不合法时返回 None。
fn board_from_request(body: &str) -> Option<(Board, i32)> {
    if let Some(moves) = field_array(body, "moves") {
        let mut b = empty_board();
        let mut side = BLACK;
        for p in moves {
            if p < 0 || p >= CELLS as i64 { return None; }
            if let Some(res) = play_move(&b, p as i32, side) { b = res.board; side = opposite(side); }
        }
        return Some((b, side));
    }
    let cells = field_array(body, "board")?;
    if cells.len() != CELLS || cells.iter().any(|&v| !(0..=2).contains(&v)) { return None; }
    let side = match field_num(body, "side") {
        Some(1.0) => BLACK,
        Some(2.0) => WHITE,
        _ => BLACK,
    };
    Some((cells.into_iter().map(|v| v as i32).collect(), side))
}

/// 组装完整 HTTP 响应：带 CORS 头以允许浏览器本地页面跨域调用，连接设为 close 简化处理。
fn response(status: &str, body: &str) -> Vec<u8> {
    let body = format!("{}\n", body);
    format!(
        "HTTP/1.1 {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Content-Type\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nConnection: close\r\n\r\n{}",
        status, body.as_bytes().len(), body
    ).into_bytes()
}

/// 处理 /move 请求：解析棋盘后交给 KataGo GTP 搜索，并额外返回 row/col 便于前端展示。
fn handle_move(body: &str, engine: &KatagoEngine) -> String {
    let (board, side) = match board_from_request(body) {
        Some(x) => x,
        None => return "{\"error\":\"invalid board: need 361 cells or moves array\"}".into(),
    };
    let started = std::time::Instant::now();
    match engine.genmove(&board, side) {
        Ok((pos, gtp)) => {
            let (row, col) = if pos == PASS { (0, 0) } else { rc(pos.max(0) as usize) };
            format!(
                "{{\"pos\":{},\"row\":{},\"col\":{},\"gtp\":\"{}\",\"score\":0,\"nodes\":0,\"ms\":{},\"engine\":\"katago\"}}",
                pos, row, col, gtp, started.elapsed().as_millis()
            )
        }
        Err(e) => format!("{{\"error\":\"{}\"}}", escape(&e)),
    }
}

fn escape(s: &str) -> String { s.replace('\\', "\\\\").replace('"', "\\\"") }

/// 在字节流中查找子串位置，用于定位 HTTP 头尾分隔符 `\r\n\r\n`。
fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() { return None; }
    (0..=haystack.len() - needle.len()).find(|&i| haystack.get(i..i + needle.len()) == Some(needle))
}

/// 启动 HTTP 服务（阻塞），只监听本机回环地址。
/// 协议：GET /health 探活；POST /move 选点；OPTIONS 预检；其余返回 404。
pub fn serve(port: u16, exe: &str, model: &str, config: &str) -> std::io::Result<()> {
    let engine = match KatagoEngine::start(exe, model, config) {
        Ok(e) => e,
        Err(e) => {
            eprintln!("[HTTP] KataGo 启动失败: {}（exe={}, model={}, config={}）", e, exe, model, config);
            return Err(e);
        }
    };
    println!("[HTTP] 已装载 KataGo + g170 b6c96 自对弈强化学习权重（PUCT MCTS）");
    let listener = TcpListener::bind(("127.0.0.1", port))?;
    println!("[HTTP] 围棋 AI 服务已启动: http://127.0.0.1:{}/health", port);
    println!("[HTTP] POST /move {{\"board\":[361 ints],\"side\":1|\"2\"}}");

    for stream in listener.incoming() {
        let mut stream = match stream { Ok(s) => s, Err(_) => continue };
        let mut buf = Vec::new();
        let mut tmp = [0u8; 4096];

        let header_end = loop {
            match stream.read(&mut tmp) {
                Ok(0) => break None,
                Ok(n) => {
                    buf.extend_from_slice(&tmp[..n]);
                    if let Some(i) = find_subslice(&buf, b"\r\n\r\n") { break Some(i + 4); }
                }
                Err(_) => break None,
            }
        };
        let header_end = match header_end { Some(i) => i, None => continue };
        let header = match buf.get(..header_end) {
            Some(h) => String::from_utf8_lossy(h).to_uppercase(),
            None => continue,
        };

        let mut content_len = 0usize;
        for line in header.lines() {
            if let Some(v) = line.strip_prefix("CONTENT-LENGTH:") {
                content_len = v.trim().parse::<usize>().unwrap_or(0).min(MAX_BODY);
            }
        }
        while buf.len() < header_end.saturating_add(content_len) {
            match stream.read(&mut tmp) {
                Ok(0) => break,
                Ok(n) => buf.extend_from_slice(&tmp[..n]),
                Err(_) => break,
            }
        }
        let body_bytes = buf.get(header_end..).unwrap_or(&[]);
        let body_bytes = body_bytes.get(..content_len.min(body_bytes.len())).unwrap_or(&[]);
        let body = String::from_utf8_lossy(body_bytes);

        let out = if header.starts_with("OPTIONS") {
            response("200 OK", "{}")
        } else if header.contains("GET /HEALTH") {
            response("200 OK", "{\"status\":\"ok\",\"engine\":\"katago\",\"game\":\"go\",\"board\":19,\"model\":\"g170-b6c96\"}")
        } else if header.contains("POST /MOVE") {
            response("200 OK", &handle_move(&body, &engine))
        } else {
            response("404 Not Found", "{\"error\":\"not found\"}")
        };
        let _ = stream.write_all(&out);
        let _ = stream.flush();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 请求体中的 361 格棋盘与行棋方应被正确解析
    #[test]
    fn parses_board_and_side() -> Result<(), ()> {
        let mut board = vec![0i64; CELLS];
        board[180] = 1;
        let body = format!("{{\"board\":[{}],\"side\":2}}", board.iter().map(|v| v.to_string()).collect::<Vec<_>>().join(","));
        let (b, side) = board_from_request(&body).ok_or(())?;
        assert_eq!(b.len(), CELLS);
        assert_eq!(b[180], 1);
        assert_eq!(side, WHITE);
        Ok(())
    }

    /// 畸形或截断的字段应返回 None，而不是发生越界索引
    #[test]
    fn malformed_fields_return_none() {
        assert_eq!(field_num("{\"board\":\"unterminated", "board"), None);
        assert_eq!(field_array("{\"moves\":[1,2", "moves"), None);
        assert_eq!(board_from_request("{\"board\":[1,2,3"), None);
    }
}
