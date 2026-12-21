use crate::types::*;
use crate::nnue::{self, Network, FEATURES};

/// 线性评估器的可学习参数；索引 1~7 对应帅/仕/相/马/车/炮/兵，0 号留空。
#[derive(Clone, Debug)]
pub struct Weights {
    /// 子力价值权重（兵=1 为基准）
    pub material: [f64; 8],
    /// 对应类型的位置奖励缩放系数
    pub pst: [f64; 8],
}

/// 启发式初始权重：车最重、马炮次之、兵最低，位置项统一为 1。
pub fn default_weights() -> Weights {
    Weights {
        material: [0.0, 100.0, 2.0, 2.0, 4.5, 9.0, 4.5, 1.0],
        pst: [0.0, 0.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0],
    }
}

/// 红方视角位置表，黑方使用镜像行 (9-row)。
/// 形状编码中心控制、前压、炮的架位与兵过河奖励，幅度在学习时由 pst 权重缩放。
pub fn build_pst() -> [[f64; 90]; 8] {
    let mut t = [[0.0f64; 90]; 8];
    for row in 0..10 {
        for col in 0..9 {
            let sq = rc(row, col);
            let center = 4 - (col - 4).abs();
            let advance = 9 - row;
            t[HORSE as usize][sq] = (center * 3 + advance) as f64 * 0.6 + center as f64 * 2.0;
            t[ROOK as usize][sq] = (center * 2) as f64 + advance as f64 * 0.4;
            t[CANNON as usize][sq] = (center * 2) as f64 + (9 - (row - 7).abs()) as f64 * 0.4;
            t[SOLDIER as usize][sq] = (advance * 4 + center + if row <= 4 { 12 } else { 0 }) as f64;
        }
    }
    t
}

/// 提取 14 维红方视角特征：0~6 为各类型子力差/16，7~13 为位置差/100。
/// 红子取正、黑子取负并将行镜像到红方坐标，开局对称时特征全为 0。
pub fn extract_features(board: &Board, pst: &[[f64; 90]; 8]) -> [f64; 14] {
    let mut f = [0.0f64; 14];
    for sq in 0..90 {
        let p = board[sq];
        if p == EMPTY { continue; }
        let ty = type_of(p) as usize;
        let is_red = color_of(p) == RED;
        let sign = if is_red { 1.0 } else { -1.0 };
        let mirrored = rc(9 - row_of(sq), col_of(sq));
        let idx = if is_red { sq } else { mirrored };
        f[ty - 1] += sign / 16.0;
        f[7 + ty - 1] += sign * pst[ty][idx] / 100.0;
    }
    f
}

/// 红方视角的局面分（兵=1 量级）：子力与位置特征分别乘对应权重后求和。
pub fn evaluate_red(board: &Board, w: &Weights, pst: &[[f64; 90]; 8]) -> f64 {
    let f = extract_features(board, pst);
    let mut v = 0.0;
    for ty in 1..=7usize {
        v += w.material[ty] * f[ty - 1] + w.pst[ty] * f[7 + ty - 1];
    }
    v
}

/// 指定方视角的搜索分数：红方分 ×1000 转 centipawn，黑方取负，
/// 使搜索始终比较「轮到走棋方越大越好」。
pub fn evaluate_for_side(board: &Board, w: &Weights, pst: &[[f64; 90]; 8], side: u8) -> i32 {
    let v = evaluate_red(board, w, pst);
    ((if side == RED { v } else { -v }) * 1000.0).round() as i32
}

/// 训练后裁剪权重：子力 [-20,200]、位置 [-10,10]，防止异常更新污染评估。
pub fn clamp_weights(w: &mut Weights) {
    for x in w.material.iter_mut() { *x = x.clamp(-20.0, 200.0); }
    for x in w.pst.iter_mut() { *x = x.clamp(-10.0, 10.0); }
}

/// 把线性权重与训练元信息序列化成前端可解析的 JSON；数组保留 4 位小数。
pub fn weights_to_json(w: &Weights, games: u32, win_rate: f64) -> String {
    let arr = |a: &[f64; 8]| -> String {
        a.iter().map(|x| format!("{:.4}", x)).collect::<Vec<_>>().join(",")
    };
    format!("{{\n  \"material\": [{}],\n  \"pst\": [{}],\n  \"meta\": {{\"games\": {}, \"baseline_win_rate\": {:.4}, \"algorithm\": \"actor-critic REINFORCE+TD\"}}\n}}\n",
        arr(&w.material), arr(&w.pst), games, win_rate)
}

// ---- NNUE ----

/// 将棋盘映射成 NNUE 稀疏特征。特征索引 = 棋子类型相对视角(0..14) × 90 + 格子(0..90)。
/// 己方 7 类占 0..7，对方 7 类占 7..14；黑方视角对行做镜像 9-row，使其与红方共用坐标系。
/// 返回 (红方视角活跃特征, 黑方视角活跃特征)。
pub fn nnue_active_features(board: &Board) -> (Vec<usize>, Vec<usize>) {
    let mut red: Vec<usize> = Vec::with_capacity(32);
    let mut black: Vec<usize> = Vec::with_capacity(32);
    for sq in 0..90usize {
        let p = board[sq];
        if p == EMPTY { continue; }
        let color = color_of(p);
        let ty = type_of(p) as usize; // 1..7
        let row = row_of(sq) as usize;
        let col = col_of(sq) as usize;
        let sq_red = row * 9 + col;              // 红方视角：原样
        let sq_black = (9 - row) * 9 + col;      // 黑方视角：行镜像
        let rel_red = if color == RED { ty - 1 } else { 7 + ty - 1 };
        let rel_black = if color == BLACK { ty - 1 } else { 7 + ty - 1 };
        red.push(rel_red * 90 + sq_red);
        black.push(rel_black * 90 + sq_black);
    }
    debug_assert!(red.iter().chain(black.iter()).all(|&f| f < FEATURES));
    (red, black)
}

/// 用 NNUE 网络评估棋盘，返回指定方视角分数（兵=1 单位）。
pub fn evaluate_nnue(board: &Board, side: u8, net: &Network) -> f32 {
    let (red, black) = nnue_active_features(board);
    let v = net.evaluate_active(&red, &black); // 红方视角
    if side == RED { v } else { -v }
}

/// 搜索用 NNUE 分数（centipawn 量级，与线性评估一致：×1000）。
pub fn evaluate_nnue_cp(board: &Board, side: u8, net: &Network) -> i32 {
    (evaluate_nnue(board, side, net) * 1000.0).round() as i32
}

/// 从权重 JSON 读取 NNUE 网络，失败返回 None
pub fn nnue_from_json(text: &str) -> Option<Network> { nnue::load_nnue(text) }

/// 从本项目生成的权重 JSON 中读取两个数组；解析失败时返回默认权重
pub fn weights_from_json(text: &str) -> Option<Weights> {
    let m = json_number_array("material", text)?;
    let p = json_number_array("pst", text)?;
    if m.len() != 8 || p.len() != 8 { return None; }
    let mut w = Weights { material: [0.0; 8], pst: [0.0; 8] };
    w.material.copy_from_slice(&m);
    w.pst.copy_from_slice(&p);
    Some(w)
}

/// 轻量 JSON 解析：定位 `"key"` 后紧跟的第一个 `[...]`，把其中可解析的浮点数收集成数组。
/// 不构建完整 JSON 树，仅供本项目自己生成的权重文件使用。
pub fn json_number_array(key: &str, text: &str) -> Option<Vec<f64>> {
    let pos = text.find(&format!("\"{}\"", key))?;
    let start = pos + text[pos..].find('[')? + 1;
    let end = start + text[start..].find(']')?;
    let list: Vec<f64> = text[start..end].split(',').filter_map(|s| s.trim().parse().ok()).collect();
    Some(list)
}
