//! 自对弈强化学习：进化策略更新线性评估权重（零第三方 crate）

use crate::engine::{play_move, score_board};
use crate::eval::{choose_move_fast, save_weights, Weights, Rng};
use crate::types::*;

const MAX_PLIES: usize = 100;

/// 一局自对弈。agent_color 使用 candidate 权重，另一方使用 baseline 权重。
/// 双方都遵守连续虚着终局、劫争禁回提与 100 手硬上限；领先方在对方虚着后选择虚着以尽快终局。
/// # Arguments
/// * `candidate` - 待评估的候选权重
/// * `baseline` - 基线权重
/// * `agent_color` - 候选权重执棋的颜色
/// * `seed` - 随机种子，保证对局可复现
/// # Returns
/// (胜方颜色, 总局数)
fn play_game(candidate: &Weights, baseline: &Weights, agent_color: i32, seed: u64) -> (i32, usize) {
    let mut board = empty_board();
    let mut rng = Rng::new(seed);
    let mut side = BLACK;
    let mut passes = 0usize;
    let mut plies = 0usize;
    let mut ko: Option<(usize, i32)> = None;

    while plies < MAX_PLIES && passes < 2 {
        let w = if side == agent_color { candidate } else { baseline };
        let mut pos = choose_move_fast(&board, side, w, &mut rng, 0.7);
        if passes > 0 {
            let s = score_board(&board, &[]);
            let lead = if side == BLACK { s.black - s.white } else { s.white - s.black };
            if lead > 0.0 { pos = PASS; }
        }
        if let Some((kp, forbidden)) = ko {
            if pos == kp as i32 && side == forbidden { pos = PASS; }
        }
        match play_move(&board, pos, side) {
            Some(res) => {
                board = res.board;
                passes = if pos == PASS { passes + 1 } else { 0 };
                ko = if res.ko_point >= 0 {
                    Some((res.ko_point as usize, opposite(side)))
                } else { None };
            }
            None => { passes += 1; ko = None; }
        }
        side = opposite(side);
        plies += 1;
    }
    (score_board(&board, &[]).winner, plies)
}

/// 适应度：只看对基线的胜负，不加入对局长度 shaping（胜负即目标）。
/// 通过双方轮换执黑消除先手优势，平局记 0.5。
/// # Arguments
/// * `candidate` - 候选权重
/// * `baseline` - 基线权重
/// * `games` - 对局数
/// * `seed_base` - 种子基数，每局用不同偏移
/// # Returns
/// 平均得分，范围 [0, 1]
fn fitness(candidate: &Weights, baseline: &Weights, games: usize, seed_base: u64) -> f64 {
    let mut total = 0.0;
    for g in 0..games {
        let agent = if g % 2 == 0 { BLACK } else { WHITE };
        let (winner, _plies) = play_game(candidate, baseline, agent, seed_base + g as u64 * 7919);
        let outcome = if winner == 0 { 0.5 } else if winner == agent { 1.0 } else { 0.0 };
        total += outcome;
    }
    total / games as f64
}

/// 对 8 个权重各加一个 [-sigma, sigma] 的均匀扰动，产生一个候选解。
/// 这是进化策略的变异算子，sigma 随训练轮次衰减以逐步收敛。
/// # Arguments
/// * `w` - 被变异的权重
/// * `rng` - 随机数发生器
/// * `sigma` - 扰动幅度
fn mutate(w: &Weights, rng: &mut Rng, sigma: f64) -> Weights {
    let mut next = w.clone();
    for i in 0..8 {
        next.weights[i] += (rng.next_f64() * 2.0 - 1.0) * sigma;
    }
    next
}

/// 强化学习训练结果摘要
#[derive(Clone, Debug)]
pub struct TrainSummary {
    /// 实际进行的对局总数
    pub games: usize,
    /// 训练轮数
    pub rounds: usize,
    /// 训练前对基线的平均得分
    pub fitness_before: f64,
    /// 训练后对基线的平均得分
    pub fitness_after: f64,
    /// 学到的 8 维权重
    pub weights: [f64; 8],
}

impl TrainSummary {
    /// 序列化摘要为 JSON，供命令行打印与日志解析。
    pub fn to_json(&self) -> String {
        let w = self.weights.iter().map(|v| format!("{:.4}", v)).collect::<Vec<_>>().join(", ");
        format!(
            "{{\"games\":{},\"rounds\":{},\"fitness_before\":{:.4},\"fitness_after\":{:.4},\"weights\":[{}]}}",
            self.games, self.rounds, self.fitness_before, self.fitness_after, w
        )
    }
}

/// 训练入口：games 为总对局预算，每轮采样 10 组扰动，每组对基线打 4 局。
/// 每轮保留当前最优，只有候选适应度更高才替换；sigma 随轮次线性衰减。
/// # Arguments
/// * `games` - 总对局预算
/// * `init_zero` - 为 true 时从全零权重开始，否则从默认权重开始
/// * `out` - 权重输出路径
pub fn train(games: usize, init_zero: bool, out: &str) -> Result<TrainSummary, String> {
    let baseline = Weights::default();
    let mut best = if init_zero { Weights::zero() } else { baseline.clone() };
    let population = 10usize;
    let games_per = 4usize;
    let rounds = (games / (population * games_per)).max(1);
    let mut best_fit = fitness(&best, &baseline, games_per, 1);
    let before = best_fit;
    let mut rng = Rng::new(0x5eed_1234);

    for r in 0..rounds {
        let sigma = 0.15 + 1.2 * (1.0 - r as f64 / (rounds as f64 + 1.0));
        let mut pool = vec![best.clone()];
        for _ in 0..population - 1 { pool.push(mutate(&best, &mut rng, sigma)); }
        let mut round_best = best.clone();
        let mut round_fit = best_fit;
        for (i, candidate) in pool.iter().enumerate() {
            let seed = 1000 + (r * population + i) as u64 * 104729;
            let f = fitness(candidate, &baseline, games_per, seed);
            if f > round_fit { round_fit = f; round_best = candidate.clone(); }
        }
        if round_fit > best_fit {
            best_fit = round_fit;
            best = round_best;
        }
    }
    save_weights(out, &best)?;
    Ok(TrainSummary {
        games: rounds * population * games_per,
        rounds,
        fitness_before: before,
        fitness_after: best_fit,
        weights: best.weights,
    })
}

/// 自对弈模拟统计：用于观察默认权重下对局长度分布
#[derive(Clone, Copy, Debug)]
pub struct SimSummary { pub games: usize, pub avg_plies: f64, pub min_plies: usize, pub max_plies: usize }

/// 用默认权重自对弈若干局，统计平均/最短/最长手数。
/// # Arguments
/// * `games` - 对局数
pub fn simulate(games: usize) -> SimSummary {
    let w = Weights::default();
    let mut total = 0usize;
    let mut min = usize::MAX;
    let mut max = 0usize;
    for g in 0..games {
        let (_, plies) = play_game(&w, &w, BLACK, 77 + g as u64 * 31);
        total += plies;
        min = min.min(plies);
        max = max.max(plies);
    }
    SimSummary {
        games,
        avg_plies: total as f64 / games.max(1) as f64,
        min_plies: if min == usize::MAX { 0 } else { min },
        max_plies: max,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::eval::parse_weights;
    use std::fs;

    /// 短训练应把可解析的 8 维权重写入临时文件
    #[test]
    fn short_training_writes_weights() {
        let path = std::env::temp_dir().join("igo-test-weights.json");
        let path = path.to_string_lossy().to_string();
        let summary = train(40, false, &path).unwrap();
        assert_eq!(summary.weights.len(), 8);
        let text = fs::read_to_string(&path).unwrap();
        assert_eq!(parse_weights(&text).weights.len(), 8);
        let _ = fs::remove_file(&path);
    }

    /// 模拟统计的手数应为正且最大值不小于最小值
    #[test]
    fn simulation_returns_ply_stats() {
        let s = simulate(3);
        assert!(s.avg_plies > 0.0);
        assert!(s.max_plies >= s.min_plies);
    }
}
