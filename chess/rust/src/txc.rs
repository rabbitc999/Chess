//! FC《中国象棋 [TXC]》1991 原版 AI 引擎的 Rust 移植与缺陷修正版。
//! 算法与数值表来自 eric-wen-dev-it/txc-chess-engine（MIT 许可）对 ROM 的逆向还原，
//! 原版棋力计算入口为 CPU $8597，菜单档位 2/3/4 对应小孩/大人/老头。
//! 修正了原版汇编的三处遗留缺陷：$A23C 未先置进位的 SBC、$B1BC/$B544 误用格号作为
//! ordering_index、memset 清零使 NO_MOVE 与合法格 0 混淆。因此搜索节点数不再与原版逐节点一致。
//! 与前端 src/txc.ts 使用同一套逻辑，确保前后端棋力一致。

use crate::engine::to_fen;
use crate::moves::legal_moves;
use crate::txc_tables::*;
use crate::types::*;

pub const FC_RED: u8 = 16;
pub const FC_BLACK: u8 = 32;

/// 棋子类别编号，对应棋子 ID 低 4 位的分组。
const KING: i32 = 0;
const ROOK: i32 = 1;
const CANNON: i32 = 2;
const HORSE: i32 = 3;
const ADVISOR: i32 = 4;
const ELEPHANT: i32 = 5;
const PAWN: i32 = 6;

/// 走法排序类别，决定回退筛选与杀手着法过滤的适用范围。
const QUIET_MOVE: i32 = 0;
const NORMAL_MOVE: i32 = 1;
const CAPTURE_MOVE: i32 = 2;
const PRINCIPAL_VARIATION_MOVE: i32 = 3;

const ZERO_SCORE_OFFSET: i32 = 32768;
const SIDE_FLIP: u8 = 0x30;
const MAX_LEGAL_MOVES: usize = 80;
const MAX_SEARCH_PLY: usize = 12;
const MAX_PRINCIPAL_VARIATION_PLY: usize = 8;

/// 空着法：起止格均不可达，用于区分「无着法」与起点格 0。
const NO_MOVE: TxcMove = TxcMove { from: 255, to: 255 };

/// 原版着法：起点/终点为 file * 12 + rank（红方底线 rank = 0，每列 2 个边界格）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TxcMove { pub from: u8, pub to: u8 }

#[derive(Clone, Copy, Debug)]
pub struct PastMove { pub mv: TxcMove, pub captured_piece: u8 }

#[derive(Clone, Debug)]
pub struct TxcPosition {
    /// FC 的 108 格棋盘（file * 12 + rank，每列含 2 个边界格）；255 表示不可达格。
    pub board: [u8; 256],
    /// 32 个原始棋子 ID（16~47）的所在格；255 表示已被吃。
    pub square_of_piece: [u8; 48],
    /// 当前行棋方：16 红 / 32 黑。
    pub side_to_move: u8,
    /// 红方减黑方的静态位置分（原版 $8000 为零点的无符号偏移另计）。
    pub score: i32,
    /// 最近两手着法，用于回退着法筛选。
    pub recent_moves: [PastMove; 2],
}

#[derive(Clone, Copy)]
pub struct TxcUndo {
    pub mv: TxcMove,
    pub moved_piece: u8,
    pub captured_piece: u8,
    pub score: i32,
    pub recent_moves: [PastMove; 2],
}

#[derive(Clone, Copy, Debug)]
pub struct TxcResult { pub best_move: TxcMove, pub score: i32, pub depth: i32, pub nodes: u64 }

#[inline]
fn valid(square: i32) -> bool { (0..108).contains(&square) && square % 12 < 10 }
#[inline]
fn same(left: TxcMove, right: TxcMove) -> bool { left.from == right.from && left.to == right.to }
/// 把 0~255 的字节按有符号 8 位解释，用于取得原版步进方向。
#[inline]
fn signed8(value: u8) -> i32 { if value & 0x80 != 0 { value as i32 - 256 } else { value as i32 } }
/// 原版以 $8000 为零点、红求大黑求小，故按行棋方比较 16 位分值。
#[inline]
fn better(side_to_move: u8, candidate: u16, current: u16) -> bool {
    if side_to_move == FC_RED { candidate > current } else { candidate < current }
}
#[inline]
fn reaches(side_to_move: u8, candidate: u16, threshold: u16) -> bool {
    if side_to_move == FC_RED { candidate >= threshold } else { candidate <= threshold }
}

/// 棋子 ID 低 4 位对应的类别：0 将、1~2 车、3~4 炮、5~6 马、7~8 士、9~10 象、11~15 兵。
#[inline]
fn kind(piece_id: u8) -> i32 {
    match piece_id & 15 {
        0 => KING, 1..=2 => ROOK, 3..=4 => CANNON, 5..=6 => HORSE,
        7..=8 => ADVISOR, 9..=10 => ELEPHANT, _ => PAWN,
    }
}

/// 检查车或将帅直线路径上是否无子阻挡（两将照面时也走此路径）。
#[inline]
fn is_clear_path(position: &TxcPosition, from_square: i32, to_square: i32, step_delta: i32) -> bool {
    let mut cursor = to_square - step_delta;
    while cursor != from_square {
        if !valid(cursor) || position.board[cursor as usize] != 0 { return false; }
        cursor -= step_delta;
    }
    true
}

/// $8886：按 32 个原始棋子 ID 累加位置评分表，红方加、黑方减。
pub fn txc_evaluate(position: &TxcPosition) -> i32 {
    let mut total_score = 0;
    for piece_id in 16..48usize {
        let square = position.square_of_piece[piece_id] as i32;
        if valid(square) {
            total_score += (if piece_id < 32 { 1 } else { -1 })
                * piece_square[piece_id - 16][square as usize] as i32;
        }
    }
    total_score
}

/// $8049-$80FE：原版表格驱动的伪合法走法判定，含蹩马腿、塞象眼、炮架与九宫限制。
pub fn txc_pseudo(position: &TxcPosition, from_square: i32, to_square: i32) -> bool {
    if !valid(from_square) || !valid(to_square) { return false; }
    let moving_piece = position.board[from_square as usize];
    let captured_piece = position.board[to_square as usize];
    if moving_piece < 16 || moving_piece >= 48 || (moving_piece & captured_piece & SIDE_FLIP) != 0 {
        return false;
    }
    let square_delta = ((to_square - from_square) & 0xff) as usize;
    if piece_mask[(moving_piece - 16) as usize] & delta_mask[square_delta] != 0 { return false; }
    let step_delta = signed8(step_table[square_delta]);
    match kind(moving_piece) {
        KING => {
            if captured_piece != (moving_piece ^ SIDE_FLIP) {
                return square_mask[to_square as usize] & (if moving_piece < 32 { 1 } else { 16 }) == 0;
            }
            // 两将照面时可直吃对方将帅
            is_clear_path(position, from_square, to_square, step_delta)
        }
        ROOK => is_clear_path(position, from_square, to_square, step_delta),
        CANNON => {
            let mut screen_count = 0;
            let mut cursor = to_square - step_delta;
            while cursor != from_square {
                if !valid(cursor) { return false; }
                if position.board[cursor as usize] != 0 { screen_count += 1; }
                cursor -= step_delta;
            }
            screen_count == i32::from(captured_piece != 0)
        }
        HORSE => position.board[((from_square + step_delta) & 0xff) as usize] == 0,
        ADVISOR => destination_mask[to_square as usize] & 16 == 0,
        ELEPHANT => destination_mask[to_square as usize] & 32 == 0
            && position.board[((from_square + step_delta) & 0xff) as usize] == 0,
        _ => destination_mask[to_square as usize] & (if moving_piece < 32 { 64 } else { 128 }) == 0,
    }
}

/// $8555：检查己方将帅是否被对方任一棋子攻击（含飞将）。
pub fn txc_in_check(position: &TxcPosition, side_to_move: u8) -> bool {
    let king_square = position.square_of_piece[side_to_move as usize] as i32;
    if !valid(king_square) { return true; }
    let opponent_side = side_to_move ^ SIDE_FLIP;
    for piece_id in opponent_side..opponent_side + 16 {
        let from_square = position.square_of_piece[piece_id as usize] as i32;
        if valid(from_square) && txc_pseudo(position, from_square, king_square) { return true; }
    }
    false
}

/// $B89C/$B97E：增量维护位置分、吃子与撤销，保留原版按行棋方选符号的行为。
pub fn txc_make(position: &mut TxcPosition, mv: TxcMove) -> TxcUndo {
    let moving_piece = position.board[mv.from as usize];
    let captured_piece = position.board[mv.to as usize];
    let score_sign = if position.side_to_move == FC_RED { 1 } else { -1 };
    let undo = TxcUndo {
        mv, moved_piece: moving_piece, captured_piece,
        score: position.score, recent_moves: position.recent_moves,
    };
    position.recent_moves[0] = position.recent_moves[1];
    position.recent_moves[1] = PastMove { mv, captured_piece };
    if moving_piece >= 16 && moving_piece < 48 {
        position.score += score_sign * (
            piece_square[(moving_piece - 16) as usize][mv.to as usize] as i32
            - piece_square[(moving_piece - 16) as usize][mv.from as usize] as i32
        );
    }
    if captured_piece >= 16 && captured_piece < 48 {
        position.score += score_sign * piece_square[(captured_piece - 16) as usize][mv.to as usize] as i32;
        position.square_of_piece[captured_piece as usize] = 255;
    }
    position.board[mv.to as usize] = moving_piece;
    position.board[mv.from as usize] = 0;
    if moving_piece >= 16 && moving_piece < 48 { position.square_of_piece[moving_piece as usize] = mv.to; }
    position.side_to_move ^= SIDE_FLIP;
    undo
}

pub fn txc_unmake(position: &mut TxcPosition, undo: &TxcUndo) {
    position.side_to_move ^= SIDE_FLIP;
    position.score = undo.score;
    position.recent_moves = undo.recent_moves;
    position.board[undo.mv.from as usize] = undo.moved_piece;
    position.board[undo.mv.to as usize] = undo.captured_piece;
    if undo.moved_piece >= 16 && undo.moved_piece < 48 {
        position.square_of_piece[undo.moved_piece as usize] = undo.mv.from;
    }
    if undo.captured_piece >= 16 && undo.captured_piece < 48 {
        position.square_of_piece[undo.captured_piece as usize] = undo.mv.to;
    }
}

/// $8701：按原版棋子与方向顺序生成合法着法，含直接吃将捷径与 80 着上限。
pub fn txc_generate(position: &mut TxcPosition) -> Vec<TxcMove> {
    let mut legal_moves_list = Vec::with_capacity(MAX_LEGAL_MOVES);
    let side_to_move = position.side_to_move;
    let opponent_side = side_to_move ^ SIDE_FLIP;
    if !valid(position.square_of_piece[side_to_move as usize] as i32) { return legal_moves_list; }
    for piece_id in side_to_move..side_to_move + 16 {
        let from_square = position.square_of_piece[piece_id as usize] as i32;
        let king_square = position.square_of_piece[opponent_side as usize] as i32;
        if txc_pseudo(position, from_square, king_square) {
            return vec![TxcMove { from: from_square as u8, to: king_square as u8 }];
        }
    }
    for piece_id in side_to_move..side_to_move + 16 {
        let from_square = position.square_of_piece[piece_id as usize] as i32;
        if !valid(from_square) { continue; }
        let mut direction_index_value = direction_index[(piece_id - 16) as usize] as usize;
        while directions[direction_index_value] != 0 {
            let step_delta = signed8(directions[direction_index_value]);
            let mut to_square = from_square;
            loop {
                to_square += step_delta;
                if !valid(to_square) { break; }
                if txc_pseudo(position, from_square, to_square) {
                    let mv = TxcMove { from: from_square as u8, to: to_square as u8 };
                    let undo = txc_make(position, mv);
                    let is_legal = !txc_in_check(position, side_to_move);
                    txc_unmake(position, &undo);
                    if is_legal {
                        legal_moves_list.push(mv);
                        if legal_moves_list.len() == MAX_LEGAL_MOVES { return legal_moves_list; }
                    }
                }
                if !(kind(piece_id) == ROOK || kind(piece_id) == CANNON) { break; }
            }
            direction_index_value += 1;
        }
    }
    legal_moves_list
}

/// 解析 FEN 到 FC 的 108 格棋盘；同类棋子按从右往左分配原始 ID（$E1FD）。
pub fn txc_from_fen(fen: &str) -> TxcPosition {
    let mut position = TxcPosition {
        board: [255; 256],
        square_of_piece: [255; 48],
        side_to_move: FC_RED,
        score: 0,
        // 修正 memset 清零缺陷：初始着法置为 NO_MOVE，避免格 0 被当作有效着法参与回退判定
        recent_moves: [PastMove { mv: NO_MOVE, captured_piece: 0 }; 2],
    };
    for file in 0..9 { for rank in 0..10 { position.board[file * 12 + rank] = 0; } }
    let mut piece_counts = [[0usize; 7]; 2];
    let kind_base_ids = [0usize, 1, 3, 5, 7, 9, 11];
    let kind_limits = [1usize, 2, 2, 2, 2, 2, 5];
    let fen_parts: Vec<&str> = fen.trim().split_whitespace().collect();
    assert_eq!(fen_parts[0].split('/').count(), 10, "FEN 应有 10 行");
    let mut file = 0i32;
    for (row, row_text) in fen_parts[0].split('/').enumerate() {
        for character in row_text.chars() {
            if let Some(empty_count) = character.to_digit(10) {
                file += empty_count as i32;
                assert!(file <= 9, "FEN 行过长");
                continue;
            }
            let uppercase = character.to_ascii_uppercase();
            let piece_kind = match uppercase {
                'K' => KING, 'R' => ROOK, 'C' => CANNON, 'N' | 'H' => HORSE,
                'A' => ADVISOR, 'B' | 'E' => ELEPHANT, 'P' => PAWN,
                _ => panic!("非法 FEN 字符 {}", character),
            } as usize;
            let team_index: usize = if character.is_ascii_lowercase() { 1 } else { 0 };
            assert!(file < 9 && piece_counts[team_index][piece_kind] < kind_limits[piece_kind],
                "FEN 棋子数量非法");
            let piece_id = 16 + team_index * 16 + kind_base_ids[piece_kind]
                + piece_counts[team_index][piece_kind];
            piece_counts[team_index][piece_kind] += 1;
            let square = (file * 12 + (9 - row as i32)) as usize;
            position.board[square] = piece_id as u8;
            position.square_of_piece[piece_id] = square as u8;
            file += 1;
        }
        assert_eq!(file, 9, "FEN 行长度错误");
        file = 0;
    }
    position.side_to_move = if fen_parts.get(1).copied() == Some("b") { FC_BLACK } else { FC_RED };
    // 同类棋子原始 ID 从右往左编号，使棋子 ID 与走法生成顺序一致
    let initial_squares = position.square_of_piece;
    for team_index in 0..2 {
        for piece_kind in 0..7 {
            let count = piece_counts[team_index][piece_kind];
            for n in 0..count {
                let piece_id = 16 + team_index * 16 + kind_base_ids[piece_kind] + n;
                let original_id = 16 + team_index * 16 + kind_base_ids[piece_kind] + count - 1 - n;
                position.square_of_piece[piece_id] = initial_squares[original_id];
                position.board[position.square_of_piece[piece_id] as usize] = piece_id as u8;
            }
        }
    }
    position.score = txc_evaluate(&position);
    position
}

/// 从本项目 90 格棋盘构造原版局面。
pub fn txc_from_board(board: &Board, side: u8) -> TxcPosition { txc_from_fen(&to_fen(board, side)) }

// ---- 原版搜索核心：$8597-$B89A ----

/// 搜索过程的工作状态，索引均为当前搜索层 ply。
struct Search<'a> {
    position: &'a mut TxcPosition,
    /// 各层的 alpha 窗口边界（16 位无符号分值）。
    alpha_bounds: [u16; 14],
    /// 各层目前找到的最佳分值。
    best_values: [u16; 14],
    /// 各层的主变化着法序列。
    principal_variations: [[TxcMove; 9]; MAX_PRINCIPAL_VARIATION_PLY],
    /// 各层已试过的着法，用于避免重复搜索。
    tried_moves: [TxcMove; MAX_PRINCIPAL_VARIATION_PLY],
    /// 各层的双杀手着法。
    killer_moves: [[TxcMove; 2]; MAX_PRINCIPAL_VARIATION_PLY],
    /// 最近着法记录；move_history[ply + 2] 是 ply 处所走的着法。
    move_history: [PastMove; 15],
    /// 各层的走法排序阶段标记。
    stage: [i8; 14],
    /// 是否优先试探上一轮主变化。
    follow_principal_variation: bool,
    /// 已访问的搜索节点数。
    nodes: u64,
}

impl<'a> Search<'a> {
    fn new(position: &'a mut TxcPosition) -> Self {
        let empty_history = PastMove { mv: NO_MOVE, captured_piece: 0 };
        let mut state = Search {
            position,
            alpha_bounds: [0; 14],
            best_values: [0; 14],
            principal_variations: [[NO_MOVE; 9]; MAX_PRINCIPAL_VARIATION_PLY],
            tried_moves: [NO_MOVE; MAX_PRINCIPAL_VARIATION_PLY],
            killer_moves: [[NO_MOVE; 2]; MAX_PRINCIPAL_VARIATION_PLY],
            move_history: [empty_history; 15],
            stage: [0; 14],
            follow_principal_variation: false,
            nodes: 0,
        };
        let recent_moves = state.position.recent_moves;
        for i in 0..2 { state.move_history[i] = recent_moves[i]; }
        state
    }

    #[inline]
    fn evaluation(&self) -> u16 { (self.position.score + ZERO_SCORE_OFFSET) as u16 }

    /// 重置根节点的初始窗口，红方求大、黑方求小。
    fn reset_bounds(&mut self, side_to_move: u8) {
        self.alpha_bounds[1] = if side_to_move == FC_RED { 0x0f00 } else { 0xf100 };
        self.alpha_bounds[0] = if side_to_move == FC_RED { 0xf100 } else { 0x0f00 };
    }

    /// $B1FB/$B583：两层回退着法筛选，返回「是否剪枝」与用于排序的层索引。
    fn check_reversal(&mut self, side_to_move: u8, ply: usize, mv: TxcMove) -> (bool, usize) {
        let previous_move = self.move_history[ply];
        let last_move = self.move_history[ply + 1];
        let position = &mut *self.position;
        if mv.from != previous_move.mv.to || mv.to != previous_move.mv.from
            || previous_move.captured_piece != 0 || last_move.captured_piece != 0 {
            return (false, ply);
        }
        let last_piece = position.board[last_move.mv.to as usize];
        if last_piece < 16 || last_piece >= 48 { return (false, ply); }
        let mask = piece_mask[(last_piece - 16) as usize] & 0xc8;
        if mask != 0 && mask & 0x80 == 0 {
            let move_delta = ((last_move.mv.to as i32 - last_move.mv.from as i32) & 0xff) as u8;
            if move_delta == if side_to_move == FC_RED { 1 } else { 255 } { return (false, ply); }
        } else if mask & 0x80 != 0 {
            let step_delta = signed8(
                step_table[((last_move.mv.from as i32 - last_move.mv.to as i32) & 0xff) as usize],
            );
            if position.board[((last_move.mv.to as i32 + step_delta) & 0xff) as usize] != 0 {
                return (false, ply);
            }
        }
        if (side_to_move == FC_RED && self.alpha_bounds[ply + 1] >= 0x8000)
            || (side_to_move != FC_RED && self.alpha_bounds[ply + 1] < 0x8000) {
            return (true, ply);
        }
        // 临时把对方上一手棋子放回原格，测试旧格是否受攻击
        position.board[last_move.mv.from as usize] = last_piece;
        position.board[last_move.mv.to as usize] = 0;
        let is_attacked = txc_pseudo(position, mv.from as i32, last_move.mv.from as i32);
        position.board[last_move.mv.to as usize] = last_piece;
        position.board[last_move.mv.from as usize] = 0;
        // 修正 $B1BC/$B544：排序层索引应为当前搜索层 ply，而非遗留的格号
        (is_attacked, ply)
    }

    /// $B27F/$B607：试走一步、按空窗或全窗口递归搜索，并更新 PV 与杀手着法。
    fn try_move(
        &mut self, side_to_move: u8, ply: usize, remaining_depth: i32,
        mv: TxcMove, move_category: i32,
    ) -> bool {
        if (move_category == QUIET_MOVE || move_category == CAPTURE_MOVE) && ply < 8
            && (same(mv, self.killer_moves[ply][0]) || same(mv, self.killer_moves[ply][1])) {
            return false;
        }
        let mut ordering_ply = ply;
        if move_category == QUIET_MOVE || move_category == NORMAL_MOVE {
            let (should_reject, checked_ply) = self.check_reversal(side_to_move, ply, mv);
            ordering_ply = checked_ply;
            if should_reject { return false; }
        }
        let mut use_scout_window = false;
        if ordering_ply < 7 && valid(self.tried_moves[ordering_ply].from as i32) {
            if same(mv, self.tried_moves[ordering_ply]) { return false; }
            use_scout_window = reaches(
                side_to_move, self.best_values[ordering_ply], self.alpha_bounds[ordering_ply + 1],
            );
        }
        let undo = txc_make(self.position, mv);
        self.move_history[ply + 2] = PastMove { mv, captured_piece: undo.captured_piece };
        if self.stage[ply] < -16 && self.move_history[ply + 1].mv.to != mv.to
            && valid(self.position.square_of_piece[(side_to_move ^ SIDE_FLIP) as usize] as i32)
            && txc_pseudo(
                self.position,
                self.move_history[ply + 1].mv.to as i32,
                self.position.square_of_piece[side_to_move as usize] as i32,
            ) {
            txc_unmake(self.position, &undo);
            return false;
        }
        if use_scout_window {
            self.alpha_bounds[ordering_ply + 2] = self.alpha_bounds[ordering_ply + 1]
                .wrapping_add(if side_to_move == FC_RED { 1 } else { u16::MAX });
            self.search_node(side_to_move ^ SIDE_FLIP, ply + 1, remaining_depth);
            if !better(side_to_move, self.best_values[ply + 1], self.alpha_bounds[ply + 1]) {
                txc_unmake(self.position, &undo);
                return false;
            }
        }
        self.alpha_bounds[ply + 2] = self.alpha_bounds[ply];
        self.search_node(side_to_move ^ SIDE_FLIP, ply + 1, remaining_depth);
        txc_unmake(self.position, &undo);
        if !better(side_to_move, self.best_values[ply + 1], self.best_values[ply]) { return false; }
        self.best_values[ply] = self.best_values[ply + 1];
        if ply < 7 {
            self.principal_variations[ply][0] = mv;
            let mut index = 0;
            loop {
                self.principal_variations[ply][index + 1] = self.principal_variations[ply + 1][index];
                index += 1;
                if !(valid(self.principal_variations[ply + 1][index - 1].from as i32)
                    && index < 7 - ply) { break; }
            }
        }
        if !better(side_to_move, self.best_values[ply], self.alpha_bounds[ply + 1]) { return false; }
        if !reaches(side_to_move, self.best_values[ply], self.alpha_bounds[ply]) {
            self.alpha_bounds[ply + 1] = self.best_values[ply];
            return false;
        }
        if ply < 8 && self.stage[ply] >= 0 {
            if self.stage[ply] == 0 { self.killer_moves[ply][1] = self.killer_moves[ply][0]; }
            if self.stage[ply] == 0 || !valid(self.killer_moves[ply][0].from as i32) {
                self.killer_moves[ply][0] = mv;
            } else {
                self.killer_moves[ply][1] = mv;
            }
        }
        true
    }

    /// $8DC7/$903B：按己方棋子 ID 倒序尝试吃指定目标格。
    fn try_captures_on_square(
        &mut self, side_to_move: u8, ply: usize, remaining_depth: i32, to_square: i32,
    ) -> bool {
        if !valid(to_square) { return false; }
        for piece_id in (side_to_move..side_to_move + 16).rev() {
            let from_square = self.position.square_of_piece[piece_id as usize] as i32;
            if txc_pseudo(self.position, from_square, to_square)
                && self.try_move(side_to_move, ply, remaining_depth,
                    TxcMove { from: from_square as u8, to: to_square as u8 }, CAPTURE_MOVE) {
                return true;
            }
        }
        false
    }

    /// $92AF/$A211：红黑两路合并的搜索节点，按 PV、回吃、杀手、吃子、安静着法顺序尝试。
    fn search_node(&mut self, side_to_move: u8, ply: usize, remaining_depth: i32) {
        self.nodes += 1;
        let current_evaluation = self.evaluation();
        if ply >= MAX_SEARCH_PLY { self.best_values[ply] = current_evaluation; return; }
        if ply < 8 { self.principal_variations[ply][0] = NO_MOVE; }
        if !valid(self.position.square_of_piece[side_to_move as usize] as i32) {
            // 修正 $A23C 的 SBC 未先置进位：将帅被吃时给出明确的败局分，
            // 不再保留上轮遗留的低字节，仍按 ply 区分获胜快慢。
            let high_byte = if side_to_move == FC_RED { ply as i32 + 32 } else { 223 - ply as i32 };
            let low_byte = if side_to_move == FC_RED { 0 } else { 0xff };
            self.best_values[ply] = ((high_byte << 8) | low_byte) as u16;
            return;
        }
        self.best_values[ply] = if side_to_move == FC_RED { 0x1000 } else { 0xf000 };
        let last_destination = self.move_history[ply + 1].mv.to as i32;
        let mut remaining_depth = remaining_depth;
        if txc_pseudo(self.position, last_destination,
            self.position.square_of_piece[side_to_move as usize] as i32) {
            self.stage[ply] = -32; // 被将军：选择性延伸，不减少剩余深度
        } else {
            remaining_depth -= 1;
            if remaining_depth < 0 {
                if better(side_to_move, current_evaluation, self.alpha_bounds[ply + 1]) {
                    if reaches(side_to_move, current_evaluation, self.alpha_bounds[ply]) {
                        self.best_values[ply] = current_evaluation;
                        return;
                    }
                    self.alpha_bounds[ply + 1] = current_evaluation;
                }
                self.best_values[ply] = current_evaluation;
            }
            self.stage[ply] = -1;
        }
        if ply < 7 {
            self.tried_moves[ply] = NO_MOVE;
            if self.follow_principal_variation {
                let previous_pv_move = self.principal_variations[0][ply];
                if !valid(previous_pv_move.from as i32) {
                    self.follow_principal_variation = false;
                } else {
                    if self.try_move(side_to_move, ply, remaining_depth,
                        previous_pv_move, PRINCIPAL_VARIATION_MOVE) { return; }
                    self.tried_moves[ply] = previous_pv_move;
                }
            }
        }
        // 回吃上一手落子
        for piece_id in side_to_move..side_to_move + 16 {
            let from_square = self.position.square_of_piece[piece_id as usize] as i32;
            if txc_pseudo(self.position, from_square, last_destination)
                && self.try_move(side_to_move, ply, remaining_depth,
                    TxcMove { from: from_square as u8, to: last_destination as u8 },
                    PRINCIPAL_VARIATION_MOVE) { return; }
        }
        // 双杀手着法
        if ply < 8 && valid(self.killer_moves[ply][0].from as i32) {
            for killer_index in 0..2 {
                let killer_move = self.killer_moves[ply][killer_index];
                if valid(killer_move.from as i32) && valid(killer_move.to as i32)
                    && (self.position.board[killer_move.from as usize] & side_to_move) != 0
                    && killer_move.to != last_destination as u8
                    && (self.position.board[killer_move.to as usize] & side_to_move) == 0
                    && (self.position.board[killer_move.to as usize] != 0 || remaining_depth >= 0)
                    && txc_pseudo(self.position, killer_move.from as i32, killer_move.to as i32)
                    && self.try_move(side_to_move, ply, remaining_depth,
                        killer_move, NORMAL_MOVE) { return; }
                if killer_index == 0 { self.stage[ply] += 1; }
            }
        }
        self.stage[ply] += 2;
        let opponent_side = side_to_move ^ SIDE_FLIP;
        // 先吃将/车，再吃其余子（按被吃子价值倒序）
        for piece_id in opponent_side..opponent_side + 3 {
            if self.try_captures_on_square(side_to_move, ply, remaining_depth,
                self.position.square_of_piece[piece_id as usize] as i32) { return; }
        }
        if remaining_depth < -2 && self.stage[ply] >= 0 {
            let from_square = self.move_history[ply].mv.to as i32;
            if from_square != last_destination {
                for piece_id in opponent_side + 3..opponent_side + 16 {
                    let to_square = self.position.square_of_piece[piece_id as usize] as i32;
                    if to_square != last_destination
                        && txc_pseudo(self.position, from_square, to_square)
                        && self.try_move(side_to_move, ply, remaining_depth,
                            TxcMove { from: from_square as u8, to: to_square as u8 },
                            CAPTURE_MOVE) { return; }
                }
            }
            return;
        }
        for piece_id in opponent_side + 3..opponent_side + 16 {
            if self.try_captures_on_square(side_to_move, ply, remaining_depth,
                self.position.square_of_piece[piece_id as usize] as i32) { return; }
        }
        if remaining_depth < 0 && self.stage[ply] >= 0 { return; }
        // 安静着法，保持原版顺序
        for piece_id in side_to_move..side_to_move + 16 {
            let from_square = self.position.square_of_piece[piece_id as usize] as i32;
            if !valid(from_square) { continue; }
            let mut direction_index_value = direction_index[(piece_id - 16) as usize] as usize;
            while directions[direction_index_value] != 0 {
                let step_delta = signed8(directions[direction_index_value]);
                let mut to_square = from_square;
                loop {
                    to_square += step_delta;
                    if !valid(to_square) || self.position.board[to_square as usize] != 0 { break; }
                    if txc_pseudo(self.position, from_square, to_square)
                        && self.try_move(side_to_move, ply, remaining_depth,
                            TxcMove { from: from_square as u8, to: to_square as u8 },
                            QUIET_MOVE) { return; }
                    if !((piece_id & 15) >= 1 && (piece_id & 15) <= 4) { break; }
                }
                direction_index_value += 1;
            }
        }
    }

    /// $869C：根节点先试上一轮主变化，再遍历根着法。
    fn search_root(&mut self, root_moves: &[TxcMove], remaining_depth: i32) {
        let side_to_move = self.position.side_to_move;
        self.stage[0] = -1;
        self.best_values[0] = if side_to_move == FC_RED { 0x1000 } else { 0xf000 };
        self.follow_principal_variation = false;
        self.tried_moves[0] = NO_MOVE;
        let previous_best = self.principal_variations[0][0];
        if valid(previous_best.from as i32) {
            self.follow_principal_variation = true;
            self.try_move(side_to_move, 0, remaining_depth, previous_best, NORMAL_MOVE);
            self.tried_moves[0] = previous_best;
        }
        for &mv in root_moves {
            self.try_move(side_to_move, 0, remaining_depth, mv, NORMAL_MOVE);
        }
    }
}

/// $8597：迭代加深 + 50 单位窄窗口；depth 为原版菜单档位 1~4。
pub fn txc_search(position: &mut TxcPosition, depth: i32) -> TxcResult {
    let mut result = TxcResult { best_move: NO_MOVE, score: position.score, depth: 0, nodes: 0 };
    if !(1..=4).contains(&depth) { return result; }
    let mut state = Search::new(position);
    let root_moves = txc_generate(state.position);
    if root_moves.len() < 2 {
        if let Some(&only_move) = root_moves.first() { result.best_move = only_move; }
        return result;
    }
    let side_to_move = state.position.side_to_move;
    state.reset_bounds(side_to_move);
    for iteration in 0..depth {
        let previous_bound = state.alpha_bounds[1];
        state.search_root(&root_moves, iteration);
        if previous_bound == state.alpha_bounds[1] {
            state.reset_bounds(side_to_move);
            state.search_root(&root_moves, iteration);
        }
        result = TxcResult {
            best_move: state.principal_variations[0][0],
            score: state.best_values[0] as i32 - ZERO_SCORE_OFFSET,
            depth: iteration + 1,
            nodes: state.nodes,
        };
        state.alpha_bounds[1] = state.best_values[0].wrapping_add(
            if side_to_move == FC_RED { (-50i32) as u16 } else { 50 },
        );
    }
    result
}

/// FC 坐标 file * 12 + rank（红方底线 rank = 0）转本项目坐标 row * 9 + col（row 0 为黑方底线）。
#[inline]
pub fn fc_square_to_square(square: u8) -> usize {
    ((9 - (square % 12)) * 9 + (square / 12)) as usize
}

/// 用 FC 原版算法为当前棋盘选点。depth = 2 小孩 / 3 大人 / 4 老头。
pub fn choose_fc_move(board: &Board, side: u8, depth: i32) -> Option<(Move, i32, u64)> {
    let mut position = txc_from_board(board, side);
    let result = txc_search(&mut position, depth);
    let mut board_copy = *board;
    let legal_moves_list = legal_moves(&mut board_copy, side);
    if legal_moves_list.is_empty() { return None; }
    if valid(result.best_move.from as i32) && valid(result.best_move.to as i32) {
        let from = fc_square_to_square(result.best_move.from);
        let to = fc_square_to_square(result.best_move.to);
        if let Some(&matching_move) = legal_moves_list.iter()
            .find(|m| m.from as usize == from && m.to as usize == to) {
            return Some((matching_move, result.score, result.nodes));
        }
    }
    Some((legal_moves_list[0], result.score, result.nodes))
}
