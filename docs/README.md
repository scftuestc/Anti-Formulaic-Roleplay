# 开发文档中心

> 类型：索引 | 状态：current | 最后核对：2026-11-30

这里是维护者与开发 Agent 的文档入口。用户说明见根目录 [README](../README.md)，当前版本以 [manifest.json](../manifest.json) 为准。

## 任务路由

从 [AGENTS.md](../AGENTS.md) 进入后，按下表选择最小阅读集。**不要顺序通读整个 docs；普通修复不读历史和决策全文。**

| 任务 | 只读这些入口，再沿链接定位 |
|---|---|
| 局部 bug、小功能、重构 | [architecture「修改导航」](architecture.md#修改导航) → 对应 owner、P-xx 陷阱、C-xx 契约和测试 |
| 跨模块设计、消息/资源写入 | architecture 的[硬边界](architecture.md#硬边界) → 相关[数据流](architecture.md#关键数据流)与[领域契约](architecture.md#不可破坏的领域契约) |
| 新增或修改测试 | testing 的[运行方式](testing.md#运行方式) → 对应测试分类 → [新增测试规范](testing.md#新增测试规范) |
| 评估测试风险、准备手工验收 | testing 的[已知缺测区](testing.md#已知缺测区)与[手工验收矩阵](testing.md#手工验收矩阵) |
| 分支、提交、发布或本地加载 | development 的对应章节；合并 main 先读[分支模型](development.md#分支模型) |
| 修复复发问题 | [pitfalls「陷阱索引」](pitfalls.md#陷阱索引) → 指定 P-xx，不通读其他条目 |
| 合并 main、恢复功能、改变产品边界 | development 分支模型 → decisions 的 D-001/D-013 等相关条目 → history 对应阶段 |
| 追查设计原因或版本演变 | [decisions「决策索引」](decisions.md#决策索引)或[history「总体时间线」](history.md#总体时间线)，只展开相关条目 |
| 维护文档 | 本页[维护文档](#维护文档)与[校验](#校验) |

如果导航与代码不符，停止按旧描述修改，先核实代码和测试，再更新导航。

## 文档地图

| 文档 | 类型 | 职责 | 更新方式 |
|---|---|---|---|
| [architecture.md](architecture.md) | current 手册 | owner、写入边界、数据流、契约、共享工具和修改导航 | 架构或契约变化时原地更新 |
| [development.md](development.md) | current 手册 | 无构建开发、分支、兼容、提交和发布 | 工作流变化时原地更新 |
| [testing.md](testing.md) | current 手册 | 测试清单、缺测区、新增规范和手工验收 | 测试或 CI 变化时原地更新 |
| [pitfalls.md](pitfalls.md) | current 经验库 | 可复发问题、根因、防护、回归和禁止捷径 | 新失败模式追加；防护变化时更新对应条目 |
| [history.md](history.md) | append-only 记录 | 阶段、版本节点和退役方案 | 只在新阶段或版本节点追加 |
| [decisions.md](decisions.md) | append-only 记录 | 产品/技术决策、证据和开放问题 | 新决策追加；推翻时标 `supersedes` |

## 事实优先级

发生冲突时依次以当前代码、可执行测试与真实宿主结果、current 手册、历史/决策、commit message 等二手线索为准。历史记录描述当时状态，不能覆盖当前行为。

引用使用“仓库相对路径 + 导出符号/测试名”，不写易过期的行号。完整逐提交事实仍由 `git log --reverse --oneline --decorate`、tag、manifest 和源码 `Owns ...` 注释提供，不在索引复制。

## 维护文档

### current 手册

- 保留“类型 / 状态 / 最后核对”元信息；核实内容时更新日期。
- 与代码、测试或工作流变化在同一批提交中更新。
- 文档负责导航、边界和原因，不粘贴整段实现，不重复其他手册的完整表格。
- 不写本机绝对路径、API Key、聊天正文、私有预设或诊断正文。

### append-only 记录

- `history.md` 不删除旧阶段；纠错时追加“更正”，保留原记录。
- `decisions.md` 使用稳定 `D-xxx`；推翻旧决策时新增编号，并在旧条目写 `superseded by D-xxx`。
- 新记录写背景、决定/事实、后果和证据；无直接证据的动机标“推断/待确认”。

### 更新触发

| 变化 | 更新位置 |
|---|---|
| owner、写入边界、数据流、持久契约、共享工具 | architecture；必要时同步 pitfall/契约测试 |
| 分支、命令、代码风格、发布流程 | development |
| 测试、fake host、CI、缺测区 | testing |
| 可复发 bug、新错误模式 | pitfalls；重大取舍另记 decisions |
| 新阶段、版本发布、方案退役 | 追加 history；决策变化追加 decisions |
| 新增或移动文档 | 本页索引、任务路由和 docs 完整性测试 |

## 校验

[tests/docs-integrity.mjs](../tests/docs-integrity.mjs) 检查文档索引、元信息、相对链接、章节锚点、短入口和本机路径泄漏；现有 `npm test` 会自动运行。它只能防止结构腐烂，不能替代技术事实核对。
