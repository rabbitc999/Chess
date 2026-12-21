//! 线性评估权重与走法选择；与前端 ai.ts 共用同一套特征

use crate::engine::{candidates, features, features_fast, play_move, score_board};
use crate::nnue::{self, Network, FEATURES};
use crate::types::*;
use std::fs;
use std::time::Instant;

pub const DEFAULT_WEIGHTS: [f64; 8] = [10.0, 3.0, 1.5, 4.0, 0.8, -3.0, 0.5, 2.0];

/// 线性评估权重与贴目，序列化后与前端权重 JSON 兼容
#[derive(Clone, Debug, PartialEq)]
pub struct Weights {
    /// 8 维特征对应的系数
    pub weights: [f64; 8],
    /// 贴目值
    pub komi: f64,
}

impl Default for Weights {
    /// 使用内置默认权重与标准贴目
    fn default() -> Self { Self { weights: DEFAULT_WEIGHTS, komi: KOMI } }
}

impl Weights {
    /// 构造全零权重，用于强化学习从零开始训练。
    /// # Returns
    /// 8 个系数均为 0 的权重对象
    pub fn zero() -> Self { Self { weights: [0.0; 8], komi: KOMI } }
    /// 序列化为带版本信息的 JSON，权重保留 6 位小数。
    /// # Returns
    /// 可直接写入权重文件的 JSON 字符串
    pub fn to_json(&self) -> String {
        let w = self.weights.iter().map(|v| format!("{:.6}", v)).collect::<Vec<_>>().join(", ");
        format!("{{\n  \"version\": 1,\n  \"game\": \"go\",\n  \"weights\": [{}],\n  \"komi\": {}\n}}\n", w, self.komi)
    }
}

/// 从 JSON 文本中截取指定键对应的数组内容。
/// 手写扫描避免引入 serde 依赖；只做括号配对前的简单切片，不做完整语法校验。
/// # Arguments
/// * `json` - JSON 文本
/// * `key` - 数组字段名
/// # Returns
/// 不带方括号的数组内容字符串
fn field_array(json: &str, key: &str) -> Option<String> {
    let needle = format!("\"{}\"", key);
    let i = json.find(&needle)? + needle.len();
    let rest = json[i..].trim_start();
    let rest = rest.strip_prefix(':')?.trim_start();
    let rest = rest.strip_prefix('[')?;
    let end = rest.find(']')?;
    Some(rest[..end].to_string())
}

/// 解析权重 JSON 中的 8 维数组；字段缺失或长度不符时回退到内置默认值。
/// # Arguments
/// * `json` - 权重文件文本
pub fn parse_weights(json: &str) -> Weights {
    let mut w = DEFAULT_WEIGHTS;
    if let Some(inner) = field_array(json, "weights") {
        let nums: Vec<f64> = inner.split(',').filter_map(|s| s.trim().parse().ok()).collect();
        if nums.len() == 8 {
            for i in 0..8 { w[i] = nums[i]; }
        }
    }
    Weights { weights: w, komi: KOMI }
}

/// 从文件加载权重，文件不存在或读失败时返回默认权重。
/// # Arguments
/// * `path` - 权重文件路径
pub fn load_weights(path: &str) -> Weights {
    match fs::read_to_string(path) {
        Ok(s) => parse_weights(&s),
        Err(_) => Weights::default(),
    }
}

/// 保存权重到文件，必要时自动创建父目录。
/// # Arguments
/// * `path` - 目标文件路径
/// * `w` - 待保存的权重
pub fn save_weights(path: &str, w: &Weights) -> Result<(), String> {
    if let Some(parent) = std::path::Path::new(path).parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
    }
    fs::write(path, w.to_json()).map_err(|e| e.to_string())
}

/// 8 维特征与权重的点积，线性评估的核心运算。
/// # Arguments
/// * `a` - 特征向量
/// * `b` - 权重向量
pub fn dot(a: &[f64; 8], b: &[f64; 8]) -> f64 {
    let mut s = 0.0;
    for i in 0..8 { s += a[i] * b[i]; }
    s
}

/// 与前端 mulberry32 等价的可复现随机数发生器，保证训练可重跑
pub struct Rng { a: u32 }
impl Rng {
    /// 用给定种子初始化。
    /// # Arguments
    /// * `seed` - 随机种子，低 32 位参与运算
    pub fn new(seed: u64) -> Self { Self { a: seed as u32 } }
    /// 生成下一个 32 位无符号随机数（mulberry32 算法）。
    pub fn next_u32(&mut self) -> u32 {
        self.a = self.a.wrapping_add(0x6D2B79F5);
        let mut t = (self.a ^ (self.a >> 15)).wrapping_mul(1 | self.a);
        t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t));
        t ^ (t >> 14)
    }
    /// 生成 [0, 1) 区间的随机浮点数，供采样与噪声使用。
    pub fn next_f64(&mut self) -> f64 { self.next_u32() as f64 / 4294967296.0 }
}

/// 统一最强选点配置：取最优着、无噪声、5 层递归 negamax（alpha-beta 剪枝）。
/// 无难度分档、无随机采样。每层候选点限制为即时分 top-N，防止围棋分支爆炸。
/// depth 为搜索深度，branch 为每层保留的候选点数。
struct Config { depth: usize, branch: usize }
/// 返回当前固定搜索配置。
fn config() -> Config { Config { depth: 5, branch: 8 } }

/// 叶子静态评估：在 board 上落 pos 一手后，从 side 视角的即时分（线性 + NNUE），不展开。
/// NNUE 输出按 0.15 缩放以与线性分同量级；非法手返回极小值便于排序淘汰。
/// # Arguments
/// * `board` - 当前棋盘
/// * `side` - 落子方
/// * `pos` - 候选落点
/// * `w` - 线性权重
/// * `nnue` - 可选 NNUE 网络
fn eval_move(board: &[i32], side: i32, pos: usize, w: &Weights, nnue: Option<&Network>) -> f64 {
    let res = match play_move(board, pos as i32, side) { Some(r) => r, None => return -1e9 };
    let mut score = dot(&features(board, side, pos, &res), &w.weights);
    if let Some(net) = nnue {
        score += evaluate_nnue(&res.board, side, net) as f64 * 0.15;
    }
    score
}

/// 递归 negamax：轮到 side 在 board 上走，返回 side 视角的最佳分。
/// depth=1 时只看即时分（等价旧版单层应手）；depth>1 时展开对手应手递归，取负回到当前视角。
/// 每层按即时分排序并截断到 cfg.branch，再用 alpha-beta 剪枝去掉不可能更优的分支。
/// # Arguments
/// * `board` - 当前棋盘
/// * `side` - 当前行棋方
/// * `depth` - 剩余层数
/// * `cfg` - 搜索配置
/// * `w` - 线性权重
/// * `nnue` - 可选 NNUE 网络
/// * `alpha` / `beta` - alpha-beta 窗口
fn negamax(board: &[i32], side: i32, depth: usize, cfg: &Config, w: &Weights,
           nnue: Option<&Network>, mut alpha: f64, beta: f64) -> f64 {
    let moves = candidates(board);
    if moves.is_empty() { return 0.0; }
    // 每层按即时分排序，只保留前 branch 个候选，控制分支因子
    let mut scored: Vec<(f64, usize)> = moves.into_iter()
        .map(|p| (eval_move(board, side, p, w, nnue), p))
        .filter(|(s, _)| *s > -1e8)
        .collect();
    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    scored.truncate(cfg.branch);

    let mut best = -1e9f64;
    for (immediate, pos) in scored {
        let value = if depth <= 1 {
            immediate
        } else {
            let res = match play_move(board, pos as i32, side) { Some(r) => r, None => continue };
            // 对手视角递归，取负号回到当前 side 视角
            -negamax(&res.board, opposite(side), depth - 1, cfg, w, nnue, -beta, -alpha)
        };
        if value > best { best = value; }
        if best > alpha { alpha = best; }
        if alpha >= beta { break; }
    }
    best
}

/// 评估指定一手的实际搜索分值：先落己方一手，再从对手视角递归 depth-1 层并取负。
/// # Arguments
/// * `board` - 当前棋盘
/// * `side` - 当前行棋方
/// * `pos` - 待评估落点
/// * `cfg` - 搜索配置
/// * `w` - 线性权重
/// * `nnue` - 可选 NNUE 网络
fn evaluate_inner(board: &[i32], side: i32, pos: usize, cfg: &Config, w: &Weights,
                  nnue: Option<&Network>) -> f64 {
    let res = match play_move(board, pos as i32, side) { Some(r) => r, None => return -1e9 };
    if cfg.depth <= 1 {
        return eval_move(board, side, pos, w, nnue);
    }
    // 已落己方一手，从对手视角递归 depth-1 层，取负得到 side 视角分
    -negamax(&res.board, opposite(side), cfg.depth - 1, cfg, w, nnue, -1e9, 1e9)
}

/// 一次选点的完整结果
#[derive(Clone, Copy, Debug)]
pub struct MoveResult {
    /// 选中的落点索引，PASS 表示虚着
    pub pos: i32,
    /// 该手的评估分
    pub score: f64,
    /// 实际评估过的候选点数
    pub nodes: usize,
    /// 搜索耗时（毫秒）
    pub ms: u128,
}

/// 统一最强选点：确定性取评估最优着，无难度分档、无噪声、无随机采样。
/// 参数 level/seed/noise 保留仅为兼容旧调用方，不再影响结果。
/// # Arguments
/// * `board` - 当前棋盘
/// * `side` - 当前行棋方
/// * `_level` / `_seed` / `_noise` - 兼容旧接口的占位参数
/// * `w` - 线性权重
pub fn choose_move(board: &[i32], side: i32, _level: &str, _seed: u64, _noise: Option<f64>, w: &Weights) -> MoveResult {
    choose_move_inner(board, side, w, None)
}

/// 带 NNUE 评估的选点（后端加载了网络时使用）
/// 与 `choose_move` 流程相同，只是叶子评估额外叠加网络输出。
/// # Arguments
/// * `board` - 当前棋盘
/// * `side` - 当前行棋方
/// * `_level` / `_seed` / `_noise` - 兼容旧接口的占位参数
/// * `w` - 线性权重
/// * `net` - 已加载的 NNUE 网络
pub fn choose_move_nnue(board: &[i32], side: i32, _level: &str, _seed: u64, _noise: Option<f64>,
                        w: &Weights, net: &Network) -> MoveResult {
    choose_move_inner(board, side, w, Some(net))
}

/// 选点实现：遍历候选点打分、按分数降序排序并直接取第一名（top_k=1）。
/// # Arguments
/// * `board` - 当前棋盘
/// * `side` - 当前行棋方
/// * `w` - 线性权重
/// * `net` - 可选 NNUE 网络
fn choose_move_inner(board: &[i32], side: i32, w: &Weights, net: Option<&Network>) -> MoveResult {
    let started = Instant::now();
    let cfg = config();
    let mut scored: Vec<(usize, f64)> = Vec::new();
    for pos in candidates(board) {
        let s = evaluate_inner(board, side, pos, &cfg, w, net);
        if s > -1e8 { scored.push((pos, s)); }
    }
    let nodes = scored.len();
    scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    if scored.is_empty() {
        return MoveResult { pos: PASS, score: 0.0, nodes, ms: started.elapsed().as_millis() };
    }
    // top_k=1：直接取最优
    let (pos, score) = scored[0];
    MoveResult { pos: pos as i32, score, nodes, ms: started.elapsed().as_millis() }
}

/// 训练用快速走子：只采样最多 8 个候选点，用轻量特征评估并加噪声。
/// 自对弈需要极高吞吐，因此牺牲搜索深度换取速度；噪声用于增加策略多样性。
/// # Arguments
/// * `board` - 当前棋盘
/// * `side` - 当前行棋方
/// * `w` - 当前权重
/// * `rng` - 随机数发生器
/// * `noise` - 评估分上的均匀噪声幅度
/// # Returns
/// 选中的落点，或 PASS
pub fn choose_move_fast(board: &[i32], side: i32, w: &Weights, rng: &mut Rng, noise: f64) -> i32 {
    let all = candidates(board);
    if all.is_empty() { return PASS; }
    let sample_size = 8.min(all.len());
    let mut sample = Vec::with_capacity(sample_size);
    let mut used = vec![false; all.len()];
    for _ in 0..sample_size {
        let mut i = (rng.next_f64() * all.len() as f64) as usize;
        while used[i] { i = (i + 1) % all.len(); }
        used[i] = true;
        sample.push(all[i]);
    }
    let mut best = -1e9;
    let mut best_pos = PASS;
    for pos in sample {
        if let Some(res) = play_move(board, pos as i32, side) {
            let s = dot(&features_fast(board, side, pos, &res), &w.weights)
                + (rng.next_f64() - 0.5) * 2.0 * noise;
            if s > best { best = s; best_pos = pos as i32; }
        }
    }
    best_pos
}

// ---- NNUE ----

/// 棋盘 -> (黑方视角特征, 白方视角特征)。特征 = 视角色(0=己,1=对方)×361 + 镜像点。
/// 白方视角把点 (r,c) 镜像到 ((18-r),c)，与黑方共用坐标系。
/// 这样两套视角可共享权重，便于做颜色对称训练。
/// # Arguments
/// * `board` - 当前棋盘
/// # Returns
/// 两个视角各自的活跃特征索引向量
pub fn nnue_active_features(board: &[i32]) -> (Vec<usize>, Vec<usize>) {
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
        black.push(own_black * 361 + p_black);
        white.push(own_white * 361 + p_white);
    }
    debug_assert!(black.iter().chain(white.iter()).all(|&f| f < FEATURES));
    (black, white)
}

/// 黑方视角的棋盘局面分（子数量级，贴目已计）。单位：目。
/// 供 NNUE 训练生成自举目标，再归一化到网络输出尺度。
/// # Arguments
/// * `board` - 当前棋盘
pub fn board_score_black(board: &[i32]) -> f32 {
    let s = score_board(board, &[]);
    (s.black - s.white) as f32
}

/// NNUE 评估：返回 side 视角分数（目）。
/// 网络输出固定为黑方视角，白方视角直接取负。
/// # Arguments
/// * `board` - 当前棋盘
/// * `side` - 需要分数的行棋方
/// * `net` - NNUE 网络
pub fn evaluate_nnue(board: &[i32], side: i32, net: &Network) -> f32 {
    let (black, white) = nnue_active_features(board);
    let v = net.evaluate_active(&black, &white); // 黑方视角
    if side == BLACK { v } else { -v }
}

/// 从权重文件文本中解析 NNUE 网络，字段缺失时返回 None。
/// # Arguments
/// * `text` - 含 `nnue` 字段的权重 JSON 文本
pub fn nnue_from_json(text: &str) -> Option<Network> { nnue::load_nnue(text) }

#[cfg(test)]
mod tests {
    use super::*;

    /// 默认权重序列化后再解析应保持不变
    #[test]
    fn weights_roundtrip() {
        let w = Weights::default();
        let parsed = parse_weights(&w.to_json());
        assert_eq!(parsed.weights, w.weights);
    }

    /// 相同种子必须产生完全相同的随机序列，保证训练可复现
    #[test]
    fn rng_is_reproducible() {
        let mut a = Rng::new(42);
        let mut b = Rng::new(42);
        for _ in 0..8 { assert_eq!(a.next_u32(), b.next_u32()); }
    }

    /// 无难度分档与噪声时，不同 level/seed/noise 参数应给出同一走法
    #[test]
    fn choose_move_is_deterministic_and_best() {
        let board = empty_board();
        let w = Weights::default();
        // 无难度分档、无噪声：不同 seed/level 参数不影响结果，始终取评估最优
        let a = choose_move(&board, BLACK, "easy", 1, Some(3.0), &w);
        let b = choose_move(&board, BLACK, "hard", 999, Some(0.0), &w);
        assert_eq!(a.pos, b.pos, "不同参数应给出同一确定性走法");
        assert_eq!(a.score, b.score);
    }
}



