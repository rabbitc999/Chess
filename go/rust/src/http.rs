//! 极简 HTTP JSON 服务（零第三方 crate），供前端调用 Rust 围棋 AI
//!
//! 提供 GET /health 探活、POST /move 选点与 OPTIONS 预检。
//! 请求头、正文与 JSON 字段的解析全部使用非 panic 路径，畸形输入只会返回 4xx 响应。

use std::io::{Read, Write};
use std::net::TcpListener;
use crate::engine::play_move;
use crate::eval::{choose_move, choose_move_nnue, load_weights, nnue_from_json, Weights};
use crate::nnue::Network;
use crate::types::*;

/// 单个请求体允许的最大字节数（1 MiB），同时防止 Content-Length 过大导致加法溢出。
const MAX_BODY: usize = 1 << 20;

/// 从 JSON 请求体中截取字符串字段值。
/// 手写扫描避免引入 serde；不处理转义字符，够用即可。
/// 所有切片都通过 `get` 取得，边界异常时返回 None。
/// # Arguments
/// * `body` - JSON 请求体
/// * `key` - 字段名
/// # Returns
/// 字段字符串；缺少字段或引号未闭合时返回 None
fn field_str(body: &str, key: &str) -> Option<String> {
    let needle = format!("\"{}\"", key);
    let i = body.find(&needle)? + needle.len();
    let rest = body.get(i..)?.trim_start().strip_prefix(':')?.trim_start();
    if !rest.starts_with('"') { return None; }
    let rest = rest.get(1..)?;
    let end = rest.find('"')?;
    Some(rest.get(..end)?.to_string())
}

/// 从 JSON 请求体中解析数值字段，遇到逗号、右花括号或空白即停止。
/// # Arguments
/// * `body` - JSON 请求体
/// * `key` - 字段名
/// # Returns
/// 解析成功的浮点数；缺少字段或数值非法时返回 None
fn field_num(body: &str, key: &str) -> Option<f64> {
    let needle = format!("\"{}\"", key);
    let i = body.find(&needle)? + needle.len();
    let rest = body.get(i..)?.trim_start().strip_prefix(':')?.trim_start();
    let end = rest.find(|c: char| c == ',' || c == '}' || c.is_whitespace()).unwrap_or(rest.len());
    rest.get(..end)?.parse().ok()
}

/// 从 JSON 请求体中解析整数数组字段。
/// # Arguments
/// * `body` - JSON 请求体
/// * `key` - 字段名
/// # Returns
/// 整数向量；任一元素解析失败则返回 None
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
///
/// 重放时由 `play_move` 负责坐标与落子合法性校验，非法着法会被跳过而不是越界索引。
/// # Arguments
/// * `body` - JSON 请求体
/// # Returns
/// (棋盘, 行棋方)；无法还原合法棋盘时返回 None
fn board_from_request(body: &str) -> Option<(Board, i32)> {
    // 若有 moves 字段，从空棋盘按顺序重放合法着法并交替行棋方。
    if let Some(moves) = field_array(body, "moves") {
        let mut b = empty_board();
        let mut side = BLACK;
        for p in moves {
            if p < 0 || p >= CELLS as i64 { return None; }
            if let Some(res) = play_move(&b, p as i32, side) { b = res.board; side = opposite(side); }
        }
        return Some((b, side));
    }
    // 否则直接读取整盘 361 格，并逐格校验取值在 0..=2 之间。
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
/// # Arguments
/// * `status` - 状态行，如 "200 OK"
/// * `body` - 响应体文本
/// # Returns
/// 可直接写回 socket 的 HTTP/1.1 响应字节，正文末尾补一个换行
fn response(status: &str, body: &str) -> Vec<u8> {
    let body = format!("{}\n", body);
    format!(
        "HTTP/1.1 {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Content-Type\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nConnection: close\r\n\r\n{}",
        status, body.as_bytes().len(), body
    ).into_bytes()
}

/// 处理 /move 请求：解析棋盘后调用选点，并额外返回 row/col 便于前端展示。
/// level/seed/noise 字段仍被读取以兼容旧协议，但当前引擎忽略它们。
///
/// 棋盘解析失败时返回 error 字段，不直接索引或展开可能缺失的字段。
/// # Arguments
/// * `body` - JSON 请求体
/// * `weights` - 线性权重
/// * `nnue` - 可选 NNUE 网络
/// # Returns
/// JSON 响应字符串，棋盘无效时返回 error 字段
fn handle_move(body: &str, weights: &Weights, nnue: Option<&Network>) -> String {
    // 先还原棋盘与行棋方，任何字段畸形都在此处转为错误响应。
    let (board, side) = match board_from_request(body) {
        Some(x) => x,
        None => return "{\"error\":\"invalid board: need 361 cells or moves array\"}".into(),
    };
    // 兼容旧协议的难度与随机性字段；值非法时回退到默认值。
    let level = field_str(body, "level").unwrap_or_else(|| "medium".into());
    let level = if ["easy", "medium", "hard"].contains(&level.as_str()) { level } else { "medium".into() };
    let seed = field_num(body, "seed").map(|s| s as u64).unwrap_or_else(|| {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64).unwrap_or(0)
    });
    let noise = field_num(body, "noise");

    // 根据是否加载 NNUE 选择评估路径，再把一维落点换算成行列。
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

/// 在字节流中查找子串位置，用于定位 HTTP 头尾分隔符 `\r\n\r\n`。
/// # Arguments
/// * `haystack` - 待搜索字节流
/// * `needle` - 目标字节串
/// # Returns
/// 首次匹配的下标；未找到或目标为空时返回 None
fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() { return None; }
    (0..=haystack.len() - needle.len()).find(|&i| haystack.get(i..i + needle.len()) == Some(needle))
}

/// 启动 HTTP 服务（阻塞）
/// 只监听本机回环地址。
/// 协议：GET /health 探活；POST /move 选点；OPTIONS 预检；其余返回 404。
/// 手写读取流程先按 `\r\n\r\n` 切出头部，再按 Content-Length 读满请求体，避免依赖第三方 HTTP 库。
///
/// Content-Length 会被夹紧到 `MAX_BODY`，所有头部与正文切片均做边界检查，畸形请求不会 panic。
/// # Arguments
/// * `port` - 监听端口
/// * `weights_path` - 权重文件路径，同时尝试从中解析 NNUE
/// # Errors
/// 绑定回环地址失败时返回底层 io::Error
pub fn serve(port: u16, weights_path: &str) -> std::io::Result<()> {
    // 权重文件缺失时回退到默认权重，NNUE 网络为可选。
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

        // 循环读取直到找到头部结束标记；连接关闭或读取失败则放弃该连接。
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

        // 头统一转大写便于匹配；Content-Length 夹紧到上限，避免超大声明值或整数溢出。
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
        // 客户端提前断开时按实际收到的字节截短正文，保证切片不会越界。
        let body_bytes = buf.get(header_end..).unwrap_or(&[]);
        let body_bytes = body_bytes.get(..content_len.min(body_bytes.len())).unwrap_or(&[]);
        let body = String::from_utf8_lossy(body_bytes);

        // 路由：OPTIONS 预检 / GET /health 探活 / POST /move 选点 / 其余 404。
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

    /// /move 处理函数应返回合法落点与 rust 引擎标识
    #[test]
    fn move_endpoint_returns_legal_position() {
        let mut board = vec![0i64; CELLS];
        board[180] = 1;
        let body = format!("{{\"board\":[{}],\"side\":2,\"level\":\"medium\"}}", board.iter().map(|v| v.to_string()).collect::<Vec<_>>().join(","));
        let json = handle_move(&body, &Weights::default(), None);
        assert!(json.contains("\"pos\":"));
        assert!(json.contains("\"engine\":\"rust\""));
    }

    /// 畸形或截断的字段应返回 None，而不是发生越界索引
    #[test]
    fn malformed_fields_return_none() {
        assert_eq!(field_str("{\"board\"::", "board"), None);
        assert_eq!(field_num("{\"board\":\"unterminated", "board"), None);
        assert_eq!(field_array("{\"moves\":[1,2", "moves"), None);
        assert!(handle_move("{\"board\":[1,2,3", &Weights::default(), None).contains("error"));
    }
}
