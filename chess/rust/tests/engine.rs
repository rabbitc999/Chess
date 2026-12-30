use xiangqi_backend::engine::{do_move, from_fen, in_check, initial_board, to_fen, undo_move};
use xiangqi_backend::moves::{game_status, legal_moves, pseudo_moves};
use xiangqi_backend::txc::{choose_fc_move, fc_square_to_square, txc_evaluate, txc_from_board, txc_generate, txc_search};
use xiangqi_backend::types::*;

const START_FEN: &str = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w";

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
    let (b, side) = fen_board(START_FEN);
    let mut p = txc_from_board(&b, side);
    assert_eq!(txc_generate(&mut p).len(), 44);
    assert_eq!(txc_evaluate(&p), 0);
}

#[test]
/// 马腿被黑车占住时向上跳马非法，向下跳马仍可行。
fn horse_leg_block() {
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
    let (mut b, _) = fen_board("4k4/9/9/9/9/9/9/9/4R4/3K4 w");
    assert!(!in_check(&b, RED));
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
/// FC 坐标与项目 90 格坐标互转：红炮 h2(row7,col7) <-> FC file7 rank2。
fn fc_coordinate_conversion() {
    assert_eq!(fc_square_to_square(7 * 12 + 2), sq(7, 7) as usize);
    assert_eq!(fc_square_to_square(4 * 12 + 2), sq(7, 4) as usize);
    for col in 0..9u8 {
        for rank in 0..10u8 {
            let fc = col * 12 + rank;
            assert_eq!(fc_square_to_square(fc), rc(9 - rank as i32, col as i32));
        }
    }
}

#[test]
/// 修正版老头难度（4 层）基线：h2e2、score 0、17099 节点；原版 txc.exe 为 18644 节点。
fn fc_oldman_corrected_baseline() {
    let (b, side) = fen_board(START_FEN);
    let mut p = txc_from_board(&b, side);
    let r = txc_search(&mut p, 4);
    assert_eq!(r.best_move.from, 7 * 12 + 2);
    assert_eq!(r.best_move.to, 4 * 12 + 2);
    assert_eq!(r.score, 0);
    assert_eq!(r.depth, 4);
    assert_eq!(r.nodes, 17099);
}

#[test]
/// 1~3 层节点数基线不变；对外选点接口返回的项目坐标走法必须合法。
fn fc_difficulty_levels() {
    let expected = [(1, 10, 78), (2, 0, 459), (3, 10, 2762)];
    for (depth, score, nodes) in expected {
        let (b, side) = fen_board(START_FEN);
        let mut p = txc_from_board(&b, side);
        let r = txc_search(&mut p, depth);
        assert_eq!(r.score, score, "depth {}", depth);
        assert_eq!(r.nodes, nodes, "depth {}", depth);
    }
    let mut b = initial_board();
    for depth in [2, 3, 4] {
        let (mv, _, _) = choose_fc_move(&b, RED, depth).expect("开局应有走法");
        assert_eq!(mv.from, sq(7, 7));
        assert_eq!(mv.to, sq(7, 4));
        assert!(legal_moves(&mut b, RED).contains(&mv));
    }
}

#[test]
/// 战术检查：FC 引擎应吃掉白送的黑车，并能选择一步将死。
fn fc_engine_tactics() {
    let (b, side) = fen_board("4k4/9/9/9/9/R3r4/9/9/9/3K5 w");
    let (mv, _, _) = choose_fc_move(&b, side, 4).unwrap();
    assert_eq!(mv.from, sq(5, 0));
    assert_eq!(mv.to, sq(5, 4));

    let (mut b2, side2) = fen_board("R3k4/3R5/9/9/9/9/9/9/9/3K5 w");
    let mates: Vec<Move> = legal_moves(&mut b2, side2).into_iter().filter(|m| {
        let c = do_move(&mut b2, *m);
        let dead = legal_moves(&mut b2, opposite(side2)).is_empty();
        undo_move(&mut b2, *m, c);
        dead
    }).collect();
    assert!(!mates.is_empty());
    let (mv2, _, _) = choose_fc_move(&b2, side2, 4).unwrap();
    assert!(mates.contains(&mv2));
}
