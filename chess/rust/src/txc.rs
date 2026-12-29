//! FC《中国象棋 [TXC]》1991 原版 AI 引擎的 Rust 移植。
//! 算法与数值表来自 eric-wen-dev-it/txc-chess-engine（MIT 许可）对 ROM 的逆向还原，
//! 原版棋力计算入口为 CPU $8597，菜单档位 2/3/4 对应小孩/大人/老头。
//! 与前端 src/txc.ts 使用同一套逻辑，确保前后端棋力一致。

use crate::engine::to_fen;
use crate::moves::legal_moves;
use crate::txc_tables::*;
use crate::types::*;

pub const FC_RED: u8 = 16;
pub const FC_BLACK: u8 = 32;
const NO_MOVE: TxcMove = TxcMove { from: 255, to: 255 };

/// 原版着法：起点/终点为 file*12+rank（红方底线 rank=0，每列 2 个边界格）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TxcMove { pub from: u8, pub to: u8 }

#[derive(Clone, Copy, Debug)]
pub struct PastMove { pub mv: TxcMove, pub captured: u8 }

#[derive(Clone, Debug)]
pub struct TxcPosition {
    pub board: [u8; 256],
    pub square: [u8; 48],
    pub side: u8, // 16 红 / 32 黑
    pub score: i32, // 红减黑，原版位置表单位
    pub recent: [PastMove; 2],
}

#[derive(Clone, Copy)]
pub struct TxcUndo {
    pub mv: TxcMove, pub piece: u8, pub captured: u8, pub score: i32, pub recent: [PastMove; 2],
}

#[derive(Clone, Copy, Debug)]
pub struct TxcResult { pub mv: TxcMove, pub score: i32, pub depth: i32, pub nodes: u64 }

#[inline]
fn valid(s: i32) -> bool { (0..108).contains(&s) && s % 12 < 10 }
#[inline]
fn same(a: TxcMove, b: TxcMove) -> bool { a.from == b.from && a.to == b.to }
#[inline]
fn signed8(v: u8) -> i32 { if v & 0x80 != 0 { v as i32 - 256 } else { v as i32 } }
/// 原版以 $8000 为零点、红求大黑求小，故按无符号分值比较。
#[inline]
fn better(side: u8, a: u16, b: u16) -> bool { if side == FC_RED { a > b } else { a < b } }
#[inline]
fn reaches(side: u8, a: u16, b: u16) -> bool { if side == FC_RED { a >= b } else { a <= b } }

/// 棋子 ID 低位对应的类别：0 将、1~2 车、3~4 炮、5~6 马、7~8 士、9~10 象、11~15 兵。
#[inline]
fn kind(piece: u8) -> i32 {
    let n = piece & 15;
    match n {
        0 => 0, 1..=2 => 1, 3..=4 => 2, 5..=6 => 3,
        7..=8 => 4, 9..=10 => 5, _ => 6,
    }
}

/// $8886：按 32 个原始棋子 ID 累加位置评分表，红加黑减。
pub fn txc_evaluate(p: &TxcPosition) -> i32 {
    let mut value = 0;
    for id in 16..48usize {
        let sq = p.square[id] as i32;
        if valid(sq) {
            value += (if id < 32 { 1 } else { -1 }) * piece_square[id - 16][sq as usize] as i32;
        }
    }
    value
}

/// $8049-$80FE：原版表格驱动的伪合法走法判定。
pub fn txc_pseudo(p: &TxcPosition, from: i32, to: i32) -> bool {
    if !valid(from) || !valid(to) { return false; }
    let id = p.board[from as usize];
    let victim = p.board[to as usize];
    if id < 16 || id >= 48 || (id & victim & 0x30) != 0 { return false; }
    let delta = ((to - from) & 0xff) as usize;
    if piece_mask[(id - 16) as usize] & delta_mask[delta] != 0 { return false; }
    let step = signed8(step_table[delta]);
    match kind(id) {
        0 => {
            if victim != (id ^ 0x30) {
                return square_mask[to as usize] & (if id < 32 { 1 } else { 16 }) == 0;
            }
            // 两将照面时可直吃对方将帅
            let mut at = to - step;
            while at != from {
                if !valid(at) || p.board[at as usize] != 0 { return false; }
                at -= step;
            }
            true
        }
        1 => {
            let mut at = to - step;
            while at != from {
                if !valid(at) || p.board[at as usize] != 0 { return false; }
                at -= step;
            }
            true
        }
        2 => {
            let mut screens = 0;
            let mut at = to - step;
            while at != from {
                if !valid(at) { return false; }
                if p.board[at as usize] != 0 { screens += 1; }
                at -= step;
            }
            screens == i32::from(victim != 0)
        }
        3 => p.board[((from + step) & 0xff) as usize] == 0,
        4 => destination_mask[to as usize] & 16 == 0,
        5 => destination_mask[to as usize] & 32 == 0
            && p.board[((from + step) & 0xff) as usize] == 0,
        _ => destination_mask[to as usize] & (if id < 32 { 64 } else { 128 }) == 0,
    }
}

/// $8555：检查己方将帅是否被对方任一棋子攻击（含飞将）。
pub fn txc_in_check(p: &TxcPosition, side: u8) -> bool {
    let king = p.square[side as usize] as i32;
    if !valid(king) { return true; }
    let enemy = side ^ 0x30;
    for id in enemy..enemy + 16 {
        let sq = p.square[id as usize] as i32;
        if valid(sq) && txc_pseudo(p, sq, king) { return true; }
    }
    false
}

/// $B89C/$B97E：增量位置分、吃子与撤销，保留原版按行棋方选符号的行为。
pub fn txc_make(p: &mut TxcPosition, mv: TxcMove) -> TxcUndo {
    let id = p.board[mv.from as usize];
    let victim = p.board[mv.to as usize];
    let sign = if p.side == FC_RED { 1 } else { -1 };
    let undo = TxcUndo { mv, piece: id, captured: victim, score: p.score, recent: p.recent };
    p.recent[0] = p.recent[1];
    p.recent[1] = PastMove { mv, captured: victim };
    if id >= 16 && id < 48 {
        p.score += sign * (piece_square[(id - 16) as usize][mv.to as usize] as i32
            - piece_square[(id - 16) as usize][mv.from as usize] as i32);
    }
    if victim >= 16 && victim < 48 {
        p.score += sign * piece_square[(victim - 16) as usize][mv.to as usize] as i32;
        p.square[victim as usize] = 255;
    }
    p.board[mv.to as usize] = id;
    p.board[mv.from as usize] = 0;
    if id >= 16 && id < 48 { p.square[id as usize] = mv.to; }
    p.side ^= 0x30;
    undo
}

pub fn txc_unmake(p: &mut TxcPosition, u: &TxcUndo) {
    p.side ^= 0x30;
    p.score = u.score;
    p.recent = u.recent;
    p.board[u.mv.from as usize] = u.piece;
    p.board[u.mv.to as usize] = u.captured;
    if u.piece >= 16 && u.piece < 48 { p.square[u.piece as usize] = u.mv.from; }
    if u.captured >= 16 && u.captured < 48 { p.square[u.captured as usize] = u.mv.to; }
}

/// $8701：按原版棋子/方向顺序生成合法着法，含直接吃将捷径与 80 着上限。
pub fn txc_generate(p: &mut TxcPosition) -> Vec<TxcMove> {
    let mut moves = Vec::with_capacity(80);
    let side = p.side;
    let enemy = side ^ 0x30;
    if !valid(p.square[side as usize] as i32) { return moves; }
    for id in side..side + 16 {
        if txc_pseudo(p, p.square[id as usize] as i32, p.square[enemy as usize] as i32) {
            return vec![TxcMove { from: p.square[id as usize], to: p.square[enemy as usize] }];
        }
    }
    for id in side..side + 16 {
        let from = p.square[id as usize] as i32;
        if !valid(from) { continue; }
        let mut i = direction_index[(id - 16) as usize] as usize;
        while directions[i] != 0 {
            let step = signed8(directions[i]);
            let mut to = from;
            loop {
                to += step;
                if !valid(to) { break; }
                if txc_pseudo(p, from, to) {
                    let mv = TxcMove { from: from as u8, to: to as u8 };
                    let undo = txc_make(p, mv);
                    let legal = !txc_in_check(p, side);
                    txc_unmake(p, &undo);
                    if legal {
                        moves.push(mv);
                        if moves.len() == 80 { return moves; }
                    }
                }
                if !(kind(id) == 1 || kind(id) == 2) { break; }
            }
            i += 1;
        }
    }
    moves
}

/// 解析 FEN 到原版 108 格棋盘；同类棋子按从右往左分配原始 ID，与 txc_fen 一致。
pub fn txc_from_fen(fen: &str) -> TxcPosition {
    let mut p = TxcPosition {
        board: [255; 256], square: [255; 48], side: FC_RED, score: 0,
        recent: [PastMove { mv: TxcMove { from: 0, to: 0 }, captured: 0 }; 2],
    };
    for f in 0..9 { for r in 0..10 { p.board[f * 12 + r] = 0; } }
    let mut counts = [[0usize; 7]; 2];
    let bases = [0usize, 1, 3, 5, 7, 9, 11];
    let caps = [1usize, 2, 2, 2, 2, 2, 5];
    let parts: Vec<&str> = fen.trim().split_whitespace().collect();
    assert_eq!(parts[0].split('/').count(), 10, "FEN 应有 10 行");
    let mut file = 0i32;
    for (row, text) in parts[0].split('/').enumerate() {
        for ch in text.chars() {
            if let Some(n) = ch.to_digit(10) {
                file += n as i32;
                assert!(file <= 9, "FEN 行过长");
                continue;
            }
            let upper = ch.to_ascii_uppercase();
            let ty = match upper {
                'K' => 0, 'R' => 1, 'C' => 2, 'N' | 'H' => 3,
                'A' => 4, 'B' | 'E' => 5, 'P' => 6,
                _ => panic!("非法 FEN 字符 {}", ch),
            };
            let team: usize = if ch.is_ascii_lowercase() { 1 } else { 0 };
            assert!(file < 9 && counts[team][ty] < caps[ty], "FEN 棋子数量非法");
            let id = (16 + team * 16 + bases[ty] + counts[team][ty]) as usize;
            counts[team][ty] += 1;
            let sq = (file * 12 + (9 - row as i32)) as usize;
            p.board[sq] = id as u8;
            p.square[id] = sq as u8;
            file += 1;
        }
        assert_eq!(file, 9, "FEN 行长度错误");
        file = 0;
    }
    p.side = if parts.get(1).copied() == Some("b") { FC_BLACK } else { FC_RED };
    let old_squares = p.square;
    for team in 0..2 {
        for ty in 0..7 {
            for n in 0..counts[team][ty] {
                let id = (16 + team * 16 + bases[ty] + n) as usize;
                let old = (16 + team * 16 + bases[ty] + counts[team][ty] - 1 - n) as usize;
                p.square[id] = old_squares[old];
                p.board[p.square[id] as usize] = id as u8;
            }
        }
    }
    p.score = txc_evaluate(&p);
    p
}

/// 从本项目 90 格棋盘构造原版局面。
pub fn txc_from_board(board: &Board, side: u8) -> TxcPosition { txc_from_fen(&to_fen(board, side)) }

// ---- 原版搜索核心：$8597-$B89A ----

struct Search<'a> {
    position: &'a mut TxcPosition,
    bound: [u16; 14],
    value: [u16; 14],
    pv: [[TxcMove; 9]; 8],
    already: [TxcMove; 8],
    killer: [[TxcMove; 2]; 8],
    history: [PastMove; 15], // history[ply+2] 是 ply 处所走的着法
    stage: [i8; 14],
    follow_pv: bool,
    nodes: u64,
}

impl<'a> Search<'a> {
    fn new(position: &'a mut TxcPosition) -> Self {
        let z = PastMove { mv: TxcMove { from: 0, to: 0 }, captured: 0 };
        let mut s = Search {
            position, bound: [0; 14], value: [0; 14],
            pv: [[TxcMove { from: 0, to: 0 }; 9]; 8],
            already: [TxcMove { from: 0, to: 0 }; 8],
            killer: [[NO_MOVE; 2]; 8],
            history: [z; 15], stage: [0; 14], follow_pv: false, nodes: 0,
        };
        let recent = s.position.recent;
        for i in 0..2 { s.history[i] = recent[i]; }
        for i in 0..8 {
            s.pv[i][0] = NO_MOVE;
            s.already[i] = NO_MOVE;
            s.killer[i] = [NO_MOVE, NO_MOVE];
        }
        s
    }
    #[inline]
    fn evaluation(&self) -> u16 { (self.position.score + 32768) as u16 }
    fn node(&mut self, side: u8, ply: usize, remaining: i32) {
        self.node_body(side, ply, remaining);
    }

    /// $B1FB/$B583：原版特有的两层回退着法筛选，保留 X 仍为格号的 quirks。
    fn reject_reversal(&mut self, side: u8, ply: usize, mv: TxcMove) -> (bool, usize) {
        let previous = self.history[ply];
        let last = self.history[ply + 1];
        let p = &mut *self.position;
        if mv.from != previous.mv.to || mv.to != previous.mv.from ||
            previous.captured != 0 || last.captured != 0 { return (false, ply); }
        let last_piece = p.board[last.mv.to as usize];
        if last_piece < 16 || last_piece >= 48 { return (false, ply); }
        let mask = piece_mask[(last_piece - 16) as usize] & 0xc8;
        if mask != 0 && mask & 0x80 == 0 {
            if (((last.mv.to as i32 - last.mv.from as i32) & 0xff) as u8)
                == (if side == FC_RED { 1 } else { 255 }) { return (false, ply); }
        } else if mask & 0x80 != 0 {
            let step = signed8(step_table[((last.mv.from as i32 - last.mv.to as i32) & 0xff) as usize]);
            if p.board[((last.mv.to as i32 + step) & 0xff) as usize] != 0 { return (false, ply); }
        }
        if (side == FC_RED && self.bound[ply + 1] >= 0x8000)
            || (side != FC_RED && self.bound[ply + 1] < 0x8000) { return (true, ply); }
        p.board[last.mv.from as usize] = last_piece;
        p.board[last.mv.to as usize] = 0;
        let attacked = txc_pseudo(p, mv.from as i32, last.mv.from as i32);
        p.board[last.mv.to as usize] = last_piece;
        p.board[last.mv.from as usize] = 0;
        (attacked, last.mv.from as usize) // $B1BC/$B544 遗留的 ordering_index
    }

    /// $B27F/$B607：走子、窗口/全窗口搜索、更新 PV 与杀手着法。
    fn try_move(&mut self, side: u8, ply: usize, remaining: i32, mv: TxcMove, mode: i32) -> bool {
        if (mode == 0 || mode == 2) && ply < 8
            && (same(mv, self.killer[ply][0]) || same(mv, self.killer[ply][1])) { return false; }
        let mut ordering_index = ply;
        if mode == 0 || mode == 1 {
            let (reject, idx) = self.reject_reversal(side, ply, mv);
            ordering_index = idx;
            if reject { return false; }
        }
        let mut scout = false;
        if ordering_index < 7 && valid(self.already[ordering_index].from as i32) {
            if same(mv, self.already[ordering_index]) { return false; }
            scout = reaches(side, self.value[ordering_index], self.bound[ordering_index + 1]);
        }
        let undo = txc_make(self.position, mv);
        self.history[ply + 2] = PastMove { mv, captured: undo.captured };
        if self.stage[ply] < -16 && self.history[ply + 1].mv.to != mv.to
            && valid(self.position.square[(side ^ 48) as usize] as i32)
            && txc_pseudo(self.position, self.history[ply + 1].mv.to as i32,
                self.position.square[side as usize] as i32) {
            txc_unmake(self.position, &undo);
            return false;
        }
        if scout {
            self.bound[ordering_index + 2] = self.bound[ordering_index + 1]
                .wrapping_add(if side == FC_RED { 1 } else { u16::MAX });
            self.node(side ^ 48, ply + 1, remaining);
            if !better(side, self.value[ply + 1], self.bound[ply + 1]) {
                txc_unmake(self.position, &undo);
                return false;
            }
        }
        self.bound[ply + 2] = self.bound[ply];
        self.node(side ^ 48, ply + 1, remaining);
        txc_unmake(self.position, &undo);
        if !better(side, self.value[ply + 1], self.value[ply]) { return false; }
        self.value[ply] = self.value[ply + 1];
        if ply < 7 {
            self.pv[ply][0] = mv;
            let mut i = 0;
            loop {
                self.pv[ply][i + 1] = self.pv[ply + 1][i];
                i += 1;
                if !(valid(self.pv[ply + 1][i - 1].from as i32) && i < 7 - ply) { break; }
            }
        }
        if !better(side, self.value[ply], self.bound[ply + 1]) { return false; }
        if !reaches(side, self.value[ply], self.bound[ply]) {
            self.bound[ply + 1] = self.value[ply];
            return false;
        }
        if ply < 8 && self.stage[ply] >= 0 {
            if self.stage[ply] == 0 { self.killer[ply][1] = self.killer[ply][0]; }
            if self.stage[ply] == 0 || !valid(self.killer[ply][0].from as i32) {
                self.killer[ply][0] = mv;
            } else { self.killer[ply][1] = mv; }
        }
        true
    }

    /// $8DC7/$903B：按己方 ID 倒序尝试吃指定目标格。
    fn captures_to(&mut self, side: u8, ply: usize, remaining: i32, to: i32) -> bool {
        if !valid(to) { return false; }
        for id in (side..side + 16).rev() {
            let from = self.position.square[id as usize] as i32;
            if txc_pseudo(self.position, from, to)
                && self.try_move(side, ply, remaining, TxcMove { from: from as u8, to: to as u8 }, 2) {
                return true;
            }
        }
        false
    }

    /// $92AF/$A211：红黑两路合并的搜索节点。
    fn node_body(&mut self, side: u8, ply: usize, remaining: i32) {
        self.nodes += 1;
        let eval_now = self.evaluation();
        if ply >= 12 { self.value[ply] = eval_now; return; }
        if ply < 8 { self.pv[ply][0] = NO_MOVE; }
        if !valid(self.position.square[side as usize] as i32) {
            // $A23C 的 SBC 未先置进位，保留低字节与异常高字节
            let high = if side == FC_RED { ply as i32 + 32 } else { 223 - ply as i32 };
            self.value[ply] = (((self.value[ply] & 255) as i32) | (high << 8)) as u16;
            return;
        }
        self.value[ply] = if side == FC_RED { 0x1000 } else { 0xf000 };
        let last_to = self.history[ply + 1].mv.to as i32;
        let mut remaining = remaining;
        if txc_pseudo(self.position, last_to, self.position.square[side as usize] as i32) {
            self.stage[ply] = -32; // 被将军：选择性延伸
        } else {
            remaining -= 1;
            if remaining < 0 {
                if better(side, eval_now, self.bound[ply + 1]) {
                    if reaches(side, eval_now, self.bound[ply]) {
                        self.value[ply] = eval_now;
                        return;
                    }
                    self.bound[ply + 1] = eval_now;
                }
                self.value[ply] = eval_now;
            }
            self.stage[ply] = -1;
        }
        if ply < 7 {
            self.already[ply] = NO_MOVE;
            if self.follow_pv {
                let old = self.pv[0][ply];
                if !valid(old.from as i32) { self.follow_pv = false; }
                else {
                    if self.try_move(side, ply, remaining, old, 3) { return; }
                    self.already[ply] = old;
                }
            }
        }
        for id in side..side + 16 {
            let from = self.position.square[id as usize] as i32;
            if txc_pseudo(self.position, from, last_to)
                && self.try_move(side, ply, remaining,
                    TxcMove { from: from as u8, to: last_to as u8 }, 3) { return; }
        }
        if ply < 8 && valid(self.killer[ply][0].from as i32) {
            for k in 0..2 {
                let m = self.killer[ply][k];
                if valid(m.from as i32) && valid(m.to as i32)
                    && (self.position.board[m.from as usize] & side) != 0
                    && m.to != last_to as u8
                    && (self.position.board[m.to as usize] & side) == 0
                    && (self.position.board[m.to as usize] != 0 || remaining >= 0)
                    && txc_pseudo(self.position, m.from as i32, m.to as i32)
                    && self.try_move(side, ply, remaining, m, 1) { return; }
                if k == 0 { self.stage[ply] += 1; }
            }
        }
        self.stage[ply] += 2;
        let enemy = side ^ 48;
        for id in enemy..enemy + 3 {
            if self.captures_to(side, ply, remaining, self.position.square[id as usize] as i32) { return; }
        }
        if remaining < -2 && self.stage[ply] >= 0 {
            let from = self.history[ply].mv.to as i32;
            if from != last_to {
                for id in enemy + 3..enemy + 16 {
                    let to = self.position.square[id as usize] as i32;
                    if to != last_to && txc_pseudo(self.position, from, to)
                        && self.try_move(side, ply, remaining,
                            TxcMove { from: from as u8, to: to as u8 }, 2) { return; }
                }
            }
            return;
        }
        for id in enemy + 3..enemy + 16 {
            if self.captures_to(side, ply, remaining, self.position.square[id as usize] as i32) { return; }
        }
        if remaining < 0 && self.stage[ply] >= 0 { return; }
        for id in side..side + 16 {
            let from = self.position.square[id as usize] as i32;
            if !valid(from) { continue; }
            let mut i = direction_index[(id - 16) as usize] as usize;
            while directions[i] != 0 {
                let step = signed8(directions[i]);
                let mut to = from;
                loop {
                    to += step;
                    if !valid(to) || self.position.board[to as usize] != 0 { break; }
                    if txc_pseudo(self.position, from, to)
                        && self.try_move(side, ply, remaining,
                            TxcMove { from: from as u8, to: to as u8 }, 0) { return; }
                    if !((id & 15) >= 1 && (id & 15) <= 4) { break; }
                }
                i += 1;
            }
        }
    }
}

/// $869C：根节点先试上一轮主变化，再遍历根着法。
fn root_pass(s: &mut Search<'_>, moves: &[TxcMove], remaining: i32) {
    let side = s.position.side;
    s.stage[0] = -1;
    s.value[0] = if side == FC_RED { 0x1000 } else { 0xf000 };
    s.follow_pv = false;
    s.already[0] = NO_MOVE;
    let best = s.pv[0][0];
    if valid(best.from as i32) {
        s.follow_pv = true;
        s.try_move(side, 0, remaining, best, 1);
        s.already[0] = best;
    }
    for &mv in moves { s.try_move(side, 0, remaining, mv, 1); }
}

/// $8597：迭代加深 + 50 单位窄窗口；depth 为原版菜单档位 1~4。
pub fn txc_search(p: &mut TxcPosition, depth: i32) -> TxcResult {
    let mut result = TxcResult { mv: NO_MOVE, score: p.score, depth: 0, nodes: 0 };
    if !(1..=4).contains(&depth) { return result; }
    let mut s = Search::new(p);
    let moves = txc_generate(s.position);
    if moves.len() < 2 {
        if let Some(&mv) = moves.first() { result.mv = mv; }
        return result;
    }
    let side = s.position.side;
    s.bound[1] = if side == FC_RED { 0x0f00 } else { 0xf100 };
    s.bound[0] = if side == FC_RED { 0xf100 } else { 0x0f00 };
    for iteration in 0..depth {
        let before = s.bound[1];
        root_pass(&mut s, &moves, iteration);
        if before == s.bound[1] {
            s.bound[1] = if side == FC_RED { 0x0f00 } else { 0xf100 };
            s.bound[0] = if side == FC_RED { 0xf100 } else { 0x0f00 };
            root_pass(&mut s, &moves, iteration);
        }
        result = TxcResult {
            mv: s.pv[0][0], score: s.value[0] as i32 - 32768,
            depth: iteration + 1, nodes: s.nodes,
        };
        s.bound[1] = s.value[0].wrapping_add(if side == FC_RED { (-50i32) as u16 } else { 50 });
    }
    result
}

/// FC 坐标 file*12+rank 转本项目坐标 row*9+col（row 0 为黑方底线）。
#[inline]
pub fn fc_square_to_square(sq: u8) -> usize {
    ((9 - (sq % 12)) * 9 + (sq / 12)) as usize
}

/// 用 FC 原版算法为当前棋盘选点。depth = 2 小孩 / 3 大人 / 4 老头。
pub fn choose_fc_move(board: &Board, side: u8, depth: i32) -> Option<(Move, i32, u64)> {
    let mut p = txc_from_board(board, side);
    let r = txc_search(&mut p, depth);
    let mut board_copy = *board;
    let legal = legal_moves(&mut board_copy, side);
    if legal.is_empty() { return None; }
    if valid(r.mv.from as i32) && valid(r.mv.to as i32) {
        let from = fc_square_to_square(r.mv.from);
        let to = fc_square_to_square(r.mv.to);
        if let Some(&mv) = legal.iter().find(|m| m.from as usize == from && m.to as usize == to) {
            return Some((mv, r.score, r.nodes));
        }
    }
    Some((legal[0], r.score, r.nodes))
}
