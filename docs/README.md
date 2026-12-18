# 开发文档中心

> 类型：索引 | 状态：current | 最后核对：2026-12-18

这里是维护者与开发 Agent 的文档入口。用户说明见根目录 [README](../README.md)，当前版本以 [manifest.json](../manifest.json) 为准。

## 任务路由

从 [AGENTS.md](../AGENTS.md) 进入后，按下表选择最小阅读集。**不要顺序通读整个 docs；普通修复不读历史和决策全文。**

| 任务 | 只读这些入口，再沿链接定位 |
|---|---|
| 局部 bug、小功能、重构 | [architecture「修改导航」](architecture.md#修改导航) → 对应 owner、P-xx 陷阱、C-xx 契约和测试 |
| 跨模块设计、消息/资源写入 | architecture 的[硬边界](architecture.md#硬边界) → 相关[数据流](architecture.md#关键数据流)与[领域契约](architecture.md#不可破坏的领域契约) |
| 新增或修改测试 | testing 的[运行方式](testing.md#运行方式) → [测试分类](testing.md#测试分类) → [新增测试规范](testing.md#新增测试规范) |
| 评估测试风险、准备手工验收 | testing 的[已知缺测区](testing.md#已知缺测区)与[手工验收矩阵](testing.md#手工验收矩阵) |
| 分支、提交、发布或本地加载 | 按需选读[分支模型](development.md#分支模型)、[提交规范](development.md#提交规范)、[发布流程](development.md#发布流程)或[本地开发](development.md#本地开发) |
| 修复复发问题 | [pitfalls「陷阱索引」](pitfalls.md#陷阱索引) → 指定 P-xx，不通读其他条目 |
| 在 test 吸收 main、评估产品边界变更 | [分支模型](development.md#分支模型) → [决策索引](decisions.md#决策索引)中的 D-020/D-013 等相关条目 → [总体时间线](history.md#总体时间线)对应阶段 |
| 追查设计原因或版本演变 | [decisions「决策索引」](decisions.md#决策索引)或[history「总体时间线」](history.md#总体时间线)，只展开相关条目 |
| 维护文档 | [文档地图](#文档地图) → [维护文档](#维护文档)与[校验](#校验)，按变更核对对应章节、源码与回归 |

如果导航与代码不符，停止按旧描述修改，先核实代码和测试，再更新导航。

## 文档地图

| 文档 | 类型 | 哪些变化记在这里 |
|---|---|---|
| [architecture.md](architecture.md) | current 手册 | 模块归属、修改导航、写入边界、数据流、领域契约和共享工具 |
| [development.md](development.md) | current 手册 | 开发命令、分支、代码风格、兼容要求、提交和发布流程 |
| [testing.md](testing.md) | current 手册 | 测试文件、fake host、CI、缺测区、新增规范和手工验收 |
| [pitfalls.md](pitfalls.md) | current 经验库 | 新的复发模式追加条目，根因、防护、回归或禁止捷径变化时原地更新 |
| [history.md](history.md) | append-only 记录 | 阶段、版本发布和方案退役 |
| [decisions.md](decisions.md) | append-only 记录 | 产品或技术决策、取舍依据和开放问题 |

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
- `decisions.md` 使用稳定 `D-xxx`。推翻旧决策时追加新编号，在新条目用 `supersedes D-xxx` 指向旧编号，保留旧条目原文。
- 新记录写背景、决定/事实、后果和证据；无直接证据的动机标“推断/待确认”。

### 更新触发

- 按[文档地图](#文档地图)选择主手册。涉及多处时，详细说明保留一份，其他入口更新链接、编号和回归指引。
- 新增、移动或重命名文档时，同步本页索引、任务路由和完整性测试。改标题时检查指向该章节的链接。

## 校验

先运行 `node --test tests/docs-integrity.mjs`，再按 [AGENTS.md](../AGENTS.md) 执行完整检查。

[文档完整性测试](../tests/docs-integrity.mjs) 检查索引、元信息、相对链接与锚点、表格列数、路由、测试名与分类清单、本机盘符路径。模块所有权表还校验源码路径及具名入口在源码中的拼写（通配目录只查目录）。行为和覆盖范围仍需对照源码与测试断言核实。
