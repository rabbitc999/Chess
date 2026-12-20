//! 极简 HTTP JSON 服务（零第三方 crate），供前端调用 Rust AI

use std::io::{Read, Write};
use std::net::TcpListener;
use crate::engine::{do_move, empty_board, game_over};
use crate::eval::{load_weights, Weights};
use crate::search::{search, SearchConfig};
use crate::types::*;

fn field_str(body: &str, key: &str) -> Option<String> {
    let needle = format!("\"{}\"", key);
    let i = body.find(&needle)? + needle.len();
    let rest = body[i..].trim_start();
    if !rest.starts_with(':') { return None; }
    let rest = rest[1..].trim_start();
    if !rest.starts_with('"') { return None; }
    let rest = &rest[1..];
    let end = rest.find('"')?;
    Some(rest[..end].to_string())
}

fn field_bool(body: &str, key: &str) -> Option<bool> {
    let needle = format!("\"{}\"", key);
    let i = body.find(&needle)? + needle.len();
    let rest = body[i..].trim_start();
    let rest = rest.strip_prefix(':')?.trim_start();
    if rest.starts_with("true") { return Some(true); }
    if rest.starts_with("false") { return Some(false); }
    let end = rest.find(|c: char| c == ',' || c == '}' || c.is_whitespace()).unwrap_or(rest.len());
    match rest[..end].trim() {
        "1" => Some(true),
        "0" => Some(false),
        _ => None,
    }
}

fn field_num(body: &str, key: &str) -> Option<f64> {
    let needle = format!("\"{}\"", key);
    let i = body.find(&needle)? + needle.len();
    let rest = body[i..].trim_start();
    if !rest.starts_with(':') { return None; }
    let rest = rest[1..].trim_start();
    let end = rest.find(|c: char| c == ',' || c == '}' || c.is_whitespace()).unwrap_or(rest.len());
    rest[..end].parse().ok()
}

fn field_array(body: &str, key: &str) -> Option<Vec<i64>> {
    let needle = format!("\"{}\"", key);
    let i = body.find(&needle)? + needle.len();
    let rest = body[i..].trim_start();
    if !rest.starts_with(':') { return None; }
    let rest = rest[1..].trim_start();
    if !rest.starts_with('[') { return None; }
    let end = rest.find(']')?;
    let inner = &rest[1..end];
    if inner.trim().is_empty() { return Some(vec![]); }
    inner.split(',').map(|s| s.trim().parse::<i64>().ok()).collect()
}

fn board_from_request(body: &str) -> Option<(Board, u8)> {
    if let Some(moves) = field_array(body, "moves") {
        let mut b = empty_board();
        let mut side = BLACK;
        for p in moves {
            if p < 0 || p >= CELLS as i64 { return None; }
            if b[p as usize] != EMPTY { continue; }
            do_move(&mut b, Move::new(p as usize), side);
            side = opposite(side);
        }
        return Some((b, side));
    }
    let cells = field_array(body, "board")?;
    if cells.len() != CELLS { return None; }
    if cells.iter().any(|&v| !(0..=2).contains(&v)) { return None; }
    let side = match field_num(body, "side") {
        Some(1.0) | Some(2.0) => field_num(body, "side").unwrap() as u8,
        _ => BLACK,
    };
    Some((cells.into_iter().map(|v| v as u8).collect(), side))
}

fn json_escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

fn handle_move(body: &str, weights: &Weights) -> String {
    let (board, side) = match board_from_request(body) {
        Some(x) => x,
        None => return "{\"error\":\"invalid board: need 225 cells or moves array\"}".into(),
    };
    if game_over(&board, None).is_some() {
        return "{\"error\":\"game is already over\"}".into();
    }
    let level = field_str(body, "level").unwrap_or_else(|| "medium".into());
    let level = if ["easy", "medium", "hard"].contains(&level.as_str()) { level } else { "medium".into() };
    let mut cfg = SearchConfig::for_level(&level);
    // 节奏参数来自模型文件；AI 对战模式由前端传 aiOnly/ply 启用
    cfg.min_win_ply = weights.tempo.min_win_ply;
    cfg.target_win_ply = weights.tempo.target_win_ply;
    // 前端可覆盖随机种子与噪声：AI 对战模式每步传动态种子，让对局每盘都不同
    if let Some(s) = field_num(body, "seed") { cfg.seed = (s as u64) & 0xFFFF_FFFF; }
    if let Some(n) = field_num(body, "noise") { cfg.noise = n.clamp(0.0, 1.0); }
    if let Some(p) = field_num(body, "ply") { cfg.ply = p.max(0.0) as usize; }
    if let Some(a) = field_bool(body, "aiOnly") { cfg.ai_only = a; }
    if let Some(f) = field_bool(body, "forbidden") { cfg.forbidden = f; }
    let result = search(&board, side, weights, &cfg);
    let (r, c) = rc(result.pos);
    format!(
        "{{\"pos\":{},\"row\":{},\"col\":{},\"score\":{:.1},\"nodes\":{},\"depth\":{},\"ms\":{},\"level\":\"{}\",\"engine\":\"rust\"}}",
        result.pos, r, c, result.score, result.nodes, result.depth, result.ms, json_escape(&level)
    )
}

fn response(status: &str, body: &str) -> Vec<u8> {
    let body = format!("{}\n", body);
    format!(
        "HTTP/1.1 {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Content-Type\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nConnection: close\r\n\r\n{}",
        status, body.as_bytes().len(), body
    ).into_bytes()
}

/// 启动 HTTP 服务（阻塞）；建议通过 run_in_background 启动
pub fn serve(port: u16, weights_path: &str) -> std::io::Result<()> {
    let weights = load_weights(weights_path);
    let listener = TcpListener::bind(("127.0.0.1", port))?;
    println!("[HTTP] 五子棋 AI 服务已启动: http://127.0.0.1:{}/health", port);
    println!("[HTTP] POST /move  {{\"board\":[225 ints],\"side\":1|\"2\",\"level\":\"easy|medium|hard\"}}");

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
            response("200 OK", "{\"status\":\"ok\",\"engine\":\"rust\",\"board\":15}")
        } else if header.contains("POST /MOVE") {
            response("200 OK", &handle_move(&body, &weights))
        } else {
            response("404 Not Found", "{\"error\":\"not found\"}")
        };
        let _ = stream.write_all(&out);
        let _ = stream.flush();
    }
    Ok(())
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() { return None; }
    (0..=haystack.len() - needle.len()).find(|&i| &haystack[i..i + needle.len()] == needle)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_request_fields() {
        let body = "{\"moves\":[112,113],\"level\":\"hard\",\"side\":2}";
        assert_eq!(field_str(body, "level").as_deref(), Some("hard"));
        assert_eq!(field_array(body, "moves"), Some(vec![112, 113]));
        assert_eq!(field_num(body, "side"), Some(2.0));
    }

    #[test]
    fn move_endpoint_returns_legal_position() {
        let body = "{\"moves\":[],\"level\":\"medium\"}";
        let s = handle_move(body, &Weights::default_weights());
        assert!(s.contains("\"pos\":112"), "开局应落天元: {}", s);
    }

    #[test]
    fn rejects_bad_board() {
        let s = handle_move("{\"board\":[1,2,3]}", &Weights::default_weights());
        assert!(s.contains("error"));
    }

    #[test]
    fn parses_seed_and_noise_overrides() {
        // 覆盖字段应被正确解析（噪声夹紧到 [0,1]），且带覆盖的请求仍返回合法走法
        let body = "{\"moves\":[],\"level\":\"hard\",\"seed\":123456,\"noise\":0.35}";
        assert_eq!(field_num(body, "seed"), Some(123456.0));
        assert_eq!(field_num(body, "noise"), Some(0.35));
        let s = handle_move(body, &Weights::default_weights());
        assert!(s.contains("\"pos\":112"), "覆盖种子不改变开局天元落点: {}", s);
    }
}
