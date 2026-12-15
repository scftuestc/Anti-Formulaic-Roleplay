# 开发历史

> 类型：记录 | 状态：append-only | 起始：2026-08-06 | 最后核对：2026-12-14

本文记录项目的阶段、关键转折和决策背景，不复制完整 `git log`。首次核对覆盖 129 个提交，时间范围为 2026-08-06 至 2026-11-11。2026-12-07 追加阶段 K，覆盖 `v3.7.1..v3.8.0` 的 18 个提交和 3.8.0 发布提交。2026-12-10 追加阶段 L，覆盖 `v3.8.0..v3.9.0` 的 28 个提交和 3.9.0 发布提交。2026-12-12 追加阶段 M，覆盖 `v3.9.0..v3.9.1` 的 3 个修复/解耦提交和 3.9.1 发布提交。2026-12-14 追加阶段 N，覆盖 `v3.9.1..v3.10.0` 的 35 个提交和 3.10.0 发布提交。2026-12-14 追加阶段 O 发布注记，覆盖 `v3.10.0..v3.10.1` 的 17 个提交和 3.10.1 发布提交。完整逐提交列表以 `git log --reverse --oneline --decorate` 为准。

## 总体时间线

| 阶段 | 日期 | 提交数 | 主题 | 关键范围 |
|---|---|---:|---|---|
| A. 上游单体基线 | 2026-08-06 – 08-10 | 7 | Veridis Rewrite 2.1–2.4，单体和第一批生命周期修复 | `de84c93..e104508` |
| B. 第一次模块化 | 2026-08-12 – 08-17 | 7 | 2.5 拆分、2.6 功能扩展、同日三次热修 | `5b53970..a2aacfa` |
| C. 3.0 大重构 | 2026-09-01 – 09-02 | 9 | 完整模块树、Deep Clean 重做、反馈/更新/Tauri 加入 | `9469c4d..c6b9da2` |
| D. Diff 与生命周期成熟 | 2026-09-06 – 09-25 | 6 | PR #11–#13、Diff provenance、变量保护、worker | `fa322a3..46182c6` |
| E. 外部贡献 main #14 | 2026-10 – 11-06 | 1 个压缩提交 | fix15–fix37 的外部修复集合 | `8ed5725` |
| F. dev fork 启动 | 2026-11-01 | 18 | Luker 转向、边界回抄、请求隔离、保存安全起步 | `010d180..29cf107` |
| G. 评审驱动修复 | 2026-11-01 | 40 | 按评审计划补测试并修规则/AI/保存/Deep Clean/启动 | `893a769..b5f8c65` |
| H. 产品边界收缩 | 2026-11-01 | 7 | 改名、删反馈/版本检查、本地诊断、v3.6 | `df371f6..b01d726` |
| I. 保存安全与 UI | 2026-11-01 | 32 | Swipe 时序、Deep Clean 重试、共享工具、v3.7 UI | `b01d726..051f182` |
| J. 选择性吸收 main | 2026-11-11 | 2 | merge #14、v3.7.1 | `16b3154`、`f388cf6` |
| K. 文档与稳定性 | 2026-11-14 – 12-07 | 19 | AGENTS/docs、保存/Shujuku、Diff 性能、预设/Deep Clean、v3.8.0 | `v3.7.1..v3.8.0` |
| L. 默认规则集与 UI 收敛 | 2026-12-09 – 12-10 | 29 | 默认规则集与提示词、移除简繁转换、UI/Deep Clean、文档与导览、v3.9.0 | `v3.8.0..v3.9.0` |
| M. Luker 原生解耦 | 2026-12-12 | 4 | Difference 外观修复、Luker 原生传输/模型/复制/输入框按钮、v3.9.1 | `v3.9.0..v3.9.1` |
| N. 双宿主与运行隔离 | 2026-12-13 – 12-14 | 36 | 双宿主兼容、AI 终稿与保存安全、Deep Clean 隔离与性能、v3.10.0 | `v3.9.1..v3.10.0` |
| O. Shujuku 回放与 Deep Clean 停止 | 2026-12-14 | 16 | Shujuku 宿主适配、窄屏工具页、第七阶段写入与回执修复 | `v3.10.0..bc3dee5` |
| P. 终稿归属与新 Swipe 保存 | 2026-12-15 | 4 | 第八阶段编辑保护、Program 回退、等待宿主填槽 | `v3.10.1..57b9b3a` |
| Q. Shujuku 历史表与写前校验 | 2026-12-15 | 3 | 第九阶段隐藏旧表、约束校验和迁移预检 | `556550c..33ab996` |

A–J 相加为 129；阶段 K 为 `v3.7.1` 之后的 18 个提交加 3.8.0 发布提交，共 19 个。阶段 L 为 `v3.8.0` 之后的 28 个提交加 3.9.0 发布提交，共 29 个。阶段 M 为 `v3.9.0` 之后的 3 个提交加 3.9.1 发布提交，共 4 个。阶段 N 为 `v3.9.1` 之后的 35 个提交加 3.10.0 发布提交，共 36 个。阶段 O 在 `v3.10.1` 发布时共 18 个提交：16 个功能/修复/审查文档提交、1 个历史记录和 1 个发布提交。

## 阶段 A：上游单体基线（2.1–2.4）

- `de84c93`（2026-08-06）引入初始扩展，提交标题写 2.1，但 manifest 实际为 2.0；当时 `src/events.js`、`src/aiRewrite.js`、`src/core.js`、`src/diff.js` 和 `style.css` 都是超大单体文件。
- `4904255` 把 manifest 升到 2.1。
- `a531e50`（2.2）收敛 AI 任务身份：聊天、楼层对象或 Swipe 分支变化时停止旧任务；冻结快照不再作为任务有效性的唯一依据，避免普通净化和 MVU 写入误停。
- `c6642bb` 标题写 2.3，但只改 `style.css`，manifest 仍为 2.2；2.4 直接从 2.2 跳到 2.4。研究版本历史时不能把 2.3 当作完整发布。
- `5c59e08`（2.4）加入温度/Top P/Top K/惩罚/max tokens、共享配置、旧设置迁移和 Swipe/extra 同步。

这一阶段的关键遗产是“任务身份”“设置迁移”“Swipe 原子性”三个主题，后续所有重构都没有取消它们。

## 阶段 B：第一次模块化与 2.6 稳定化

- `5b53970`（2.5）把 `aiRewrite.js` 拆成 planning/response/runtime/debug，新增 chatPersistence、replacementEngine、events 子模块和 CSS partial；删除旧 `scripts/verify-*`、`analyze-*` 与 `streamingSourceCleanser`。这次拆分是中间态，3.0 又整体重排。
- `ceec29e`（2.6）加入 API 预设管理、AI 通信监视器、Deep Clean 诊断、Shujuku 自动净化和 Diff 生命周期修正。
- `ca34bd4`、`70504ec`、`a2aacfa` 是同日连续三次热修，说明 2.6 落地后仍有明显回归。
- 2.6 的正确教训不是“热修不好”，而是：功能面扩大后，缺少自动化测试会让发布后连续补丁成为常态。

## 阶段 C：3.0 大重构与产品化

- `9469c4d`（3.0）是一个 139 文件的大提交：删除 2.x 的 `core.js`、`diff.js`、`ui.js`、`utils.js`、`state.js`、`platform.js`、`cleanse.js`、`chatPersistence.js`、`messageMeta.js`、`hostGenerationEvent.js`，建立今天的 `src/host`、`rules`、`aiRewrite`、`chat`、`diff`、`deepClean`、`shujuku`、`presets`、`scope`、`settings`、`ui`、`zh` 等模块树。
- 同时引入 Deep Clean 完整流程、匿名反馈、版本/更新入口、导览和 TauriTavern 适配。
- `c09ba56` 支持手动选择模型；`9b58fb9`、`04f11ca` 让范围标签允许 `~`；`ac07a60` 修复 finalized Program 的所有权。
- 这次大重构奠定了当前架构，但也把不属于最终产品边界的功能一起带了进来，后来在 dev 分支被删除。
- 历史教训：大爆炸式重构可以重排模块，但无法替代后续的测试、写入安全和产品边界治理。

## 阶段 D：PR #11–#13，Diff 与生命周期成熟

- `fa322a3`（PR #11，3.3）调整 AI pipeline 和扩展生命周期；Diff 片段不再截断，保留 XML 注释，流式只在变化时渲染；修复 Program 组合中的 AI fallback；加入版本检查。
- `eeacdfe` 改进句子边界，覆盖英文句点、闭合引号/括号和包裹文本。
- `45dd937`（PR #12，3.4）加入反馈附件、简繁正则兼容、首个 Swipe 分支身份、保存调度简化和流式/终稿分离；同一个压缩提交里还出现“规则编辑历史”先加后删，主树没有保留实现。
- `8c2b7e8`（3.4.5）处理 MVU 并发和发布元数据；`180f67e` 加入 AI 完成通知。
- `46182c6`（PR #13，3.5）重构 Diff provenance：独立阶段记录、精确对齐、每 Swipe 元数据、有界历史、worker 比较；同时加入 `<UpdateVariable>` 保护、手动改写保留尾部和 Shujuku 行写校验。这个提交是当前 dev 的 fork 起点。

## 阶段 E：外部贡献 main #14

- `8ed5725`（2026-11-06）是外部贡献者基于 3.5 的 fix15–fix37 压缩提交，manifest 为 `3.5.0-fix.37`。
- 它包括 Tauri/Luker 兼容、边界回抄、局部修改协议、API YAML/流式、字号、日志分组与本地持久化、Diff 片段编辑/恢复、更新检查和 Playwright/YAML 测试。
- fix34 引入数组式 `localEdits` 协议，fix35 又回退为 `id → 完整字符串`；`src/aiRewrite/localEdits.js` 留在 main 树中但 runtime 不再引用，属于死代码。
- fix36 声称移除普通 AI 改写的额外格式/边界纠正请求；main 仍保留 `boundaryRepair.js` 文件但不再调用。
- main 的文档和测试绑定 3.5、Tauri、Playwright 与 Node >=22；不能直接作为 dev 当前文档。

## 阶段 F：dev fork 启动（Luker 转向）

- `010d180` 先加入本地开发产物忽略规则。
- `905a5dd`、`bbc8a11`、`807466e`、`316577c` 连续加入对白复制、重复叙述、相邻续写和写回裁剪。
- `3fda3ad` 校验请求附加参数；`655aff7` 新增隔离的 chat-completions 代理；`7eb06b5` 让 Deep Clean AI 请求可取消；`77f708b` 加入 UI 字号。
- `c949ae1` 把版本检查改为只读；`e7c14e3` 支持编辑后手动 rebase；`1910d1e` 脱敏自定义请求头；`474e78f` 为 commit metadata 查询加超时。
- `133d13d` 完整删除 TauriTavern；紧接着 `2f349f3` 加入 Luker 检测和 native quiet proxy 路由。这不是孤立清理，而是一次宿主策略切换。
- `bc3a300` 在保存后同步 chat integrity；`29cf107` 增加 Luker host/integrity 回归测试。

宿主转向是当前产品边界的基础：保留 SillyTavern，Luker 使用宿主原生代理，不再维护 Tauri 窗口 surface。

## 阶段 G：评审驱动的 40 个修复提交

这一阶段对应一次按本地评审计划执行的集中修复，核心不是增加功能，而是建立可回归的测试和边界：

- **测试基建**：`893a769` 加入零依赖 `npm test` 和 CI；`c0d81f5` 加入共享 fake host。
- **规则输入**：`38ee628`、`f1a9a8b`、`9ede543`、`7c665fe` 修复空替换项、简易编译器分叉、保存前校验和 sticky flag。
- **AI 终稿**：`a3db361` 让 deferred apply 失败释放终稿；`f739ba9` 返回真实 fallback 结果；`697f8d7` 停止把流式 AI 预览提交为终稿；`b9b9683` 让自动任务在用户编辑后 stale；`b6d1994` 让定时任务可取消。
- **保存**：`b4e7f42` 重写增量保存队列；`c5ca283` 加聊天切换守卫和卸载 flush；`fa65d08` 合并重复保存；`41184c1` 记录 integrity 变化。
- **隐私**：`6f092d5` 删除 raw response preview；`b928777` 脱敏 Base URL；`5c4f2c6` 限制附件 MIME。随后产品方向变成完全删除反馈上传，见阶段 H。
- **Deep Clean**：`bb99671` 加 run ownership；`549aecb` 互斥计数；`98216aa` 报告 partial/failed；`bdb0b8a` 任意 EJS 标签跳过；`1895065`、`55ab120`、`2ea4c6c` 加世界书/人设/聊天写前重读与 Luker integrity。
- **启动与工具**：`9fd7f14` 加可重试 boot guard；`94beb53` 让设置迁移脱离宿主导入；多个 refactor 收敛 `isRecord`、`cloneJson`、HTML/regex 转义和句子边界。

这一阶段的 40 个提交大多由一个明确 bug 或风险驱动，且很多都补充了测试。它奠定了当前“先测试锁定，再改安全边界”的开发方式。

## 阶段 H：产品边界收缩与 v3.6

- `df371f6` 把用户可见名改为“AI八股智能替换”，README、日志、弹窗和工具页同步；内部设置命名空间 `ultimate_purifier_*` 和 `blai-*` 没有改。
- `0b3623d` 重写 README，围绕“目的与功能”组织。
- `5c0bf76` 删除版本检查/更新状态、commit hash 获取、工具页版本区和相关样式/测试。
- `6c63f17` 删除反馈提交入口、client/config/payload、manifest helper 和反馈表单。
- `bb627be` 删除旧反馈 events/view/styles，新增 `src/diagnostics/*` 和 `styles/diagnostics.css`，把运行日志、AI 上下文、Deep Clean 诊断合并为单一本地入口。
- `e7aca67` 同步文档；`b01d726` 发布 v3.6。
- 从此产品承诺是“诊断只在本地查看，不上传、不提交”；历史 PR 中曾经加固过的反馈附件和隐私处理不是最终方向。

## 阶段 I：保存安全、共享工具与 v3.7 UI

这一阶段分三个连续主题：

1. **保存与 Deep Clean 安全**：`c6c001b` 保存前重新快照 live chat；`12c3b78` V1 mutation save 重试一次；`1ac6edd` 处理 Luker 非流式新 Swipe 槽；`8e0a2e8` 重试前重查 live chat；`fa65d08` 合并重复保存；`41184c1` 记录 integrity 是否变化。
2. **共享工具和死代码清理**：`626df8f` 把运行日志 facade 移出 aiRewrite；`daabc04` 删除死导出并重置保存状态；`a45549b`、`47def23`、`2ae79e0`、`0968dcc`、`61eea2b`、`44714de`、`d699523`、`e0a7e99` 集中复用 primitives、scope matcher、请求头、record guard、简易规则编译器和 Myers diff。
3. **UI 统一**：`17bb00b` 主题状态色；`d39d8be` 字号下拉/底部导航/层级；`a54e76c` 共享 modal 焦点/Esc/滚动锁；`9969d60` 规则开关原地更新；`eca1125` 统一破坏性确认/toast；`4bade56` 卡片/徽章/危险区布局；`55fe376` reduced motion；`0256a52` 辅助文字；`ba52a07` scope tag editor 走 modal helper。
- `051f182` 发布 v3.7。
- 这一阶段说明：保存可靠性属于数据安全，不是“性能小修”；UI 统一也必须以共享 helper 为基础，不能继续各写一套。

## 阶段 J：选择性合并 main #14 与 v3.7.1

- `16b3154` 在 dev 上普通 merge `main`，只吸收与当前产品兼容的部分。
- 实际吸收（以 merge 当天代码为准）：boundary completion、fix37 对白边界分支、`aiUnchanged` 元数据和琥珀标记、`locked_context` 提示、unchanged 警告、本地时间与任务分组日志、persona protection 小修及相关样式/测试。
- 明确拒绝：数组式 `localEdits`、Diff 片段编辑/恢复、AI 请求/响应正文 localStorage 持久化、`src/update/status.js` 分支检查、Tauri 路由、匿名反馈、main 的全局 AI 预设语义、Playwright/YAML/Node >=22 测试栈。
- `f388cf6` 把 manifest 升到 `3.7.1`，并在 `update_note` 中写明保留 Luker 路由、隐私脱敏、增量存盘、Deep Clean 写入保护和每套预设独立 AI 配置。
- 当前 `main` 的 tip 已经进入 dev 历史，但“代码都被采用”不是事实；未来查看 `main..dev` 差异时，必须结合本节的取舍表。

## 阶段 K：文档体系、保存/Shujuku 加固与 v3.8.0

- `75af02d`、`f438332`、`3c68c8e`、`1c81068`、`9ea9f56`（2026-11-14 – 11-30）建立 `AGENTS.md` 与 `docs/` 的 current 手册/append-only 记录体系、任务路由和文档完整性测试，并压缩重复阅读链；后续小修复按路由更新 current 手册，不追加流水账。
- `7b404c9`、`0adbcc5`、`8a954e3`、`ac80ce7`、`f616b2b` 修复 Swipe extra 镜像、延迟渲染通知身份、宿主工具栏重建后的 Diff 按钮投影和宿主 API 错误分类，并补 pending Swipe 槽测试。
- `92cacbb`、`3e14afa` 修复宿主玻璃主题下的面板不透明度与规则焦点滚动。
- `c099be5` 按聊天身份派发保存并由 flush 等待延迟 Swipe；取消 AI 请求时把终稿交还 Program，编辑后清除 `display_text` 并重渲染。
- `b13a6db` 让 Shujuku 实时回调在处理期间排空 pending，失败保留重试，部分写入报告 `partial`。
- `9ae982e` 为无共同字符的长文本 Diff 增加快速路径，缓存 AI 改写目标构建，跳过等长范围投影，合并诊断存储/DOM 写入；同时拒绝零宽 lookaround 正则并在运行时再次防护。
- `a6a12f9`、`8a397a7` 在自动预设绑定前确认未保存改动，旧数组预设导入继承当前 AI 生成配置；Deep Clean 使用冻结预设 `timeoutMs`，每个请求独立 `generation_id`，空 id 不调用 stop。
- `6fe8238` 同步 C-19/C-25、P-19–P-21 和测试映射。
- 发布前完整 `npm test` 389/389 通过；真实 Luker/SillyTavern 的模态、宿主事件顺序和 TavernHelper 停止行为仍需手工验收。

## 阶段 L：默认规则集、UI 收敛与 v3.9.0

- `6a8b686` 升级默认全局提示词；`c09f22d`、`c536bd7` 引入内置“默认规则集”，新安装激活，升级只补建，禁止删除或重命名。
- `8293b6d`、`dfe27a4`、`25b188d` 移除简繁匹配扩展、持久字段/词典缓存和对应 UI，未恢复该功能。
- `42ae809`、`c2cf084`、`07e2af6` 统一编辑器取消与来源返回，补 Difference 键盘操作和 Deep Clean 初始选择取消语义；`4c72551` 收敛工作区焦点。
- `d2031e1` 修复 Difference 双重字号缩放；`a873456`、`0336974` 优化 Deep Clean 资源列表局部更新和进度节点复用。
- `3daeef3`、`9eef855`、`a2b2fbe` 改善自动主题对比度、文字大小、规则集术语与未保存状态；`bfd90dc` 集中弹层根节点层级，`8ed6a1c` 将持久化主题应用提前到迁移确认前。
- `224e9e9`、`ed08bd6` 清理无引用样式与废弃事件绑定；`9745da7` 统一 Difference 入口名称，`4990f21` 更新内置导览并协调导览与底层工作区的 Escape。
- `a1b0429`、`3ffd479`、`4314866` 补齐保存/文档/Deep Clean 回归证据，修正 current 手册并精简 README。
- 发布前完整 `npm test` 460/460 通过；真实 Luker/SillyTavern 的教程定位、移动端滚动、Escape 传播和按钮展示未实测。

## 阶段 M：Luker 原生解耦与 v3.9.1

- `3c8e207` 修复原生 Difference 按钮未重置浏览器外观的问题，保留键盘语义并补 P-22 和 CSS 回归。
- `ab4cfd5` 让 Luker 原生 quiet 代理只依赖 `fetch + AbortSignal`，增加 custom 模型列表和宿主剪贴板；普通 SillyTavern 保留 TavernHelper 生成、停止和旧剪贴板回退。
- `8a915d3` 为 Luker 增加本插件拥有的原生输入框“AI 改写”按钮，复用现有手动改写事件；启动时只清理 canonical 完全匹配的自有旧脚本，不删除用户修改过的内容。普通 SillyTavern 的 TavernHelper 按钮路径保留。
- 发布前完整 `npm test` 480/480 通过；真实 Luker/SillyTavern 的按钮布局、模型服务、剪贴板权限、流式/取消和旧脚本迁移未实测。本阶段没有改变产品边界或决策，无需追加 decisions。

## 阶段 N：双宿主、运行隔离与 v3.10.0

- `abd6da2`、`c139090` 集中普通 SillyTavern 的 TavernHelper 发现，Luker 启动与常规运行不再读取助手；旧脚本清理改为工具页确认后的显式维护，只删除 canonical 自有内容。
- `66b048b`、`6eb2f8d`、`e2bcfd9` 为普通 SillyTavern 的后台生成增加静默、独立取消和主聊天停止事件隔离，补有界助手就绪等待、Deep Clean 能力预检和输入框按钮失败回滚/同 ID 冲突保护。
- `eddd424` 修复 Unicode 零宽匹配后的游标推进；`88ed002` 隔离 Luker 自动续写中间轮；`662afb6` 收紧异常响应和连接地址的诊断脱敏。
- `b7f1e07`、`fc9f0c9`、`08c3db8` 加固聊天、角色、人设、同名聊天和 Swipe 的写前重读、并发编辑与保存回执；保留 CAS、部分失败和需复核语义。
- `509e655`、`b3a1837`、`e43e184`、`156fd1e`、`aaa48c2` 隔离过期扫描和替换后的 Deep Clean 运行，区分 AI/写入失败与主动停止，冻结选择不受后续编辑影响。
- `7957d6d`、`ba90a64`、`225c294`、`a8a8e19` 优化资源索引、目录并发、AI 组批与候选查询；`de57b90` 至 `31b0393` 等提交拆分 AI 调度、执行、取消和终稿所有权，保持既有写入边界。
- 发布前完整 `npm test` 579/579 通过；真实 Luker/SillyTavern 的宿主交互、模型服务、剪贴板权限和脚本树写入未在本轮发布流程中实测。本阶段没有改变产品边界或决策，无需追加 decisions。

## 阶段 O：Shujuku 回放与 Deep Clean 停止

- 2026-12-14，`v3.10.0..bc3dee5`，共 16 个提交。尚未发布新版本。
- `cf1abc4` 至 `af6a0ae` 拆分 Shujuku 回放、SQLite 和迁移逻辑，补充列可见性、时间线与隔离区版本校验。同期合并流式预览刷新，限制部分内置规则的整句重试。
- `c6ee76e` 修复工具页窄屏按钮挤压说明。此前六阶段的审查遗留问题由 `be2ce37` 记录。
- 第七阶段 `fd1f05a`、`fd3ddf7`、`bc3dee5` 解决 [O-011](decisions.md#o-011-deep-clean-停止与结果报告)。停止检查从单元之间延伸至每次保存前，已发请求返回后再汇总，诊断存储异常不再覆盖执行结果。
- `npm test` 636/636 通过。停止页使用两套宿主样式离线检查 84 组布局。Android APK、真实 Luker/SillyTavern、模型与 Shujuku 存档未实测。
- 发布注记（2026-12-14）：阶段 O 已随 `v3.10.1` 发布；`v3.10.0..v3.10.1` 共 18 个提交，包含上述 16 个提交、`bd0dceb` 历史记录和 3.10.1 发布提交。发布前完整 `npm test` 636/636 通过，文档完整性包含其中，`git diff --check` 通过。真实 Luker/SillyTavern、Android APK、模型与 Shujuku 存档仍未实测。本阶段的 O-011 决策已由前述提交记录，无需追加新决策。

## 阶段 P：终稿归属与新 Swipe 保存

- 2026-12-15，`v3.10.1..57b9b3a` 共 4 个修复提交。第八阶段处理 [O-010](decisions.md#o-010-终稿回退与新-swipe-保存时机)，未发布新版本。
- `5073601` 与 `57b9b3a` 将编辑与分支检查提前到自动请求和清理 Diff 之前，防止旧任务改动手写正文或其他分支，同时保留独立的手动请求。
- `2dd1b0b` 修复 AI 目标消失和定时任务终止时丢失终稿处理的问题。宿主与 AI 回应的先后顺序不再决定独立 Program 规则是否执行。
- `4800011` 用保存前复核实际 Swipe 槽位替代普通净化延迟一轮定时器的做法。AI 成功、回退、排队和重试也需等待宿主填槽。取舍见 [D-016](decisions.md#d-016-终稿归属与新-swipe-保存)。
- `npm test` 667/667 通过，`git diff --check` 通过。离线运行 Luker 与 SillyTavern 的 `saveReply`，使用模拟监听器、模型和保存函数，普通净化、配置缺失回退、AI 成功与失败共 8 个场景通过。真实宿主、模型与存档未实测。

## 阶段 Q：Shujuku 历史表与写前校验

- 2026-12-15，`556550c..33ab996` 共 3 个修复提交。第九阶段处理 [O-012](decisions.md#o-012-shujuku-隐藏表与写后约束)，未发布新版本。
- `be05c49` 在原值检查后增加整批最终值校验。允许交换唯一值，冲突时阻止所有目标隔离区追加日志。`1439fa4` 将校验提前至 V1 首次保存之前，减少可预见的部分写入。
- `33ab996` 将仅按事件键隐藏改为同时核对显示名与显式别名。唯一匹配可重定向，无法确认活动表时停止读写。取舍见 [D-017](decisions.md#d-017-shujuku-历史表身份与整批改值校验)。
- `npm test` 683/683 通过，`git diff --check` 通过。用合成数据离线对照 Shujuku 2.1.5 的归并、检查点与行更新函数，13 组结果一致。真实 Luker、SillyTavern 和 Shujuku 存档未实测。

## 版本节点

| 版本 | 提交 | 日期 | 说明 |
|---|---|---|---|
| 初始 2.1 标题 | `de84c93` | 2026-08-06 | manifest 实际仍是 2.0 |
| 2.1 | `4904255` | 2026-08-07 | manifest 2.0 → 2.1 |
| 2.2 | `a531e50` | 2026-08-07 | 任务身份与快照修复 |
| 2.3 | `c6642bb` | 2026-08-07 | 只改 CSS，manifest 未升到 2.3 |
| 2.4 | `5c59e08` | 2026-08-10 | 生成参数、共享配置、设置迁移 |
| 2.5 | `5b53970` | 2026-08-12 | 第一次模块化 |
| 2.6 | `ceec29e` | 2026-08-17 | API 预设、监视器、Shujuku |
| 2.6.1 | `ca34bd4` | 2026-08-17 | 同日热修 |
| 2.6.2 | `70504ec` | 2026-08-17 | 同日热修 |
| 2.6.3 | `a2aacfa` | 2026-08-17 | 同日热修 |
| 3.0 | `9469c4d` | 2026-09-01 | 完整模块树、Deep Clean 重做 |
| 3.1 | `c09ba56` | 2026-09-01 | 手动模型选择 |
| 3.2 | `9b58fb9` | 2026-09-02 | 范围标签支持 `~` |
| 3.3 | `fa322a3` | 2026-09-06 | PR #11，AI pipeline/生命周期 |
| 3.4 | `45dd937` | 2026-09-08 | PR #12，反馈附件/简繁正则/Swipe 身份 |
| 3.4.5 | `8c2b7e8` | 2026-09-08 | MVU 并发与发布元数据 |
| 3.5 | `46182c6` | 2026-09-25 | PR #13，Diff provenance/变量保护 |
| 3.5.0-fix.37 | `8ed5725` | 2026-11-06 | 外部贡献 PR #14；未全量进入 dev |
| 3.6 | `b01d726` | 2026-11-01 | 产品边界收缩，tag `v3.6` |
| 3.7 | `051f182` | 2026-11-01 | UI 与保存安全，tag `v3.7` |
| 3.7.1 | `f388cf6` | 2026-11-11 | 选择性吸收 main #14，tag `v3.7.1` |
| 3.8.0 | `v3.8.0` | 2026-12-07 | AGENTS/docs 体系、保存/Shujuku 加固、性能与输入安全、预设/Deep Clean 修复，tag `v3.8.0` |
| 3.9.0 | `v3.9.0` | 2026-12-10 | 内置默认规则集与提示词、移除简繁转换、UI/Deep Clean 优化、文档与导览，tag `v3.9.0` |
| 3.9.1 | `v3.9.1` | 2026-12-12 | Difference 外观修复、Luker 原生模型/复制/输入框按钮与传输解耦，tag `v3.9.1` |
| 3.10.0 | `v3.10.0` | 2026-12-14 | 双宿主兼容、AI 终稿与保存安全、Deep Clean 隔离与性能，tag `v3.10.0` |
| 3.10.1 | `v3.10.1` | 2026-12-14 | Shujuku 回放与 Deep Clean 停止/写入保护，流式预览、规则重试与窄屏布局，tag `v3.10.1` |

注：3.6/3.7 的提交日期早于 main #14 的最终成形日期，因为这是两条并行开发线。版本号不是严格按日期线性递增。

## 已放弃、被替代或明确不采用

| 方案 | 状态 | 原因/现状 |
|---|---|---|
| TauriTavern 宿主适配 | 已删除 | dev 只保留 SillyTavern/Luker；`tests/luker-host.mjs` 防止 Tauri 字符串复活 |
| 匿名反馈上传 | 已删除 | 产品改为本地诊断；旧 client/payload/config/UI 不再存在 |
| 版本检查/远程更新 | 已删除 | 不再比较上游 main、不提供更新入口；`tests/removed-features.mjs` 锁定 |
| 规则编辑历史 | 未保留 | PR #12 同一提交内先加后删，主树无实现 |
| 2.5 CSS partial 架构 | 被 3.0 取代 | 当前是 9 个功能 CSS 文件，由 `style.css` 组合 |
| 2.5 `streamingSourceCleanser` | 已删除 | 改为基于宿主已提交文本的流式视觉投影 |
| main `localEdits` 数组协议 | 不采用 | fix34 引入、fix35 回退；main 留死代码，dev 未合并 |
| Diff 片段编辑/恢复 | 不采用 | 与 dev 的分支/保存/撤回保护集成风险高，未随 #14 合入 |
| AI 请求/响应正文持久化 | 不采用 | 隐私边界不明，dev 只在内存保留最近通信 |
| main 的全局 AI 预设语义 | 不采用 | dev 维持每套预设含规则 + AI 配置 |
| Playwright/YAML/Node >=22 测试栈 | 不采用 | dev 维持零依赖 Node 20/22 测试 |
| `Intl.Segmenter` 替换句子切分 | 未采用（计划层） | offset 契约、换行/尾随空格语义和旧浏览器兼容风险，没有替代当前 `text/sentences.js` |
| Luker `/worldinfo/patch`、`/settings/patch` 写接口 | 暂不采用 | 继续整文件读取 + 指纹校验，避免上游兼容问题 |

## 提交与发布习惯的变化

- 2.x 早期提交信息很短，常无 Conventional Commits；从 2.5 起逐渐使用 `fix(ai-rewrite)`、`fix(deep-clean)`、`refactor(chat)`、`test(rules)` 等 scope。
- dev 阶段几乎全部使用 Conventional Commits；提交体常解释“为什么”和边界条件，例如 Luker 事件顺序、V1 重试、避免重复完整保存。
- 发布节点从 v3.6 起使用 annotated tag，并出现 PGP 签名；此前 2.x/3.0–3.5 没有对应 tag。
- 当前发布没有自动 workflow，版本号主要在 `manifest.json`，GitHub Release 是用户向发布说明。

## 如何追加历史

1. 只在新的版本节点或明确开发阶段完成时追加章节。
2. 写清日期、提交范围、测试结果、改变了什么、为什么，以及哪些旧方案被替代。
3. 动机没有直接证据时标“推断/待确认”；不要从提交结果倒推作者意图。
4. 不删除旧章节。发现记录错误时增加“更正”段落，保留原记录和日期。
5. 用户可见版本变化同步更新 `manifest.json`；决策变化同步 `decisions.md`。

## 证据限制

- 早期提交没有独立的需求文档，很多动机只能从 README、commit body 和代码结果推断。
- `git log` 的日期有作者时间和提交时间差异；本文使用提交历史可见日期。
- 本地曾存在的 `.zcode/plans` 不属于仓库历史，不能作为可分发证据；其中的结论只有在当前代码/测试仍支持时才写入本文或 decisions。
- main #14 是外部贡献修复集合，不应被描述为原作者官方发布。
