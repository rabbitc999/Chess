//! 局面特征与线性评估器
//!
//! 特征（针对某一方）：[五连, 活四, 冲四, 活三, 眠三, 活二, 眠二, 中心控制]
//! 权重共 16 维：前 8 维作用于己方特征，后 8 维作用于对方特征。
//! V(s) = w · [phi_self(s), phi_opp(s)]

use std::sync::OnceLock;
use crate::engine::board_winner;
use crate::nnue::{self, Network, FEATURES};
use crate::types::*;

pub const FEAT: usize = 8;
pub const DIM: usize = FEAT * 2;

pub const FIVE: usize = 0;
pub const OPEN_FOUR: usize = 1;
pub const FOUR: usize = 2;
pub const OPEN_THREE: usize = 3;
pub const THREE: usize = 4;
pub const OPEN_TWO: usize = 5;
pub const TWO: usize = 6;
pub const CENTER: usize = 7;

pub const FEATURE_NAMES: [&str; FEAT] = [
    "five", "open_four", "four", "open_three", "three", "open_two", "two", "center",
];

/// AI 对战节奏参数：50 手前禁止主动成五，80 手后解禁，实测平均约 90 手。
#[derive(Clone, Copy, Debug)]
pub struct Tempo {
    pub min_win_ply: usize,
    pub target_win_ply: usize,
}

impl Default for Tempo {
    /// 默认节奏：50 手前不主动成五，80 手后解禁
    fn default() -> Self {
        Tempo { min_win_ply: 50, target_win_ply: 80 }
    }
}

/// 线性评估权重：16 维权重 + 节奏参数
#[derive(Clone, Copy, Debug)]
pub struct Weights {
    pub w: [f64; DIM],
    pub tempo: Tempo,
}

impl Default for Weights {
    /// 默认权重即内置棋型权重
    fn default() -> Self { Self::default_weights() }
}

impl Weights {
    /// 构造内置默认权重：己方特征为正、对方为负，五连权重最高
    pub fn default_weights() -> Self {
        let base = [1_000_000.0, 120_000.0, 12_000.0, 9_000.0, 900.0, 450.0, 60.0, 8.0];
        let mut w = [0.0; DIM];
        w[..FEAT].copy_from_slice(&base);
        for i in 0..FEAT { w[FEAT + i] = -base[i]; }
        Weights { w, tempo: Tempo::default() }
    }

    /// 权重缩放（用于从 RL 的相对尺度转换到局面分数尺度）
    pub fn scaled(&self, factor: f64) -> Weights {
        let mut w = *self;
        for x in &mut w.w { *x *= factor; }
        w
    }

    /// 序列化为权重 JSON：包含版本、特征名、16 维权重与节奏参数
    pub fn to_json(&self) -> String {
        let vals: Vec<String> = self.w.iter().map(|x| format!("{:.6}", x)).collect();
        format!(
            "{{\"version\":1,\"feature_names\":[{}],\"weights\":[{}],\"tempo\":{{\"min_win_ply\":{},\"target_win_ply\":{}}}}}",
            FEATURE_NAMES.iter().map(|n| format!("\"{}\"", n)).collect::<Vec<_>>().join(","),
            vals.join(","),
            self.tempo.min_win_ply,
            self.tempo.target_win_ply
        )
    }

    /// 从权重 JSON 解析 16 维权重与节奏参数；字段缺失或格式非法返回 None
    pub fn from_json(text: &str) -> Option<Self> {
        let key = "\"weights\"";
        let at = text.find(key)? + key.len();
        let mut rest = text[at..].trim_start();
        if !rest.starts_with(':') { return None; }
        rest = rest[1..].trim_start();
        if !rest.starts_with('[') { return None; }
        rest = &rest[1..];
        let mut w = [0.0; DIM];
        let mut i = 0;
        while i < DIM {
            while rest.starts_with(|c: char| c.is_whitespace() || c == ',') { rest = &rest[1..]; }
            let end = rest.find(|c: char| c == ',' || c == ']' || c.is_whitespace()).unwrap_or(rest.len());
            w[i] = rest[..end].parse().ok()?;
            rest = &rest[end..];
            i += 1;
        }
        let parse_usize = |name: &str| -> Option<usize> {
            let needle = format!("\"{}\"", name);
            let at = text.find(&needle)? + needle.len();
            let rest = text[at..].trim_start();
            let rest = rest.strip_prefix(':')?.trim_start();
            let end = rest.find(|c: char| c == ',' || c == '}' || c.is_whitespace()).unwrap_or(rest.len());
            rest[..end].parse().ok()
        };
        let default_tempo = Tempo::default();
        let tempo = Tempo {
            min_win_ply: parse_usize("min_win_ply").unwrap_or(default_tempo.min_win_ply),
            target_win_ply: parse_usize("target_win_ply").unwrap_or(default_tempo.target_win_ply),
        };
        Some(Weights { w, tempo })
    }
}

/// 便捷函数：返回内置默认权重
pub fn default_weights() -> Weights { Weights::default_weights() }

/// 预先生成所有直线（行/列/正斜/反斜）的格子索引
fn lines() -> &'static Vec<Vec<usize>> {
    static LINES: OnceLock<Vec<Vec<usize>>> = OnceLock::new();
    LINES.get_or_init(|| {
        let mut out = Vec::with_capacity(4 * N);
        for r in 0..N {
            out.push((0..N).map(|c| idx(r, c)).collect());
        }
        for c in 0..N {
            out.push((0..N).map(|r| idx(r, c)).collect());
        }
        for s in 0..(2 * N - 1) {
            let mut line = Vec::new();
            for r in 0..N {
                let c = s as i32 - r as i32;
                if c >= 0 && c < N as i32 { line.push(idx(r, c as usize)); }
            }
            out.push(line);
        }
        for d in 0..(2 * N - 1) {
            let mut line = Vec::new();
            for r in 0..N {
                let c = r as i32 + d as i32 - (N - 1) as i32;
                if c >= 0 && c < N as i32 { line.push(idx(r, c as usize)); }
            }
            out.push(line);
        }
        out
    })
}

/// 抽取单方特征。窗口中不含对方子时按己方子数分类，端点为空视为「活」。
/// 抽取单方 8 维棋型特征：五连、活四、冲四、活三、眠三、活二、眠二、中心控制。
/// 在每条直线上滑 5 格窗口，窗口内无对方子时按己方子数分类，两端皆空记"活"。
pub fn extract_one(board: &Board, color: u8) -> [f64; FEAT] {
    let mut f = [0.0; FEAT];
    let opp = opposite(color);
    let mut padded = Vec::with_capacity(N + 2);

    for line in lines() {
        padded.clear();
        padded.push(opp); // 边界视为被对方堵住
        for &p in line { padded.push(board[p]); }
        padded.push(opp);

        if padded.len() < 7 { continue; }
        let last = padded.len() - 5;
        for i in 0..=last {
            let mut mine = 0usize;
            let mut theirs = 0usize;
            for &v in &padded[i..i + 5] {
                if v == color { mine += 1; }
                else if v == opp { theirs += 1; }
            }
            if theirs > 0 || mine == 0 { continue; }
            let open_left = padded[i] == EMPTY;
            let open_right = padded[i + 5] == EMPTY;
            match mine {
                5 => f[FIVE] += 1.0,
                4 => {
                    f[FOUR] += 1.0;
                    if open_left && open_right { f[OPEN_FOUR] += 1.0; }
                }
                3 => {
                    f[THREE] += 1.0;
                    if open_left && open_right { f[OPEN_THREE] += 1.0; }
                }
                2 => {
                    f[TWO] += 1.0;
                    if open_left && open_right { f[OPEN_TWO] += 1.0; }
                }
                _ => {}
            }
        }
    }

    let mut center = 0.0;
    for p in 0..CELLS {
        if board[p] == color {
            let (r, c) = rc(p);
            let d = (r as i32 - 7).abs().max((c as i32 - 7).abs());
            center += (7 - d) as f64 / 7.0;
        }
    }
    f[CENTER] = center;
    f
}

/// 从 side 视角抽取 16 维特征
pub fn extract_features(board: &Board, side: u8) -> [f64; DIM] {
    let mut out = [0.0; DIM];
    let me = extract_one(board, side);
    let op = extract_one(board, opposite(side));
    out[..FEAT].copy_from_slice(&me);
    out[FEAT..].copy_from_slice(&op);
    out
}

/// 权重与特征向量做点积，得到局面分
#[inline]
pub fn dot(w: &Weights, f: &[f64; DIM]) -> f64 {
    let mut s = 0.0;
    for i in 0..DIM { s += w.w[i] * f[i]; }
    s
}

/// 线性评估器：从 side 视角抽取特征并做点积，返回局面分
pub fn evaluate(board: &Board, side: u8, w: &Weights) -> f64 {
    dot(w, &extract_features(board, side))
}

/// 终局裁判：按局面分数裁决和棋，给 RL 提供稠密奖励信号
pub fn terminal_outcome(board: &Board, winner: u8, agent: u8, w: &Weights) -> f64 {
    if winner != 0 {
        return if winner == agent { 1.0 } else { -1.0 };
    }
    let score = evaluate(board, agent, w);
    (score / 200_000.0).tanh()
}

/// 快速估计「在 pos 落子后」己方分数的提升，用于走法排序
pub fn move_gain(board: &Board, pos: usize, color: u8, w: &Weights) -> f64 {
    let mut tmp = board.clone();
    let before = evaluate(board, color, w);
    tmp[pos] = color;
    let after = evaluate(&tmp, color, w);
    after - before
}

// ---- NNUE ----

/// 棋盘 -> (黑方视角特征, 白方视角特征)。特征 = 视角色(0=己,1=对方)×225 + 镜像点。
/// 白方视角把 (r,c) 镜像到 ((14-r),c)。
pub fn nnue_active_features(board: &Board) -> (Vec<usize>, Vec<usize>) {
    let mut black: Vec<usize> = Vec::with_capacity(CELLS);
    let mut white: Vec<usize> = Vec::with_capacity(CELLS);
    for p in 0..CELLS {
        let v = board[p];
        if v == EMPTY { continue; }
        let (r, c) = rc(p);
        let p_black = r * N + c;
        let p_white = (N - 1 - r) * N + c;
        let own_black = if v == BLACK { 0 } else { 1 };
        let own_white = if v == WHITE { 0 } else { 1 };
        black.push(own_black * 225 + p_black);
        white.push(own_white * 225 + p_white);
    }
    debug_assert!(black.iter().chain(white.iter()).all(|&f| f < FEATURES));
    (black, white)
}

/// NNUE 评估：返回 side 视角分数（与线性评估同量级，约 ±12000）
pub fn evaluate_nnue(board: &Board, side: u8, net: &Network) -> f64 {
    let (black, white) = nnue_active_features(board);
    let v = net.evaluate_active(&black, &white); // 黑方视角 [-12,12]
    let scaled = (v * 1000.0) as f64;
    if side == BLACK { scaled } else { -scaled }
}

/// 从权重 JSON 中解析 NNUE 网络（便捷转发到 nnue::load_nnue）
pub fn nnue_from_json(text: &str) -> Option<Network> { nnue::load_nnue(text) }

/// 从 JSON 文件加载权重；失败时回退默认权重
pub fn load_weights(path: &str) -> Weights {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| Weights::from_json(&s))
        .unwrap_or_else(|| {
            if !path.is_empty() {
                eprintln!("[eval] 无法读取权重 {}，使用默认权重", path);
            }
            default_weights()
        })
}

/// 局面是否已有五连（用于搜索叶节点提前终止）
#[inline]
pub fn has_winner(board: &Board) -> bool {
    board_winner(board).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 权重 JSON 序列化后能无损解析回来
    #[test]
    fn json_roundtrip() {
        let w = default_weights();
        let s = w.to_json();
        let back = Weights::from_json(&s).unwrap();
        for i in 0..DIM { assert!((w.w[i] - back.w[i]).abs() < 1e-4); }
    }

    /// 节奏参数能随权重 JSON 一起往返
    #[test]
    fn tempo_roundtrip() {
        let mut w = default_weights();
        w.tempo.min_win_ply = 40;
        w.tempo.target_win_ply = 70;
        let back = Weights::from_json(&w.to_json()).unwrap();
        assert_eq!(back.tempo.min_win_ply, 40);
        assert_eq!(back.tempo.target_win_ply, 70);
    }

    /// 五连应被 8 维特征识别为 FIVE
    #[test]
    fn five_detected_by_features() {
        let mut b = vec![EMPTY; CELLS];
        for c in 3..8 { b[idx(7, c)] = BLACK; }
        let f = extract_one(&b, BLACK);
        assert!(f[FIVE] >= 1.0, "五连应被识别: {:?}", f);
    }

    /// 活四的评估分应高于被堵的四连
    #[test]
    fn open_four_outscores_blocked_four() {
        let mut open = vec![EMPTY; CELLS];
        for c in 5..9 { open[idx(7, c)] = BLACK; }
        let mut blocked = open.clone();
        blocked[idx(7, 4)] = WHITE;
        let w = default_weights();
        assert!(evaluate(&open, BLACK, &w) > evaluate(&blocked, BLACK, &w));
    }

    /// 对方有四连时，从己方视角评估应为负（防守压力）
    #[test]
    fn defense_makes_positive_score() {
        let mut b = vec![EMPTY; CELLS];
        for c in 5..9 { b[idx(7, c)] = WHITE; }
        let w = default_weights();
        assert!(evaluate(&b, BLACK, &w) < 0.0, "对方有四连时，从己方视角评估应为负");
    }
}
