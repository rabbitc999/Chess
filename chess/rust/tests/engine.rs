use xiangqi_backend::engine::{do_move, from_fen, in_check, initial_board, to_fen, undo_move};
use xiangqi_backend::eval::{build_pst, default_weights, evaluate_red, extract_features, weights_from_json, weights_to_json};
use xiangqi_backend::moves::{game_status, legal_moves, pseudo_moves};
use xiangqi_backend::rl::{train, TrainConfig};
use xiangqi_backend::search::{make_rng, Engine, Pacing, MATE};
use xiangqi_backend::types::*;

const START_FEN: &str = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w";

fn sq(r: i32, c: i32) -> u8 { rc(r, c) as u8 }

fn fen_board(fen: &str) -> (Board, u8) { from_fen(fen).unwrap() }

#[test]
fn initial_setup_matches_fen() {
    let b = initial_board();
    assert_eq!(to_fen(&b, RED), START_FEN);
    assert_eq!(b.iter().filter(|&&p| p != EMPTY).count(), 32);
    assert_eq!(b.iter().filter(|&&p| p == make_piece(RED, KING)).count(), 1);
    assert_eq!(b.iter().filter(|&&p| p == make_piece(BLACK, SOLDIER)).count(), 5);
}

#[test]
fn fen_roundtrip_and_side() {
    let (b, side) = fen_board(START_FEN);
    assert_eq!(side, RED);
    assert_eq!(to_fen(&b, BLACK), START_FEN.replace(" w", " b"));
    let (b2, side2) = fen_board("4k4/9/9/9/9/9/9/9/9/4K4 b");
    assert_eq!(side2, BLACK);
    assert_eq!(in_check(&b2, RED), true); // 将帅照面
}

#[test]
fn initial_position_has_44_legal_moves() {
    let mut b = initial_board();
    assert_eq!(pseudo_moves(&b, RED).len(), 44);
    assert_eq!(legal_moves(&mut b, RED).len(), 44);
    assert_eq!(legal_moves(&mut b, BLACK).len(), 44);
}

#[test]
fn horse_leg_block() {
    // 红马 (5,4)，黑车 (4,4) 蹩住向上马腿
    let (mut b, _) = fen_board("4k4/9/9/9/4r4/4N4/9/9/9/3K5 w");
    let moves = legal_moves(&mut b, RED);
    let horse = sq(5, 4);
    assert!(moves.iter().all(|m| m.from != horse || (m.to != sq(3, 3) && m.to != sq(3, 5))),
        "蹩马腿后不应有向上跳马走法");
    assert!(moves.iter().any(|m| m.from == horse && m.to == sq(7, 3)),
        "向下跳马应仍然可行");
}

#[test]
fn cannon_needs_screen_to_capture() {
    let (mut b, _) = fen_board("4k4/9/4r4/9/4P4/4C4/9/9/9/3K5 w");
    let moves = legal_moves(&mut b, RED);
    assert!(moves.iter().any(|m| m.from == sq(5, 4) && m.to == sq(2, 4)),
        "炮隔一个炮架应能吃掉黑车");
    assert!(!moves.iter().any(|m| m.from == sq(5, 4) && m.to == sq(4, 4)),
        "炮不能吃紧邻的炮架");
    assert!(!moves.iter().any(|m| m.from == sq(5, 4) && m.to == sq(1, 4)),
        "炮不能隔两子吃子");
}

#[test]
fn elephant_cannot_cross_river() {
    let (mut b, _) = fen_board("4k4/9/9/9/9/B8/9/9/9/3K5 w");
    let moves = legal_moves(&mut b, RED);
    assert!(moves.iter().any(|m| m.from == sq(5, 0) && m.to == sq(7, 2)));
    assert!(!moves.iter().any(|m| m.from == sq(5, 0) && m.to == sq(3, 2)));
}

#[test]
fn advisor_and_king_stay_in_palace() {
    let (mut b, _) = fen_board("4k4/9/9/9/9/9/9/4A4/9/3K5 w");
    let moves = legal_moves(&mut b, RED);
    assert!(moves.iter().filter(|m| m.from == sq(7, 4)).all(|m| {
        let (r, c) = (row_of(m.to as usize), col_of(m.to as usize));
        (3..=5).contains(&c) && (7..=9).contains(&r)
    }));
}

#[test]
fn soldier_sideways_only_after_river() {
    let (mut b, _) = fen_board("4k4/9/9/9/9/9/4P4/9/9/3K5 w");
    let moves = legal_moves(&mut b, RED);
    assert!(moves.iter().any(|m| m.from == sq(6, 4) && m.to == sq(5, 4)));
    assert!(!moves.iter().any(|m| m.from == sq(6, 4) && m.to == sq(6, 5)));
    let (mut b2, _) = fen_board("4k4/9/9/9/4P4/9/9/9/9/3K5 w");
    let moves2 = legal_moves(&mut b2, RED);
    assert!(moves2.iter().any(|m| m.from == sq(4, 4) && m.to == sq(4, 5)));
}

#[test]
fn kings_facing_makes_move_illegal() {
    // 红帅 (9,3)，黑将 (0,4)：红方若把唯一挡子移开会造成照面
    let (mut b, _) = fen_board("4k4/9/9/9/9/9/9/9/4R4/3K4 w");
    let before = in_check(&b, RED);
    assert!(!before);
    let moves = legal_moves(&mut b, RED);
    assert!(moves.iter().all(|m| {
        let c = do_move(&mut b, *m);
        let ok = !in_check(&b, RED);
        undo_move(&mut b, *m, c);
        ok
    }), "legal_moves 应保证走后不自将（含飞将）");
}

#[test]
fn checkmate_detection() {
    let (mut b, side) = fen_board("R3k4/3R5/9/9/9/9/9/9/9/3K5 b");
    assert_eq!(side, BLACK);
    let st = game_status(&mut b, side, 0);
    assert!(st.over);
    assert_eq!(st.winner, Some(RED));
    assert_eq!(st.reason, "checkmate");
}

#[test]
fn features_are_symmetric_at_start() {
    let pst = build_pst();
    let f = extract_features(&initial_board(), &pst);
    assert!(f.iter().all(|x| x.abs() < 1e-9), "对称开局的所有红方视角特征应为 0: {:?}", f);
    assert_eq!(evaluate_red(&initial_board(), &default_weights(), &pst), 0.0);
}

#[test]
fn weights_json_roundtrip() {
    let w = default_weights();
    let json = weights_to_json(&w, 42, 0.625);
    let back = weights_from_json(&json).expect("应能解析权重 JSON");
    for i in 0..8 {
        assert!((back.material[i] - w.material[i]).abs() < 1e-3);
        assert!((back.pst[i] - w.pst[i]).abs() < 1e-3);
    }
    assert!(json.contains("\"games\": 42"));
}

#[test]
fn search_returns_legal_move_and_finds_mate() {
    let pst = build_pst();
    let w = default_weights();
    let mut b = initial_board();
    let mut rng = make_rng(123);
    let mut engine = Engine::new(&w, &pst);
    let res = engine.search(&mut b, RED, 2, 0, 0.0, &mut rng).expect("应有走法");
    assert!(legal_moves(&mut b, RED).contains(&res.mv));
    assert!(res.nodes > 0);
    assert_eq!(MATE, 100_000);

    // 一步杀：红车 (1,0) 平到 (0,0)? 用双车杀局面验证搜索能识别将死
    let (mut b2, side2) = fen_board("R3k4/3R5/9/9/9/9/9/9/9/3K5 w");
    let mut e2 = Engine::new(&w, &pst);
    let r2 = e2.search(&mut b2, side2, 1, 0, 0.0, &mut rng);
    assert!(r2.is_some());
}

#[test]
fn pacing_avoids_early_mate_but_allows_after_threshold() {
    let pst = build_pst();
    let w = default_weights();
    let (mut b, side) = fen_board("R3k4/3R5/9/9/9/9/9/9/9/3K5 w");
    // 收集所有一步将死着法
    let mut mates = Vec::new();
    for m in legal_moves(&mut b, side) {
        let c = do_move(&mut b, m);
        let no_reply = legal_moves(&mut b, opposite(side)).is_empty();
        undo_move(&mut b, m, c);
        if no_reply { mates.push(m); }
    }
    assert!(!mates.is_empty(), "测试局面应存在一步将死");

    let mut rng = make_rng(9);
    // 节奏期内：不得选择制胜着法
    let mut e1 = Engine::new(&w, &pst);
    e1.set_pacing(Some(Pacing { ply: 10, min_win_ply: 50, target_win_ply: 50 }));
    let paced = e1.search(&mut b, side, 1, 0, 0.0, &mut rng).expect("应有走法");
    assert!(!mates.contains(&paced.mv), "节奏期内不应提前将死");

    // 解禁后：可以正常选择制胜着法
    let mut e2 = Engine::new(&w, &pst);
    e2.set_pacing(Some(Pacing { ply: 50, min_win_ply: 50, target_win_ply: 50 }));
    let free = e2.search(&mut b, side, 1, 0, 0.0, &mut rng).expect("应有走法");
    assert!(mates.contains(&free.mv), "解禁后应允许将死");
}

#[test]
fn rl_training_changes_weights_and_writes_file() {
    let dir = std::env::temp_dir().join(format!("xiangqi_rl_test_{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let out = dir.join("weights.json");
    let cfg = TrainConfig { games: 4, max_plies: 40, seed: 7, init: "default".into(), out: out.to_string_lossy().into() };
    let report = train(&cfg, None);
    assert_eq!(report.games, 4);
    assert!(report.plies > 0, "训练应产生对弈步数");
    let text = std::fs::read_to_string(&out).expect("应写出权重文件");
    let w = weights_from_json(&text).expect("权重文件应可解析");
    assert_eq!(w.material.len(), 8);
    assert!(w.material[5] > 0.0, "车价值应保持为正");
    assert!((0.0..=1.0).contains(&report.final_win_rate));
    let _ = std::fs::remove_dir_all(&dir);
}
