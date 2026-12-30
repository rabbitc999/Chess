//! 围棋后端库：规则引擎、手工棋形 AI 与 HTTP 服务
/// 公共常量与棋盘坐标工具
pub mod types;
/// 提子、禁自杀、劫争、数子与合法着法
pub mod engine;
/// 手工规则与棋形模式匹配选点
pub mod heuristic;
/// 零依赖的极简 JSON HTTP 服务
pub mod http;
