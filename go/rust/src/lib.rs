//! 围棋后端库：规则引擎、KataGo GTP 桥接与 HTTP 服务
/// 公共常量与棋盘坐标工具
pub mod types;
/// 提子、禁自杀、劫争、数子与合法着法
pub mod engine;
/// KataGo GTP 子进程与坐标换算
pub mod katago;
/// 零依赖的极简 JSON HTTP 服务
pub mod http;
