# 中国象棋 · FC《中国象棋》原版老头难度 AI（HTML + TypeScript + Rust）

一个完整可运行的中国象棋对战程序：前端用 HTML Canvas + TypeScript + npm 工具链，后端使用**零第三方 crate 的 Rust** 实现规则引擎、FC《中国象棋》原版 AI 与本地 HTTP 服务。原来的强化学习、NNUE 与自训练代码已全部移除。

AI 算法移植自 FC/小霸王《中国象棋 [TXC]》（ROM `Zhong Guo Xiang Qi (ChT).nes`，SHA-256 `f2a8aadfba05ed8566d3ec54285aca9ee2bb9408658e2a67f0cdea3aa1969f9b`）的逆向还原成果。它不是神经网络，也不依赖开局库或置换表，而是原版的表格驱动走法生成、位置评分表、迭代加深、窄窗口搜索、主变化优先、双杀手着法与选择性延伸。菜单三档「小孩 / 大人 / 老头」对应基础深度 2 / 3 / 4，其中「老头」通过选择性吃子与将军延伸在内部最深可达 12 层。前端 TypeScript 与后端 Rust 共用同一套从 ROM 提取的数值表与搜索流程，初始局面「老头」档逐节点对齐原版：`h2e2`，红方评分 0，18644 个节点。

## 一键运行（最简单）

**Windows**：双击 `运行象棋.bat`，或在 PowerShell 中执行 `.\运行象棋.ps1`；**Git Bash / macOS / Linux**：在目录下执行 `bash 运行象棋.sh`。

脚本会自动完成：构建前端（如需）→ 启动 Rust 后端 → 起本地服务器并打开浏览器。默认访问 `http://127.0.0.1:18080`，按 `Ctrl+C` 停止（会同时关闭后端）。端口可用环境变量 `CHESS_PORT` 修改；启动前会校验该端口确实返回本页面，若被其他本地服务占用会直接报错提示换端口。

也可直接运行启动器：`node start.mjs`（可加 `--no-rust` 只用内置引擎、`--no-open` 不弹浏览器）。首次运行前需 `npm install`；后端二进制不存在时脚本会自动 `cargo build --release`。

## 手动运行

```bash
cd D:/Desktop/Workspace/Chess
npm install
npm run build
```

然后用浏览器打开 `index.html` 即可开始对弈。不启动 Rust 后端时，前端自动使用内置的 TypeScript FC 引擎，功能完全可用。

右侧控制面板：

- **AI 难度**：小孩（2 层）、大人（3 层）、老头（4 层），默认老头，对应 FC 原版菜单三档。
- **对战模式**：人机对战（可选执红先手 / 执黑后手）或 AI 对战（红黑双方 AI 自动持续对弈至终局），不设步数上限。
- **落子速度**（AI 对战）：1 秒 / 步 或 0.5 秒 / 步，切换后对正在进行的对局立即生效。
- **显示结果**（AI 对战）：让双方 AI 立即连续落子快进到终局，直接停在「红方 / 黑方 AI 获胜」的结果上；当前局已结束时再点会自动开新局继续推演。
- **对局统计**（AI 对战）：实时累计已结束对局的局数、平均手数、最短与最长手数，只作展示，不设上限。
- **新开一局 / 悔棋 / 提示一步**：提示一步只在人机模式可用，高亮当前难度下 AI 推荐的走法。

### 启用 Rust 后端（可选，推荐）

```bash
npm run backend          # 监听 http://127.0.0.1:18081
```

保持该窗口运行，再打开/刷新 `index.html`。AI 改由 Rust 后端计算，红黑双方走子均支持。后端不可用时自动回退到前端引擎，两者使用同一套 FC 原版逻辑，结果一致。

## FC 原版引擎实现要点

- 坐标转换：FC 内部为 `file * 12 + rank`（每列 12 格，红方底线 rank=0），本项目为 `row * 9 + col`（row 0 为黑方底线），由 `fcSquareToSquare` / `squareToFcSquare` 与 Rust 的 `fc_square_to_square` 负责换算。
- 表格：`src/txcTables.ts` 与 `rust/src/txc_tables.rs` 保存从 ROM 提取的 `square_mask`、`piece_mask`、`destination_mask`、`delta_mask`、`step_table`、`direction_index`、`directions` 与 `piece_square` 位置评分表。
- 搜索：`txcSearch` / `txc_search` 实现迭代加深、50 单位窄窗口、回吃排序、双杀手着法、两层回退着法筛选与选择性延伸，并保留原版若干表格/边界行为以保证逐节点一致。
- 验证：`search` 命令可把 FEN 与着法序列交给 Rust 引擎，与逆向参考程序逐项比对 bestmove、score 与 nodes。

```bash
cargo run --release --manifest-path rust/Cargo.toml -- search --depth 4
cargo run --release --manifest-path rust/Cargo.toml -- selftest
cargo run --release --manifest-path rust/Cargo.toml -- bench
cargo run --release --manifest-path rust/Cargo.toml -- simulate --games 100 --depth 4
```

## 测试

```bash
npm run test:all         # TypeScript 类型检查 + Vitest + cargo test
npm test                 # 仅前端测试
npm run test:rust        # 仅 Rust 测试
```

前端与 Rust 测试都覆盖规则（初始 44 个合法走法、蹩马腿、塞象眼、象不过河、炮翻山、兵过河限制、九宫、飞将、将死/困毙、FEN 往返、走子可逆）与 FC 引擎对照（三档难度、坐标换算、初始局面 1~4 层逐节点结果、吃子与一步杀战术）。

## 目录结构

```
.
├── index.html                 # 页面与样式（含 FC 难度选择）
├── src/                       # TypeScript 前端
│   ├── types.ts board.ts moves.ts session.ts   # 规则引擎
│   ├── txcTables.ts txc.ts                     # FC 原版 AI 回退引擎
│   ├── ai.ts                                   # Rust/TS 双引擎调度与难度配置
│   └── main.ts                                 # Canvas 绘制与对局交互
├── tests/                     # Vitest 测试
├── rust/                      # Rust 后端
│   ├── src/{types,engine,moves,txc_tables,txc,http}.rs
│   └── tests/engine.rs        # cargo test
└── dist/app.js                # esbuild 构建产物
```

## HTTP 接口

- `GET /health` → `{"ok":true,"backend":"rust","engine":"fc-txc","difficulty":"oldman"}`
- `POST /move` body `{"fen":"...","difficulty":"oldman"}` → `{"from":..,"to":..,"score":..,"depth":..,"nodes":..,"backend":"rust"}`；`difficulty` 可取 `child` / `adult` / `oldman`，也可用 `depth` 传 1~4，默认老头 4 层。

## 说明

- 中国象棋规则中，困毙判负、60 回合无吃子判和（代码中 120 半回合），均已实现。
- 搜索是确定性的，相同局面与档位每次都会给出同一着法。
