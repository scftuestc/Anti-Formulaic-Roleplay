# 测试与验收手册

> 类型：手册 | 状态：current | 最后核对：2026-12-17 | 适用：dev / manifest 3.10.x

按 [architecture 的修改导航](architecture.md#修改导航)定位任务要跑的测试；完整 C-xx 契约到回归测试的映射集中在该文档的契约表，本页不重复。

## 运行方式

```sh
npm test
# 等价于
node --test tests/*.mjs

# 单个文件
node --test tests/persistence.mjs
```

- 使用 Node 内置 `node:test` 和 `node:assert/strict`。
- 不安装依赖、不访问网络、不调用真实模型、不要求宿主源码夹具。
- CI 在 Ubuntu 上使用 Node 20 和 22，只运行 `npm test`。测试数量会增长，实际总数以运行结果为准，不要把它当作永久常量。

按[测试分类](#测试分类)定位文件，共享 fake host 见[新增测试规范](#新增测试规范)。宿主行为另按[手工验收矩阵](#手工验收矩阵)验证。

## 测试分类

### 规则、文本与 Diff 基础

| 文件 | 覆盖重点 |
|---|---|
| [rules-input.mjs](../tests/rules-input.mjs) | 替换列表分隔符/空候选、简易规则 `\|`、`?`、`{}`、保存前校验、复用编译结果、跨正文段捕获与游标复位、sticky 正则、零宽拒绝与替换防护、Unicode 零宽匹配后的计数/AI/Diff 遍历和范围投影 |
| [text-sentences.mjs](../tests/text-sentences.mjs) | 句末标点、闭合引号/括号、换行和省略号 |
| [diff-compare.mjs](../tests/diff-compare.mjs) | Myers 操作、随机文本重建、片段投影、无共同字符快速路径 |
| [diff-document.mjs](../tests/diff-document.mjs) | 全文阶段展示、未变化阶段省略 |
| [diff-related-rules.mjs](../tests/diff-related-rules.mjs) | 相关规则评分、简易规则管道字面量 |
| [unchanged-targets.mjs](../tests/unchanged-targets.mjs) | `aiUnchanged` 区间、琥珀标记、重载/撤回/裁剪 |
| [util-primitives.mjs](../tests/util-primitives.mjs) | 共享 record/JSON/ID/正则/HTML 工具 |

### AI 边界、回抄与终稿

| 文件 | 覆盖重点 |
|---|---|
| [boundary-dialogue.mjs](../tests/boundary-dialogue.mjs) | 对白复制裁剪、事实/否定/邻居保护、保守拒绝、幂等 |
| [adjacent-continuation.mjs](../tests/adjacent-continuation.mjs) | 相邻句/逗号连接补充的复制裁剪 |
| [narration-copies.mjs](../tests/narration-copies.mjs) | 叙述复制、引语后缀、源范围不变 |
| [boundary-writeback.mjs](../tests/boundary-writeback.mjs) | runtime/apply/messageMeta 组合、纠正失败后的局部写回 |
| [rewrite-targets.mjs](../tests/rewrite-targets.mjs) | 多 XML 内容段的改写目标不跨段、目标缓存结果与原文范围一致 |
| [finalization.mjs](../tests/finalization.mjs) | 延迟提交保留未改写标记与终稿归属、失败回退等待宿主尾部、提前调度前编辑、定时任务过期及终稿先后到达时保护正文和 Diff、独立手动任务隔离、Swipe 与消息引用变化、重置后解除目标绑定、分组重试与格式错误回退、关闭提示后继续执行、旧弹窗终止失效、定时与在途请求取消、AI 目标消失时两种到达顺序均只提交一次 Program |
| [streaming-final-text.mjs](../tests/streaming-final-text.mjs) | 同帧合并、过期预览失效、无帧接口回退、XML 提前调度、Program 终稿排除 AI 候选，模拟 Luker 自动续写中间轮、异常退出、延后发事件的终稿及普通宿主结束回调 |
| [manual-rebase.mjs](../tests/manual-rebase.mjs) | 手动改写、编辑后 rebase、取消/过期、空正文、三种 Swipe 形态 |

### 传输、参数、隐私与日志

| 文件 | 覆盖重点 |
|---|---|
| [request-options.mjs](../tests/request-options.mjs) | provider 参数、false/0 保留、排除字段、流式开关、YAML 注入、请求快照 |
| [streaming.mjs](../tests/streaming.mjs) | SSE 分片/UTF-8/CRLF、DONE、JSON fallback、abort、代理不读取 TavernHelper、普通 SillyTavern 静默生成与按 ID 停止。Deep Clean 目录迟到、首次读取前冻结选择、预检取消或失败后改用仅程序、旧扫描隔离、预设超时与独立 generation_id、代理响应错误分类、429 等待跨批与取消、Retry-After 秒数和日期 |
| [sillytavern-lifecycle.mjs](../tests/sillytavern-lifecycle.mjs) | 插件后台 generation ID 的停止事件不清除宿主主流式状态；其他/无 ID 停止事件保留原行为 |
| [privacy.mjs](../tests/privacy.mjs) | 无正文预览，异常 JSON、未知 ID、旧请求异常、取消原因和代理凭据在显示、复制、存储、DOM 和全局日志中不回显正文，清空同步移除全局记录，净化调试日志不序列化载荷，代理与助手快照遮蔽连接地址，助手请求失败保留 HTTP 状态码 |
| [luker-host.mjs](../tests/luker-host.mjs) | Luker 检测/传输路由/custom 模型列表与鉴权、请求头脱敏/integrity、Tauri 已移除 |
| [tavern-helper-boundary.mjs](../tests/tavern-helper-boundary.mjs) | Luker 的配置检查和剪贴板回退不读取助手，普通 SillyTavern 支持本窗口/父窗口发现。模拟延迟就绪、自定义超时和中止等待，静态检查生成、设置、按钮及剪贴板入口 |
| [diagnostics-clipboard.mjs](../tests/diagnostics-clipboard.mjs) | 静态核对入口的宿主工具模块来源，模拟原生复制、旧宿主回退与不可用错误 |
| [log-time.mjs](../tests/log-time.mjs) | 本地时间显示、UTC 保留、按任务分组 |
| [diagnostics-throttle.mjs](../tests/diagnostics-throttle.mjs) | 连续诊断事件合并 localStorage 写入、保留最近窗口 |

### 聊天保存与分支

| 文件 | 覆盖重点 |
|---|---|
| [persistence.mjs](../tests/persistence.mjs) | 合并、同名聊天与重开隔离、延迟 Swipe 和卸载 flush、切换后丢弃记录、同步/异步失败重试、integrity 缺失与跨聊天回执 |
| [incremental-save-count.mjs](../tests/incremental-save-count.mjs) | 一次净化/一次 AI apply 只入队一次保存，包括 retention 变化 |
| [host-order.mjs](../tests/host-order.mjs) | 流式/非流式 Swipe 顺序，普通净化、AI 和回退的保存快照，异步监听、切换、卸载、超时和重试次数 |
| [message-branch.mjs](../tests/message-branch.mjs) | 非 record 消息拒绝、string/object Swipe 语义、Swipe extra 只镜像 `display_text` 并保留其他分支字段 |

### Deep Clean

| 文件 | 覆盖重点 |
|---|---|
| [deep-clean-inventory.mjs](../tests/deep-clean-inventory.mjs) | 角色与同名聊天去重、关联顺序、人设连接单次读取、批量选择与冻结的目录读取次数、缺失键拒绝冻结、实时聊天补录、目录并发上限、乱序返回、失败与取消时中止同批请求 |
| [deep-clean-planning.mjs](../tests/deep-clean-planning.mjs) | 审核与直接应用的批次边界、V1 同一归属不得跨批。均衡合批的条目数和目标数、预设上限与本次覆盖、输出 JSON 估算与提示词长度边界、附加和排除参数、单条独占与超长回退、正文投影、自定义模板与本次输出示例 ID。多请求进度与失败隔离、连续 HTTP 429 的等待上限与重置。缺少连接、异常、超时与主动停止时的回退和进度，HTTP、JSON、目标 ID 及返回值类型分类和请求规模峰值。冻结候选索引复用、回退顺序、跨批隔离与审核时 AI 结果优先。稀疏审核项的顺序、块选择和应用读取次数 |
| [deep-clean-summary.mjs](../tests/deep-clean-summary.mjs) | 两套宿主聊天目录错误与空列表、审核等待期间的运行替换、停止与重开、仅初始选择可取消、AI 请求部分/全部失败、回退后的诊断、原因分类去重和跨批峰值、旧记录白名单过滤、跳过无变化批次时的精简统计、跨批汇总、写入计数互斥与失败明细隔离、下一批预处理失败上报、EJS |
| [deep-clean-view.mjs](../tests/deep-clean-view.mjs) | 资源选择/搜索局部更新、选中顺序与输入复用。AI 请求批量显示、切换规则集时仅刷新批量选项并恢复默认值、本次选择冻结。扫描/批处理/Apply 固定进度字段、冻结统计/身份缓存、阶段/批次回退、限流等待提示和 Lookahead 跳过。停止等待回执与跨批次失败明细，完成页资源标签转义与零值显示，区分 AI 和写入结果，分别展示 AI 请求和写入单元失败原因并兼容旧诊断 |
| [deep-clean-write-safety.mjs](../tests/deep-clean-write-safety.mjs) | 四类资源写前重读、指纹冲突和重读期间停止。Luker 世界书和人设条件写入、路径转义、缓存重读、活动人设冲突及回执不全。角色多标量与整数组条件、按 ID 定位、404 拒绝降级、普通宿主合并和精简镜像、写后校验、并发编辑、切聊天、字符串和对象型 Swipe、`swipes: null` 主分支、无效槽拒写、显示缓存与 Luker integrity。直接和审核应用停止后的成功、拒绝、冲突、预处理取消和跨运行隔离。全失败诊断码、写入单元原因和部分写入计数、存储受限时的汇总和原始错误 |
| [deep-clean-v1-retry.mjs](../tests/deep-clean-v1-retry.mjs) | V2 约束冲突阻断整分支保存、V1 单次重建只投影一次、迁移前复查原值与最终约束、同区混用 V1/V2 拒绝与异区分两次保存、迁移前后整档校验、生成时间的 JSON 往返、并发追加和仅版本变化、同版本 Swipe 或聊天头变更、两宿主拒写不重试、临时失败在同一迁移版本上重试一次并复核实时聊天、迁移前后和重试期间停止的保存次数与部分写入提示、WASM 加载 |
| [shujuku-replay.mjs](../tests/shujuku-replay.mjs) | Late-V1 种子行校验，V2 多隔离区单次收集和独立回放、损坏快照与私有过渡根拒写、跨帧版本继承、新旧时间线混排、同名与别名隐藏、旧键重定向、歧义拒绝与无关表追加、结构事件行合并与追加顺序、跨帧行更新的整库克隆次数、删除再插入、非法中间行与非表目标拒绝、SQL 与检查点交错、SQL 别名、参数与异常关库、两版 Schema 迁移、列重排、缺省列、宿主隐藏位置与物理列冲突、显示表头写集、批量定位的行读取次数与同一行多列合并、定位失败和内容冲突分类、唯一值交换、唯一约束和 CHECK 冲突时多隔离区不追加、追加 revision 和重读 |
| [shujuku-realtime.mjs](../tests/shujuku-realtime.mjs) | arm 后新增日志、处理中回调排空、`updateRow` 失败保留 pending、partial 报告、切聊天清理 |

### UI、启动与产品边界

| 文件 | 覆盖重点 |
|---|---|
| [font-scale.mjs](../tests/font-scale.mjs) | 字号归一、UI/Diff 独立单次缩放、片段基准字号、模板无固定 px、样式表无 10/11px 文字基准 |
| [ui-contrast.mjs](../tests/ui-contrast.mjs) | 明暗主题状态色和实心危险按钮对比度；`auto` 在代表性浅/深宿主配色下的强调色、辅助文字和状态色对比度 |
| [theme-surfaces.mjs](../tests/theme-surfaces.mjs) | `auto` 主题不透明宿主 tint、模态卡不继承玻璃透明度 |
| [theme.mjs](../tests/theme.mjs) | 主题非法值归一、现有 surface 投影、切换循环与保存次数、迁移确认前的启动主题应用 |
| [rules-focus.mjs](../tests/rules-focus.mjs) | 新增规则后滚动当前页面板、卡片高亮、映射列表滚动条 |
| [ui-markup.mjs](../tests/ui-markup.mjs) | modal/工作区 ARIA、关闭按钮与移动端图标按钮可访问名、工具页旧版维护与诊断操作行的窄屏布局、焦点样式、无引用 AI 组件样式与已移除简繁 UI 缺失 |
| [ui-layers.mjs](../tests/ui-layers.mjs) | 搜索/编辑器、Difference/相关规则、共享风险确认与 toast 的层级关系；响应式规则不得分散覆盖根节点层级，失效内联/open-class 残留保持移除 |
| [ui-flows.mjs](../tests/ui-flows.mjs) | 编辑器取消与来源返回、工作区焦点循环/恢复、嵌套 Esc、Deep Clean 关闭不停止活动运行、主窗口子弹窗清理 |
| [guided-tour.mjs](../tests/guided-tour.mjs) | 内置规则集/保存/透视入口文案，导览与底层工作区的 Escape 协调、首次欢迎和错误层关闭后的焦点恢复 |
| [event-bindings.mjs](../tests/event-bindings.mjs) | 静态检查废弃 Escape/Scope 绑定的移除，以及提示词保存、Enter 导入、Difference Escape 和主窗口重置等保留路径 |
| [ui-motion.mjs](../tests/ui-motion.mjs) | `prefers-reduced-motion` |
| [boot-guard.mjs](../tests/boot-guard.mjs) | 守卫内失败可重试，并发与重复调用被忽略。迁移模块可脱离宿主导入，静态检查 index 使用守卫且不直接调用旧脚本清理 |
| [ai-prompt.mjs](../tests/ai-prompt.mjs) | 默认提示词的适用条件、保留例外和局部改写要求。规则与正文中的美元符号和占位符原样插入，分组示例使用实际 ID，多条目独立绑定。基础版与含附加约束的旧版分别迁移，自定义文本保留 |
| [removed-features.mjs](../tests/removed-features.mjs) | 单一诊断入口、无版本检查/反馈、已删除模块保持不存在 |
| [display-notification-identity.mjs](../tests/display-notification-identity.mjs) | 延迟渲染/更新通知的聊天、消息、Swipe、正文、生成身份复核。用户渲染通知优先，异步监听器失败后只释放一次显示 |
| [composer-button.mjs](../tests/composer-button.mjs) | Luker 原生按钮开关、局部重建、可访问名、单次触发、最新助手消息与无目标处理。普通 SillyTavern 助手延迟就绪、开关回滚和同 ID 脚本保护。旧脚本删除用例直接注入助手，验证匹配、计数与失败传播 |
| [legacy-maintenance.mjs](../tests/legacy-maintenance.mjs) | 取消时不调用清理，确认后模拟无变化、已清理、助手不可用和失败四种结果，检查失败提示。静态检查工具页入口与事件绑定 |
| [diff-button-live.mjs](../tests/diff-button-live.mjs) | 输入框识别、跳过用户消息与插件容器保护。工具栏局部重建后的按钮投影、原生键盘控件和可访问名、原生按钮外观重置、消息外变更忽略、渲染事件只投影不改正文、编辑后清除 `display_text` 并按 `mes` 重渲染 |
| [presets.mjs](../tests/presets.mjs) | 旧数组预设迁移/导入继承当前 AI 生成配置；自动角色/补全预设绑定在未保存改动时确认保存或跳过 |
| [preset-save-state.mjs](../tests/preset-save-state.mjs) | 规则与预设所属 AI 设置的未保存投影、手动保存后复位、临时规则、状态 ARIA 和规则集术语 |
| [builtin-preset.mjs](../tests/builtin-preset.mjs) | 内置数据一致性、核心规则计数、整句正则的 XML 起点与捕获、连续否定的目标边界与原文回退、可选程度词去重与固定词保护。京味和古风词形的开关、实际替换与幂等性。新装/升级/补建迁移、删除与重命名保护 |
| [settings-cleanup.mjs](../tests/settings-cleanup.mjs) | 已移除的中文变体设置字段和 OpenCC 词典本地缓存的清理 |
| [docs-integrity.mjs](../tests/docs-integrity.mjs) | 文档结构、导航和测试清单，检查范围见[文档校验](README.md#校验) |

## 已知缺测区

以下行为缺少直接回归，改动前应先补测试。已覆盖的相邻路径见[测试分类](#测试分类)。

1. **Shujuku**：合成数据覆盖 V1 跨批拒绝、混合协议、历史表身份和改值约束。仍缺真实存档中模板切换、多代别名与复杂 SQL 的组合验证。
2. **预设**：导出排除连接字段、导入后的完整 UI 编辑器流程、全局默认与角色/补全预设的优先级。
3. **范围与保护**：`protect`/`cleanse-inside` 范围标签、未闭合标签、嵌套标签、代码块/注释/变量块/MVU 的交互缺组合测试。
4. **DOM 保护**：已测 Diff 按钮投影、消息外 mutation 和基础输入保护。宿主输入事件到正文重写的完整流程、theater/Shadow DOM 观察与卸载清理仍缺直接测试。
5. **Deep Clean 编排**：仍缺扫描到审核写入的完整流程、真实宿主网络中断或长时间无回执时的验收。
6. **角色卡写入**：已覆盖多标量、数组条件写入及合并。真实宿主代理对象和服务端写入竞态仍需验证。
7. **Deep Clean Review 编辑**：已测等待编辑期间停止或替换运行。仍缺编辑比较任务之间的取消与竞争测试。
8. **终稿与保存**：已模拟编辑、目标消失和新 Swipe 异步填槽。真实宿主中第三方监听器、切换分支及页面关闭与存盘的相对时序仍需核验。
9. **Diff 元数据迁移**：旧 `hasAiTrace/finalSource` 到 canonical 的破坏性迁移缺专门测试。
10. **事件绑定**：顶层 `.off(event, selector)` 重复绑定的幂等性、与其他扩展的选择器冲突和真实传播顺序。
11. **宿主集成**：输入表单整体替换后的按钮恢复、工具页从确认到助手发现与清理的完整路径。合成 DOM、模拟传输与静态检查无法验证真实布局、事件顺序和保存行为。
12. **诊断隐私**：旧日志迁移和调试输出已有模拟回归，真实浏览器升级和清空后的存储、控制台与复制内容仍需核对。

## 新增测试规范

- 优先复用 [tests/helpers/host.mjs](../tests/helpers/host.mjs)：
  - `installFakeHost` 注入 settings/chat/saveChat/context；
  - `installDocumentStub` 提供最小 document；
  - `installTavernHelper` 注入 `generateRaw` 和空实现的 `stopGenerationById`，验证取消次数时需自行记录调用；
  - `resetHostGlobals` 清理 Luker/CultivationRuleRouter/TavernHelper。
- 测试名描述可观察行为，不写实现细节；断言“结果”和“副作用”，不只断言某个内部函数被调用。
- 改边界启发式时同时测试：
  - 安全裁剪；
  - 不确定时保留原文；
  - 幂等；
  - 源文本和偏移不变。
- 改保存/分支时同时测试流式、非流式、string swipe、object swipe 和 pending slot。
- 不引入 Playwright、YAML、真实模型或网络 fixture；这些属于单独评估的集成测试，不应污染零依赖默认测试。
- 不在测试里写真实 API Key、聊天记录或用户目录。

## 手工验收矩阵

自动化通过后，涉及宿主行为的改动至少检查：

| 场景 | 要点 |
|---|---|
| 启动 | 首次加载、重复启动、守卫内初始化失败后再次触发、按钮同步失败后继续启动。设置迁移发生在守卫外 |
| 内置全局提示词 | 同句包含待改表达和规则明确保留的用法时，核对只改前者、返回完整目标。对比冗余否定铺垫和逐项陈述的否定事实，后者应逐项保留。Deep Clean 同批多条目时，核对各自的规则与上下文没有串用。自动化仅核对提示词和协议，模型执行效果需实测 |
| 流式 AI | 高频预览与跨段正则、停止或切换后无旧帧回绘、提前请求、终稿所有权、取消、空响应、异常 JSON。Luker 自动续写中间轮不提交或保存，合并终稿只处理一次。普通 SillyTavern 主聊天流式期间启动/取消插件 AI 不互相干扰，发送/停止按钮不被后台请求占用 |
| 非流式 AI | 终稿事件上调度符合条件的 AI 任务，核对成功写回、失败回退 Program 和用户编辑后放弃旧结果。新 Swipe 槽未物化时延迟保存 |
| 用户编辑 | 自动任务 stale；手动改写保留编辑尾部 |
| Swipe | 切换、删除、Difference 元数据重编号。新建非流式分支，延长渲染监听时间，分别核对普通净化、AI 成功与回退的保存快照和重载后的分支正文 |
| 聊天保存 | 保存或延迟 Swipe 期间切换到同名聊天、重开原聊天、关闭页面、失败重试、integrity 未变化或缺失 |
| Difference | 片段/全文、撤回、重净化、相关规则、`aiUnchanged` 标记 |
| Deep Clean | 初始选择取消、运行中停止、并发修改拒绝、部分失败、Direct Apply 全失败、V1 迁移失败提示。对同一批消息对比“均衡”和“按预设”。切换规则集后检查选中项，再分别调小并保存单次条目数和 Max Tokens，核对请求数量、单条多目标独占和失败范围。模拟 HTTP 429，核对等待提示、停止响应及后续组发送时间，失败组不得重发。分别在对象型 Swipe 和 `swipes: null` 的旧存档上核对格式与扩展字段。保存期间编辑或切 Swipe 后核对实时正文、显示缓存及需复核提示。普通 SillyTavern 缺少生成/取消能力时在读取资源前提示并保留初始选择，可切换仅程序 |
| Deep Clean 条件写入 | 在 Luker 最后一次重读后并发修改目标条目、重排角色开场白和内嵌条目或切换人设，确认冲突后无整份保存。核对世界书缓存保留其他条目的新编辑，回执异常时提示复核。普通 SillyTavern 仍使用原接口 |
| Deep Clean 停止 | 直接和审核应用分别在重读、保存、V1 迁移后停止。检查没有后续保存或重试，已发请求返回后只显示一次结果，旧运行不覆盖新页面。横屏大字号检查长列表能滚动到关闭按钮 |
| Shujuku V1 迁移 | 打开旧聊天，在迁移成功后首次重读前、后续修改保存时分别从另一端追加消息。核对部分写入提示，确认不采用另一端的版本号、不重试冲突。保留本地编辑并重载后检查新增消息仍在，正常迁移及临时故障重试不重复追加 |
| Shujuku | V1 样本、V2 同楼隐藏再恢复、跨键隐藏后检查旧表不可见、列重排后的隐藏状态、唯一值冲突拒写与同批交换、追加后用宿主重读、行/列/原值变化、arm 后新增日志 |
| UI | 桌面/移动、auto/明/暗主题与不透明弹层、嵌套风险确认/toast 遮挡、双字号、Esc/焦点恢复/滚动锁、减少动效 |
| 工具页窄屏 | 宽度 320–600px 时，分别以 100% 和 160% 字号检查“旧版维护”和“诊断”。说明应正常换行，按钮在说明下方占满行宽，无重叠或横向溢出。超过 600px 后恢复左右排列 |
| Luker | 有无酒馆助手都不读取助手全局。检查原生按钮、输入区局部和整体重建、快捷回复共存、模型列表与复制。工具页确认旧脚本维护后应提示不可用，不改脚本库 |
| SillyTavern | 检查助手延迟就绪、按钮开关同步失败回滚、同 ID 用户脚本冲突。分别在有无规则路由时检查生成和模型列表，路径见[硬边界](architecture.md#硬边界)第 6 条 |
| SillyTavern 旧脚本维护 | 取消时不调用清理。确认后仅删除完全匹配的自有脚本，保留用户修改，核对无匹配、删除数量、缺少读写能力和失败提示 |
| 导览 | 主界面与 Deep Clean 动态目标、手机端可见性、正常/首次/错误层 Esc 只关闭导览并恢复入口焦点，不启动处理 |
| 诊断 | 升级后核对旧请求错误、复制内容和级别 4 的净化输出，清空后检查全局日志。禁用本地存储后核对 Deep Clean 结果和清除失败提示。模拟请求失败、写入冲突与部分写入，核对原因、次数和安全 JSON，确认安全日志和 Deep Clean 诊断不含正文/密钥；AI 上下文仅内存显示请求凭据已遮蔽的请求/响应正文；分组复制、清空、不自动上传 |

未在目标宿主执行的项目必须写“未实测”，不能以单元测试代替宿主验收。
