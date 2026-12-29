//! 极简 HTTP JSON 服务（零第三方 crate），供前端调用 Rust 朴素启发式 AI
//!
//! 提供 GET /health 探活、POST /move 选点与 OPTIONS 预检。
//! 所有请求头、正文与字段解析都走非 panic 路径，畸形输入只会返回 4xx 响应。

use std::io::{Read, Write};
use std::net::TcpListener;
use crate::engine::{do_move, empty_board, game_over};
use crate::search::{search, SearchConfig};
use crate::types::*;

/// 单个请求体允许的最大字节数（1 MiB），同时防止 Content-Length 过大导致加法溢出。
const MAX_BODY: usize = 1 << 20;

/// 从 JSON 请求体中按 key 抽取字符串字段（简单的引号扫描）。
#[allow(dead_code)] // 仅测试用于解析可选字段
fn field_str(body: &str, key: &str) -> Option<String> {
    let needle = format!("\"{}\"", key);
    let i = body.find(&needle)? + needle.len();
    let rest = body.get(i..)?.trim_start();
    if !rest.starts_with(':') { return None; }
    let rest = rest.get(1..)?.trim_start();
    if !rest.starts_with('"') { return None; }
    let rest = rest.get(1..)?;
    let end = rest.find('"')?;
    Some(rest.get(..end)?.to_string())
}

/// 抽取布尔字段：接受 true/false 字面量或 1/0。
fn field_bool(body: &str, key: &str) -> Option<bool> {
    let needle = format!("\"{}\"", key);
    let i = body.find(&needle)? + needle.len();
    let rest = body.get(i..)?.trim_start();
    let rest = rest.strip_prefix(':')?.trim_start();
    if rest.starts_with("true") { return Some(true); }
    if rest.starts_with("false") { return Some(false); }
    let end = rest.find(|c: char| c == ',' || c == '}' || c.is_whitespace()).unwrap_or(rest.len());
    match rest.get(..end)?.trim() {
        "1" => Some(true),
        "0" => Some(false),
        _ => None,
    }
}

/// 抽取数字字段：解析冒号后到分隔符之间的浮点/整数。
fn field_num(body: &str, key: &str) -> Option<f64> {
    let needle = format!("\"{}\"", key);
    let i = body.find(&needle)? + needle.len();
    let rest = body.get(i..)?.trim_start();
    if !rest.starts_with(':') { return None; }
    let rest = rest.get(1..)?.trim_start();
    let end = rest.find(|c: char| c == ',' || c == '}' || c.is_whitespace()).unwrap_or(rest.len());
    rest.get(..end)?.parse().ok()
}

/// 抽取整数数组字段：解析 [..] 内逗号分隔的整数。
fn field_array(body: &str, key: &str) -> Option<Vec<i64>> {
    let needle = format!("\"{}\"", key);
    let i = body.find(&needle)? + needle.len();
    let rest = body.get(i..)?.trim_start();
    if !rest.starts_with(':') { return None; }
    let rest = rest.get(1..)?.trim_start();
    if !rest.starts_with('[') { return None; }
    let end = rest.find(']')?;
    let inner = rest.get(1..end)?;
    if inner.trim().is_empty() { return Some(vec![]); }
    inner.split(',').map(|s| s.trim().parse::<i64>().ok()).collect()
}

/// 从请求体还原棋盘与行棋方：优先用 moves 序列重放，否则用 225 长度的 board 数组 + side。
fn board_from_request(body: &str) -> Option<(Board, u8)> {
    if let Some(moves) = field_array(body, "moves") {
        let mut b = empty_board();
        let mut side = BLACK;
        for p in moves {
            if p < 0 || p >= CELLS as i64 { return None; }
            match b.get(p as usize) {
                Some(&EMPTY) => {}
                _ => continue,
            }
            do_move(&mut b, Move::new(p as usize), side);
            side = opposite(side);
        }
        return Some((b, side));
    }
    let cells = field_array(body, "board")?;
    if cells.len() != CELLS { return None; }
    if cells.iter().any(|&v| !(0..=2).contains(&v)) { return None; }
    let side = match field_num(body, "side") {
        Some(1.0) => BLACK,
        Some(2.0) => WHITE,
        _ => BLACK,
    };
    Some((cells.into_iter().map(|v| v as u8).collect(), side))
}

/// 处理 /move 请求：还原棋盘、校验未终局、按禁手开关搜索，返回 JSON 走法结果。
fn handle_move(body: &str) -> String {
    let (board, side) = match board_from_request(body) {
        Some(x) => x,
        None => return "{\"error\":\"invalid board: need 225 cells or moves array\"}".into(),
    };
    if game_over(&board, None).is_some() {
        return "{\"error\":\"game is already over\"}".into();
    }
    let mut cfg = SearchConfig::default();
    if let Some(f) = field_bool(body, "forbidden") { cfg.forbidden = f; }
    let result = search(&board, side, &cfg);
    let (r, c) = rc(result.pos);
    format!(
        "{{\"pos\":{},\"row\":{},\"col\":{},\"score\":{},\"nodes\":{},\"depth\":{},\"ms\":{},\"engine\":\"rust\"}}",
        result.pos, r, c, result.score, result.nodes, result.depth, result.ms
    )
}

/// 构造 HTTP 响应字节：状态行 + JSON 头 + CORS 通配头 + 正文（末尾补换行）。
fn response(status: &str, body: &str) -> Vec<u8> {
    let body = format!("{}\n", body);
    format!(
        "HTTP/1.1 {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Content-Type\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nConnection: close\r\n\r\n{}",
        status, body.as_bytes().len(), body
    ).into_bytes()
}

/// 启动 HTTP 服务（阻塞）；建议通过 run_in_background 启动。
/// 只监听本机回环地址；协议为 GET /health 探活、POST /move 选点、OPTIONS 预检，其余返回 404。
/// # Arguments
/// * `port` - 监听端口
/// # Errors
/// 绑定回环地址失败时返回底层 io::Error
pub fn serve(port: u16) -> std::io::Result<()> {
    let listener = TcpListener::bind(("127.0.0.1", port))?;
    println!("[HTTP] 五子棋朴素启发式 AI 服务已启动: http://127.0.0.1:{}/health", port);
    println!("[HTTP] POST /move {{\"board\":[225 ints],\"side\":1|\"2\",\"forbidden\":true|false}}");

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
            response("200 OK", "{\"status\":\"ok\",\"engine\":\"rust\",\"board\":15,\"algorithm\":\"heuristic\"}")
        } else if header.contains("POST /MOVE") {
            response("200 OK", &handle_move(&body))
        } else {
            response("404 Not Found", "{\"error\":\"not found\"}")
        };
        let _ = stream.write_all(&out);
        let _ = stream.flush();
    }
    Ok(())
}

/// 在字节流中查找子串首次出现位置（用于定位 HTTP 头尾的 \r\n\r\n）。
fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() { return None; }
    (0..=haystack.len() - needle.len()).find(|&i| haystack.get(i..i + needle.len()) == Some(needle))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_request_fields() {
        let body = "{\"forbidden\":true,\"side\":2}";
        assert_eq!(field_str(body, "level").as_deref(), None);
        assert_eq!(field_bool(body, "forbidden"), Some(true));
        assert_eq!(field_num(body, "side"), Some(2.0));
        assert_eq!(field_array(body, "moves"), None);
    }

    #[test]
    fn move_endpoint_returns_legal_position() {
        let s = handle_move("{\"moves\":[]}");
        assert!(s.contains("\"pos\":112"), "开局应落天元: {}", s);
        assert!(s.contains("\"engine\":\"rust\""));
    }

    #[test]
    fn rejects_bad_board() {
        let s = handle_move("{\"board\":[1,2,3]}");
        assert!(s.contains("error"));
    }

    #[test]
    fn malformed_fields_return_none() {
        assert_eq!(field_str("{\"level\"::", "level"), None);
        assert_eq!(field_bool("{\"forbidden\":tru", "forbidden"), None);
        assert_eq!(field_num("{\"side\":\"oops\"}", "side"), None);
        assert_eq!(field_array("{\"moves\":[112,113", "moves"), None);
        assert!(handle_move("{\"board\":[1,2,3").contains("error"));
    }
}
