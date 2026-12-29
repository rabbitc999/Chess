//! KataGo GTP 引擎桥接：加载 AlphaZero 系自对弈强化学习权重并对 /move 提供选点。
//!
//! 常驻一个 `katago.exe gtp` 子进程，通过 `set_position` 直接设置任意 19×19 局面，
//! 再用 `genmove` 执行 PUCT 蒙特卡洛树搜索（策略-价值残差网络 + MCTS）。
//! 仅使用标准库，不引入任何第三方 crate。

use crate::types::*;
use std::io::{self, BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::Mutex;

/// GTP 列字母：跳过 I，与围棋标准记谱一致（A..H, J..T）。
const GTP_COLS: &str = "ABCDEFGHJKLMNOPQRST";

/// 19×19 坐标（row*19+col，row 0 为顶行）转 GTP 坐标，如 row 3 col 15 => "R16"。
pub fn pos_to_gtp(pos: usize) -> String {
    let (r, c) = rc(pos);
    format!("{}{}", &GTP_COLS[c..c + 1], 19 - r)
}

/// GTP 坐标转项目坐标；`pass` 返回 `PASS`（-1），非法文本返回 None。
pub fn gtp_to_pos(text: &str) -> Option<i32> {
    let s = text.trim();
    if s.eq_ignore_ascii_case("pass") { return Some(PASS); }
    let upper = s.to_ascii_uppercase();
    let bytes = upper.as_bytes();
    if bytes.len() < 2 { return None; }
    let col = GTP_COLS.find(bytes[0] as char)?;
    let rank: usize = bytes[1..].iter().map(|&b| b as char).collect::<String>().parse().ok()?;
    if !(1..=19).contains(&rank) { return None; }
    Some(((19 - rank) * N + col) as i32)
}

/// 常驻 KataGo 进程的管道与句柄。
struct Process {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

/// KataGo 引擎封装：线程安全共享一个常驻子进程，避免每步都重新加载神经网络权重。
pub struct KatagoEngine {
    proc: Mutex<Process>,
}

impl KatagoEngine {
    /// 启动 KataGo GTP 子进程并完成开局握手（棋盘尺寸、贴目、规则）。
    pub fn start(exe: &str, model: &str, config: &str) -> io::Result<Self> {
        // 统一转成绝对路径后再切换子进程工作目录，避免模型/配置相对路径被重复拼接
        let exe = std::fs::canonicalize(exe)?;
        let model = std::fs::canonicalize(model)?;
        let config = std::fs::canonicalize(config)?;
        let dir = Path::new(&model).parent().unwrap_or_else(|| Path::new("."));
        let mut child = Command::new(&exe)
            .arg("gtp")
            .arg("-model").arg(&model)
            .arg("-config").arg(&config)
            .current_dir(dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let stdin = child.stdin.take().ok_or_else(|| io::Error::new(io::ErrorKind::Other, "no stdin"))?;
        let stdout = BufReader::new(child.stdout.take().ok_or_else(|| io::Error::new(io::ErrorKind::Other, "no stdout"))?);
        let engine = KatagoEngine { proc: Mutex::new(Process { child, stdin, stdout }) };
        engine.command("boardsize 19")?;
        engine.command("komi 6.5")?;
        Ok(engine)
    }

    /// 发送一条 GTP 指令并读取到状态行（`=` 成功或 `?` 失败），顺带消费结尾空行。
    fn command(&self, line: &str) -> io::Result<String> {
        let mut p = self.proc.lock().unwrap();
        writeln!(p.stdin, "{}", line)?;
        p.stdin.flush()?;
        loop {
            let mut buf = String::new();
            if p.stdout.read_line(&mut buf)? == 0 {
                return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "katago process exited"));
            }
            let trimmed = buf.trim();
            if trimmed.starts_with('=') || trimmed.starts_with('?') {
                let mut blank = String::new();
                let _ = p.stdout.read_line(&mut blank);
                return Ok(trimmed.to_string());
            }
        }
    }

    /// 为给定棋盘与行棋方计算一手：先 `set_position` 同步局面，再 `genmove` 搜索。
    /// 返回落点（PASS=-1）与本次请求的 GTP 响应文本。
    pub fn genmove(&self, board: &[i32], side: i32) -> Result<(i32, String), String> {
        let mut setup = String::from("set_position");
        for pos in 0..CELLS {
            let color = match board[pos] {
                BLACK => "B",
                WHITE => "W",
                _ => continue,
            };
            setup.push(' ');
            setup.push_str(color);
            setup.push(' ');
            setup.push_str(&pos_to_gtp(pos));
        }
        let resp = self.command(&setup).map_err(|e| format!("KataGo set_position 失败: {}", e))?;
        if let Some(msg) = resp.strip_prefix('?') {
            return Err(format!("KataGo 拒绝该局面: {}", msg.trim()));
        }
        let color = if side == BLACK { "B" } else { "W" };
        let resp = self.command(&format!("genmove {}", color))
            .map_err(|e| format!("KataGo genmove 失败: {}", e))?;
        let body = resp.strip_prefix('=').ok_or_else(|| format!("KataGo 返回错误: {}", resp))?;
        let token = body.trim().split_whitespace().next().unwrap_or("");
        let pos = gtp_to_pos(token).ok_or_else(|| format!("KataGo 返回非法着法: {}", token))?;
        Ok((pos, token.to_string()))
    }
}

/// 将 echo 注入的临时进程句柄保留，避免 unused 警告（实际 Drop 时由标准库回收）。
impl Drop for KatagoEngine {
    fn drop(&mut self) {
        if let Ok(mut p) = self.proc.lock() {
            let _ = writeln!(p.stdin, "quit");
            let _ = p.stdin.flush();
            let _ = p.child.wait();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gtp_coordinates_roundtrip() {
        assert_eq!(pos_to_gtp(3 * N + 15), "Q16");
        assert_eq!(pos_to_gtp(3 * N + 16), "R16");
        assert_eq!(pos_to_gtp(18 * N + 0), "A1");
        assert_eq!(pos_to_gtp(0 * N + 18), "T19");
        assert_eq!(gtp_to_pos("Q16"), Some((3 * N + 15) as i32));
        assert_eq!(gtp_to_pos("R16"), Some((3 * N + 16) as i32));
        assert_eq!(gtp_to_pos("A1"), Some((18 * N + 0) as i32));
        assert_eq!(gtp_to_pos("T19"), Some((0 * N + 18) as i32));
        assert_eq!(gtp_to_pos("pass"), Some(PASS));
        assert_eq!(gtp_to_pos("I5"), None);
        assert_eq!(gtp_to_pos("A20"), None);
    }
}
