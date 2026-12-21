//! NNUE 训练管线：自对弈采样局面 → 搜索/线性评估自举目标分 → Adam 训练网络。
//!
//! 目标分来源（search bootstrap）：
//!   局面 s 的目标 = 一方用现有评估器做 1~2 层搜索后的分数（兵=1 单位，[-12,12] 截断）。
//!   终局局面用胜负锚定到 ±WIN_TARGET，让网络学到「胜势」的绝对尺度。
//! 这样训练出的 NNUE 网络替代线性评估器，接入 alpha-beta 搜索。

use crate::engine::{do_move, initial_board, undo_move};
use crate::eval::{build_pst, default_weights, evaluate_red, nnue_active_features, weights_to_json, Weights};
use crate::moves::{game_status, legal_moves};
use crate::nnue::{merge_into_weights, save_text, Network, Sample, Trainer};
use crate::search::Rng;
use crate::types::*;

const WIN_TARGET: f32 = 8.0;

/// NNUE 训练配置：采样局数、单局步数、种子、输出权重路径与初始网络来源。
pub struct TrainConfig {
    pub games: u32,
    pub max_plies: u32,
    pub seed: u64,
    pub out: String,
    /// 起始网络：空字符串=随机初始化；否则从已有权重 JSON 里读 nnue
    pub init_from: String,
}

impl Default for TrainConfig {
    /// 默认 300 局、每局 160 步、固定种子，随机初始化网络。
    fn default() -> Self {
        TrainConfig { games: 300, max_plies: 160, seed: 20261218,
            out: "models/rl-weights.json".into(), init_from: String::new() }
    }
}

/// 训练报告：局数、样本数、训练前后 MSE 与输出权重路径。
#[derive(Clone, Debug)]
pub struct TrainReport {
    pub games: u32,
    pub samples: usize,
    pub mse_before: f32,
    pub mse_after: f32,
    pub out: String,
}

/// 局面在 side 视角下的线性评估分（兵=1）
#[inline]
fn side_score(board: &Board, side: u8, w: &Weights, pst: &[[f64; 90]; 8]) -> f32 {
    let v = evaluate_red(board, w, pst) as f32;
    if side == RED { v } else { -v }
}

/// 用线性评估器 + 一层搜索给局面打目标分（兵=1）。
/// negamax: V(side) = max_m V_side(s after m)，即取走后己方视角静态分的最大值。
fn bootstrap_score(board: &mut Board, side: u8, w: &Weights, pst: &[[f64; 90]; 8]) -> f32 {
    let mut best = side_score(board, side, w, pst); // stand-pat
    for &m in &legal_moves(board, side) {
        let cap = do_move(board, m);
        let v = side_score(board, side, w, pst);    // 走后仍是 side 视角
        undo_move(board, m, cap);
        if v > best { best = v; }
    }
    best.clamp(-12.0, 12.0)
}

/// 采样一局，把局面与目标分写入样本集。agent 双方都用带噪声的基线走子以覆盖多样局面。
fn sample_game(board: &mut Board, side: u8, w: &Weights, pst: &[[f64; 90]; 8],
               rng: &mut Rng, samples: &mut Vec<Sample>, max_plies: u32) {
    let mut side = side;
    let mut halfmove = 0u32;
    // 采样时即记录 (棋盘, 走方, 自举分)，避免二次计算
    let mut boards: Vec<(Board, u8, f32)> = Vec::new();
    let mut winner = None;

    for _ in 0..max_plies {
        let st = game_status(board, side, halfmove);
        if st.over { winner = st.winner; break; }
        let target = bootstrap_score(board, side, w, pst);
        boards.push((*board, side, target));

        let moves = legal_moves(board, side);
        if moves.is_empty() { break; }
        // ε-贪心：多数按浅层分数走，少量随机，覆盖冷门局面
        let idx = if rng.next() % 10 < 8 {
            let mut best_i = 0usize;
            let mut best_v = f32::NEG_INFINITY;
            for (i, &m) in moves.iter().enumerate() {
                let cap = do_move(board, m);
                let v = side_score(board, side, w, pst);
                undo_move(board, m, cap);
                if v > best_v { best_v = v; best_i = i; }
            }
            best_i
        } else {
            (rng.next() % moves.len() as u64) as usize
        };
        let m = moves[idx];
        let cap = do_move(board, m);
        halfmove = if cap != EMPTY { 0 } else { halfmove + 1 };
        side = opposite(side);
    }

    // 终局用胜负锚定：越靠近终局，胜负信号权重越高（线性衰减到全盘）
    for (i, (b, _s, base)) in boards.iter().enumerate() {
        let (red, black) = nnue_active_features(b);
        let mut target = *base;
        if let Some(win) = winner {
            let frac = i as f32 / boards.len() as f32;
            let sign = if win == RED { 1.0 } else { -1.0 };
            target = target * (1.0 - frac) + sign * WIN_TARGET * frac;
        }
        samples.push(Sample { stm: red, ntm: black, target });
    }
}

/// 合成子力探针样本：随机在合法空点放置/移除棋子，用线性评估给出目标分。
/// 这补足自对弈分布中「单个子边际价值」信号的缺失。
fn add_material_probes(samples: &mut Vec<Sample>, w: &Weights, pst: &[[f64; 90]; 8],
                       rng: &mut Rng, count: usize) {
    let types = [KING, ADVISOR, ELEPHANT, HORSE, ROOK, CANNON, SOLDIER];
    for _ in 0..count {
        let mut b = initial_board();
        // 随机移除 1~3 个非帅棋子
        let removable: Vec<usize> = (0..90).filter(|&sq| {
            b[sq] != EMPTY && type_of(b[sq]) != KING
        }).collect();
        for _ in 0..(rng.next() % 3 + 1) {
            if removable.is_empty() { break; }
            let pick = (rng.next() % removable.len() as u64) as usize;
            b[removable[pick]] = EMPTY;
        }
        // 随机给一方增加 1~2 个大子
        let color = if rng.next() % 2 == 0 { RED } else { BLACK };
        for _ in 0..(rng.next() % 2 + 1) {
            let empties: Vec<usize> = (0..90).filter(|&sq| b[sq] == EMPTY).collect();
            if empties.is_empty() { break; }
            let sq = empties[(rng.next() % empties.len() as u64) as usize];
            let ty = types[2 + (rng.next() % 5) as usize]; // 相/马/车/炮/兵
            b[sq] = make_piece(color, ty);
        }
        let target = (evaluate_red(&b, w, pst) as f32).clamp(-12.0, 12.0);
        let (red, black) = nnue_active_features(&b);
        samples.push(Sample { stm: red, ntm: black, target });
    }
}

/// 全量训练：采样自对弈 + 子力探针 + 对称增强，一次性 Adam 训练后合并写回权重文件。
pub fn train(cfg: &TrainConfig) -> TrainReport {
    let pst = build_pst();
    let baseline = default_weights();
    let mut rng = Rng::new(cfg.seed);

    let net = if cfg.init_from.is_empty() {
        Network::random(cfg.seed)
    } else {
        let text = std::fs::read_to_string(&cfg.init_from).unwrap_or_default();
        crate::nnue::load_nnue(&text).unwrap_or_else(|| Network::random(cfg.seed))
    };

    println!("[NNUE] 采样 {} 局自对弈（基线评估自举目标）...", cfg.games);
    let mut samples: Vec<Sample> = Vec::new();
    for g in 0..cfg.games {
        let mut board = initial_board();
        let side = if g % 2 == 0 { RED } else { BLACK };
        sample_game(&mut board, side, &baseline, &pst, &mut rng, &mut samples, cfg.max_plies);
    }
    println!("[NNUE] 共 {} 个训练局面", samples.len());

    // 合成子力探针样本：从开局/中局随机增删棋子，目标分用线性评估精确给出。
    // 自对弈中棋子成对出现，学不到「单个子的边际价值」；探针样本补足这一点，
    // 让网络对「多一个车 / 少一个兵」这类局面也能正确估值。
    add_material_probes(&mut samples, &baseline, &pst, &mut rng, 3000);

    // 数据增强：价值函数反对称 V_red = -V_black。交换双视角并取反目标，
    // 得到严格等价的样本，把数据量翻倍而不引入偏差。
    let mut augmented = samples.clone();
    for s in &samples {
        augmented.push(Sample { stm: s.ntm.clone(), ntm: s.stm.clone(), target: -s.target });
    }
    println!("[NNUE] 对称增强后 {} 个样本", augmented.len());

    let mut trainer = Trainer::new(net, 0.04);
    let (before, after) = trainer.fit(&augmented, 90);
    println!("[NNUE] 训练 MSE {:.4} -> {:.4}", before, after);
    let net = trainer.network();

    // 合并进现有线性权重 JSON（保留 material/pst/tempo 兼容前端回退）
    let base_text = std::fs::read_to_string(&cfg.out).unwrap_or_else(|_| weights_to_json(&baseline, cfg.games, 0.5));
    let merged = merge_into_weights(&base_text, &net);
    if !cfg.out.is_empty() {
        save_text(&cfg.out, &merged).unwrap_or_else(|e| panic!("写入 NNUE 权重失败 {}: {}", cfg.out, e));
        println!("[NNUE] 权重已写入 {}", cfg.out);
    }

    TrainReport { games: cfg.games, samples: augmented.len(), mse_before: before, mse_after: after, out: cfg.out.clone() }
}

/// 流式训练：分批采样自对弈局面，逐批做增量 Adam 更新，定期把当前网络存档。
/// 与 train() 的全量一次性训练不同，内存占用只与单批大小有关，可支撑 20 万局级别的长训练。
/// Adam 的动量/方差状态保存在 trainer 中跨批延续，等价于在线随机梯度训练。
pub fn train_stream(cfg: &TrainConfig, chunk_games: u32, epochs: usize, ckpt_every: u32) -> TrainReport {
    let pst = build_pst();
    let baseline = default_weights();
    let mut rng = Rng::new(cfg.seed);
    let net = if cfg.init_from.is_empty() {
        Network::random(cfg.seed)
    } else {
        let text = std::fs::read_to_string(&cfg.init_from).unwrap_or_default();
        crate::nnue::load_nnue(&text).unwrap_or_else(|| Network::random(cfg.seed))
    };
    let mut trainer = Trainer::new(net, 0.04);
    let base_text = std::fs::read_to_string(&cfg.out)
        .unwrap_or_else(|_| weights_to_json(&baseline, cfg.games, 0.5));

    let mut total_samples = 0usize;
    let mut first_mse = f32::NAN;
    let mut last_mse = f32::NAN;
    let mut done = 0u32;
    println!("[STREAM] 目标 {} 局 | 每批 {} 局 | 每批 {} 轮 | 每 {} 局存档",
             cfg.games, chunk_games, epochs, ckpt_every);

    while done < cfg.games {
        let n = chunk_games.min(cfg.games - done);
        let mut samples: Vec<Sample> = Vec::new();
        for g in 0..n {
            let mut board = initial_board();
            let side = if (done + g) % 2 == 0 { RED } else { BLACK };
            sample_game(&mut board, side, &baseline, &pst, &mut rng, &mut samples, cfg.max_plies);
        }
        add_material_probes(&mut samples, &baseline, &pst, &mut rng, 300);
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

    #[test]
    /// 小规模训练应产出有效网络，且 MSE 不应比训练前更高。
    fn training_produces_valid_nnue() {
        let cfg = TrainConfig { games: 4, max_plies: 30, seed: 7,
            out: String::new(), init_from: String::new() };
        let rep = train(&cfg);
        assert_eq!(rep.games, 4);
        assert!(rep.samples > 0);
        assert!(rep.mse_after <= rep.mse_before, "训练不应升高 MSE");
    }

    #[test]
    /// 红方多一车时，红方自举分应为正、黑方为负，验证目标分的视角符号。
    fn bootstrap_sign_is_consistent() {
        // 红方多一个车时，红方视角自举分应显著为正
        let pst = build_pst();
        let w = default_weights();
        let mut b = initial_board();
        b[rc(5, 5)] = make_piece(RED, ROOK); // 红方凭空多车
        let red = bootstrap_score(&mut b, RED, &w, &pst);
        let black = bootstrap_score(&mut b, BLACK, &w, &pst);
        assert!(red > 0.0, "红方优势应为正: {}", red);
        assert!(black < 0.0, "黑方视角应为负: {}", black);
    }
}
