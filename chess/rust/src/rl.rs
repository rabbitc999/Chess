//! 强化学习：自对弈 Actor-Critic（REINFORCE 策略梯度 + TD 价值评论家）。
//!
//! 共享线性参数 w：
//!   价值   V(s) = w · φ(s)          φ 为「轮到走棋方视角」的 14 维特征
//!   策略   π(a|s) = softmax( w · φ_S(s∘a) / T )
//! 自对弈采样整局轨迹后，用折扣回报 G_t 与优势 A_t = G_t - V(s_t) 更新：
//!   actor:  w += α · A_t · (φ_a - E_π[φ]) / T
//!   critic: w += β · A_t · φ(s_t)
//! 这是无监督、无人工标注、只以胜负为奖励的强化学习。

use crate::engine::{do_move, initial_board, undo_move};
use crate::eval::{clamp_weights, evaluate_red, extract_features, weights_to_json, Weights};
use crate::moves::{game_status, legal_moves};
use crate::search::Rng;
use crate::types::*;
use std::fs;

/// 强化学习训练配置：局数、单局最大步数、随机种子、输出路径与初始权重策略。
pub struct TrainConfig {
    pub games: u32,
    pub max_plies: u32,
    pub seed: u64,
    pub out: String,
    /// "default" = 从启发式权重出发微调；"zero" = 从近乎零的知识出发学习
    pub init: String,
}

impl Default for TrainConfig {
    /// 默认 300 局、每局 180 步、固定种子，权重写到 models/rl-weights.json。
    fn default() -> Self {
        TrainConfig { games: 300, max_plies: 180, seed: 20261218,
            out: "models/rl-weights.json".into(), init: "default".into() }
    }
}

/// 根据配置选择初始权重：`zero` 从近乎零的知识出发，其他值用启发式权重微调。
fn starting_weights(cfg: &TrainConfig) -> Weights {
    if cfg.init == "zero" {
        Weights { material: [0.0, 0.2, 0.05, 0.05, 0.05, 0.05, 0.05, 0.05],
                  pst: [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0] }
    } else {
        crate::eval::default_weights()
    }
}

/// 从 side 视角的特征
fn phi_for(board: &Board, side: u8, pst: &[[f64; 90]; 8]) -> [f64; 14] {
    let red = extract_features(board, pst);
    std::array::from_fn(|i| if side == RED { red[i] } else { -red[i] })
}

/// 权重与 14 维特征的内积：前 7 维配子力权重，后 7 维配位置权重。
fn dot(w: &Weights, phi: &[f64; 14]) -> f64 {
    (0..14).map(|i| phi[i] * if i < 7 { w.material[i + 1] } else { w.pst[i - 6] }).sum()
}

/// 沿特征方向更新权重（critic 的 TD 步）；更新后立刻裁剪到安全区间。
fn apply(w: &mut Weights, phi: &[f64; 14], step: f64) {
    for i in 0..7 { w.material[i + 1] += step * phi[i]; }
    for i in 0..7 { w.pst[i + 1] += step * phi[i + 7]; }
    clamp_weights(w);
}

/// 采样动作，并返回策略平均分特征 E_π[φ] 与被选动作的特征
fn sample_action(board: &mut Board, side: u8, moves: &[Move], temperature: f64,
                 w: &Weights, pst: &[[f64; 90]; 8], rng: &mut Rng)
    -> Option<(Move, [f64; 14], [f64; 14])> {
    if moves.is_empty() { return None; }
    let mut phis: Vec<[f64; 14]> = Vec::with_capacity(moves.len());
    let mut qs: Vec<f64> = Vec::with_capacity(moves.len());
    for &m in moves {
        let c = do_move(board, m);
        let phi = phi_for(board, side, pst);
        phis.push(phi);
        qs.push(dot(w, &phi));
        undo_move(board, m, c);
    }
    let max = qs.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let mut probs: Vec<f64> = qs.iter().map(|q| ((q - max) / temperature).exp()).collect();
    let total: f64 = probs.iter().sum();
    for p in probs.iter_mut() { *p /= total; }
    let mut pick = (rng.next() as f64 / u64::MAX as f64) * total;
    let mut idx = probs.len() - 1;
    for (i, p) in probs.iter().enumerate() { pick -= p; if pick <= 0.0 { idx = i; break; } }
    let mut expected = [0.0f64; 14];
    for (i, p) in probs.iter().enumerate() { for k in 0..14 { expected[k] += p * phis[i][k]; } }
    Some((moves[idx], phis[idx], expected))
}

/// 一局评估对弈（不更新权重）：agent 用 w，对手用 baseline。
/// 限步未分胜负时按子力优势裁决，避免大量和棋淹没信号。返回 agent 得分 [0,1]。
fn eval_game(agent: &Weights, baseline: &Weights, pst: &[[f64; 90]; 8],
             agent_color: u8, rng: &mut Rng) -> f64 {
    let mut board = initial_board();
    let mut side = RED;
    let mut halfmove = 0u32;
    for _ in 0..160 {
        let status = game_status(&mut board, side, halfmove);
        if status.over {
            if let Some(c) = status.winner { return if c == agent_color { 1.0 } else { 0.0 }; }
            return 0.5;
        }
        let moves = legal_moves(&mut board, side);
        let (w, temp) = if side == agent_color { (agent, 0.02) } else { (baseline, 0.5) };
        let mv = match sample_action(&mut board, side, &moves, temp, w, pst, rng) { Some((m, _, _)) => m, None => break };
        halfmove = if mv.capture != EMPTY { 0 } else { halfmove + 1 };
        do_move(&mut board, mv);
        side = opposite(side);
    }
    let red_adv = evaluate_red(&board, agent, pst);
    let my_adv = if agent_color == RED { red_adv } else { -red_adv };
    (0.5 + (my_adv / 2.0).clamp(-0.5, 0.5)) as f64
}

/// 与基线策略对打 40 局（红黑各半）估计胜率；和棋按 0.5 计入，返回 [0,1]。
fn win_rate_vs_baseline(w: &Weights, baseline: &Weights, pst: &[[f64; 90]; 8], rng: &mut Rng) -> f64 {
    let n = 40;
    let mut score = 0.0;
    for i in 0..n {
        let color = if i % 2 == 0 { RED } else { BLACK };
        score += eval_game(w, baseline, pst, color, rng);
    }
    score / n as f64
}

/// 训练报告：局数、训练前后权重、对基线胜率与累计步数。
pub struct TrainReport {
    pub games: u32,
    pub initial_weights: Weights,
    pub final_weights: Weights,
    pub initial_win_rate: f64,
    pub final_win_rate: f64,
    pub plies: u64,
}

/// 一条智能体轨迹记录：走前状态特征、所选动作特征、策略平均分特征。
struct Step {
    phi_s: [f64; 14],
    phi_a: [f64; 14],
    expected: [f64; 14],
}

/// 执行强化学习训练：智能体（执红/执黑交替）对抗固定温度基线策略。
/// 只有智能体自己的走法进入轨迹并参与 REINFORCE 更新，奖励仅为对局胜负。
pub fn train(cfg: &TrainConfig, start: Option<Weights>) -> TrainReport {
    let pst = crate::eval::build_pst();
    let baseline = crate::eval::default_weights();
    let mut w = start.unwrap_or_else(|| starting_weights(cfg));
    let initial = w.clone();
    let mut rng = Rng::new(cfg.seed);
    let mut total_plies = 0u64;
    let gamma: f64 = 0.99;

    let initial_rate = win_rate_vs_baseline(&w, &baseline, &pst, &mut rng);
    println!("[RL] 初始权重 vs 基线胜率: {:.1}%", initial_rate * 100.0);
    println!("[RL] 开始 {} 局强化学习训练（gamma={}, REINFORCE + TD critic，对手为探索性基线）", cfg.games, gamma);

    let mut best_rate = initial_rate;
    let mut best_weights = w.clone();

    for game in 0..cfg.games {
        // 学习率与温度随局数缓慢衰减：前期多探索，后期收敛到稳定策略
        let alpha = 0.0025 * 0.999_f64.powi(game as i32) + 0.0002;   // actor 学习率
        let beta = 0.0015 * 0.999_f64.powi(game as i32) + 0.0001;     // critic 学习率
        let temperature = 0.18 * 0.995_f64.powi(game as i32) + 0.04;
        let agent_color = if game % 2 == 0 { RED } else { BLACK };
        let mut board = initial_board();
        let mut side = RED;
        let mut halfmove = 0u32;
        let mut trajectory: Vec<Step> = Vec::new();
        let (mut winner, mut plies) = (None, 0usize);

        for _ply in 0..cfg.max_plies {
            let status = game_status(&mut board, side, halfmove);
            if status.over { winner = status.winner; break; }
            let moves = legal_moves(&mut board, side);
            let is_agent = side == agent_color;
            let (w_used, temp) = if is_agent { (&w, temperature) } else { (&baseline, 0.5) };
            let (mv, phi_a, expected) = match sample_action(&mut board, side, &moves, temp, w_used, &pst, &mut rng) {
                Some(x) => x, None => break,
            };
            if is_agent {
                trajectory.push(Step { phi_s: phi_for(&board, side, &pst), phi_a, expected, });
            }
            do_move(&mut board, mv);
            side = opposite(side);
            halfmove = if mv.capture != EMPTY { 0 } else { halfmove + 1 };
            plies += 1;
        }
        total_plies += plies as u64;
        if trajectory.is_empty() { continue; }

        // 奖励来自胜负；和棋用「中性基线权重」判定的子力优势裁决，避免奖励过于稀疏
        let reward = match winner {
            Some(c) if c == agent_color => 1.0,
            Some(_) => -1.0,
            None => {
                let neutral = evaluate_red(&board, &baseline, &pst);
                let mine = if agent_color == RED { neutral } else { -neutral };
                (mine / 1.5).clamp(-1.0, 1.0)
            }
        };
        let steps = trajectory.len();
        

        for (t, step) in trajectory.iter().enumerate() {
            let g = gamma.powi((steps - 1 - t) as i32) * reward;
            let advantage = (g - dot(&w, &step.phi_s)).clamp(-1.0, 1.0);
            // actor: REINFORCE，减去策略基线 E_π[φ]
            for k in 0..14 {
                let d = step.phi_a[k] - step.expected[k];
                let val = alpha * advantage * d / temperature;
                if k < 7 { w.material[k + 1] += val; } else { w.pst[k - 6] += val; }
            }
            // critic: TD 风格的价值拟合
            apply(&mut w, &step.phi_s, beta * advantage);
            clamp_weights(&mut w);
        }

        if (game + 1) % 50 == 0 || game + 1 == cfg.games {
            let rate = win_rate_vs_baseline(&w, &baseline, &pst, &mut rng);
            println!("[RL] 第 {:>4} 局 | alpha={:.4} T={:.3} | vs 基线胜率 {:>5.1}% | 总步数 {}",
                game + 1, alpha, temperature, rate * 100.0, total_plies);
            if rate > best_rate { best_rate = rate; best_weights = w.clone(); }
        }
    }

    let final_rate = win_rate_vs_baseline(&best_weights, &baseline, &pst, &mut rng);
    println!("[RL] 训练完成：最终 vs 基线胜率 {:.1}%（初始 {:.1}%）", final_rate * 100.0, initial_rate * 100.0);
    let out = weights_to_json(&best_weights, cfg.games, final_rate);
    if let Some(parent) = std::path::Path::new(&cfg.out).parent() { let _ = fs::create_dir_all(parent); }
    fs::write(&cfg.out, &out).unwrap_or_else(|e| panic!("写入权重失败 {}: {}", cfg.out, e));
    println!("[RL] 权重已写入 {}", cfg.out);

    TrainReport { games: cfg.games, initial_weights: initial, final_weights: best_weights,
        initial_win_rate: initial_rate, final_win_rate: final_rate, plies: total_plies }
}
