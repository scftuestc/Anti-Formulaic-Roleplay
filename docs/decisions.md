# 决策台账

> 类型：记录 | 状态：append-only | 起始：2026-08-06 | 最后核对：2026-11-14

本文采用轻量 ADR 格式：记录背景、决策、后果和证据。决策被推翻时新增编号，并在旧条目写 `superseded by`；不要删除旧理由。

## 决策索引

| ID | 决策 | 状态 |
|---|---|---|
| D-001 | dev 是产品分支，main 是上游同步线；普通 merge、逐项吸收 | accepted |
| D-002 | 只支持 SillyTavern/Luker，删除 TauriTavern | accepted |
| D-003 | 删除匿名反馈和版本检查，只保留本地诊断 | accepted |
| D-004 | 每套预设拥有规则和 AI 配置 | accepted |
| D-005 | 终稿只由 Program 规则从源文本重算 | accepted |
| D-006 | AI 终稿必须有唯一所有者，失败交还 Program | accepted |
| D-007 | 聊天保存走增量队列、身份守卫和 integrity 观测 | accepted |
| D-008 | Deep Clean 写入前重读并校验完整指纹 | accepted |
| D-009 | Deep Clean 如实报告 partial/failed，不虚报完成 | accepted |
| D-010 | 零依赖 Node 测试和 Node 20/22 CI | accepted |
| D-011 | Diff 使用每分支阶段记录、Myers diff 和有界保留 | accepted |
| D-012 | 产品可改名，内部设置/DOM/消息命名空间保持兼容 | accepted |
| D-013 | 选择性吸收 main，不恢复已删除功能 | accepted |
| D-014 | AI 请求/响应正文不做 localStorage 持久化 | accepted |
| D-015 | Deep Clean 停止后保留写入回执 | accepted |
| D-016 | 终稿归属与新 Swipe 保存 | accepted |
| D-017 | Shujuku 历史表身份与整批改值校验 | accepted |
| D-018 | Luker 资源条件更新 | accepted |
| D-019 | 旧诊断与调试输出脱敏 | accepted |
| [D-020](#d-020-分支与发布) | test 承担全部工作，dev 经用户确认后发布，main 只读 | accepted，supersedes D-001 |
| [D-021](#d-021-规则集与-api-预设分工) | 规则集保存提示词，API 预设保存生成参数 | accepted，supersedes D-004 |

---

## D-001 dev/main 双分支治理

- **背景**：项目从上游 3.5 分叉后，需要持续吸收上游/外部贡献，同时保护自己的 Luker、保存安全和产品边界。
- **决策**：`dev` 是产品与默认分支；`main` 是上游/外部贡献同步线。需要吸收时从 `dev` 发起普通 merge，逐项判断“吸收 / dev 已有 / 保留 dev / 不采用”。不 rebase dev，不整提交 cherry-pick，不用 `ours`/`theirs` 一键吞并。
- **后果**：历史保留真实 merge 节点；main 的代码可以成为祖先，但不代表全部被采用；审查必须按功能而非提交 SHA。
- **证据**：`16b3154` merge；`8ed5725` main；[history.md](history.md) 阶段 J；[development.md](development.md) 分支模型。
- **替代方案**：直接在 main 开发、rebase dev、整提交 cherry-pick。均被拒绝。

## D-002 宿主支持矩阵

- **背景**：3.0 引入 TauriTavern 适配；后续产品目标是 SillyTavern/Luker，且 Luker 提供 native quiet proxy。
- **决策**：删除 TauriTavern；Luker 使用 `integrations/luker.js` 检测和 native chat-completions proxy，普通 SillyTavern 继续使用 TavernHelper。
- **后果**：减少窗口 surface、dirty mark 和宿主分支；Luker 聊天写入必须依赖 integrity；Tauri 相关字符串由测试防止复活。
- **证据**：`133d13d` 删除 Tauri；`2f349f3` 加入 Luker；`src/integrations/luker.js`；`src/aiRewrite/generation.js`；`tests/luker-host.mjs`。
- **替代方案**：同时维护 Tauri/Luker/SillyTavern 三套宿主。维护面过大，未采用。

## D-003 只保留本地诊断

- **背景**：3.0/3.4 曾加入匿名反馈、附件和远程版本检查；这些功能会把本地数据或仓库状态带出插件，并引入独立网络/维护面。
- **决策**：删除反馈提交、附件 payload、反馈 workspace、远程版本检查和更新入口；保留单一本地诊断工作区。
- **后果**：诊断只在内存/localStorage 本地显示，不上传；工具页不再出现版本区或反馈入口。
- **证据**：`5c0bf76`、`6c63f17`、`bb627be`；`tests/removed-features.mjs`；`src/diagnostics/*`。
- **替代方案**：继续加固匿名反馈、只读版本检查。两者都在 dev 被删除。

## D-004 每套预设拥有规则和 AI 配置

- **背景**：main 选择“切换预设只切规则，AI 参数全局独立”；dev 的产品文档把预设描述为完整净化方案。
- **决策**：预设保存规则和该预设的 AI 生成配置；切换预设时两者都应用；导出剥离 Base URL/API Key/model 等连接字段。
- **后果**：切预设会改变 AI 配置，用户需要知道这一点；不能用 main 的全局 AI 语义替换。
- **证据**：`src/presets/application.js` 的 `applyPresetByName`；`src/presets/model.js` 的 `buildPresetEntry`；README 的预设说明；`16b3154` 保留该语义。
- **测试缺口**：当前没有直接预设行为测试，见 O-007。

## D-005 终稿只由 Program 规则重算

- **背景**：流式视觉投影可能包含 AI 候选和临时替换，不代表最终已经过普通规则。
- **决策**：最终提交的文本始终从源文本（或已验证的 AI 阶段）重新执行 Program 规则；流式预览帧不得直接成为终稿。
- **后果**：流式显示可能与最终正文短暂不同；但不会把候选文本持久化。
- **证据**：`697f8d7`；`src/chat/cleanse.js` 的 `cleanseMessageDataAtIndex`；`src/aiRewrite/apply.js`；`tests/streaming-final-text.mjs`。
- **替代方案**：直接提交流式 Program frame。已确认会导致 AI 候选落盘，被删除。

## D-006 AI 终稿唯一所有者

- **背景**：AI 请求可能延迟、失败、被取消或被用户编辑；Program 和 AI 都可能尝试写终稿。
- **决策**：由 `markAiRewriteFinalCleanseReady` 返回明确的拥有权。只有 pending apply 真正应用、fallback 真正应用或请求仍有效时才交给 AI；否则 Program 接管。写回前校验身份、分支、正文和前一阶段。
- **后果**：失败路径增加分支；任何“有任务就算成功”的简化都会破坏终稿。
- **证据**：`a3db361`、`f739ba9`、`b9b9683`、`b6d1994`；`src/aiRewrite/runtime.js`；`tests/finalization.mjs`。
- **剩余风险**：partial/unchanged 的所有组合未完全覆盖，见 O-009。

## D-007 增量保存队列

- **背景**：净化和 AI 写回都会修改聊天；直接逐次 `saveChat` 容易重复保存、写错聊天或与宿主 Swipe 时序冲突。
- **决策**：普通聊天保存统一走 `chat/persistence.js`：
  - 首次入队立即保存，在途请求合并；
  - 保存前比较聊天身份，切换后丢弃；
  - 失败最多重试一次；
  - integrity 前后变化只作为“已确认”观测；
  - 页面卸载 flush；
  - Luker Swipe 槽未物化时延迟一个 macrotask。
- **后果**：保存不再由各业务模块直接控制；单测需要 fake host；integrity 未变化要报告 unconfirmed，而不是反复重试。
- **证据**：`b4e7f42`、`c5ca283`、`fa65d08`、`41184c1`、`1ac6edd`、`945f814`；`tests/persistence.mjs`、`tests/incremental-save-count.mjs`、`tests/host-order.mjs`。
- **替代方案**：每条消息直接 `saveChat` 或固定 debounce；会导致丢保存、重复保存和 null Swipe。

## D-008 Deep Clean 写前重读与指纹

- **背景**：Deep Clean 是 freeze → 处理 → apply 的两阶段流程，读和写之间可能被用户或其他扩展并发修改整份资源。
- **决策**：世界书/人设/聊天写入前重新读取并比较完整指纹；聊天还要检查冻结消息和 Luker integrity；不满足就拒绝写入。V1 迁移失败重试一次，并在重试前重查 live chat。
- **后果**：多一次读取，但避免整文件覆盖；写入不是全局事务，仍可能部分成功。
- **证据**：`1895065`、`55ab120`、`2ea4c6c`、`c6c001b`、`8e0a2e8`、`12c3b78`；`tests/deep-clean-write-safety.mjs`、`tests/deep-clean-v1-retry.mjs`。
- **剩余风险**：指纹重读只能缩小 TOCTOU；角色卡写入仍缺整文件重读，见 O-006。

## D-009 Deep Clean 如实报告结果

- **背景**：批次有多个 unit，部分失败可能仍继续；旧完成页会把批次结束误报为全部成功。
- **决策**：applied/failed/retained 计数必须互斥；失败 unit 记录到 `failedUnits`；部分失败标 `batch-partial`，全部失败中止 Direct Apply 并报 `batch-failed`；完成页不得宣称全部完成。
- **后果**：用户会看到“失败/需复核”，但结果真实；没有自动回滚。
- **证据**：`bb99671`、`549aecb`、`98216aa`；`src/deepClean/lifecycle.js` 的 `deriveDeepCleanCompletionSummary`、`shouldAbortDeepCleanDirectApply`；`tests/deep-clean-summary.mjs`。
- **替代方案**：把所有失败归入 retained 以显示成功。已拒绝。

## D-010 零依赖 Node 测试

- **背景**：main 使用 Playwright/YAML、Node >=22 和外部宿主源码 fixture；dev 需要能在普通仓库安装和 CI 中直接运行的回归。
- **决策**：测试使用 Node 内置 `node:test` + `assert/strict`；`npm test = node --test tests/*.mjs`；CI Node 20/22；不安装依赖、不调用真实模型、不依赖宿主源码 fixture。真实宿主行为手工验证。
- **后果**：测试不是完整集成测试；UI/宿主兼容需 manual matrix；新增浏览器测试应独立评估，不能污染默认测试。
- **证据**：`893a769`、`c0d81f5`；`package.json`；`.github/workflows/test.yml`；`tests/helpers/host.mjs`。
- **替代方案**：采用 main 的 Playwright/YAML 栈。未采用。

## D-011 Diff provenance 与保留策略

- **背景**：旧 Difference 用当前规则重算历史，手动编辑会被误当成插件阶段，历史无限增长。
- **决策**：每个 Swipe 分支保存不可变的 `originalMes`、`aiMes`、`programMes`、`reverted`，可选 `aiUnchanged`；使用精确阶段比较和 Myers diff；渲染移到 worker；只保留最近窗口，窗口外仅保留撤回保护。
- **后果**：新增字段必须同步 canonical 校验/读取/迁移/裁剪；旧格式迁移是破坏性的；窗口外不能恢复完整比较。
- **证据**：`46182c6`、`e7c14e3`、`16b3154`；`src/diff/messageMeta.js`、`diff/compare.js`、`diff/retention.js`；`tests/diff-compare.mjs`、`tests/unchanged-targets.mjs`。
- **剩余风险**：旧元数据迁移和完整窗口组合，见 O-003。

## D-012 产品名与内部命名空间分离

- **背景**：产品从上游 Veridis Rewrite 改名，但已有用户设置、DOM id 和消息元数据都使用旧前缀。
- **决策**：用户可见名改为“AI八股智能替换”；内部设置命名空间 `ultimate_purifier*`、DOM id `blai-*`、消息 key `__blai_*` 保持兼容，不随改名迁移。
- **后果**：代码和历史文档中会同时看到旧内部名与新产品名；新代码不应再引入第三套命名空间。
- **证据**：`df371f6`；`src/settings/defaults.js`；`templates/purifier.html`；manifest 的产品名。
- **替代方案**：改名同时迁移全部内部命名空间。迁移成本和数据风险高，未采用。

## D-013 选择性吸收 main

- **背景**：main 有一个大型外部贡献提交，包含当前 dev 已删除的产品功能、不同的预设语义和独立测试栈。
- **决策**：只吸收与 dev 产品边界兼容的修复；明确不恢复 Tauri、反馈、更新检查、`localEdits`、片段编辑、AI 正文持久化、全局预设语义和 Playwright/YAML 栈。
- **后果**：main 是 dev 的祖先，但两边最终内容不会一致；未来不能按“main 有而 dev 没有”自动判定缺失。
- **证据**：`16b3154`；[history.md](history.md) 阶段 J 的取舍表；`tests/removed-features.mjs`。
- **替代方案**：全量 merge 后接受 main 行为。会导致产品回退，未采用。

## D-014 不持久化 AI 正文

- **背景**：main 将 AI 请求/响应写入 localStorage；dev 的诊断只应本地、短期、最小化。
- **决策**：AI 通信记录只在内存保留最近记录，不持久化完整请求/响应正文；诊断日志继续脱敏，不包含 prompt、response preview、Base URL 凭据或密钥。
- **后果**：刷新后无法回看上一次完整通信；这是隐私换取的明确取舍。
- **证据**：`src/aiRewrite/communicationMonitor.js`；`src/aiRewrite/debug.js`；`tests/privacy.mjs`；`16b3154` 未合入持久化。
- **替代方案**：main 的 localStorage 持久化。未采用。

---

## D-015 Deep Clean 停止后保留写入回执

- **背景**：O-011 复现了重读期间停止后仍发起保存、已发请求返回后丢失结果，以及诊断异常覆盖实际结果。
- **决定**：每次保存前核对运行归属。直接应用和审核应用停止后等当前单元结算，保留已发请求的回执与写后校验，禁止后续写入和重试。诊断存储失败不能改变执行结果。
- **后果**：已确认的修改不会回滚。V1 迁移已保存而修改未完成时提示复核。等待期间不启动新批次，停止页不把未处理内容计入保留原文。
- **证据**：`fd1f05a`、`fd3ddf7`、`src/deepClean/lifecycle.js` 的 `requestDeepCleanStop` 和 `persistApplyBatch`、`tests/deep-clean-write-safety.mjs`、`tests/deep-clean-view.mjs`。

## D-016 终稿归属与新 Swipe 保存

- **背景**　O-010 的模拟宿主复现了手动编辑后仍执行普通净化、宿主移除 AI 目标后漏跑 Program，以及新 Swipe 保存快照含空槽。
- **决定**　重置 Diff 前复核消息、分支与编辑。失效时停止本次自动处理。目标有效时，已提交的结果保留终稿归属，原 AI 范围无法定位则交回普通 Program。提前请求在终稿后被用户取消也走回退检查。
- **保存**　普通净化、AI 与回退共用增量队列。用实际槽位检查替代单次定时器，重试与卸载 flush 同样遵守。等待期间目标变化或 30 秒后仍为空则跳过并记录，避免写入空槽或无限等待。
- **证据**　`5073601`、`2dd1b0b`、`4800011`、`57b9b3a`，回归见 `tests/finalization.mjs` 和 `tests/host-order.mjs`。
- **剩余风险**　其他扩展无事件地修改正文时无法可靠识别编辑。宿主完成填槽前关闭页面，最后一次保存可能无法完成。

## D-017 Shujuku 历史表身份与整批改值校验

- **背景**　O-012 复现了隐藏后仍可选中旧键，以及修改唯一值后存档无法回放。Shujuku 2.1.5 可根据当前模板选定归并后的表键，离线聊天未必包含这份模板。
- **决定**　回放时用规范化显示名和显式别名识别同表。唯一匹配沿用已有键，隐藏覆盖直接命中的整组。无法确定活动键、仅隐藏关联组的一部分或再次引用无法确定归属的旧键时拒绝读写。保留原检查点和已有日志。
- **写入**　同一隔离区的全部候选赋值后重建 SQLite 快照，约束冲突立即失败。逐条校验会误拒同批唯一值交换。所有目标隔离区通过后才更新分支副本。V1 首次保存前在迁移副本上预检，保留迁移后重读、冲突检查和有限重试。
- **证据**　`be05c49`、`1439fa4`、`33ab996`，回归见 `tests/shujuku-replay.mjs` 和 `tests/deep-clean-v1-retry.mjs`。手工验收见 [Shujuku 验收项](testing.md#手工验收矩阵)。
- **剩余风险**　共享历史别名的不同现行表可能被保守拒绝。额外校验需要按隔离区再次装载 SQLite 快照。真实宿主和存档未实测。

## D-018 Luker 资源条件更新

- **背景**　完整重读能发现先前的修改，最后一次读取与实际保存之间仍可能出现新编辑。Luker 世界书和设置的补丁在事务中执行，角色卡在文件锁内执行。
- **决定**　保留写前重读和指纹检查。Luker 通过同一请求的 `test` 和 `replace` 校验旧值并只更新目标字段。角色检查目标标量和所涉及的整数组，避免用无关统计字段阻塞修改。世界书写后重读再同步缓存。详见 [P-09](pitfalls.md#p-09-deep-clean-只校验目标条目就整文件写回)。
- **取舍**　角色不存在也可能返回 404。Luker 补丁失败时不尝试无条件保存，缺少补丁接口的旧宿主会报告失败。普通 SillyTavern 继续使用原路径，最后一次重读后仍有并发窗口。
- **证据**　`src/deepClean/apply/io.js` 的 `postLukerPatch`、`tests/deep-clean-write-safety.mjs`。离线调用 Luker 的 `applyJsonPatch` 和 `assembleRuntimeCharacter` 核对合成数据，真实宿主未实测。

## D-019 旧诊断与调试输出脱敏

- **背景**　升级前的请求错误可能含外部异常文本，普通净化在日志级别 4 会输出含正文的事件和选项。
- **决定**　普通和关键日志读取时与新事件共用错误字段白名单，保留可识别的原因、HTTP 状态和计数，舍弃无法验证的错误细节。清空时同步清除全局日志。普通净化只输出消息索引和预览开关。
- **证据**　`e09ae94`、`8d043dd` 和 `tests/privacy.mjs`。已有日志在读取时过滤，按原有合并写入时机更新存储，受限存储中的旧值可能无法覆盖。真实浏览器升级未实测。

## D-020 分支与发布

- **背景**　原双分支约定（D-001）把日常工作与发布放在同一分支。`18cad87` 仅将分阶段测试改进移至 `test`。
- **决定**　2026-12-18 用户将这一约定扩展到所有工作。由 `test` 负责开发、验证和发布准备，`main` 只读。仅在用户确认测试完成并同意合并后，将 `test` 合入 `dev` 并发布新版本。
- **后果**　D-001 superseded by D-020。吸收上游时在 `test` 逐项取舍，沿用 D-013 的产品边界。自动测试通过不触发合并、推送或发布。
- **证据**　[开发入口](../AGENTS.md) 与[分支模型](development.md#分支模型)。

## D-021 规则集与 API 预设分工

- **背景**　规则集和 API 预设都能设置温度和输出上限，切换规则集可能改变实际请求，用户也需要区分两个保存入口。
- **决定**　D-004 superseded by D-021。规则集保留规则、改写提示词和协议版本。每份 API 预设独立保存连接、模型、采样和请求限制。普通改写与深度清理都在开始时取当前 AI 设置。
- **后果**　切换或导入规则集不会改变模型参数。需要不同参数时切换 API 预设。旧规则集中的数值不转入 API 预设，深度清理本轮手选档位保持独立。
- **证据**　[架构契约 C-19](architecture.md#不可破坏的领域契约)、[规则集测试](../tests/presets.mjs)与[请求测试](../tests/request-options.mjs)。

## 开放问题

以下不是已定决策，不得作为实现依据；改动前先补证据并更新相应条目。

### O-001 边界纠正是否保留额外模型请求

- **现状**：dev 的 `aiRewrite/runtime.js` 仍调用 `repairBoundaryCopies`，测试 `boundary-writeback.mjs` 期望有界纠正请求；main fix36 声称移除额外边界/格式纠正调用，main runtime 不引用 `boundaryRepair.js`。
- **问题**：保留一次模型纠正，还是纯本地裁剪/拒绝优先？
- **影响**：请求数、延迟、误删风险、测试期望。
- **下一步**：需要产品决策和真实样本评估；不要同时修改本地防控和额外请求。

### O-002 用户正则的 ReDoS 防护

- **现状**：用户可输入任意正则，主线程执行；只有空匹配/flags 校验，没有 worker、超时或复杂度限制。
- **问题**：是否隔离到 worker/超时，还是限制规则长度/禁止高危构造？
- **证据**：`src/rules/engine.js`、`src/rules/regex.js`；没有专项测试。
- **状态**：未发生明确事故的潜在风险，不是已修复项。

### O-003 Diff 旧元数据迁移的兼容承诺

- **现状**：`migrateChatDiffMetadata` 对不兼容旧记录直接删除，只保留可证明的旧撤回保护。
- **问题**：是否需要迁移前备份、兼容更多旧格式，或明确“旧比较文本不可恢复”？
- **证据**：`src/diff/messageMeta.js`；目前缺专门迁移测试。
- **下一步**：在真实旧聊天副本上验证，再决定是否扩展兼容。

### O-004 Shujuku V2 测试策略

- **现状**：V2 回放/实时/混合证据缺直接测试；只有 V1 迁移重试有自动测试。
- **问题**：最小 V2 fixture 如何构造？是否需要真实存档脱敏样本？
- **影响**：任何 replay/realtime 改动目前风险很高。
- **状态**：高优先级测试缺口。
- **2026-12-15 进展**　回放、实时回调与混合 V1/V2 已有合成数据回归，见 [测试分类](testing.md#测试分类)。真实存档组合仍待验证。

### O-005 宿主是否重新赋值 chat 数组

- **现状**：`index.js` 把 `chat` 的当前值注入 app context；多数模块通过该引用读写。
- **问题**：SillyTavern/Luker 是否可能用新数组替换 `chat`，而不是原地修改？
- **影响**：若会替换，保存、Diff 和消息身份可能持有旧数组。
- **下一步**：查宿主源码或在真实宿主中记录引用变化，不要凭猜测重构。

### O-006 角色卡写入是否需要整文件指纹

- **现状**：世界书/人设/聊天有写前完整重读；角色卡 `applyCharacterUnit` 主要做目标字段保存后校验。
- **问题**：是否需要与其它资源同级的整文件/字段指纹？
- **影响**：并发修改其他角色字段时可能覆盖。
- **状态**：需要真实 `/api/characters` 行为验证和测试。
- **2026-12-15 设计已确定**。见 [D-018](#d-018-luker-资源条件更新)。字段与数组指纹已有回归，真实宿主并发写入仍待[手工验证](testing.md#手工验收矩阵)。

### O-007 预设行为缺测试

- **现状**：D-004 的语义由代码和 README 表达，但没有直接预设测试。
- **问题**：切换、保存、导入、导出、绑定优先级和“未保存修改”检测应如何锁定？
- **影响**：未来合并 main 时最容易误改。
- **状态**：建议优先补测试。

### O-008 事件绑定命名空间

- **现状**：`src/events.js` 大量顶层 selector 绑定，存在与其他扩展 `.off` 冲突的已知风险；审计只记录了问题，没有整体重写。
- **问题**：是否引入统一命名空间，还是只修确认的冲突点？
- **影响**：宿主共存和多扩展环境。
- **状态**：已推迟的技术债。

### O-009 终稿 partial/unchanged 状态组合

- **现状**：`finalization.mjs` 覆盖 deferred apply 失败、fallback 不可应用、用户编辑 stale 和调度取消；`partial`、`unchanged-targets` 与 final cleanse 的所有组合没有完整覆盖。
- **问题**：这些状态是否仍让 AI 占有终稿，还是应立刻交还 Program？
- **影响**：终稿所有权和用户可见结果。
- **状态**：需要补测试后再判断。

### O-010 终稿回退与新 Swipe 保存时机

- 2026-12-14 对照 `f4f3092` 与 `af6a0ae` 的模拟宿主。两版中，AI 先返回、用户再编辑时，`flushPendingAiRewriteApplyForMessageKey` 丢弃旧结果后，`host/lifecycleEvents.js` 仍会对手改内容执行 Program。若宿主终稿移除了 AI 目标，AI 后返回时又可能漏掉独立的 Program 命中。
- Luker 在消息和渲染事件后才填充新 Swipe。AI 配置不完整触发回退时，`aiRewrite/apply.js` 立即入队。普通净化只延迟一轮定时器，异步监听器仍可能让保存快照包含空槽。
- 如何区分禁止改写、交回 Program 和已提交三种结果，并在统一保存入口确认槽位已填充？
- **2026-12-15 已解决**。见 [D-016](#d-016-终稿归属与新-swipe-保存)。已离线验证两套宿主的 `saveReply` 事件顺序，真实宿主与存档未实测。

### O-011 Deep Clean 停止与结果报告

- 在 `applyWorldBookUnit` 第二次读取返回前停止，模拟宿主仍收到编辑请求。`persistDeepCleanChanges` 只在单元之间检查归属，直接应用返回后旧运行不再收集结果。
- `diagnostics.js` 写入本地存储遇到配额错误时，直接应用成功可能不返回汇总，失败时原错误可能被覆盖。诊断允许值还缺少 `direct_apply_all_failed`。
- 如何在实际写入或重试前确认归属，保留已发出请求的回执，并让诊断存储失败不影响业务结果？
- **2026-12-14 已解决**。见 [D-015](#d-015-deep-clean-停止后保留写入回执)。真实宿主和 Shujuku 存档未实测。

### O-012 Shujuku 隐藏表与写后约束

- 补充 O-004。已有 V2 回放与实时测试。离线对照 Shujuku 2.1.5，历史快照中同名或别名表并存时，宿主先归并再隐藏。`logReplay.js` 只按事件键删除，旧键下的单元格仍可被选中和改写。
- `applyCurrentShujukuV2CellChanges` 在赋值前校验 SQLite 结构。合成数据中将一行的唯一列改为另一行已有的值，模拟保存成功，随后 `readCurrentShujukuV2Cells` 因唯一约束失败。
- 如何对无法归并的表阻止读写，并在保存前校验整批最终值，同时允许合法的值交换？
- **2026-12-15 已解决**。见 [D-017](#d-017-shujuku-历史表身份与整批改值校验)。已离线对照 Shujuku 2.1.5 的相关回放函数，真实存档验证仍归 O-004。

### O-013 旧诊断与调试输出

- `parseStoredEvents` 删除旧 `parse-failed.details.error`，旧请求错误与重试的 `details.reason` 仍可能携带外部异常文本。模拟升级后可在诊断显示和下一次存储写入中读到旧标记。
- `performIncrementalCleanse` 序列化整个选项对象。日志级别为 4 时，`diffSourceMes` 中的正文会进入控制台。
- 如何限定旧记录可保留的错误字段，并为普通净化日志补充正文不外泄的回归？
- **2026-12-15 已解决**。见 [D-019](#d-019-旧诊断与调试输出脱敏)。

---

## 维护规则

- 新决策使用下一个 `D-xxx` 编号；不要复用已删除编号。
- 每条决策尽量包含：背景、决策、后果、证据、替代方案、剩余风险。
- 证据优先使用 commit SHA、代码路径 + 导出符号、测试文件/测试名，不写行号。
- 决策被推翻时新增条目并标 `superseded by D-xxx`；旧条目保留。
- 开放问题解决后，先更新或新增决策，再把问题标记为已解决/已替代，不要静默删除。

## D-022 双宿主共用原生输入框改写按钮

- **背景**　SillyTavern 旧版把开关同步到酒馆助手全局脚本库。开启时刷新会补建已清理的脚本，手动停用脚本后又会触发同 ID 冲突。
- **决定**　两宿主共用插件自己的按钮栏，直接调用手动改写入口。仅用户确认旧版维护后可访问脚本树。保留 D-002 的宿主生成与模型列表路由。
- **后果**　新装不创建脚本。升级后旧脚本可能仍显示第二个按钮，可手动清理。脚本被修改、停用或清理均不应影响内置按钮。
- **证据**　`src/aiRewrite/composerButton.js` 的 `syncComposerButton`、`tests/composer-button.mjs`、`tests/tavern-helper-boundary.mjs`。
