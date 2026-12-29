# 围棋 · KataGo 自对弈强化学习 AI（HTML + TypeScript + Rust）

19×19 标准棋盘，支持人机对战与 AI 对战。规则包含提子、禁自杀、简单劫争，终局用中国数子法结算（贴目 6.5），可标记死子后重新计算。原来的 8 维线性评估、NNUE 与自对弈进化训练代码已全部移除，AI 改由 **KataGo + g170 b6c96 预训练权重** 驱动。

DeepMind 从未公开发布 AlphaGo / AlphaGo Zero / AlphaZero 的官方权重。KataGo 是 AlphaZero 思路的开源强化学习实现，同样采用自对弈训练的残差策略-价值网络与 PUCT 蒙特卡洛树搜索；本项目使用其 g170 训练轮次的 `g170-b6c96-s175395328-d26788732.bin.gz` 权重（6 个残差块 × 96 通道，CC0 公有领域），以 CPU Eigen AVX2 后端运行，无需 GPU 或 Python/ML 运行时。

## 一键运行（最简单）

**Windows**：双击 `运行围棋.bat`，或在 PowerShell 中执行 `.\运行围棋.ps1`；**Git Bash / macOS / Linux**：在目录下执行 `bash 运行围棋.sh`。

脚本会自动构建前端（如需）、启动 Rust + KataGo 后端，再在 `http://127.0.0.1:18084` 起本地服务器并打开浏览器。按 `Ctrl+C` 停止（会同时关闭后端）。也可直接运行 `node start.mjs`（可加 `--no-rust` 或 `--no-open`）。首次运行前需 `npm install`；后端二进制不存在时脚本会自动 `cargo build --release`。端口可用环境变量 `GO_PORT` 修改，启动前会校验该端口确实返回本页面。

在根目录执行 `npm run build:go` 后也可直接打开 `go/index.html`；若后端未启动，前端只做最小合法落点兜底并在引擎标签显示「备用」，完整棋力需要启动 Rust 后端。

## 玩法

- 人机对战：选择执黑（先手）或执白（后手），支持悔棋、提示一步、虚着 Pass。
- AI 对战：双方自动行棋，可切换 1 秒 / 0.5 秒落子速度，支持「显示结果」快进。双方统一调用 KataGo 搜索，无难度分档、无噪声、无随机采样；面板累计展示已结束对局的局数 / 平均手数 / 最短 / 最长，只作数据展示不设上限。
- 双方连续虚着即终局；此时可点「标记死子」，点击棋子加上叉号标记，结算会实时更新。
- 规则限制：**不做死活自动判断**。终局后请自行标记死子；这是轻量实现，不等同于完整围棋规则引擎。

## KataGo 引擎与配置

- 引擎程序：`models/katago/katago.exe`（官方 v1.19.0 Eigen AVX2 Windows x64 构建，附带运行所需 DLL）。
- 权重文件：`models/katago/g170-b6c96.bin.gz`（3.7 MB，CC0，g170 自对弈训练 1.75 亿步 / 2678 万行自对弈数据）。
- 配置文件：`models/katago/gtp.cfg`，基于官方 `default_gtp.cfg`，规则设为 `tromp-taylor`（与项目数子法、贴目 6.5 一致），`numSearchThreads = 4`、`maxPlayouts = 1200`、`maxTime = 4.0`，每步搜索约 0.3~1 秒。
- 通信方式：Rust 后端常驻一个 `katago.exe gtp` 子进程，通过 `set_position` 直接同步任意棋盘局面，再用 `genmove B/W` 获取着法并换算为项目索引（PASS 为 `-1`）。

```bash
npm run selftest      # 启动 KataGo 并验证开局选点（通常落在星位，如 R16）
```

## HTTP 接口

- `GET /health` → `{"status":"ok","engine":"katago","game":"go","board":19,"model":"g170-b6c96"}`
- `POST /move` body `{"board":[361 ints],"side":1|2}` → `{"pos":..,"row":..,"col":..,"gtp":"R16","ms":..,"engine":"katago"}`；也支持 `{"moves":[...]}` 着法序列，`pos` 为 `-1` 表示虚着。

## 测试

```bash
npm run test:all    # TS 类型检查 + Vitest + cargo test
```

覆盖提子、禁自杀、劫争点、数子与死子、开局候选、GTP 坐标换算、棋盘解析、离线兜底确定性。

## 说明

- 中国象棋与五子棋仍使用各自的引擎；根目录统一入口 `http://127.0.0.1:18080` 可同时切换三个游戏。
- g170 权重为 CC0 公有领域；KataGo 引擎源码见 https://github.com/lightvector/KataGo 。
