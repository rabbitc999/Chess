//! 零依赖的最小 HTTP/1.1 JSON 服务（仅用于本机 127.0.0.1 与前端通信）
//!
//! 提供 GET /health 探活、POST /move 求着、POST /train 强化学习训练与 OPTIONS 预检。
//! 请求解析全部走安全切片与 Option/Result 传播，非法请求只会得到 4xx 响应，不会使服务崩溃。

use crate::engine::{from_fen, to_fen};
use crate::eval::{build_pst, nnue_from_json, weights_from_json};
use crate::nnue::Network;
use crate::rl::{train, TrainConfig};
use crate::search::{make_rng, Engine};
use crate::types::*;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;

/// 单个请求体允许的最大字节数（1 MiB），防止超长 Content-Length 造成过大内存分配。
const MAX_BODY: usize = 1 << 20;

/// 后端共享状态：线性权重、位置表、是否训练过，以及可选的 NNUE 网络。
pub struct Backend {
    pub weights: crate::eval::Weights,
    pub pst: [[f64; 90]; 8],
    pub trained: bool,
    pub nnue: Option<Network>,
}

impl Backend {
    /// 从权重文件加载模型；文件缺失或格式不合法时回退到默认启发式权重。
    ///
    /// 同一个文件会同时尝试解析 NNUE 网络与线性权重，两者可独立生效。
    /// # Arguments
    /// * `weight_path` - 权重 JSON 文件路径
    /// # Returns
    /// 含加载结果的新后端状态；未找到训练权重时 `trained` 为 false
    pub fn load(weight_path: &str) -> Self {
        let text = std::fs::read_to_string(weight_path).unwrap_or_default();
        let nnue = nnue_from_json(&text);
        if nnue.is_some() { println!("[backend] 已加载 NNUE 评估网络"); }
        let (weights, trained) = match weights_from_json(&text) {
            Some(w) => { println!("[backend] 已加载强化学习权重: {}", weight_path); (w, true) }
            None => { println!("[backend] 未找到训练权重，使用默认启发式权重"); (crate::eval::default_weights(), false) }
        };
        Backend { weights, pst: build_pst(), trained, nnue }
    }

    /// 解析 FEN 后跑一次 5 层、4 秒上限的搜索，返回含走法与统计的 JSON 字符串。
    /// 种子取自系统时间，但当前搜索不使用随机性；无合法走法时返回错误。
    ///
    /// # Arguments
    /// * `fen` - 请求提供的 FEN 局面字符串
    /// # Returns
    /// 含 from、to、score、depth、nodes、backend 字段的 JSON 字符串
    /// # Errors
    /// FEN 非法或当前局面无合法走法时返回可展示给客户端的中文错误文案
    fn best_move(&self, fen: &str) -> Result<String, String> {
        let (mut board, side) = from_fen(fen)?;
        let seed = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.subsec_nanos() as u64 ^ d.as_secs()).unwrap_or(42);
        let mut rng = make_rng(seed);
        let mut engine = Engine::new(&self.weights, &self.pst);
        if let Some(ref net) = self.nnue { engine.set_nnue(net); }
        engine.set_time_limit(4000);
        // 统一最强搜索：5 层迭代加深，无噪声、无随机采样、无节奏限制
        match engine.search(&mut board, side, 5, 0, 0.0, &mut rng) {
            Some(r) => Ok(format!("{{\"from\":{},\"to\":{},\"score\":{},\"depth\":{},\"nodes\":{},\"backend\":\"rust\"}}",
                r.mv.from, r.mv.to, r.score, r.depth, r.nodes)),
            None => Err("无合法走法（对局已结束）".into()),
        }
    }
}

/// 从 JSON 请求体中读取指定键的字符串值；处理 `\"` 转义，遇到结束引号即返回。
///
/// 手写扫描避免引入 serde；所有切片都用 `get` 获取，越界或格式不符时返回 None。
/// # Arguments
/// * `body` - JSON 请求体
/// * `key` - 字段名
/// # Returns
/// 字段字符串值；缺少字段或引号未闭合时返回 None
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
///
/// 与 `json_string` 一样使用安全切片，保证任意请求体都不会触发越界索引。
/// # Arguments
/// * `body` - JSON 请求体
/// * `key` - 字段名
/// # Returns
/// 解析成功的 u64 值；缺少字段或数值非法时返回 None
fn json_u64(body: &str, key: &str) -> Option<u64> {
    let needle = format!("\"{}\"", key);
    let pos = body.find(&needle)?;
    let rest = body.get(pos + needle.len()..)?;
    let colon = rest.find(':')?;
    let text: String = rest.get(colon + 1..)?.trim_start().chars()
        .take_while(|c| c.is_ascii_digit()).collect();
    text.parse().ok()
}

/// 写 HTTP/1.1 响应：JSON 类型 + Content-Length。
/// CORS 三件套允许浏览器从静态页面直接跨域访问本机服务；Connection: close 简化连接管理。
///
/// 写操作忽略底层 I/O 错误，因为客户端断开连接不需要中断服务循环。
/// # Arguments
/// * `stream` - 待写回的连接
/// * `status` - 状态行，如 "200 OK"
/// * `body` - 响应体文本
fn reply(stream: &mut TcpStream, status: &str, body: &str) {
    let headers = format!(
        "HTTP/1.1 {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Content-Type\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nConnection: close\r\n\r\n",
        status, body.as_bytes().len());
    let _ = stream.write_all(headers.as_bytes());
    let _ = stream.write_all(body.as_bytes());
    let _ = stream.flush();
}

/// 处理单个连接：按行读请求头取 Content-Length，再读 JSON 请求体（上限 1 MiB）。
/// 路由：OPTIONS 预检、GET /health 健康检查、POST /move 求着、POST /train 触发强化学习，其余 404。
///
/// 头部解析、正文读取与字段提取均不 panic；克隆 socket 失败时回 500 而非展开 expect。
/// # Arguments
/// * `stream` - 已建立的连接
/// * `backend` - 服务共享的权重与 NNUE 状态
fn handle(stream: &mut TcpStream, backend: &Arc<Backend>) {
    // 复制 socket 句柄，让 BufReader 读请求的同时仍可用原 stream 写响应。
    let mut reader = match stream.try_clone() {
        Ok(s) => BufReader::new(s),
        Err(_) => {
            reply(stream, "500 Internal Server Error", "{\"error\":\"stream clone failed\"}");
            return;
        }
    };

    // 先读请求行，再逐行扫描头部；Content-Length 超限时截断到 MAX_BODY。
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

    // 按声明长度读满正文；客户端提前断开时保留已读到的部分继续解析。
    let mut body = vec![0u8; content_length];
    if !body.is_empty() { let _ = reader.read_exact(&mut body); }
    let body = String::from_utf8_lossy(&body).to_string();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("/");

    // 预检与健康检查不依赖请求体，直接返回固定响应。
    if method == "OPTIONS" { reply(stream, "204 No Content", ""); return; }
    if method == "GET" && path.starts_with("/health") {
        reply(stream, "200 OK", &format!(
            "{{\"ok\":true,\"backend\":\"rust\",\"trained\":{},\"nnue\":{},\"version\":\"1.0.0\"}}",
            backend.trained, backend.nnue.is_some()));
        return;
    }

    // 求着接口缺少 fen 时回退到初始局面；搜索错误经转义后作为 400 返回。
    if method == "POST" && path.starts_with("/move") {
        let fen = json_string(&body, "fen").unwrap_or_else(|| to_fen(&crate::engine::initial_board(), RED));
        match backend.best_move(&fen) {
            Ok(json) => reply(stream, "200 OK", &json),
            Err(e) => reply(stream, "400 Bad Request", &format!("{{\"error\":\"{}\"}}", escape(&e))),
        }
        return;
    }

    // 训练接口把 games 夹紧到 u32 范围，避免大整数转换时静默截断或产生过大任务量。
    if method == "POST" && path.starts_with("/train") {
        let games = json_u64(&body, "games")
            .map(|g| g.min(u32::MAX as u64) as u32)
            .unwrap_or(200);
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

/// 把错误文案里的反斜杠与双引号转义，避免拼进 JSON 字符串时破坏格式。
/// # Arguments
/// * `s` - 原始错误文案
/// # Returns
/// 可直接嵌入 JSON 字符串字面量的转义文本
fn escape(s: &str) -> String { s.replace('\\', "\\\\").replace('"', "\\\"") }

/// 绑定 127.0.0.1 并逐连接处理请求；只监听回环地址，不对外网暴露训练/求着接口。
///
/// 端口绑定失败时返回 io::Error 交给调用方处理，不在服务内部 panic。
/// # Arguments
/// * `port` - 监听端口
/// * `backend` - 服务共享的权重与 NNUE 状态
/// # Errors
/// 回环地址绑定失败时返回底层 io::Error
pub fn serve(port: u16, backend: Arc<Backend>) -> std::io::Result<()> {
    let listener = TcpListener::bind(("127.0.0.1", port))?;
    println!("[backend] Rust 象棋 AI 服务已启动: http://127.0.0.1:{}/health", port);
    // 串行处理每个连接；单个连接接受失败只跳过该连接，不影响后续请求。
    for stream in listener.incoming() {
        if let Ok(mut s) = stream { handle(&mut s, &backend); }
    }
    Ok(())
}
