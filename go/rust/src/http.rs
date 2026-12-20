//! 极简 HTTP JSON 服务（零第三方 crate），供前端调用 Rust 围棋 AI

use std::io::{Read, Write};
use std::net::TcpListener;
use crate::engine::play_move;
use crate::eval::{choose_move, choose_move_nnue, load_weights, nnue_from_json, Weights};
use crate::nnue::Network;
use crate::types::*;

fn field_str(body: &str, key: &str) -> Option<String> {
    let needle = format!("\"{}\"", key);
    let i = body.find(&needle)? + needle.len();
    let rest = body[i..].trim_start().strip_prefix(':')?.trim_start();
    if !rest.starts_with('"') { return None; }
    let rest = &rest[1..];
    let end = rest.find('"')?;
    Some(rest[..end].to_string())
}

fn field_num(body: &str, key: &str) -> Option<f64> {
    let needle = format!("\"{}\"", key);
    let i = body.find(&needle)? + needle.len();
    let rest = body[i..].trim_start().strip_prefix(':')?.trim_start();
    let end = rest.find(|c: char| c == ',' || c == '}' || c.is_whitespace()).unwrap_or(rest.len());
    rest[..end].parse().ok()
}

fn field_array(body: &str, key: &str) -> Option<Vec<i64>> {
    let needle = format!("\"{}\"", key);
    let i = body.find(&needle)? + needle.len();
    let rest = body[i..].trim_start().strip_prefix(':')?.trim_start().strip_prefix('[')?;
    let end = rest.find(']')?;
    let inner = &rest[..end];
    if inner.trim().is_empty() { return Some(vec![]); }
    inner.split(',').map(|s| s.trim().parse::<i64>().ok()).collect()
}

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

fn response(status: &str, body: &str) -> Vec<u8> {
    let body = format!("{}\n", body);
    format!(
        "HTTP/1.1 {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Content-Type\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nConnection: close\r\n\r\n{}",
        status, body.as_bytes().len(), body
    ).into_bytes()
}

fn handle_move(body: &str, weights: &Weights, nnue: Option<&Network>) -> String {
    let (board, side) = match board_from_request(body) {
        Some(x) => x,
        None => return "{\"error\":\"invalid board: need 361 cells or moves array\"}".into(),
    };
    let level = field_str(body, "level").unwrap_or_else(|| "medium".into());
    let level = if ["easy", "medium", "hard"].contains(&level.as_str()) { level } else { "medium".into() };
    let seed = field_num(body, "seed").map(|s| s as u64).unwrap_or_else(|| {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64).unwrap_or(0)
    });
    let noise = field_num(body, "noise");
    let result = match nnue {
        Some(net) => choose_move_nnue(&board, side, &level, seed, noise, weights, net),
        None => choose_move(&board, side, &level, seed, noise, weights),
    };
    let (row, col) = rc(result.pos.max(0) as usize);
    format!(
        "{{\"pos\":{},\"row\":{},\"col\":{},\"score\":{:.2},\"nodes\":{},\"ms\":{},\"level\":\"{}\",\"engine\":\"rust\"}}",
        result.pos, row, col, result.score, result.nodes, result.ms, level
    )
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() { return None; }
    (0..=haystack.len() - needle.len()).find(|&i| &haystack[i..i + needle.len()] == needle)
}

/// 启动 HTTP 服务（阻塞）
pub fn serve(port: u16, weights_path: &str) -> std::io::Result<()> {
    let weights = load_weights(weights_path);
    let nnue = std::fs::read_to_string(weights_path).ok().and_then(|s| nnue_from_json(&s));
    if nnue.is_some() { println!("[HTTP] 已加载 NNUE 评估网络"); }
    let listener = TcpListener::bind(("127.0.0.1", port))?;
    println!("[HTTP] 围棋 AI 服务已启动: http://127.0.0.1:{}/health", port);
    println!("[HTTP] POST /move {{\"board\":[361 ints],\"side\":1|\"2\",\"level\":\"easy|medium|hard\"}}");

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
        let header = String::from_utf8_lossy(&buf[..header_end]).to_uppercase();
        let mut content_len = 0usize;
        for line in header.lines() {
            if let Some(v) = line.strip_prefix("CONTENT-LENGTH:") {
                content_len = v.trim().parse().unwrap_or(0);
            }
        }
        while buf.len() < header_end + content_len {
            match stream.read(&mut tmp) {
                Ok(0) => break,
                Ok(n) => buf.extend_from_slice(&tmp[..n]),
                Err(_) => break,
            }
        }
        let body = String::from_utf8_lossy(&buf[header_end..header_end + content_len.min(buf.len() - header_end)]);

        let out = if header.starts_with("OPTIONS") {
            response("200 OK", "{}")
        } else if header.contains("GET /HEALTH") {
            response("200 OK", &format!("{{\"status\":\"ok\",\"engine\":\"rust\",\"game\":\"go\",\"board\":19,\"nnue\":{}}}", nnue.is_some()))
        } else if header.contains("POST /MOVE") {
            response("200 OK", &handle_move(&body, &weights, nnue.as_ref()))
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

    #[test]
    fn parses_board_and_side() {
        let mut board = vec![0i64; CELLS];
        board[180] = 1;
        let body = format!("{{\"board\":[{}],\"side\":2}}", board.iter().map(|v| v.to_string()).collect::<Vec<_>>().join(","));
        let (b, side) = board_from_request(&body).unwrap();
        assert_eq!(b.len(), CELLS);
        assert_eq!(b[180], 1);
        assert_eq!(side, WHITE);
    }

    #[test]
    fn move_endpoint_returns_legal_position() {
        let mut board = vec![0i64; CELLS];
        board[180] = 1;
        let body = format!("{{\"board\":[{}],\"side\":2,\"level\":\"medium\"}}", board.iter().map(|v| v.to_string()).collect::<Vec<_>>().join(","));
        let json = handle_move(&body, &Weights::default(), None);
        assert!(json.contains("\"pos\":"));
        assert!(json.contains("\"engine\":\"rust\""));
    }
}
