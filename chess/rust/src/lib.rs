//! 中国象棋引擎库：棋盘与走法规则、评估（线性/NNUE）、搜索、强化学习训练与本机 HTTP 服务。

pub mod types;
pub mod engine;
pub mod moves;
pub mod eval;
pub mod nnue;
pub mod train_nnue;
pub mod search;
pub mod rl;
pub mod http;
