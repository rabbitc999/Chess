//! 五子棋 AI 后端库：棋盘/胜负、评估特征、NNUE、搜索、禁手、HTTP 服务与训练。
//! main.rs 以命令行方式调用本库；前端通过 HTTP 使用 search / search_with_nnue。

pub mod engine;
pub mod eval;
pub mod nnue;
pub mod train_nnue;
pub mod forbidden;
pub mod http;
pub mod moves;
pub mod rl;
pub mod search;
pub mod types;
