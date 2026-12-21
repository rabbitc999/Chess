//! 围棋 NNUE 训练：自对弈采样局面 -> 数子领先自举目标 -> Adam 训练。
//!
//! 目标分 = 中国数子法的领先目数（黑方视角，含贴目），归一化到 [-12,12]。
//! 终局用胜负锚定到 ±WIN_TARGET，让网络学到胜负尺度。

use crate::engine::{play_move, score_board};
use crate::eval::{board_score_black, nnue_active_features, Weights};
use crate::nnue::{merge_into_weights, save_text, Network, Sample, Trainer};
use crate::types::*;
use crate::eval::Rng;

const WIN_TARGET: f32 = 8.0;
const MAX_PLIES: usize = 100;

/// NNUE 训练配置
pub struct TrainConfig {
    /// 自对弈采样局数
    pub games: u32,
    /// 随机种子
    pub seed: u64,
    /// 权重输出路径
    pub out: String,
    /// 热启动权重路径，为空则从随机网络开始
    pub init_from: String,
}
impl Default for TrainConfig {
    /// 默认采样 200 局，输出到 models/rl-weights.json
    fn default() -> Self {
        TrainConfig { games: 200, seed: 20261218,
            out: "models/rl-weights.json".into(), init_from: String::new() }
    }
}

/// 训练完成后的统计报告
#[derive(Clone, Debug)]
pub struct TrainReport {
    /// 采样局数
    pub games: u32,
    /// 对称增强后的样本数
    pub samples: usize,
    /// 训练前均方误差
    pub mse_before: f32,
    /// 训练后均方误差
    pub mse_after: f32,
    /// 权重输出路径
    pub out: String,
}

/// 把数子领先目数归一化到网络输出尺度，并限制在 [-12, 12] 防止极端局面主导训练。
/// # Arguments
/// * `board` - 待评估棋盘
#[inline]
fn target_black(board: &[i32]) -> f32 {
    (board_score_black(board) / 12.0).clamp(-12.0, 12.0)
}

/// 采样一局，记录每个落子后局面的目标分。
/// 目标先用数子领先自举，终局再按胜负锚定到 ±WIN_TARGET，越接近终局胜负信号权重越大。
/// 这样既学到局面优劣，也学到胜负的实际尺度。
/// # Arguments
/// * `board` - 起始棋盘
/// * `w` - 采样策略使用的线性权重
/// * `rng` - 随机数发生器
/// * `samples` - 采样结果追加到该向量
fn sample_game(board: &[i32], w: &Weights, rng: &mut Rng, samples: &mut Vec<Sample>) {
    let mut board = board.to_vec();
    let mut side = BLACK;
    let mut passes = 0usize;
    let mut ko: Option<(usize, i32)> = None;
    let mut boards: Vec<(Vec<i32>, f32)> = Vec::new();

    for _ in 0..MAX_PLIES {
        if passes >= 2 { break; }
        let pos = crate::eval::choose_move_fast(&board, side, w, rng, 0.7);
        let mut pos = pos;
        if passes > 0 {
            let sc = score_board(&board, &[]);
            let lead = if side == BLACK { sc.black - sc.white } else { sc.white - sc.black };
            if lead > 0.0 { pos = PASS; }
        }
        if let Some((kp, forbidden)) = ko {
            if pos == kp as i32 && side == forbidden { pos = PASS; }
        }
        let res = match play_move(&board, pos, side) {
            Some(r) => r,
            None => { passes += 1; ko = None; continue; }
        };
        board = res.board;
        passes = if pos == PASS { passes + 1 } else { 0 };
        ko = if res.ko_point >= 0 { Some((res.ko_point as usize, opposite(side))) } else { None };
        boards.push((board.clone(), target_black(&board)));
        side = opposite(side);
    }
    let winner = score_board(&board, &[]).winner;

    for (i, (b, base)) in boards.iter().enumerate() {
        let (black, white) = nnue_active_features(b);
        let mut target = *base;
        if winner != 0 {
            let frac = i as f32 / boards.len() as f32;
            let sign = if winner == BLACK { 1.0 } else { -1.0 };
            target = target * (1.0 - frac) + sign * WIN_TARGET * frac;
        }
        samples.push(Sample { stm: black, ntm: white, target });
    }
}

/// 一次性训练：采样全部对局后做对称增强，再统一 Adam 训练，最后合并写回权重文件。
/// # Arguments
/// * `cfg` - 训练配置
pub fn train(cfg: &TrainConfig) -> TrainReport {
    let net = if cfg.init_from.is_empty() {
        Network::random(cfg.seed)
    } else {
        let text = std::fs::read_to_string(&cfg.init_from).unwrap_or_default();
        crate::nnue::load_nnue(&text).unwrap_or_else(|| Network::random(cfg.seed))
    };
    let baseline = Weights::default();
    let mut rng = Rng::new(cfg.seed);

    println!("[NNUE] 采样 {} 局自对弈（数子领先自举目标）...", cfg.games);
    let mut samples: Vec<Sample> = Vec::new();
    for g in 0..cfg.games {
        let _ = g;
        sample_game(&empty_board(), &baseline, &mut rng, &mut samples);
    }
    println!("[NNUE] 共 {} 个训练局面", samples.len());

    // 对称增强：交换双视角并取负目标，等价于 V_black = -V_white
    // 既翻倍样本量，也强制网络满足颜色对称性
    let mut augmented = samples.clone();
    for s in &samples {
        augmented.push(Sample { stm: s.ntm.clone(), ntm: s.stm.clone(), target: -s.target });
    }
    println!("[NNUE] 对称增强后 {} 个样本", augmented.len());

    let mut trainer = Trainer::new(net, 0.04);
    let (before, after) = trainer.fit(&augmented, 90);
    println!("[NNUE] 训练 MSE {:.4} -> {:.4}", before, after);
    let net = trainer.network();

    let base_text = std::fs::read_to_string(&cfg.out).unwrap_or_else(|_| baseline.to_json());
    let merged = merge_into_weights(&base_text, &net);
    if !cfg.out.is_empty() {
        save_text(&cfg.out, &merged).unwrap_or_else(|e| panic!("写入 NNUE 权重失败 {}: {}", cfg.out, e));
        println!("[NNUE] 权重已写入 {}", cfg.out);
    }
    TrainReport { games: cfg.games, samples: augmented.len(), mse_before: before, mse_after: after, out: cfg.out.clone() }
}

/// 流式训练：分批采样自对弈局面，逐批做增量 Adam 更新，定期把当前网络存档。
/// 内存占用只与单批大小有关，可支撑 20 万局级别的长训练。
/// # Arguments
/// * `cfg` - 训练配置
/// * `chunk_games` - 每批采样局数
/// * `epochs` - 每批训练轮数
/// * `ckpt_every` - 每隔多少局写一次存档
pub fn train_stream(cfg: &TrainConfig, chunk_games: u32, epochs: usize, ckpt_every: u32) -> TrainReport {
    let net = if cfg.init_from.is_empty() {
        Network::random(cfg.seed)
    } else {
        let text = std::fs::read_to_string(&cfg.init_from).unwrap_or_default();
        crate::nnue::load_nnue(&text).unwrap_or_else(|| Network::random(cfg.seed))
    };
    let baseline = Weights::default();
    let mut rng = Rng::new(cfg.seed);
    let mut trainer = Trainer::new(net, 0.04);
    let base_text = std::fs::read_to_string(&cfg.out).unwrap_or_else(|_| baseline.to_json());

    let mut total_samples = 0usize;
    let mut first_mse = f32::NAN;
    let mut last_mse = f32::NAN;
    let mut done = 0u32;
    println!("[STREAM] 目标 {} 局 | 每批 {} 局 | 每批 {} 轮 | 每 {} 局存档",
             cfg.games, chunk_games, epochs, ckpt_every);

    while done < cfg.games {
        let n = chunk_games.min(cfg.games - done);
        let mut samples: Vec<Sample> = Vec::new();
        for _ in 0..n {
            sample_game(&empty_board(), &baseline, &mut rng, &mut samples);
        }
        let mut augmented = samples.clone();
        for s in &samples {
            augmented.push(Sample { stm: s.ntm.clone(), ntm: s.stm.clone(), target: -s.target });
        }
        let (b, a) = trainer.fit(&augmented, epochs);
        if first_mse.is_nan() { first_mse = b; }
        last_mse = a;
        total_samples += augmented.len();
        done += n;

        if done % ckpt_every == 0 || done >= cfg.games {
            let net = trainer.network();
            let merged = merge_into_weights(&base_text, &net);
            if !cfg.out.is_empty() {
                save_text(&cfg.out, &merged)
                    .unwrap_or_else(|e| panic!("写入 NNUE 权重失败 {}: {}", cfg.out, e));
            }
            println!("[STREAM] {}/{} 局 | 累计 {} 样本 | 本批 MSE {:.4}->{:.4} | 已存档 {}",
                     done, cfg.games, total_samples, b, a, cfg.out);
        }
    }
    TrainReport { games: cfg.games, samples: total_samples, mse_before: first_mse,
                  mse_after: last_mse, out: cfg.out.clone() }
}

#[cfg(test)]
mod tests {
    use super::*;
    /// 极短训练也应产出样本数非零、误差不上升的有效报告
    #[test]
    fn training_produces_valid_nnue() {
        let cfg = TrainConfig { games: 3, seed: 7, out: String::new(), init_from: String::new() };
        let rep = train(&cfg);
        assert_eq!(rep.games, 3);
        assert!(rep.samples > 0);
        assert!(rep.mse_after <= rep.mse_before);
    }

    /// 黑子占优的局面目标分应为正，验证数子到网络输出的符号约定
    #[test]
    fn target_sign_is_consistent() {
        let mut b = empty_board();
        b[0] = BLACK; // 黑多一子
        assert!(target_black(&b) > 0.0);
    }
}
