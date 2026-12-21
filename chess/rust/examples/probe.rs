use xiangqi_backend::engine::{do_move, initial_board, undo_move};
use xiangqi_backend::eval::{build_pst, default_weights, extract_features, Weights};
use xiangqi_backend::moves::{game_status, legal_moves};
use xiangqi_backend::search::Rng;
use xiangqi_backend::types::*;

/// 权重与 14 维红方视角特征的内积，用作走法采样的动作价值。
fn dot(w: &Weights, f: &[f64; 14]) -> f64 {
    (0..14).map(|i| f[i] * if i < 7 { w.material[i + 1] } else { w.pst[i - 6] }).sum()
}

/// 按 softmax(动作价值 / 温度) 采样一步：先试走所有合法着法计算特征，再撤销复原棋盘。
fn mv(board: &mut Board, side: u8, w: &Weights, pst: &[[f64; 90]; 8], t: f64, rng: &mut Rng) -> Option<Move> {
    let ms = legal_moves(board, side);
    if ms.is_empty() { return None; }
    let mut qs = Vec::new();
    for &m in &ms {
        let c = do_move(board, m);
        let f = extract_features(board, pst);
        let pf: [f64; 14] = std::array::from_fn(|i| if side == RED { f[i] } else { -f[i] });
        qs.push(dot(w, &pf));
        undo_move(board, m, c);
    }
    let max = qs.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let ws: Vec<f64> = qs.iter().map(|q| ((q - max) / t).exp()).collect();
    let tot: f64 = ws.iter().sum();
    let mut pick = (rng.next() as f64 / u64::MAX as f64) * tot;
    for (i, p) in ws.iter().enumerate() { pick -= p; if pick <= 0.0 { return Some(ms[i]); } }
    Some(*ms.last().unwrap())
}

/// 探针程序：用默认权重以低温度采样 200 局，统计红黑胜率与平均手数。
fn main() {
    let pst = build_pst();
    let w = default_weights();
    let mut rng = Rng::new(11);
    let (mut red, mut black, mut draw) = (0, 0, 0);
    let mut lens = Vec::new();
    for _ in 0..200 {
        let mut b = initial_board();
        let mut s = RED;
        let mut n = 0;
        for _ in 0..160 {
            if game_status(&mut b, s, 0).over { break; }
            match mv(&mut b, s, &w, &pst, 0.02, &mut rng) {
                Some(m) => { do_move(&mut b, m); s = opposite(s); n += 1; }
                None => break,
            }
        }
        let st = game_status(&mut b, s, 0);
        lens.push(n);
        match st.winner { Some(RED) => red += 1, Some(BLACK) => black += 1, None => draw += 1, _ => {} }
    }
    println!("红胜 {} 黑胜 {} 和棋 {} 平均步数 {:.1}",
        red, black, draw, lens.iter().sum::<usize>() as f64 / lens.len() as f64);
}
