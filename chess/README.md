# 中国象棋 · 人机对战（HTML + TypeScript + Rust）

一个完整可运行的中国象棋对战程序：前端用 HTML Canvas + TypeScript + npm 工具链，后端使用**零第三方 crate 的 Rust** 实现规则引擎、搜索、强化学习训练与本地 HTTP 服务。

## 一键运行（最简单）

**Windows**：双击 `运行象棋.bat`；**Git Bash / macOS / Linux**：在目录下执行 `bash 运行象棋.sh`。

脚本会自动完成：构建前端（如需）→ 启动 Rust 后端 → 起本地服务器并打开浏览器。默认访问 `http://127.0.0.1:8080`，按 `Ctrl+C` 停止（会同时关闭后端）。端口可用环境变量 `CHESS_PORT` 修改。

也可直接运行启动器：`node start.mjs`（可加 `--no-rust` 只用内置引擎、`--no-open` 不弹浏览器）。首次运行前需 `npm install`；后端二进制不存在时脚本会自动 `cargo build --release`。

## 手动运行

```bash
cd D:/Desktop/Workspace/Chess
npm install
npm run build
```

然后用浏览器打开 `index.html` 即可开始对弈。不启动 Rust 后端时，前端自动使用内置的 TypeScript 引擎，功能完全可用。

右侧控制面板：
- **对战模式**：人机对战（可选执红先手 / 执黑后手）或 AI 对战（红黑双方 AI 自动持续对弈至终局）。双方统一用**最强搜索**（5 层迭代加深，无噪声、无随机采样），不设步数上限、不人为控制对局长度，胜负完全由策略决定。
- **落子速度**（AI 对战）：1 秒 / 步 或 0.5 秒 / 步，切换后对正在进行的对局立即生效。
- **显示结果**（AI 对战）：让双方 AI 立即连续落子快进到终局，直接停在「红方 / 黑方 AI 获胜」的结果上；当前局已结束时再点会自动开新局继续推演，方便连续观看多盘。
- **对局统计**（AI 对战）：实时累计已结束对局的局数、平均手数、最短与最长手数。只展示数据，不设上限。
- **新开一局 / 悔棋 / 提示一步**：提示一步只在人机模式可用，高亮 AI 推荐的走法。

### 启用 Rust 后端（可选，推荐）

```bash
npm run backend          # 监听 http://127.0.0.1:18081
```

保持该窗口运行，再打开/刷新 `index.html`。AI 改由 Rust 搜索计算（跑分更快、棋力更强），红黑双方走子均支持。后端不可用时自动回退到前端引擎。

## 强化学习训练

```bash
npm run train            # 1500 局自博弈强化学习，约 2~3 秒，生成 models/rl-weights.json
npm run build            # 权重被打包进前端，需重新构建
```

## NNUE 评估网络（业界主流方案）

评估函数已从线性打分升级为 **NNUE（Efficiently Updatable Neural Network）**，与 Pikafish / Stockfish 同构的轻量版：

- 输入：棋子-格子稀疏特征（14 类相对棋子 × 90 格 = 1260 维），红黑双视角；
- 网络：累加器（32 维，走子增量更新）→ SCReLU → 输出标量；
- 训练：自对弈采样局面，以浅层搜索自举分 + 子力探针 + 终局胜负锚定作目标，Adam 优化；
- 推理：Rust 后端与 TypeScript 前端回退引擎**共用同一网络**，权重内联进 `models/rl-weights.json` 的 `nnue` 字段（保留 material/pst/tempo 兼容旧逻辑）。

```bash
npm run train:nnue       # 150 局采样训练 NNUE 网络，写入 models/rl-weights.json
npm run build            # 重新打包权重进前端
```

详细命令：`cargo run --release --manifest-path rust/Cargo.toml -- train-nnue --games 300 --out models/rl-weights.json`。
后端 `/health` 返回 `nnue:true` 表示已加载网络。未加载时自动回退线性评估。

训练算法（见 `rust/src/rl.rs`）：

- 智能体执红/执黑交替，与一个带探索噪声的基线策略对弈；
- 状态价值 `V(s) = w·φ(s)`，策略 `π(a|s) = softmax(w·φ(s∘a)/T)`；
- 共享线性参数 `w`，用 **REINFORCE 策略梯度 + TD 评论家** 更新：
  `w += α·A·(φ_a − Eπ[φ])/T + β·A·φ(s)`，其中 `A = G − V(s)`；
- 终局胜负给出奖励；和棋用**中性基线权重**按子力优势裁决，避免奖励过于稀疏（这是能学出效果的关键）；
- 训练日志显示对基线的胜率从 **50.0% 提升到约 83.8%**，学习到的子力权重排序也符合棋理（车 > 马/炮 > 兵 > 士/象）。

`--init zero` 表示从近乎零的知识起步；默认 `--init default` 则从启发式权重微调。

### 统一搜索与对局统计

原汁原味的强化学习对战：AI 双方统一使用**同一套最强搜索**——5 层迭代加深 + 置换表 + 静态搜索，评估用训练出的 NNUE 网络。不设难度分档、不注入噪声、不做随机采样、不限制步数（没有最短手数门槛、没有裁决上限）。对局完全按策略自然进行到将死/困毙/自然限着，胜负由棋力决定。

由于去掉了所有随机性，同一开局每盘走法完全一致（确定性最优）。AI 对战面板会累计展示已结束对局的**局数、平均手数、最短、最长**——只作数据展示，不构成任何限制。

可用模拟命令复测手数分布（与页面 AI 对战一致：统一最强搜索，无噪声、无节奏限制）：

```bash
npm run simulate          # Rust 引擎，150 局
npm run simulate:ts       # 浏览器 TS 回退引擎，60 局
npx tsx scripts/simulate.ts 60   # 浏览器 TS 引擎，60 局
```

实测（Rust 与 TS 引擎各 40/60 局）：平均 **28.0 手**、最短 = 最长 = 28 手，双方走法完全确定（后手胜）。这是无随机性下的真实数据，不再是人为拉长的结果。

## 统一搜索配置

| 模式 | 搜索 | 随机性 | 步数限制 |
| --- | --- | --- | --- |
| 人机 / AI 对战 | 5 层迭代加深 + 置换表 + 静态搜索 | 无 | 无 |

## 测试

```bash
npm run test:all         # TypeScript 类型检查 + Vitest(29 项) + cargo test(15 项)
npm test                 # 仅前端测试
npm run test:rust        # 仅 Rust 测试
```

规则测试覆盖：初始局面 44 个合法走法、`perft(2)=1920`、蹩马腿、塞象眼、象不过河、炮翻山、兵过河前不可横走、九宫限制、飞将、将死/困毙判定、do/undo 可逆性、FEN 往返、哈希、搜索选点、无节奏限制时可正常将死与 RL 训练写文件。

## 目录结构

```
.
├── index.html                 # 页面与样式
├── src/                       # TypeScript 前端
│   ├── types.ts board.ts moves.ts     # 规则引擎
│   ├── evaluation.ts search.ts        # 评估与 alpha-beta 搜索（浏览器回退引擎）
│   ├── ai.ts                          # 统一搜索配置、Rust/TS 双引擎调度
│   └── main.ts                        # Canvas 绘制与对局交互
├── tests/                     # Vitest 测试
├── models/rl-weights.json     # 强化学习产出的权重（构建时打包）
├── rust/                      # Rust 后端
│   ├── src/{types,engine,moves,eval,search,rl,http}.rs
│   └── tests/engine.rs        # cargo test
└── dist/app.js                # esbuild 构建产物
```

## HTTP 接口

- `GET /health` → `{"ok":true,"backend":"rust","trained":true}`
- `POST /move` body `{"fen":"..."}` → `{"from":..,"to":..,"score":..,"nodes":..,"backend":"rust"}`（统一最强搜索，忽略旧 level 字段）
- `POST /train` body `{"games":500,"out":"models/rl-weights.json"}` → 训练摘要

## 说明

- 训练得到的是 NNUE 评估权重；AI 在此权重上统一做 5 层搜索，无难度分档。
- 中国象棋规则中，困毙判负、60 回合无吃子判和（代码中 120 半回合），均已实现。
