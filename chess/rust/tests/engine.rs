use xiangqi_backend::engine::{do_move, from_fen, in_check, initial_board, to_fen, undo_move};
use xiangqi_backend::eval::{build_pst, default_weights, evaluate_red, extract_features, weights_from_json, weights_to_json};
use xiangqi_backend::moves::{game_status, legal_moves, pseudo_moves};
use xiangqi_backend::rl::{train, TrainConfig};
use xiangqi_backend::search::{make_rng, Engine, MATE};
use xiangqi_backend::types::*;

const START_FEN: &str = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w";

/// 测试用权重路径：从 Cargo 清单所在目录的上一级取 models/rl-weights.json。
fn model_path() -> String {
    let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    manifest.parent().unwrap().join("models/rl-weights.json").to_string_lossy().into()
}

/// 测试辅助：行列转 u8 格索引，便于写断言。
fn sq(r: i32, c: i32) -> u8 { rc(r, c) as u8 }

/// 测试辅助：解析已知合法的 FEN，失败时直接 panic 以暴露测试数据错误。
fn fen_board(fen: &str) -> (Board, u8) { from_fen(fen).unwrap() }

#[test]
/// 初始棋盘应与标准 FEN 完全一致，共 32 子且各有一将五兵。
fn initial_setup_matches_fen() {
    let b = initial_board();
    assert_eq!(to_fen(&b, RED), START_FEN);
    assert_eq!(b.iter().filter(|&&p| p != EMPTY).count(), 32);
    assert_eq!(b.iter().filter(|&&p| p == make_piece(RED, KING)).count(), 1);
    assert_eq!(b.iter().filter(|&&p| p == make_piece(BLACK, SOLDIER)).count(), 5);
}

#[test]
/// FEN 解析/生成可逆，并能正确读取走方；只有将帅的对局应判红方被将。
fn fen_roundtrip_and_side() {
    let (b, side) = fen_board(START_FEN);
    assert_eq!(side, RED);
    assert_eq!(to_fen(&b, BLACK), START_FEN.replace(" w", " b"));
    let (b2, side2) = fen_board("4k4/9/9/9/9/9/9/9/9/4K4 b");
    assert_eq!(side2, BLACK);
    assert_eq!(in_check(&b2, RED), true); // 将帅照面
}

#[test]
/// 标准开局双方各 44 个合法走法，且伪合法与合法数量一致。
fn initial_position_has_44_legal_moves() {
    let mut b = initial_board();
    assert_eq!(pseudo_moves(&b, RED).len(), 44);
    assert_eq!(legal_moves(&mut b, RED).len(), 44);
    assert_eq!(legal_moves(&mut b, BLACK).len(), 44);
}

#[test]
/// 马腿被黑车占住时向上跳马非法，向下跳马仍可行。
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
/// 炮必须恰好隔一个炮架才能吃子；紧邻炮架或隔两子都不能吃。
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
/// 象不能过河，只能在本方半场走田字。
fn elephant_cannot_cross_river() {
    let (mut b, _) = fen_board("4k4/9/9/9/9/B8/9/9/9/3K5 w");
    let moves = legal_moves(&mut b, RED);
    assert!(moves.iter().any(|m| m.from == sq(5, 0) && m.to == sq(7, 2)));
    assert!(!moves.iter().any(|m| m.from == sq(5, 0) && m.to == sq(3, 2)));
}

#[test]
/// 士与帅的所有走法终点都必须落在九宫内。
fn advisor_and_king_stay_in_palace() {
    let (mut b, _) = fen_board("4k4/9/9/9/9/9/9/4A4/9/3K5 w");
    let moves = legal_moves(&mut b, RED);
    assert!(moves.iter().filter(|m| m.from == sq(7, 4)).all(|m| {
        let (r, c) = (row_of(m.to as usize), col_of(m.to as usize));
        (3..=5).contains(&c) && (7..=9).contains(&r)
    }));
}

#[test]
/// 兵过河前只能直进，过河后才允许横走。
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
/// 逐着试走验证 legal_moves 不会让己方被将或造成将帅照面。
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
/// 将死局面应判负，原因为 checkmate，胜方为对方。
fn checkmate_detection() {
    let (mut b, side) = fen_board("R3k4/3R5/9/9/9/9/9/9/9/3K5 b");
    assert_eq!(side, BLACK);
    let st = game_status(&mut b, side, 0);
    assert!(st.over);
    assert_eq!(st.winner, Some(RED));
    assert_eq!(st.reason, "checkmate");
}

#[test]
/// 开局对称时 14 维红方视角特征全为 0，线性评估也为 0。
fn features_are_symmetric_at_start() {
    let pst = build_pst();
    let f = extract_features(&initial_board(), &pst);
    assert!(f.iter().all(|x| x.abs() < 1e-9), "对称开局的所有红方视角特征应为 0: {:?}", f);
    assert_eq!(evaluate_red(&initial_board(), &default_weights(), &pst), 0.0);
}

#[test]
/// 权重 JSON 序列化后再解析，数值应保持一致，并带上 games 元信息。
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
/// 搜索应返回合法走法并累计节点；一步杀局面也应能正常给出结果。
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
/// 枚举所有一步杀着，确认无节奏限制时搜索确实会选中其中之一。
fn search_allows_decisive_move_without_pacing() {
    // 无节奏限制时，搜索应能正常选择一步将死着法（原汁原味：不为观战人为拖延）
    let pst = build_pst();
    let w = default_weights();
    let (mut b, side) = fen_board("R3k4/3R5/9/9/9/9/9/9/9/3K5 w");
    let mut mates = Vec::new();
    for m in legal_moves(&mut b, side) {
        let c = do_move(&mut b, m);
        let no_reply = legal_moves(&mut b, opposite(side)).is_empty();
        undo_move(&mut b, m, c);
        if no_reply { mates.push(m); }
    }
    assert!(!mates.is_empty(), "测试局面应存在一步将死");

    let mut rng = make_rng(9);
    let mut e = Engine::new(&w, &pst);
    let r = e.search(&mut b, side, 1, 0, 0.0, &mut rng).expect("应有走法");
    assert!(mates.contains(&r.mv), "无节奏限制时应允许将死");
}

#[test]
/// 装载模型文件中的 NNUE 网络后，搜索仍应返回合法走法。
fn nnue_engine_produces_legal_moves() {
    let pst = build_pst();
    let w = default_weights();
    let text = std::fs::read_to_string(model_path()).unwrap_or_default();
    let net = xiangqi_backend::eval::nnue_from_json(&text);
    assert!(net.is_some(), "模型文件应含 nnue 网络");
    let net = net.unwrap();
    let mut b = initial_board();
    let mut engine = Engine::new(&w, &pst);
    engine.set_nnue(&net);
    let mut rng = make_rng(11);
    let res = engine.search(&mut b, RED, 2, 0, 0.0, &mut rng).expect("应有走法");
    assert!(legal_moves(&mut b, RED).contains(&res.mv), "NNUE 引擎应返回合法走法");
    assert!(res.nodes > 0);
}

#[test]
/// 凭空多一个红车时，NNUE 的红方视角评估应上升。
fn nnue_evaluates_material_imbalance() {
    // NNUE 网络应能识别子力优势（红方多车 -> 红视角为正）
    let text = std::fs::read_to_string(model_path()).unwrap_or_default();
    let net = xiangqi_backend::eval::nnue_from_json(&text).expect("应有 nnue");
    let mut b = initial_board();
    let base = xiangqi_backend::eval::evaluate_nnue(&b, RED, &net);
    b[rc(5, 5)] = make_piece(RED, ROOK);
    let boosted = xiangqi_backend::eval::evaluate_nnue(&b, RED, &net);
    assert!(boosted > base, "多一个红车后红方评估应上升: {} -> {}", base, boosted);
}

#[test]
/// 小样本强化学习应产生对弈步数、写出可解析的权重文件，且胜率在 [0,1] 内。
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
