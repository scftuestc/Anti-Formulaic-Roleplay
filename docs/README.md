# 开发文档中心

> 类型：索引 | 状态：current | 最后核对：2026-11-14

这里是 AI八股智能替换 的维护者与开发 Agent 文档入口。面向用户的安装和使用说明仍在根目录 [README](../README.md)；测试的局部执行说明仍在 [tests/README](../tests/README.md)。

## 文档地图

| 文档 | 类型 | 状态 | 回答什么问题 | 更新方式 |
|---|---|---|---|---|
| [architecture.md](architecture.md) | 手册 | current | 模块谁负责、主流程怎么走、哪些契约不能破坏、应该复用哪些工具 | 架构或写入边界变化时原位置更新 |
| [development.md](development.md) | 手册 | current | 分支怎么用、如何本地开发、编码/提交/发布规则是什么 | 工作流变化时原位置更新 |
| [testing.md](testing.md) | 手册 | current | 测试有哪些、某项行为由哪个测试锁定、哪些只能手工验证 | 测试或 CI 变化时原位置更新 |
| [pitfalls.md](pitfalls.md) | 手册/经验库 | current | 哪些问题修过又复发、根因是什么、不要走哪些捷径 | 发现新回归模式时追加条目或更新现有条目 |
| [history.md](history.md) | 记录 | append-only | 项目如何演进、关键转折和已放弃方案是什么 | 只在新的开发阶段或版本节点追加 |
| [decisions.md](decisions.md) | 记录 | append-only | 为什么做这些产品/技术选择、哪些问题仍未决 | 新决策追加；推翻旧决策时新增并标 `supersedes` |

根目录 [AGENTS.md](../AGENTS.md) 是开发 Agent 的短入口；它只放硬约束和阅读顺序，不复制本目录内容。

## 推荐阅读路径

- **第一次接手项目**：`AGENTS.md` → 本页 → `architecture.md` → `development.md` → `testing.md` → `pitfalls.md`。
- **查某个设计为什么存在**：`decisions.md` → `history.md` → 对应代码和测试。
- **修 bug**：`pitfalls.md` → `testing.md` 中的契约映射 → `architecture.md` 中对应 owner。
- **改 AI 改写/保存/Deep Clean**：先读 `architecture.md` 的硬边界和风险热点，再读对应章节与测试，不要从搜索到的单个函数直接改。
- **准备发布**：`development.md` 的发布流程 → `testing.md` 的验收矩阵 → 更新 `history.md` 和 manifest。

## 事实优先级

发生冲突时，按以下顺序判断，不能把旧文档当成事实：

1. 当前运行代码；
2. 可执行测试和真实宿主验证结果；
3. 本目录的 current 手册；
4. `history.md`、`decisions.md` 等历史记录；
5. commit message、issue、聊天记录等二手线索。

发现文档与代码冲突时，先停止按文档执行，确认实际行为，然后修正文档。历史记录不得为了让过去“看起来正确”而重写。

## 当前基线

- 首次建立文档的基线日期：2026-11-14。
- `dev` 是产品分支和默认开发分支。
- 当时 `dev` HEAD 为 `f388cf6`，manifest 版本为 `3.7.1`。
- `main` 是上游/外部贡献同步线；`8ed5725` 已选择性合入 `dev`，不再处于待合并状态。
- 建立文档体系前共 129 个提交；当时完整测试为 300 项通过。加入 `tests/docs-integrity.mjs` 后，测试数量以实际运行为准。
- 这些数字是历史基线，不是永久常量。版本以 [manifest.json](../manifest.json) 为准，测试数量以实际运行结果为准。

## 文档维护规则

### current 手册

- 开头保留“类型 / 状态 / 最后核对”元信息。
- 修改对应代码、测试或工作流时，在同一提交或同一批提交中更新受影响的手册。
- 事实引用使用“仓库相对路径 + 导出函数/测试名”，不写行号；行号会迅速过期。
- 不粘贴整段实现代码。文档负责导航、边界和原因，代码负责细节。
- 不写本机绝对路径、个人目录、API Key、聊天正文或诊断正文。

### append-only 记录

- `history.md` 以阶段和版本为章节追加，不删除旧章节，不修改已发生的事实。
- `decisions.md` 的决策用 `D-xxx` 编号；推翻时新增编号并在旧条目写 `superseded by D-xxx`，不要删除旧理由。
- 新决策必须写“背景、决策、后果、证据”；没有直接证据的动机标“推断/待确认”。

### 何时必须更新文档

| 变化 | 必须更新 |
|---|---|
| 新增/删除顶层 `src/` 目录、模块 owner、消息/保存/Diff 契约 | `architecture.md` |
| 修改分支模型、测试命令、代码风格、发布步骤 | `development.md` |
| 增删测试、改变 fake host、发现新的缺测区 | `testing.md` |
| 修复可复发的 bug、发现新的错误模式 | `pitfalls.md` |
| 版本发布、阶段完成、方案被放弃 | `history.md` |
| 产品边界、架构取舍、不可逆兼容决策 | `decisions.md` |
| 新增或移动文档 | 本页索引，并通过 `tests/docs-integrity.mjs` |

## 文档之外的事实源

- 完整逐提交历史：`git log --reverse --oneline --decorate`。
- 发布标签：`git tag -n`；当前历史标签包括 `v3.6`、`v3.7`、`v3.7.1`。
- 模块边界的第一手说明：各源码文件顶部的 `Owns ...` 注释。
- 行为契约：`tests/*.mjs` 的测试名和断言。
- 发布摘要：`manifest.json` 的 `version` 与 `update_note`；用户向发布说明以 GitHub Release 为准。

## 校验

文档结构、相对链接和元信息由 [tests/docs-integrity.mjs](../tests/docs-integrity.mjs) 自动检查，现有 `npm test` 会一并运行。该检查只防止文档结构腐烂，不替代对技术事实的核对。
