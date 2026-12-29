//! 五子棋朴素启发式 AI 后端库：棋盘/胜负、5 格窗口棋型评估、候选点、alpha-beta 搜索、禁手与 HTTP 服务。
//! main.rs 以命令行方式调用本库；前端通过 HTTP 使用 search。

pub mod engine;
pub mod eval;
pub mod forbidden;
pub mod http;
pub mod moves;
pub mod search;
pub mod types;
