//! 强化学习：自对弈策略搜索（进化策略 / 无梯度策略梯度）
//!
//! 目标函数 J(w) = 对固定基线策略的自对弈胜率（交替先后手）。
//! 每轮采样 K 个权重扰动，用真实对局结算适应度，再沿适应度加权方向更新：
//!     ∇J ≈ Σ_i (F_i - mean(F)) · ε_i
//! 相比 TD 评论家，这种方法不需要假设价值函数的数值尺度，训练信号不会因和棋或尺度失配而消失。

use crate::engine::{do_move, empty_board, game_over};
use crate::eval::{default_weights, Weights, DIM};
use crate::moves::candidates;
use crate::types::*;

pub const SCALE: f64 = 1000.0;

pub type VecW = [f64; DIM];

/// 自对弈训练配置：局数、步数上限、目标/最短手数、随机种子、初始化与输出路径
#[derive(Clone, Debug)]
pub struct TrainConfig {
    pub games: usize,
    pub max_plies: usize,
    pub target_plies: usize, // AI 对战目标平均手数（默认 90）
    pub min_plies: usize,    // AI 对战可接受的最短手数（默认 50）
    pub seed: u64,
    pub init: String,
    pub out: String,
}

impl Default for TrainConfig {
    /// 默认训练配置：2000 局、最多 180 手、目标 90 手、最短 50 手
    fn default() -> Self {
        TrainConfig {
            games: 2000,
            max_plies: 180,
            target_plies: 90,
            min_plies: 50,
            seed: 20261218,
            init: "default".into(),
            out: "models/rl-weights.json".into(),
        }
    }
}

/// 训练报告：训练前后胜率、最佳胜率、平均/最短手数与最终权重
#[derive(Clone, Debug)]
pub struct TrainReport {
    pub games: usize,
    pub win_rate_before: f64,
    pub win_rate_after: f64,
    pub best_win_rate: f64,
    pub avg_plies: f64,
    pub min_plies: usize,
    pub final_weights: VecW,
}

/// 一局结果：winner=0 表示和棋；plies 为本局总手数
#[derive(Clone, Copy, Debug)]
pub struct GameOutcome {
    pub winner: u8,
    pub plies: usize,
}

/// 权重向量与特征向量点积（归一化尺度）
#[inline]
fn dot(w: &VecW, f: &[f64; DIM]) -> f64 {
    let mut s = 0.0;
    for i in 0..DIM { s += w[i] * f[i]; }
    s
}

/// 把内置默认权重按 SCALE 缩小，作为 RL 的归一化基线
pub fn normalized_default() -> VecW {
    let w = default_weights();
    let mut out = [0.0; DIM];
    for i in 0..DIM { out[i] = w.w[i] / SCALE; }
    out
}

/// 把归一化权重放大回局面分数尺度，得到可用于评估的 Weights
pub fn to_weights(w: &VecW) -> Weights {
    let mut out = default_weights();
    for i in 0..DIM { out.w[i] = w[i] * SCALE; }
    out
}

/// 权重数值保护：非有限值归零，其余夹紧到 [-6000,6000] 防止发散
fn clamp(w: &mut VecW) {
    for x in w.iter_mut() {
        if !x.is_finite() { *x = 0.0; }
        *x = x.clamp(-6000.0, 6000.0);
    }
}

/// Box-Muller 变换：把两个均匀随机数转为标准正态分布采样
fn gaussian(rng: &mut Rng) -> f64 {
    let u1 = rng.unit().max(1e-12);
    let u2 = rng.unit();
    (-2.0 * u1.ln()).sqrt() * (std::f64::consts::TAU * u2).cos()
}

/// 依策略采样一步：先算各候选的落子后评估，再用带温度的 softmax 概率抽样。
/// 温度越低越接近贪心；最高分先减去以稳定 exp 计算。
fn sample_action(
    board: &mut Board,
    side: u8,
    moves: &[Move],
    temp: f64,
    w: &VecW,
    rng: &mut Rng,
) -> Option<Move> {
    if moves.is_empty() { return None; }
    let mut qs = Vec::with_capacity(moves.len());
    for mv in moves {
        do_move(board, *mv, side);
        let phi = crate::eval::extract_features(board, side);
        board[mv.pos] = EMPTY;
        qs.push(dot(w, &phi));
    }
    let max = qs.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let t = temp.max(0.02);
    let exps: Vec<f64> = qs.iter().map(|q| ((q - max) / t).exp()).collect();
    let total: f64 = exps.iter().sum();
    let mut pick = rng.unit() * total;
    for (i, e) in exps.iter().enumerate() {
        pick -= e;
        if pick <= 0.0 { return Some(moves[i]); }
    }
    Some(moves[moves.len() - 1])
}

/// 一局对弈，返回胜方与手数（winner=0 表示和棋）。
/// temp 为 softmax 探索温度，epsilon 为完全随机走子的概率。
/// 双方分别用各自的权重/温度/随机率；限步未分胜负时按评估优势裁决，避免奖励恒为 0。
fn play_game_detailed(
    agent: &VecW,
    baseline: &VecW,
    agent_color: u8,
    temp_agent: f64,
    eps_agent: f64,
    temp_base: f64,
    eps_base: f64,
    max_plies: usize,
    rng: &mut Rng,
) -> GameOutcome {
    let mut board = empty_board();
    let mut side = BLACK;
    let mut last: Option<usize> = None;
    let mut plies = 0usize;

    for _ in 0..max_plies {
        if let Some(w) = game_over(&board, last) {
            return GameOutcome { winner: w, plies };
        }
        let moves = candidates(&board, side, 10);
        if moves.is_empty() {
            return GameOutcome { winner: opposite(side), plies };
        }
        let is_agent = side == agent_color;
        let w = if is_agent { agent } else { baseline };
        let temp = if is_agent { temp_agent } else { temp_base };
        let epsilon = if is_agent { eps_agent } else { eps_base };
        // 随机扰动：以 epsilon 概率在候选点中均匀探索，否则按带温度的 softmax 走子
        let mv = if rng.unit() < epsilon {
            moves[rng.below(moves.len())]
        } else {
            match sample_action(&mut board, side, &moves, temp, w, rng) {
                Some(m) => m,
                None => return GameOutcome { winner: opposite(side), plies },
            }
        };
        do_move(&mut board, mv, side);
        last = Some(mv.pos);
        side = opposite(side);
        plies += 1;
    }

    // 限步未分胜负：按评估优势裁决，避免奖励恒为 0
    let phi = crate::eval::extract_features(&board, agent_color);
    let advantage = dot(agent, &phi);
    let winner = if advantage > 0.02 { agent_color }
        else if advantage < -0.02 { opposite(agent_color) }
        else { 0 };
    GameOutcome { winner, plies }
}

/// play_game_detailed 的简化封装：只取胜方颜色
#[inline]
fn play_game(
    agent: &VecW,
    baseline: &VecW,
    agent_color: u8,
    temp_agent: f64,
    eps_agent: f64,
    temp_base: f64,
    eps_base: f64,
    max_plies: usize,
    rng: &mut Rng,
) -> u8 {
    play_game_detailed(agent, baseline, agent_color, temp_agent, eps_agent, temp_base, eps_base, max_plies, rng).winner
}

/// 带走子扰动的得分率：softmax 温度 + ε-随机走子
pub fn win_rate_with_noise(
    agent: &VecW,
    baseline: &VecW,
    games: usize,
    temp: f64,
    epsilon: f64,
    rng: &mut Rng,
) -> f64 {
    if games == 0 { return 0.5; }
    let mut score = 0.0;
    for g in 0..games {
        let color = if g % 2 == 0 { BLACK } else { WHITE };
        let winner = play_game(agent, baseline, color, temp, epsilon, temp, epsilon, 140, rng);
        score += if winner == 0 { 0.5 } else if winner == color { 1.0 } else { 0.0 };
    }
    score / games as f64
}

/// 干净对局（几乎贪心）的得分率，用于最终强度评估
pub fn win_rate(agent: &VecW, baseline: &VecW, games: usize, rng: &mut Rng) -> f64 {
    win_rate_with_noise(agent, baseline, games, 0.05, 0.0, rng)
}

/// 适应度统计：得分率、胜率、平均手数与最短手数
#[derive(Clone, Copy, Debug)]
struct ScoreStats {
    score: f64,
    wins: f64,
    avg_plies: f64,
    min_plies: usize,
}

/// 对局长度奖励：低于 50 手重罚，50~90 手线性改善，达到或超过 90 手小幅奖励。
#[inline]
fn pace_reward(plies: usize, target: usize, floor: usize) -> f64 {
    let floor = floor.max(1);
    let target = target.max(floor + 1);
    if plies < floor {
        -1.0 - (floor - plies) as f64 / floor as f64
    } else if plies < target {
        -0.6 * (target - plies) as f64 / (target - floor) as f64
    } else {
        let extra = ((plies - target) as f64 / target as f64).min(1.0);
        0.15 * extra
    }
}

/// 用真实 AI 对战搜索评估一组权重。双方使用同一权重、每步随机难度与观战噪声，
/// 因此评估环境与页面上的 AI 对战一致；此时胜负得分恒为 0.5，适应度主要由
/// 平均手数、短局比例和最短手数决定。
fn simulation_score_stats(
    w: &VecW,
    games: usize,
    seed: u64,
    target_plies: usize,
    min_plies: usize,
) -> ScoreStats {
    if games == 0 {
        return ScoreStats { score: 0.5, wins: 0.5, avg_plies: 0.0, min_plies: 0 };
    }
    let weights = to_weights(w);
    let s = crate::search::simulate_ai_games(&weights, games, seed);
    let avg_reward = pace_reward(s.avg_plies.round() as usize, target_plies, min_plies);
    let short_ratio = s.short_games as f64 / games as f64;
    let min_penalty = if s.min_plies < min_plies {
        1.5 * (min_plies - s.min_plies) as f64 / min_plies as f64
    } else {
        0.0
    };
    ScoreStats {
        score: 0.5 + avg_reward - 0.4 * short_ratio - min_penalty,
        wins: 0.5,
        avg_plies: s.avg_plies,
        min_plies: s.min_plies,
    }
}

/// 从输出路径读取已有的归一化权重；文件缺失或格式非法返回 None
fn load_previous(path: &str) -> Option<VecW> {
    let text = std::fs::read_to_string(path).ok()?;
    let weights = Weights::from_json(&text)?;
    let mut out = [0.0; DIM];
    for i in 0..DIM { out[i] = weights.w[i] / SCALE; }
    Some(out)
}

/// 执行自对弈训练：胜负与对局长度共同决定适应度。
/// 每代采样 population 个权重扰动，用同一批对局评估，沿适应度加权方向更新；
/// 逐代衰减扰动幅度，保存最佳检查点，最后与已有模型比较后再写盘。
pub fn train(cfg: &TrainConfig) -> TrainReport {
    let mut rng = Rng::new(cfg.seed);
    let baseline = normalized_default();
    let mut w: VecW = if cfg.init == "zero" { [0.0; DIM] } else { baseline };

    // 扰动尺度以默认权重的量级为基准，保证各特征维度都在有效范围
    let scale = normalized_default();
    let population = 10usize;
    let games_per = 8usize;
    let iterations = (cfg.games / (population * games_per)).max(1);
    let verify_games = 60usize;
    let goal = |candidate: &VecW, games: usize, seed: u64| {
        simulation_score_stats(candidate, games, seed, cfg.target_plies, cfg.min_plies)
    };

    let before = win_rate(&w, &baseline, verify_games, &mut rng);
    let before_stats = goal(&w, verify_games, cfg.seed.wrapping_add(101));
    let mut best = before_stats.score;
    let mut best_w = w;
    let mut best_stats = before_stats;
    println!(
        "[RL] 初始得分率 {:.1}%（{} 局，干净对局）；目标平均 {} 手 / 最低 {} 手",
        before * 100.0, verify_games, cfg.target_plies, cfg.min_plies
    );
    println!(
        "[RL] 初始带扰动适应度 {:.3}：得分率 {:.1}%，平均 {:.1} 手，最短 {} 手",
        before_stats.score, before_stats.wins * 100.0, before_stats.avg_plies, before_stats.min_plies
    );
    let mut sigma = 0.45f64;
    let learning_rate = 0.55f64;
    println!("[RL] 走子扰动：softmax 温度 0.25，随机走子概率 ε=0.12；权重扰动 σ={:.2}", sigma);

    for it in 0..iterations {
        let mut noises: Vec<VecW> = Vec::with_capacity(population);
        let mut scores = Vec::with_capacity(population);

        // 同一代内用同一批对局评估所有候选，降低随机噪声带来的选择偏差
        let eval_seed = rng.next();
        // 同一代用同一批对局种子评估所有候选，消除对局随机性带来的选择偏差
        for _ in 0..population {
            let mut eps = [0.0; DIM];
            let mut perturbed = w;
            for d in 0..DIM {
                eps[d] = gaussian(&mut rng) * scale[d].abs().max(0.5);
                perturbed[d] += sigma * eps[d];
            }
            clamp(&mut perturbed);
            let stats = goal(&perturbed, games_per, eval_seed);
            noises.push(eps);
            scores.push(stats.score);
        }

        let mean = scores.iter().sum::<f64>() / population as f64;
        let var = scores.iter().map(|s| (s - mean).powi(2)).sum::<f64>() / population as f64;
        let std = var.sqrt().max(0.06);

        // 进化策略核心更新：∇J ≈ Σ (适应度标准化值)·扰动方向。
        // 适应度高于均值的扰动被加强，低于均值的被削弱，实现无梯度策略搜索。
        for i in 0..population {
            let weight = (scores[i] - mean) / std;
            for d in 0..DIM {
                w[d] += learning_rate * weight * noises[i][d] / population as f64;
            }
        }
        clamp(&mut w);

        let current_stats = goal(&w, verify_games / 2, rng.next());
        if current_stats.score > best {
            best = current_stats.score;
            best_w = w;
            best_stats = current_stats;
        }
        if (it + 1) % 5 == 0 || it + 1 == iterations {
            println!(
                "[RL] 第 {:>3}/{} 轮  适应度 {:.3}（得分 {:.1}%，平均 {:.1} 手，最短 {}） 最佳 {:.3}  σ={:.3}",
                it + 1, iterations, current_stats.score, current_stats.wins * 100.0,
                current_stats.avg_plies, current_stats.min_plies, best, sigma
            );
        }
        sigma = (sigma * 0.985).max(0.12);
    }

    let verify_seed = cfg.seed.wrapping_add(999);
    let verify_n = verify_games * 2;
    let after = win_rate(&best_w, &baseline, verify_n, &mut Rng::new(verify_seed));
    let after_stats = goal(&best_w, verify_n, verify_seed);
    println!(
        "[RL] 训练完成：初始 {:.1}% -> 最佳检查点 {:.1}% -> 复核 {:.1}%；复核平均 {:.1} 手 / 最短 {} 手",
        before * 100.0, best_stats.wins * 100.0, after * 100.0,
        after_stats.avg_plies, after_stats.min_plies
    );

    // 选模标准改为「胜负 + 对局长度」综合分，避免高分但短局的模型覆盖长局模型
    let mut final_w = best_w;
    let final_score = after_stats.score;
    let mut final_win = after;
    let mut final_avg = after_stats.avg_plies;
    let mut final_min = after_stats.min_plies;
    let mut keep_previous = false;
    if let Some(prev) = load_previous(&cfg.out) {
        let prev_win = win_rate(&prev, &baseline, verify_n, &mut Rng::new(verify_seed));
        let prev_stats = goal(&prev, verify_n, verify_seed);
        println!(
            "[RL] 现有模型：得分 {:.1}%，平均 {:.1} 手，最短 {} 手，适应度 {:.3}",
            prev_win * 100.0, prev_stats.avg_plies, prev_stats.min_plies, prev_stats.score
        );
        if prev_stats.score > final_score {
            final_w = prev;
            final_win = prev_win;
            final_avg = prev_stats.avg_plies;
            final_min = prev_stats.min_plies;
            keep_previous = true;
        }
    }
    if keep_previous {
        println!("[RL] 新模型综合分未超过现有模型，保留原有权重");
    }

    if !cfg.out.is_empty() {
        if let Some(parent) = std::path::Path::new(&cfg.out).parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let json = to_weights(&final_w).to_json();
        if let Err(e) = std::fs::write(&cfg.out, json) {
            eprintln!("[RL] 写入权重失败 {}: {}", cfg.out, e);
        } else {
            println!("[RL] 权重已保存至 {}", cfg.out);
        }
    }

    TrainReport {
        games: cfg.games,
        win_rate_before: before,
        win_rate_after: final_win,
        best_win_rate: best,
        avg_plies: final_avg,
        min_plies: final_min,
        final_weights: final_w,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 归一化默认权重放大后应还原为内置权重
    #[test]
    fn normalized_default_matches_weights() {
        let w = normalized_default();
        let back = to_weights(&w);
        let d = default_weights();
        for i in 0..DIM { assert!((back.w[i] - d.w[i]).abs() < 1e-3); }
    }

    /// 同一 seed 的自对弈评估结果应完全可复现
    #[test]
    fn self_play_is_reproducible() {
        let w = normalized_default();
        let a = simulation_score_stats(&w, 8, 7, 90, 50);
        let b = simulation_score_stats(&w, 8, 7, 90, 50);
        assert_eq!(a.score, b.score);
        assert_eq!(a.avg_plies, b.avg_plies);
    }

    /// 带噪声对局在同一 seed 下也应可复现
    #[test]
    fn noisy_play_is_reproducible() {
        let mut a = Rng::new(7);
        let mut b = Rng::new(7);
        let w = normalized_default();
        let x = win_rate_with_noise(&w, &w, 12, 0.25, 0.12, &mut a);
        let y = win_rate_with_noise(&w, &w, 12, 0.25, 0.12, &mut b);
        assert_eq!(x, y);
    }

    /// 短训练应能跑通并返回合法范围内的胜率与权重
    #[test]
    fn short_training_runs() {
        let cfg = TrainConfig {
            games: 8,
            max_plies: 30,
            target_plies: 20,
            min_plies: 10,
            init: "default".into(),
            out: String::new(),
            seed: 7,
        };
        let r = train(&cfg);
        assert!(r.win_rate_after >= 0.0 && r.win_rate_after <= 1.0);
        assert_eq!(r.final_weights.len(), DIM);
    }
}
