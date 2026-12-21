//! 五子棋 NNUE 训练：自对弈采样局面 -> 线性评估自举目标 -> Adam 训练。
//! 目标分 = 线性棋型评估 / 1000（约 [-12,12]），终局用胜负锚定。

use crate::engine::{do_move, empty_board, game_over};
use crate::eval::{default_weights, evaluate, nnue_active_features, Weights};
use crate::moves::candidates;
use crate::nnue::{merge_into_weights, save_text, Network, Sample, Trainer};
use crate::types::*;

const WIN_TARGET: f32 = 8.0;

/// NNUE 训练配置：局数、步数上限、随机种子、输出路径与初始化来源
pub struct TrainConfig {
    pub games: u32,
    pub max_plies: usize,
    pub seed: u64,
    pub out: String,
    pub init_from: String,
}
impl Default for TrainConfig {
    /// 默认配置：300 局、最多 160 手、固定种子、写入默认权重文件
    fn default() -> Self {
        TrainConfig { games: 300, max_plies: 160, seed: 20261218,
            out: "models/rl-weights.json".into(), init_from: String::new() }
    }
}

/// NNUE 训练报告：局数、样本数、训练前后 MSE 与输出路径
#[derive(Clone, Debug)]
pub struct TrainReport {
    pub games: u32,
    pub samples: usize,
    pub mse_before: f32,
    pub mse_after: f32,
    pub out: String,
}

/// 计算黑方视角的目标分：线性评估 / 1000 并裁剪到 [-12,12]（兵=1 量级）
#[inline]
fn target_black(board: &Board, w: &Weights) -> f32 {
    (evaluate(board, BLACK, w) / 1000.0).clamp(-12.0, 12.0) as f32
}

/// 采样一局自对弈：记录沿途局面，90% 按评估贪心、10% 随机走子以增加多样性，
/// 终局用胜负锚定目标分后把所有局面转成训练样本。
fn sample_game(board: &Board, w: &Weights, rng: &mut Rng, samples: &mut Vec<Sample>, max_plies: usize) {
    let mut board = board.clone();
    let mut side = BLACK;
    let mut last: Option<usize> = None;
    let mut boards: Vec<(Board, u8)> = Vec::new();

    for _ in 0..max_plies {
        if let Some(win) = game_over(&board, last) {
            // 终局锚定：为已记录局面按胜负打分（靠近终局权重大）
            anchor(&boards, samples, w, win);
            return;
        }
        let moves = candidates(&board, side, 10);
        if moves.is_empty() { anchor(&boards, samples, w, opposite(side)); return; }
        boards.push((board.clone(), side));
        // 走子选择：多数按"试落后评估"贪心取最优，少数均匀随机探索
        let idx = if rng.unit() < 0.9 {
            let mut bi = 0; let mut bv = f64::NEG_INFINITY;
            for (i, &mv) in moves.iter().enumerate() {
                do_move(&mut board, mv, side);
                let v = evaluate(&board, side, w);
                board[mv.pos] = EMPTY;
                if v > bv { bv = v; bi = i; }
            }
            bi
        } else { rng.below(moves.len()) };
        let mv = moves[idx];
        do_move(&mut board, mv, side);
        last = Some(mv.pos);
        side = opposite(side);
    }
    let winner = if last.map_or(false, |p| board[p] != EMPTY) {
        let w = evaluate(&board, BLACK, w);
        if w > 0.0 { BLACK } else { WHITE }
    } else { 0 };
    anchor(&boards, samples, w, winner);
}

/// 把一局记录的局面转成训练样本：目标分默认用线性评估自举；
/// 若有胜负，则按局面靠近终局的程度(frac)把目标分向 ±WIN_TARGET 插值锚定。
fn anchor(boards: &[(Board, u8)], samples: &mut Vec<Sample>, w: &Weights, winner: u8) {
    for (i, (b, _side)) in boards.iter().enumerate() {
        let (black, white) = nnue_active_features(b);
        let mut target = target_black(b, w); // 黑方视角
        if winner != 0 {
            // 越接近终局，胜负信号权重越大，让局末局面更多反映真实结果
            let frac = i as f32 / boards.len() as f32;
            let sign = if winner == BLACK { 1.0 } else { -1.0 };
            target = target * (1.0 - frac) + sign * WIN_TARGET * frac;
        }
        samples.push(Sample { stm: black, ntm: white, target });
    }
}

/// 批量 NNUE 训练：采样自对弈 -> 对称增强 -> Adam 训练 -> 合并进权重文件。
/// 对称增强利用 V_black = -V_white，把每个样本的双视角互换并取负，翻倍数据量。
pub fn train(cfg: &TrainConfig) -> TrainReport {
    let net = if cfg.init_from.is_empty() {
        Network::random(cfg.seed)
    } else {
        let text = std::fs::read_to_string(&cfg.init_from).unwrap_or_default();
        crate::nnue::load_nnue(&text).unwrap_or_else(|| Network::random(cfg.seed))
    };
    let baseline = default_weights();
    let mut rng = Rng::new(cfg.seed);

    println!("[NNUE] 采样 {} 局自对弈（线性评估自举目标）...", cfg.games);
    let mut samples: Vec<Sample> = Vec::new();
    for g in 0..cfg.games {
        let _ = g;
        sample_game(&empty_board(), &baseline, &mut rng, &mut samples, cfg.max_plies);
    }
    println!("[NNUE] 共 {} 个训练局面", samples.len());

    // 对称增强：V_black = -V_white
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
pub fn train_stream(cfg: &TrainConfig, chunk_games: u32, epochs: usize, ckpt_every: u32) -> TrainReport {
    let net = if cfg.init_from.is_empty() {
        Network::random(cfg.seed)
    } else {
        let text = std::fs::read_to_string(&cfg.init_from).unwrap_or_default();
        crate::nnue::load_nnue(&text).unwrap_or_else(|| Network::random(cfg.seed))
    };
    let baseline = default_weights();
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
            sample_game(&empty_board(), &baseline, &mut rng, &mut samples, cfg.max_plies);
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
    /// 短训练应产出有效 NNUE 且 MSE 不升
    #[test]
    fn training_produces_valid_nnue() {
        let cfg = TrainConfig { games: 3, max_plies: 40, seed: 7, out: String::new(), init_from: String::new() };
        let rep = train(&cfg);
        assert_eq!(rep.games, 3);
        assert!(rep.samples > 0);
        assert!(rep.mse_after <= rep.mse_before);
    }
}
