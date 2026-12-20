use crate::types::*;

#[derive(Clone, Debug)]
pub struct Weights {
    pub material: [f64; 8],
    pub pst: [f64; 8],
}

pub fn default_weights() -> Weights {
    Weights {
        material: [0.0, 100.0, 2.0, 2.0, 4.5, 9.0, 4.5, 1.0],
        pst: [0.0, 0.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0],
    }
}

/// 红方视角位置表，黑方使用镜像行 (9-row)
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

pub fn evaluate_red(board: &Board, w: &Weights, pst: &[[f64; 90]; 8]) -> f64 {
    let f = extract_features(board, pst);
    let mut v = 0.0;
    for ty in 1..=7usize {
        v += w.material[ty] * f[ty - 1] + w.pst[ty] * f[7 + ty - 1];
    }
    v
}

pub fn evaluate_for_side(board: &Board, w: &Weights, pst: &[[f64; 90]; 8], side: u8) -> i32 {
    let v = evaluate_red(board, w, pst);
    ((if side == RED { v } else { -v }) * 1000.0).round() as i32
}

pub fn clamp_weights(w: &mut Weights) {
    for x in w.material.iter_mut() { *x = x.clamp(-20.0, 200.0); }
    for x in w.pst.iter_mut() { *x = x.clamp(-10.0, 10.0); }
}

pub fn weights_to_json(w: &Weights, games: u32, win_rate: f64) -> String {
    let arr = |a: &[f64; 8]| -> String {
        a.iter().map(|x| format!("{:.4}", x)).collect::<Vec<_>>().join(",")
    };
    format!("{{\n  \"material\": [{}],\n  \"pst\": [{}],\n  \"meta\": {{\"games\": {}, \"baseline_win_rate\": {:.4}, \"algorithm\": \"actor-critic REINFORCE+TD\"}}\n}}\n",
        arr(&w.material), arr(&w.pst), games, win_rate)
}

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

pub fn json_number_array(key: &str, text: &str) -> Option<Vec<f64>> {
    let pos = text.find(&format!("\"{}\"", key))?;
    let start = pos + text[pos..].find('[')? + 1;
    let end = start + text[start..].find(']')?;
    let list: Vec<f64> = text[start..end].split(',').filter_map(|s| s.trim().parse().ok()).collect();
    Some(list)
}
