# 围棋 · 人机对战（HTML + TypeScript + Rust + 自对弈强化学习）

19 路标准棋盘，支持人机对战与 AI 对战。规则包含提子、禁自杀、简单劫争，终局用中国数子法结算（贴目 6.5），可标记死子后重新计算。

## 运行

在根目录执行 `npm run build:go` 后打开 `go/index.html`；或用统一入口 `node start.mjs`。独立启动：

```bash
cd go
npm install       # 若未使用根目录共享依赖
node start.mjs    # 默认 http://127.0.0.1:8082，后端 18083
```

`node start.mjs --no-rust` 只用浏览器内置 TS 引擎；`--no-open` 不自动打开浏览器。

## 玩法

- 人机对战：选择执黑（先手）或执白（后手），支持悔棋、提示一步、虚着 Pass。
- AI 对战：双方自动行棋，可切换 1 秒 / 0.5 秒落子速度，支持「显示结果」快进。双方统一用最强选点，无难度分档、无噪声、无随机采样；面板累计展示已结束对局的局数 / 平均手数 / 最短 / 最长，只作数据展示不设上限。
- 双方连续虚着即终局；此时可点「标记死子」，点击棋子加上叉号标记，结算会实时更新。
- 规则限制：**不做死活自动判断**。终局后请自行标记死子；这是轻量实现，不等同于完整围棋规则引擎。

## AI 与训练

8 维特征：提子数、落子后己方气数、相邻己方子数、打吃对方块数、中心位置、己方是否入打吃、周边空点数、局面领先程度。

### NNUE 评估网络

在 8 维线性评估之外，额外接入 **NNUE**（与 Pikafish / Stockfish 同构的轻量版）：稀疏棋子-格子特征（2 视角色 × 361 点 = 722 维）→ 累加器（32 维）→ SCReLU → 局面分。Rust 后端与 TypeScript 前端回退引擎共用同一网络，权重内联进 `models/rl-weights.json` 的 `nnue` 字段（komi 等字段保留）。选点时在 8 维线性分上叠加 NNUE 落子后局面分。

```bash
npm run train:nnue   # 120 局采样训练 NNUE 网络，写入 models/rl-weights.json
npm run build        # 重新打包权重进前端
```

训练目标为中国数子法的领先目数 + 终局胜负锚定，Adam 优化。后端 `/health` 的 `nnue` 字段表示是否加载；未加载时自动回退纯线性评估。

```bash
npm run train         # 600 局自对弈预算，15 轮进化策略
npm run train:scratch # 从零权重训练
npm run train:quick   # 60 局快速训练
npm run build         # 权重内联进 dist/app.js
npm run simulate      # 基线策略对局统计
```

训练算法为自对弈进化策略：每轮采样 10 组权重扰动，每组对基线打 4 局（双方轮流执黑/白），适应度 = 对基线胜负得分（不再加入棋局长度 shaping，胜负即唯一目标）。训练结果写入 `models/rl-weights.json`，前端构建时内联，Rust 后端启动时读取同一份文件。

选点统一为最强配置：确定性地取评估最优着（topK=1、无噪声），5 层递归 negamax（alpha-beta 剪枝，每层候选取即时分 top-8），无难度分档、无随机采样。提示一步与实战用同一配置。

## HTTP 接口

```bash
curl http://127.0.0.1:18083/health
curl -X POST http://127.0.0.1:18083/move -H 'Content-Type: application/json' \
  -d '{"board":[361 ints],"side":1,"level":"medium","seed":123,"noise":0.5}'
```

返回 `{"pos":...,"row":...,"col":...,"score":...,"nodes":...,"level":"...","engine":"rust"}`；`pos` 为 -1 表示建议虚着。

## 测试

```bash
npm run test:all    # TS 类型检查 + Vitest(25) + cargo test(14)
```

覆盖提子、禁自杀、劫争点、数子与死子、开局候选、特征维度、AI 可复现性、权重往返、训练写文件与 HTTP 参数解析。
