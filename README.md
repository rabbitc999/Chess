# 棋类对战合集 · 中国象棋 + 五子棋 + 围棋

一个统一项目，包含三个可切换的棋类游戏：

- **中国象棋**：人机对战 / AI 对战，Rust 搜索后端 + 浏览器内置回退引擎，强化学习训练权重。
- **五子棋**：15×15 标准棋盘，人机对战 / AI 对战，同样支持 Rust 后端与浏览器回退引擎。
- **围棋**：19 路标准棋盘，提子 / 禁自杀 / 劫争规则，中国数子法结算（贴目 6.5，支持标记死子）；AI 使用自对弈强化学习训练的线性评估权重，人机 / AI 对战均可。

页面顶部切换游戏；三个游戏统一使用各自训练出的最强策略对战——**不设难度分档、无噪声、无随机采样、不限制步数**，AI 对战面板只累计展示手数统计。执棋、悔棋、提示等功能保持不变。

## 一键运行（最简单）

**Windows**：双击根目录的 `运行棋类游戏.bat`，或在 PowerShell 中运行 `.\运行棋类游戏.ps1`；**Git Bash / macOS / Linux**：执行 `bash 运行棋类游戏.sh`。

脚本会自动完成：检查/构建三个前端 → 启动三个 Rust 后端 → 在 `http://127.0.0.1:8080` 托管统一入口页并打开浏览器。按 `Ctrl+C` 停止（会同时关闭三个后端）。端口可用环境变量 `CHESS_PORT` 修改。

也可直接运行：

```bash
node start.mjs              # 完整启动
node start.mjs --no-rust    # 不启动后端，只用浏览器内置引擎
node start.mjs --no-open    # 不自动打开浏览器
```

首次运行前需 `npm install`。后端二进制不存在时脚本会自动 `cargo build --release`。

## 直接打开页面

不启动后端时也可以直接用浏览器打开根目录 `index.html`：一键脚本构建的 `dist/app.js` 已内联训练权重，前端引擎完全可用。若后端未启动，页面会自动回退到浏览器内置引擎。

## 目录结构

```
.
├── index.html                  # 统一入口：中国象棋 / 五子棋 / 围棋 切换
├── start.mjs                   # 统一启动器（静态服务 + 三个后端）
├── package.json                # 统一脚本入口
├── node_modules/               # 三个子项目共用的前端依赖
├── chess/                      # 中国象棋子项目
│   ├── index.html src/ tests/ models/ rust/ dist/
│   ├── package.json start.mjs README.md
│   └── 运行象棋.bat / 运行象棋.sh   # 可单独启动象棋
├── gomoku/                     # 五子棋子项目
│   ├── index.html src/ tests/ models/ rust/ dist/
│   ├── package.json start.mjs README.md
│   └── 运行五子棋.bat / 运行五子棋.sh # 可单独启动五子棋
└── go/                         # 围棋子项目
    ├── index.html src/ tests/ models/ rust/ dist/
    ├── package.json start.mjs README.md
    └── 运行围棋.bat / 运行围棋.sh # 可单独启动围棋
```

三个子项目都保留了自己的 `package.json` 与 `README.md`，可以单独运行和测试；根目录提供统一入口。原独立目录 `D:/Desktop/Workspace/Gomoku` 未删除，作为迁移备份保留。

## 常用命令（在根目录执行）

```bash
npm install             # 安装共享前端依赖
npm run build           # 构建三个前端
npm run typecheck       # 三个项目的 TypeScript 类型检查
npm test                # 三个项目的 Vitest 测试
npm run test:rust       # 三个项目的 cargo test
npm run test:all        # 以上全部
```

单独操作某个游戏：

```bash
npm run build:chess / npm run build:gomoku / npm run build:go
npm run backend:chess  # http://127.0.0.1:18081
npm run backend:gomoku # http://127.0.0.1:18082
npm run backend:go     # http://127.0.0.1:18083
npm run train:chess / npm run train:gomoku / npm run train:go
npm run simulate:chess / npm run simulate:gomoku / npm run simulate:go
```

也可以进入 `chess/`、`gomoku/` 或 `go/` 目录，按各自 README 中的命令独立运行（当前合并版本把前端依赖统一放在根目录，子项目通过向上一级解析 `node_modules`）。

## 后端接口

| 游戏 | 端口 | 健康检查 | 走子 |
| --- | --- | --- | --- |
| 中国象棋 | 18081 | `GET /health` | `POST /move`，body `{"fen":"..."}` |
| 五子棋 | 18082 | `GET /health` | `POST /move`，body `{"moves":[...],"forbidden":true}` |
| 围棋 | 18083 | `GET /health` | `POST /move`，body `{"board":[361 ints],"side":1\|2}` |

五子棋还支持 `board` + `side` 输入。三个后端都统一用最强搜索，旧 `level` / `seed` / `noise` 字段保留兼容但已忽略。训练分别使用 `train:chess` / `train:gomoku` / `train:go`，结果写入各自子项目的 `models/rl-weights.json`，重新构建后内联进前端。围棋训练采用自对弈进化策略：每轮采样 10 组权重扰动、每组对基线打 4 局，以适应度（只看胜负）更新权重。

## 规则与实现要点

- 中国象棋：蹩马腿、塞象眼、炮翻山、九宫限制、飞将、将死/困毙、60 回合无吃子判和；统一 3 层迭代加深 + 置换表 + 静态搜索 + NNUE 评估，无难度分档与步数限制。
- 五子棋：15×15、16 维特征 + NNUE 评估 + alpha-beta；无节奏控制，对局自然进行。可切换黑方禁手（三三 / 四四 / 长连），开启时禁用长连胜、AI 自动避开禁手点；关闭时恢复长连算胜。
- 围棋：19 路、提子 / 禁自杀 / 简单劫，中国数子法 + 贴目 6.5 + 死子标记；8 维特征 + NNUE 由自对弈强化学习训练，统一最强选点（确定性取最优 + 一层应手预测），AI 对战含虚着与领先时接受终局。
- 三者的 AI 对战都有落子速度切换与「显示结果」快进，并累计展示手数统计（局数 / 平均 / 最短 / 最长，只展示不设限）；人机对战支持悔棋与提示一步。

各子项目 `README.md` 中包含更详细的训练参数、测试覆盖与 HTTP 示例。

## 许可证

本项目采用 [MIT 许可证](LICENSE)，可自由使用、修改与分发。
