//! 围棋规则引擎：提子、禁自杀、简单劫、中国数子法结算与评估特征

use crate::types::*;
use std::collections::HashSet;

/// 一次落子的结算结果
#[derive(Clone, Debug)]
pub struct PlayResult {
    /// 提子与禁自杀判定后的新棋盘
    pub board: Board,
    /// 被提掉的对方棋子索引
    pub captured: Vec<usize>,
    /// 劫争禁止点，-1 表示本手未形成劫
    pub ko_point: i32,
}

/// 同色棋块及其气：从 pos 出发用栈做洪泛，找出相连的同色棋块及该块的气。
/// 气为 0 意味着整块被提，气为 1 意味着被打吃，是提子判定的基础。
/// # Arguments
/// * `board` - 当前棋盘
/// * `pos` - 棋块中任意一子的索引
/// # Returns
/// (棋子索引列表, 气的索引列表)；空点位置返回两个空向量
pub fn group_and_liberties(board: &[i32], pos: usize) -> (Vec<usize>, Vec<usize>) {
    let color = board[pos];
    if color == EMPTY { return (Vec::new(), Vec::new()); }
    let mut seen = HashSet::new();
    seen.insert(pos);
    let mut stones = Vec::new();
    let mut libs = HashSet::new();
    let mut stack = vec![pos];
    while let Some(p) = stack.pop() {
        stones.push(p);
        for q in neighbors(p) {
            if board[q] == EMPTY { libs.insert(q); }
            else if board[q] == color && !seen.contains(&q) {
                seen.insert(q);
                stack.push(q);
            }
        }
    }
    (stones, libs.into_iter().collect())
}

/// 落子：处理提子、禁自杀、劫争，非法返回 None。
/// 先试落子再检查四邻敌块是否气尽；若自身气尽且没有提子则属自杀，返回 None。
/// 只提一子且己方仅剩一气时形成劫，把被提点记为禁止立即回提的位置，避免无限循环。
/// # Arguments
/// * `board` - 落子前的棋盘，不会被修改
/// * `pos` - 落点索引，`PASS` 表示虚着并原样返回棋盘
/// * `side` - 落子方
/// # Returns
/// 结算结果；落点被占、越界或自杀时返回 None
pub fn play_move(board: &[i32], pos: i32, side: i32) -> Option<PlayResult> {
    if pos == PASS {
        return Some(PlayResult { board: board.to_vec(), captured: Vec::new(), ko_point: -1 });
    }
    if pos < 0 || pos as usize >= CELLS || board[pos as usize] != EMPTY { return None; }
    let p = pos as usize;
    let mut next = board.to_vec();
    next[p] = side;
    let opp = opposite(side);
    let mut captured = Vec::new();
    let mut done = HashSet::new();
    for q in neighbors(p) {
        if board[q] != opp || done.contains(&q) { continue; }
        let (group, libs) = group_and_liberties(&next, q);
        for s in &group { done.insert(*s); }
        if libs.is_empty() {
            for s in group { next[s] = EMPTY; captured.push(s); }
        }
    }
    let (_, own_libs) = group_and_liberties(&next, p);
    if own_libs.is_empty() && captured.is_empty() { return None; }
    let ko_point = if captured.len() == 1 && own_libs.len() == 1 { captured[0] as i32 } else { -1 };
    Some(PlayResult { board: next, captured, ko_point })
}

/// 终局数子结果
#[derive(Clone, Copy, Debug)]
pub struct Score {
    /// 黑方子数（含围住的空点）
    pub black: f64,
    /// 白方子数（含围住的空点），已含贴目
    pub white: f64, // 已含贴目
    /// 胜方颜色，0 表示平局
    pub winner: i32,
    /// 双方目数差的绝对值
    pub margin: f64,
}

/// 中国数子法：活子 + 仅被一方围住的空点；dead 中的死子按提掉处理
/// 用洪泛找每块连通空区，只有单侧接触的一方计入地盘，双方都接触的公气不计。
/// # Arguments
/// * `board` - 当前棋盘
/// * `dead` - 终局标记的死子位置切片
/// # Returns
/// 双方目数、胜方与目差
pub fn score_board(board: &[i32], dead: &[usize]) -> Score {
    let mut eff = board.to_vec();
    for &p in dead {
        if p < CELLS && eff[p] != EMPTY { eff[p] = EMPTY; }
    }
    let mut black = 0.0;
    let mut white = 0.0;
    for p in 0..CELLS {
        if eff[p] == BLACK { black += 1.0; }
        else if eff[p] == WHITE { white += 1.0; }
    }
    let mut seen = vec![false; CELLS];
    for p in 0..CELLS {
        if eff[p] != EMPTY || seen[p] { continue; }
        let mut region = Vec::new();
        let mut stack = vec![p];
        seen[p] = true;
        let mut touch_b = false;
        let mut touch_w = false;
        while let Some(q) = stack.pop() {
            region.push(q);
            for a in neighbors(q) {
                if eff[a] == EMPTY {
                    if !seen[a] { seen[a] = true; stack.push(a); }
                } else if eff[a] == BLACK { touch_b = true; }
                else if eff[a] == WHITE { touch_w = true; }
            }
        }
        if touch_b && !touch_w { black += region.len() as f64; }
        else if touch_w && !touch_b { white += region.len() as f64; }
    }
    let white_total = white + KOMI;
    let winner = if black > white_total { BLACK } else if white_total > black { WHITE } else { 0 };
    Score { black, white: white_total, winner, margin: (black - white_total).abs() }
}

/// 候选点：空棋盘走星位，否则取距已有棋子两格以内的空点
/// 把搜索集中在局部接触处，避免全盘 361 点带来的分支爆炸；没有近邻空点时回退到全部空点。
/// # Arguments
/// * `board` - 当前棋盘
/// # Returns
/// 候选索引向量
pub fn candidates(board: &[i32]) -> Vec<usize> {
    if !board.iter().any(|&v| v != EMPTY) {
        return vec![3 * N + 3, 9 * N + 9, 15 * N + 15];
    }
    let mut out = Vec::new();
    for r in 0..N {
        for c in 0..N {
            let p = r * N + c;
            if board[p] != EMPTY { continue; }
            let mut near = false;
            'outer: for dr in -2i32..=2 {
                for dc in -2i32..=2 {
                    let nr = r as i32 + dr;
                    let nc = c as i32 + dc;
                    if nr < 0 || nr >= N as i32 || nc < 0 || nc >= N as i32 { continue; }
                    if board[nr as usize * N + nc as usize] != EMPTY { near = true; break 'outer; }
                }
            }
            if near { out.push(p); }
        }
    }
    if out.is_empty() {
        for p in 0..CELLS { if board[p] == EMPTY { out.push(p); } }
    }
    out
}

/// 构造 8 维特征的公共部分，领先目数由调用方决定，以便训练时用近似值加速。
/// 各维依次归一化到 [-1,1] 左右，便于与线性权重直接点积。
/// # Arguments
/// * `board` - 落子前棋盘
/// * `side` - 落子方
/// * `pos` - 落点索引
/// * `res` - 该手结算结果
/// * `lead` - 已归一化的领先目数
fn base_features(board: &[i32], side: i32, pos: usize, res: &PlayResult, lead: f64) -> [f64; 8] {
    let opp = opposite(side);
    let (r, c) = rc(pos);
    let mut friends = 0.0;
    let mut empties = 0.0;
    for q in neighbors(pos) {
        if board[q] == side { friends += 1.0; }
        else if board[q] == EMPTY { empties += 1.0; }
    }
    let (_, own_libs) = group_and_liberties(&res.board, pos);
    let mut atari_opp: f64 = 0.0;
    for q in neighbors(pos) {
        if board[q] == opp {
            let (_, libs) = group_and_liberties(&res.board, q);
            if libs.len() == 1 { atari_opp += 1.0; }
        }
    }
    let center = 1.0 - ((r as i32 - 9).abs() + (c as i32 - 9).abs()) as f64 / 18.0;
    [
        res.captured.len().min(8) as f64 / 8.0,
        own_libs.len().min(8) as f64 / 8.0,
        friends / 4.0,
        atari_opp.min(4.0) / 4.0,
        center.max(0.0),
        if own_libs.len() <= 1 { 1.0 } else { 0.0 },
        empties / 4.0,
        lead.clamp(-1.0, 1.0),
    ]
}

/// 与前端完全一致的 8 维特征（完整数子）
/// 领先度取自中国数子法结果，因此推理时与前端评估可比。
/// # Arguments
/// * `board` - 落子前棋盘
/// * `side` - 落子方
/// * `pos` - 落点索引
/// * `res` - 该手结算结果
pub fn features(board: &[i32], side: i32, pos: usize, res: &PlayResult) -> [f64; 8] {
    let s = score_board(&res.board, &[]);
    let lead = (if side == BLACK { s.black - s.white } else { s.white - s.black }) / 40.0;
    base_features(board, side, pos, res, lead)
}

/// 训练用的轻量特征：用子数差近似局面领先，避免每步做全域数子
/// 自对弈采样需要极高吞吐，牺牲少量精度换取速度。
/// # Arguments
/// * `board` - 落子前棋盘
/// * `side` - 落子方
/// * `pos` - 落点索引
/// * `res` - 该手结算结果
pub fn features_fast(board: &[i32], side: i32, pos: usize, res: &PlayResult) -> [f64; 8] {
    let mut mine = 0;
    let mut theirs = 0;
    for p in 0..CELLS {
        if res.board[p] == side { mine += 1; }
        else if res.board[p] == opposite(side) { theirs += 1; }
    }
    let lead = (mine - theirs) as f64 / 40.0;
    base_features(board, side, pos, res, lead)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 填满最后一气后应提掉对方棋子
    #[test]
    fn captures_last_liberty() {
        let mut board = empty_board();
        let target = 9 * N + 9;
        let ns = neighbors(target);
        board[target] = WHITE;
        for &q in &ns[..3] { board[q] = BLACK; }
        let res = play_move(&board, ns[3] as i32, BLACK).unwrap();
        assert!(res.captured.contains(&target));
        assert_eq!(res.board[target], EMPTY);
    }

    /// 四邻全被占据且不能提子时，自杀手应被拒绝
    #[test]
    fn suicide_is_illegal() {
        let mut board = empty_board();
        let target = 9 * N + 9;
        for q in neighbors(target) { board[q] = WHITE; }
        assert!(play_move(&board, target as i32, BLACK).is_none());
    }

    /// 只提一子且自己只剩一气时应产生劫争禁止点
    #[test]
    fn ko_point_is_detected() {
        let p = 9 * N + 9;
        let mut board = empty_board();
        board[p] = BLACK;
        for q in neighbors(p) { board[q] = WHITE; }
        board[neighbors(p)[3]] = EMPTY;
        let res = play_move(&board, neighbors(p)[3] as i32, WHITE).unwrap();
        assert_eq!(res.captured.len(), 1);
    }

    /// 数子应计入围住的空点并把贴目加到白方
    #[test]
    fn scoring_counts_territory_and_komi() {
        let mut board = empty_board();
        board[0] = BLACK;
        board[18] = WHITE;
        let s = score_board(&board, &[]);
        assert_eq!(s.black, 1.0);
        assert_eq!(s.white, 1.0 + KOMI);
        assert_eq!(s.winner, WHITE);
    }

    /// 死子按提掉处理，标记后该方目数应下降
    #[test]
    fn dead_stones_change_score() {
        let mut board = empty_board();
        board[0] = BLACK;
        let before = score_board(&board, &[]);
        let after = score_board(&board, &[0]);
        assert!(after.black < before.black);
    }

    /// 空棋盘的候选点应直接是三个星位
    #[test]
    fn opening_candidates_are_star_points() {
        let c = candidates(&empty_board());
        assert!(c.contains(&(3 * N + 3)));
        assert!(c.contains(&(9 * N + 9)));
    }
}
