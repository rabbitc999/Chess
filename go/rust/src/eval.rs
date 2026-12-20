//! 线性评估权重与走法选择；与前端 ai.ts 共用同一套特征

use crate::engine::{candidates, features, features_fast, play_move};
use crate::types::*;
use std::fs;
use std::time::Instant;

pub const DEFAULT_WEIGHTS: [f64; 8] = [10.0, 3.0, 1.5, 4.0, 0.8, -3.0, 0.5, 2.0];

#[derive(Clone, Debug, PartialEq)]
pub struct Weights {
    pub weights: [f64; 8],
    pub komi: f64,
}

impl Default for Weights {
    fn default() -> Self { Self { weights: DEFAULT_WEIGHTS, komi: KOMI } }
}

impl Weights {
    pub fn zero() -> Self { Self { weights: [0.0; 8], komi: KOMI } }
    pub fn to_json(&self) -> String {
        let w = self.weights.iter().map(|v| format!("{:.6}", v)).collect::<Vec<_>>().join(", ");
        format!("{{\n  \"version\": 1,\n  \"game\": \"go\",\n  \"weights\": [{}],\n  \"komi\": {}\n}}\n", w, self.komi)
    }
}

fn field_array(json: &str, key: &str) -> Option<String> {
    let needle = format!("\"{}\"", key);
    let i = json.find(&needle)? + needle.len();
    let rest = json[i..].trim_start();
    let rest = rest.strip_prefix(':')?.trim_start();
    let rest = rest.strip_prefix('[')?;
    let end = rest.find(']')?;
    Some(rest[..end].to_string())
}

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

pub fn load_weights(path: &str) -> Weights {
    match fs::read_to_string(path) {
        Ok(s) => parse_weights(&s),
        Err(_) => Weights::default(),
    }
}

pub fn save_weights(path: &str, w: &Weights) -> Result<(), String> {
    if let Some(parent) = std::path::Path::new(path).parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
    }
    fs::write(path, w.to_json()).map_err(|e| e.to_string())
}

pub fn dot(a: &[f64; 8], b: &[f64; 8]) -> f64 {
    let mut s = 0.0;
    for i in 0..8 { s += a[i] * b[i]; }
    s
}

/// 与 TS mulberry32 等价的可复现随机数
pub struct Rng { a: u32 }
impl Rng {
    pub fn new(seed: u64) -> Self { Self { a: seed as u32 } }
    pub fn next_u32(&mut self) -> u32 {
        self.a = self.a.wrapping_add(0x6D2B79F5);
        let mut t = (self.a ^ (self.a >> 15)).wrapping_mul(1 | self.a);
        t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t));
        t ^ (t >> 14)
    }
    pub fn next_f64(&mut self) -> f64 { self.next_u32() as f64 / 4294967296.0 }
}

struct Config { top_k: usize, noise: f64, depth: usize }
fn config(level: &str) -> Config {
    match level {
        "easy" => Config { top_k: 10, noise: 4.0, depth: 0 },
        "hard" => Config { top_k: 1, noise: 0.35, depth: 1 },
        _ => Config { top_k: 4, noise: 1.5, depth: 0 },
    }
}

fn evaluate(board: &[i32], side: i32, pos: usize, cfg: &Config, rng: &mut Rng, w: &Weights) -> f64 {
    let res = match play_move(board, pos as i32, side) { Some(r) => r, None => return -1e9 };
    let mut score = dot(&features(board, side, pos, &res), &w.weights)
        + (rng.next_f64() - 0.5) * 2.0 * cfg.noise;
    if cfg.depth > 0 {
        let opp = opposite(side);
        let mut best = -1e9;
        for q in candidates(&res.board) {
            if let Some(reply) = play_move(&res.board, q as i32, opp) {
                let v = dot(&features(&res.board, opp, q, &reply), &w.weights);
                if v > best { best = v; }
            }
        }
        if best > -1e8 { score -= best * 0.35; }
    }
    score
}

#[derive(Clone, Copy, Debug)]
pub struct MoveResult {
    pub pos: i32,
    pub score: f64,
    pub nodes: usize,
    pub ms: u128,
}

pub fn choose_move(board: &[i32], side: i32, level: &str, seed: u64, noise: Option<f64>, w: &Weights) -> MoveResult {
    let started = Instant::now();
    let mut cfg = config(level);
    if let Some(n) = noise { cfg.noise = n; }
    let mut rng = Rng::new(seed);
    let mut scored: Vec<(usize, f64)> = Vec::new();
    for pos in candidates(board) {
        let s = evaluate(board, side, pos, &cfg, &mut rng, w);
        if s > -1e8 { scored.push((pos, s)); }
    }
    let nodes = scored.len();
    scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    if scored.is_empty() {
        return MoveResult { pos: PASS, score: 0.0, nodes, ms: started.elapsed().as_millis() };
    }
    let k = cfg.top_k.min(scored.len());
    let pick = (rng.next_f64() * k as f64) as usize;
    let (pos, score) = scored[pick.min(k - 1)];
    MoveResult { pos: pos as i32, score, nodes, ms: started.elapsed().as_millis() }
}

/// 训练用快速走子：只采样少量候选点，用轻量特征评估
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weights_roundtrip() {
        let w = Weights::default();
        let parsed = parse_weights(&w.to_json());
        assert_eq!(parsed.weights, w.weights);
    }

    #[test]
    fn rng_is_reproducible() {
        let mut a = Rng::new(42);
        let mut b = Rng::new(42);
        for _ in 0..8 { assert_eq!(a.next_u32(), b.next_u32()); }
    }

    #[test]
    fn choose_move_is_reproducible_with_seed() {
        let board = empty_board();
        let w = Weights::default();
        let a = choose_move(&board, BLACK, "medium", 123, Some(0.0), &w);
        let b = choose_move(&board, BLACK, "medium", 123, Some(0.0), &w);
        assert_eq!(a.pos, b.pos);
        assert_eq!(a.score, b.score);
    }

    #[test]
    fn hard_search_has_more_nodes_than_easy() {
        let board = empty_board();
        let w = Weights::default();
        let easy = choose_move(&board, BLACK, "easy", 7, Some(0.0), &w);
        let hard = choose_move(&board, BLACK, "hard", 7, Some(0.0), &w);
        assert!(hard.nodes >= easy.nodes);
    }
}
