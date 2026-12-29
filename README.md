# 棋类对战合集 · 中国象棋 + 五子棋 + 围棋

一个统一项目，包含三个可切换的棋类游戏：

- **中国象棋**：人机对战 / AI 对战，Rust 搜索后端 + 浏览器内置回退引擎，移植 FC《中国象棋》原版「老头」难度 AI（小孩 / 大人 / 老头三档）。
- **五子棋**：15×15 标准棋盘，人机对战 / AI 对战，同样支持 Rust 后端与浏览器回退引擎；AI 使用朴素棋型启发式搜索，不含强化学习与训练权重。
- **围棋**：19 路标准棋盘，提子 / 禁自杀 / 劫争规则，中国数子法结算（贴目 6.5，支持标记死子）；AI 使用 KataGo g170 自对弈强化学习权重与 PUCT 树搜索，人机 / AI 对战均可。

页面顶部切换游戏；五子棋使用朴素棋型启发式（5 格窗口分档 + 邻域候选 + alpha-beta 搜索）、围棋使用 KataGo g170 自对弈强化学习网络搜索，两者不设难度分档、无噪声、无随机采样；中国象棋按 FC 原版菜单提供小孩 / 大人 / 老头三档难度，默认老头。三者都不限制步数，AI 对战面板只累计展示手数统计，执棋、悔棋、提示等功能保持不变。

## 一键运行（最简单）

**Windows** 下双击根目录的 `运行棋类游戏.bat`，或在 PowerShell 中运行 `.\运行棋类游戏.ps1`；**Git Bash / macOS / Linux** 下执行 `bash 运行棋类游戏.sh`。

脚本会自动检查/构建三个前端、启动三个 Rust 后端，然后在 `http://127.0.0.1:18080` 托管统一入口页并打开浏览器。按 `Ctrl+C` 停止（会同时关闭三个后端）。端口可用环境变量 `CHESS_PORT` 修改；启动前会校验该端口返回的确实是本页面，若被其他本地服务占用会直接提示换端口。

也可直接运行：

```bash
node start.mjs              # 完整启动
node start.mjs --no-rust    # 不启动后端，只用浏览器内置引擎
node start.mjs --no-open    # 不自动打开浏览器
```

首次运行前需 `npm install`。后端二进制不存在时脚本会自动 `cargo build --release`。

## 直接打开页面

不启动后端时也可以直接用浏览器打开根目录 `index.html`，一键脚本构建的三个 `dist/app.js` 已内联各自的前端引擎，前端引擎完全可用。围棋的完整棋力需要启动 Rust + KataGo 后端，未启动时只做最小合法落点兜底。

## 目录结构

```
.
├── index.html                  # 统一入口：中国象棋 / 五子棋 / 围棋 切换
├── start.mjs                   # 统一启动器（静态服务 + 三个后端）
├── package.json                # 统一脚本入口
├── node_modules/               # 三个子项目共用的前端依赖
├── chess/                      # 中国象棋子项目
│   ├── index.html src/ tests/ rust/ dist/
│   ├── package.json start.mjs README.md
│   └── 运行象棋.bat / 运行象棋.sh   # 可单独启动象棋
├── gomoku/                     # 五子棋子项目
│   ├── index.html src/ tests/ rust/ dist/
│   ├── package.json start.mjs README.md
│   └── 运行五子棋.bat / 运行五子棋.sh # 可单独启动五子棋
└── go/                         # 围棋子项目
    ├── index.html src/ tests/ models/katago/ rust/ dist/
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
npm run move:gomoku
npm run simulate:chess / npm run simulate:go
```

也可以进入 `chess/`、`gomoku/` 或 `go/` 目录，按各自 README 中的命令独立运行（当前合并版本把前端依赖统一放在根目录，子项目通过向上一级解析 `node_modules`）。

## 后端接口

| 游戏 | 端口 | 健康检查 | 走子 |
| --- | --- | --- | --- |
| 中国象棋 | 18081 | `GET /health` | `POST /move`，body `{"fen":"...","difficulty":"oldman"}` |
| 五子棋 | 18082 | `GET /health` | `POST /move`，body `{"moves":[...],"forbidden":true}` |
| 围棋 | 18083 | `GET /health` | `POST /move`，body `{"board":[361 ints],"side":1\|2}` |

五子棋还支持 `board` + `side` 输入；围棋也支持 `moves` 着法序列。中国象棋后端按 FC 原版三档难度搜索、不加载权重文件；围棋后端常驻 KataGo GTP 子进程并加载 CC0 的 g170 b6c96 自对弈权重；五子棋后端使用朴素棋型启发式搜索，不加载权重文件，旧 `level` / `seed` / `noise` 字段已移除。

## 规则与实现要点

- 中国象棋：蹩马腿、塞象眼、炮翻山、九宫限制、飞将、将死/困毙、60 回合无吃子判和；AI 移植自 FC《中国象棋》原版 ROM 逆向算法，用位置评分表与表格驱动走法生成，配合迭代加深、窄窗口、主变化优先、双杀手与选择性延伸，提供小孩 / 大人 / 老头三档（默认老头）。
- 五子棋：15×15、5 格窗口棋型分档 + 邻域候选排序 + 3 层 alpha-beta 极大极小搜索，无强化学习与训练权重；无节奏控制，对局自然进行。可切换黑方禁手（三三 / 四四 / 长连），开启时禁用长连胜、AI 自动避开禁手点；关闭时恢复长连算胜。
- 围棋：19 路、提子 / 禁自杀 / 简单劫，中国数子法 + 贴目 6.5 + 死子标记；AI 使用 KataGo 官方 v1.19.0 Eigen AVX2 引擎与 g170 b6c96 自对弈强化学习权重（6 残差块 × 96 通道，CC0），通过 `set_position` + `genmove` 执行 PUCT 树搜索，AI 对战含虚着与终局标记死子结算。
- 三者的 AI 对战都有落子速度切换与「显示结果」快进，并累计展示手数统计（局数 / 平均 / 最短 / 最长，只展示不设限）；人机对战支持悔棋与提示一步。

各子项目 `README.md` 中包含更详细的算法说明、测试覆盖与 HTTP 示例。

## 许可证

本项目采用 [MIT 许可证](LICENSE)，可自由使用、修改与分发。
