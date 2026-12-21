//! 围棋后端库：规则引擎、评估、NNUE 训练、强化学习与 HTTP 服务
/// 公共常量与棋盘坐标工具
pub mod types;
/// 提子、禁自杀、劫争、数子与特征抽取
pub mod engine;
/// 线性权重、alpha-beta 搜索与选点入口
pub mod eval;
/// NNUE 网络结构、推理与 Adam 训练器
pub mod nnue;
/// 自对弈采样与 NNUE 训练命令
pub mod train_nnue;
/// 进化策略强化学习：更新线性评估权重
pub mod rl;
/// 零依赖的极简 JSON HTTP 服务
pub mod http;
