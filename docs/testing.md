# 测试与验收手册

> 类型：手册 | 状态：current | 最后核对：2026-12-20 | 适用：dev、test / manifest 3.10.x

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
| [scope-tags.mjs](../tests/scope-tags.mjs) | 快捷添加与校验失败保留焦点，禁用项移组、删除分组后回退、合并思维链标签操作、模式切换保存与关闭重置。保护与仅处理标签内两种模式下的同名、异名嵌套，未闭合后接完整标签、空标签和相邻标签。核对 Deep Clean 扫描、Program 变长投影、AI 命中与目标边界、普通及 XML 正文提示词遮蔽，以及 AI 注释、变量块、代码和 MVU 占位符保护 |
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
| [boundary-writeback.mjs](../tests/boundary-writeback.mjs) | runtime/apply/messageMeta 组合、纠正请求只包含越界目标，失败后只写回安全部分 |
| [rewrite-targets.mjs](../tests/rewrite-targets.mjs) | 多 XML 内容段的改写目标不跨段、目标缓存结果与原文范围一致 |
| [finalization.mjs](../tests/finalization.mjs) | 终稿归属、延迟提交与失败回退、编辑和任务过期保护、独立手动任务隔离、重置后解除绑定、AI 目标消失时只提交一次 Program。切换 Swipe 或删除消息只取消目标任务，删除中间 Swipe 后重排 Diff 并保存一次 |
| [finalization-requests.mjs](../tests/finalization-requests.mjs) | 模拟时钟验证调度到期前 1 毫秒取消、到期不发请求，以及在途请求取消、用户编辑后禁止回退、分组重试、格式错误回退和原样响应的写入日志 |
| [finalization-progress.mjs](../tests/finalization-progress.mjs) | 进度提示终止延迟响应、关闭提示后继续执行、旧提示不能终止当前任务。Luker 卡片内按钮、最小化后同一生成重试时就地更新、移除或更换任务后重建，传统 toastr 保留原布局 |
| [streaming-final-text.mjs](../tests/streaming-final-text.mjs) | 同帧合并、过期帧失效、无帧回退、XML 提前调度、Program 终稿排除 AI 候选。两宿主关闭自动改写后，纯 AI 命中的终帧显示与正文、Swipe 和 Diff 一致。模拟 Luker 自动续写更换处理器、中间轮不保存、合并终稿只写一次及延后回执，覆盖异常退出与普通宿主结束回调 |
| [manual-rebase.mjs](../tests/manual-rebase.mjs) | 手动改写、编辑后 rebase、取消/过期、空正文、三种 Swipe 形态 |

### 传输、参数、隐私与日志

| 文件 | 覆盖重点 |
|---|---|
| [request-options.mjs](../tests/request-options.mjs) | 旧配置保持自定义、供应商地址与密钥绑定、DeepSeek 模式快照与规则集隔离、模型过滤、生成能力检查、provider 参数、false/0 保留、排除字段、流式开关、YAML 注入、请求快照 |
| [streaming.mjs](../tests/streaming.mjs) | SSE 单字节分片下的 UTF-8 与 CRLF、宿主 JSON 和 CSRF 请求头、DONE、JSON fallback。流式解析器启动后中止未结束的流，限时核对请求拒绝和上游取消。普通改写与 Deep Clean 的响应错误分类、流式及非流式用量、截断和拒答，Deep Clean 流式开关、超时、429 跨批等待与取消、Retry-After 秒数和日期 |
| [ai-transport.mjs](../tests/ai-transport.mjs) | 四个供应商模板的 Luker 模型列表来源和鉴权、DeepSeek 原生与兼容路线的思考强度、采样过滤、JSON 参数与密钥隔离、普通改写和 Deep Clean 在四种宿主组合下的传输选择、助手预检与读取次数、静默请求按 ID 停止、后台停止不打断主聊天、迟到响应不启动下一请求 |
| [sillytavern-lifecycle.mjs](../tests/sillytavern-lifecycle.mjs) | 插件后台 generation ID 的停止事件不清除宿主主流式状态；其他/无 ID 停止事件保留原行为 |
| [privacy.mjs](../tests/privacy.mjs) | 无正文预览，异常 JSON、未知 ID、旧请求异常、取消原因和代理凭据在显示、复制、存储、DOM 和全局日志中不回显正文，清空同步移除全局记录，模型字段误填的连接地址不入日志，净化调试日志不序列化载荷，代理与助手快照遮蔽连接地址，助手请求失败保留 HTTP 状态码 |
| [luker-host.mjs](../tests/luker-host.mjs) | 验证 AI 表单复用选项节点、手填模型名前缀保持焦点、数值回显、采样参数同步两处保存提示及流式参数校验。核对 DeepSeek 控件显隐、推荐模型与模式回填、供应商切换确认、清空连接、地址锁定、预设恢复、空列表与手填回退。从设置页刷新按钮验证模型列表路由、拉取时编辑提示词和手填模型、更改连接或切换同连接 API 预设后旧响应不覆盖新列表和状态。核对另存与重命名保留未保存修改，提示词不进入 API 预设。覆盖和切换需明确确认，等待期间替换设置、目标预设或当前选择会使旧确认失效。Luker 有无助手均走宿主，SillyTavern 有无规则路由均走助手。另测宿主检测、生成路由、模型列表规范化与鉴权、请求头脱敏、integrity 和 Tauri 已移除 |
| [tavern-helper-boundary.mjs](../tests/tavern-helper-boundary.mjs) | 按读取次数验证 Luker 的配置检查、能力等待和剪贴板回退不读取助手，普通 SillyTavern 支持本窗口/父窗口发现。模拟延迟就绪、自定义超时和中止等待，静态检查生成、设置、按钮及剪贴板入口 |
| [diagnostics-clipboard.mjs](../tests/diagnostics-clipboard.mjs) | 核对复制、下载与本地版本查询的宿主来源，模拟原生复制、旧宿主回退与不可用错误 |
| [diagnostics-export.mjs](../tests/diagnostics-export.mjs) | 模拟点击导出，检查文件名、宿主、版本缺失、异常旧标签、复制与导出一致、最近两次失败的顺序、请求设置白名单和隐私过滤、无记录与下载失败提示。点击清除后核对页面、存储、复制和导出，确认保留 AI 上下文与 Deep Clean 诊断，删除受阻时提示用户。单独清除 AI 上下文后，旧请求成功或失败均不回填，新请求正常记录。模拟两种宿主导出 AI 上下文，按来源分别保留最近 10 条，检查提示词和回复、附加参数遮蔽、错误过滤与其他诊断隔离 |
| [log-time.mjs](../tests/log-time.mjs) | 每个时区按需启动一个隔离子进程，同区样本共用进程并独立断言。本地时间显示、UTC 保留、连续手动改写的准备和终态分组 |
| [diagnostics-throttle.mjs](../tests/diagnostics-throttle.mjs) | 微任务完成后检查连续事件的 localStorage 写入次数和最近 60 条记录。清空后旧任务不重建日志，同一轮新增事件只写入一次。任一日志删除受阻时仍尝试删除另一份，当前页不回读旧事件。核对同毫秒的重复事件、级别、重载顺序及实时显示中的关键失败 |

### 聊天保存与分支

| 文件 | 覆盖重点 |
|---|---|
| [persistence.mjs](../tests/persistence.mjs) | 优先调用当前上下文的保存方法、同一聊天更换上下文、方法缺失时回退、首个保存阻塞时的合并与 flush 等待、同名聊天与 `CHAT_CHANGED` 重开后的重试隔离、延迟 Swipe、模拟时钟核对切换后丢弃记录及重试失败的单次提示、同步/异步失败重试、integrity 缺失与跨聊天回执 |
| [incremental-save-count.mjs](../tests/incremental-save-count.mjs) | 分别在普通净化和 AI 回退到 Program 时触发裁剪，断言宿主各保存一次并核对快照。未直接统计入队次数 |
| [host-order.mjs](../tests/host-order.mjs) | 流式/非流式 Swipe 顺序，Program、AI 和回退自动入队，模拟时钟推进填槽后的保存，主动 flush 前先确认已自动保存一次，重复请求合并、切换、`pagehide` 与 `beforeunload` 触发保存、超时和重试次数 |
| [message-branch.mjs](../tests/message-branch.mjs) | 非 record 消息拒绝、string/object Swipe 语义、Swipe extra 只镜像 `display_text` 并保留其他分支字段 |

### Deep Clean

| 文件 | 覆盖重点 |
|---|---|
| [deep-clean-inventory.mjs](../tests/deep-clean-inventory.mjs) | 按头像请求完整聊天元数据、角色与同名聊天去重、关联顺序、人设连接单次读取、批量选择与冻结的目录读取次数、缺失键拒绝冻结、实时聊天补录、目录并发上限、乱序返回、失败与取消时中止同批请求 |
| [deep-clean-selection.mjs](../tests/deep-clean-selection.mjs) | 目录迟到、受保护人设排除、两项保护独立冻结及消息原索引、仅支持拉取模型的模板在读资源前拦截 AI、助手预检取消与回退、旧扫描进度与结果隔离 |
| [deep-clean-planning.mjs](../tests/deep-clean-planning.mjs) | 审核与直接应用分批、V1 同归属不跨批、稳定、均衡、按预设三种 AI 合批上限和新旧 DeepSeek 默认值、输出 JSON 与提示词预算、模板和示例 ID、超长回退 |
| [deep-clean-execution.mjs](../tests/deep-clean-execution.mjs) | 合批执行与失败隔离、跨批恢复上限、部分成功仅重发失败项、截断二分与子组失败隔离、拒答和仅推理即使被截断也不重试、思考耗尽输出额度的提示、混合错误按条目恢复、零重试与停止、独立通信记录与清除、助手及代理响应分类、规则集与 API 预设取值差异、零值省略、参数覆盖与排除、请求进度与诊断、超时与停止、401/403 跨批停止与新运行隔离、助手 429 退避（截止前 1 毫秒和到期时的请求数、8 秒上限及重置）、候选索引复用和稀疏审核 |
| [deep-clean-summary.mjs](../tests/deep-clean-summary.mjs) | 目录错误与空列表、选择取消、审核等待时停止或替换运行、EJS、跳过与跨批汇总、预处理失败、AI 实际修改、原样返回、回退与写入结果分计、失败原因去重、跨批失败详情限量与隐私投影、AI 请求成功数、跨批请求设置、恢复成功与尝试次数、批量模式、供应商、协议与 DeepSeek 选项白名单、旧诊断字段和结果槽位校验 |
| [deep-clean-view.mjs](../tests/deep-clean-view.mjs) | 核对扫描结果清除旧进度、冻结策略对应的操作、审查和下一批共用的名称转义。共用视图夹具，按需创建进度节点，测试后恢复 DOM、上下文和运行状态。指定角色联动后核对勾选、计数和冻结范围，搜索局部更新、批量操作按钮保留、人设保护提示、切换规则集重置合批选项、冻结选择、进度字段、限流等待与预处理跳过、停止回执、跨批回执汇总到完成页的成功、保留与失败项数、错误页展示已有回执与失败资源、审查连续输入合并、导航和分支切换等待最新结果、应用锁定编辑区、停止取消比较、停顿、导航或应用触发比较失败时仅显示一次错误并保留已有回执、清除旧提示、转义与零值、规则集与请求上限显示、旧诊断兼容、完成页和诊断仅在同一请求证据齐全时提示思考耗尽输出额度 |
| [deep-clean-write-safety.mjs](../tests/deep-clean-write-safety.mjs) | 世界书、角色卡和人设的写前重读、指纹冲突、条件写入、合并、缓存与回执，四类资源重读期间停止 |
| [deep-clean-write-chat.mjs](../tests/deep-clean-write-chat.mjs) | 聊天整档重读与写回，跨角色同名聊天隔离、并发编辑与切换、Swipe 形态与无效槽、Luker integrity 和回执 |
| [deep-clean-write-lifecycle.mjs](../tests/deep-clean-write-lifecycle.mjs) | 直接应用与审核路径的停止、运行隔离、部分写入与回执、跨批中止后保留早期回执、预处理异常与无回执项、诊断失败分类和存储受限 |
| [deep-clean-v1-retry.mjs](../tests/deep-clean-v1-retry.mjs) | V2 约束、V1 迁移与重试的聊天身份及整档复核、混合版本、并发修改、宿主拒写不重试、临时失败仅在同一迁移版本重试一次、分阶段停止与部分写入、仅允许加载仓库内的 SQLite WASM |
| [shujuku-replay.mjs](../tests/shujuku-replay.mjs) | Late-V1 种子行、V2 分区回放与行更新、SQL、Schema 迁移和列映射、批量定位与克隆次数、冲突分类、唯一与 CHECK 约束、追加 revision 与重读 |
| [shujuku-replay-timeline.mjs](../tests/shujuku-replay-timeline.mjs) | 表身份与别名、时间线结构事件、损坏检查点与私有切换拒写、revision 继承 |
| [shujuku-realtime.mjs](../tests/shujuku-realtime.mjs) | 登记后新增日志、首行写入期间的回调排队。`updateRow` 首次失败无提交，下一次回调重试相同行且仅提交一次。切走再切回时旧回调失效，重新登记后可写。在途写入遇到聊天重开或外部修改时停止后续行并报告 partial |

### UI、启动与产品边界

| 文件 | 覆盖重点 |
|---|---|
| [font-scale.mjs](../tests/font-scale.mjs) | 字号归一、UI/Diff 独立单次缩放、片段基准字号、模板与规则视图无固定 px、检测内联样式、`font-size`、`font` 简写及直接引用的字号变量中的 10/11px 文字基准 |
| [ui-contrast.mjs](../tests/ui-contrast.mjs) | 明暗主题状态色和实心危险按钮对比度。读取 `auto` 实际 CSS 色值及混合比例，在模拟浅色与深色宿主上核对强调色、辅助文字和状态色的对比度 |
| [theme-surfaces.mjs](../tests/theme-surfaces.mjs) | `auto` 主题不透明宿主 tint、模态卡不继承玻璃透明度、插件内 `[hidden]` 优先于组件布局、宿主人设按钮颜色回退 |
| [theme.mjs](../tests/theme.mjs) | 主题非法值归一、现有 surface 投影、切换循环与保存次数、迁移确认前的启动主题应用 |
| [rules-focus.mjs](../tests/rules-focus.mjs) | 新增规则后滚动当前页面板、卡片高亮、映射列表滚动条、复选框焦点样式与非批量模式下隐藏选择框 |
| [ui-markup.mjs](../tests/ui-markup.mjs) | modal/工作区 ARIA、关闭按钮与移动端图标按钮可访问名、工具页旧版维护与诊断操作行的窄屏布局、弹窗选择框与规则风险图标的键盘焦点轮廓、弹窗滚动锁、主窗口高度和安全区、移动导航 12px 基准与短屏侧栏滚动、保留的复选框样式，检查已删除的浮窗、模型占位、旧确认框、AI 组件及简繁 UI 不再出现 |
| [ui-layers.mjs](../tests/ui-layers.mjs) | 按样式表一次提取含 `z-index` 的规则，核对基础样式中弹窗根节点、风险确认与 toast 的层级。功能样式和响应式规则不得覆盖弹窗层级，保留导览根节点、内联与工作区残留检查 |
| [ui-flows.mjs](../tests/ui-flows.mjs) | 规则反序保留选择、批量启用风险确认、单选与多选删除、跨规则集转移保留 AI 配置、子规则排序随组保存，启停子规则只改草稿并保留焦点和可访问名。编辑器取消与来源返回、从搜索菜单触发直接编辑和合集编辑的保存事件，验证保存时机、映射内容和返回焦点、风险提示图标开关、可访问名和键盘焦点入口、主窗口与工作区焦点循环/恢复、延迟聚焦、宿主快捷键和组合输入隔离、嵌套 Esc、Luker 返回逐层处理和回调恢复、其他扩展接管与无回调降级、Deep Clean 关闭不停止活动运行、主窗口子弹窗清理、并发确认按序回答及程序关闭或重置时全部取消 |
| [guided-tour.mjs](../tests/guided-tour.mjs) | 内置规则集/保存/透视入口文案，导览与底层工作区的 Escape 和 Luker 返回协调、首次返回记录已看状态、首次欢迎和错误层关闭后的焦点恢复 |
| [event-bindings.mjs](../tests/event-bindings.mjs) | 静态检查废弃 Escape 绑定、范围标签旧菜单和弹窗引用的移除，以及提示词保存、Enter 导入、Difference Escape 和主窗口重置等保留路径 |
| [ui-motion.mjs](../tests/ui-motion.mjs) | `prefers-reduced-motion` |
| [boot-guard.mjs](../tests/boot-guard.mjs) | 守卫内失败可重试，并发与重复调用被忽略。迁移模块可脱离宿主导入，静态检查 index 使用守卫且不直接调用旧脚本清理 |
| [ai-prompt.mjs](../tests/ai-prompt.mjs) | 默认提示词的适用条件、保留例外和局部改写要求。规则与正文中的美元符号和占位符原样插入，分组示例使用实际 ID，多条目独立绑定。基础版与含附加约束的旧版分别迁移，自定义文本保留 |
| [removed-features.mjs](../tests/removed-features.mjs) | 单一诊断入口、无版本检查/反馈、已删除模块保持不存在 |
| [display-notification-identity.mjs](../tests/display-notification-identity.mjs) | 延迟渲染/更新通知的聊天、消息、Swipe、正文、生成身份复核。用户渲染通知优先，异步监听器失败后只释放一次显示 |
| [composer-button.mjs](../tests/composer-button.mjs) | Luker 原生按钮开关、局部重建与整个 `send_form` 替换后的按钮恢复、可访问名、单次触发、`pagehide` 断开观察、跳过用户及系统消息、选择最近助手回复与无目标处理，按钮同步和旧版维护均不读取本窗口或父窗口的助手。用模拟时钟让 SillyTavern 助手在首次轮询后才就绪，核对自定义脚本保护和开关回滚。关闭按钮与清理旧脚本时检查字段替换、异常 data、嵌套按钮修改、完整剩余脚本树、重复清理与失败传播 |
| [legacy-maintenance.mjs](../tests/legacy-maintenance.mjs) | 取消时不调用清理，确认后模拟无变化、已清理、助手不可用和失败四种结果，检查失败提示。静态检查工具页入口与事件绑定 |
| [diff-button-live.mjs](../tests/diff-button-live.mjs) | 只接受当前发送表单内的聊天输入框，跳过用户消息、表单外的同名编辑框及替换前的旧节点。组合输入结束时有无末次 `input`、草稿变化与输入框替换、光标偏移及跨保护段反向选区。消息索引回退、正文和按钮自身插入不触发刷新、单轮复用追踪集合、工具栏局部重建后的按钮投影、原生键盘控件和可访问名、原生按钮外观重置、消息外变更忽略、渲染事件只投影不改正文、编辑后清除 `display_text` 并按 `mes` 重渲染 |
| [presets.mjs](../tests/presets.mjs) | 旧数组预设迁移/导入继承当前 AI 生成配置；自动角色/补全预设绑定在未保存改动时确认保存或跳过 |
| [preset-save-state.mjs](../tests/preset-save-state.mjs) | 首页与工具页每项操作只保留一个可见按钮，核对默认规则集切换、禁用状态与提示。单项及批量开关同步 AI 计数，切换仅投影一次。只改 AI 设置时不遍历规则，规则失效、替换快照和切换前重新核对。覆盖手动保存后复位、临时规则另存、新建前确认与取消、重名及确认期间切换保护、状态 ARIA 和规则集术语。分别解绑角色与补全预设，核对回退顺序、规则卡片、AI 参数、删除与重命名状态和跨类型确认期间切换保护 |
| [builtin-preset.mjs](../tests/builtin-preset.mjs) | 内置数据一致性、核心规则计数、整句正则的 XML 起点与捕获、连续否定的目标边界与原文回退、可选程度词去重与固定词保护。京味和古风词形的开关、实际替换与幂等性。新装/升级/补建迁移、删除与重命名保护 |
| [settings-cleanup.mjs](../tests/settings-cleanup.mjs) | 已移除的中文变体设置字段和 OpenCC 词典本地缓存的清理 |
| [docs-integrity.mjs](../tests/docs-integrity.mjs) | 文档结构、导航和测试清单，检查范围见[文档校验](README.md#校验) |

## 已知缺测区

以下列出自动测试未覆盖的路径和仍需真实宿主验收的场景。改动前先补可模拟的回归，已有覆盖见[测试分类](#测试分类)。

1. **Shujuku**：合成数据覆盖 V1 跨批拒绝、混合协议、历史表身份和改值约束。仍缺真实存档中模板切换、多代别名与复杂 SQL 的组合验证。
2. **预设**：导出排除连接字段、导入后的完整 UI 编辑器流程、真实宿主中角色和补全预设切换事件的先后顺序。
3. **范围与保护**：仍缺带锚点、跨标签的复杂正则与流式分段组合测试。Program 按可编辑段执行正则，AI 在正文段上匹配后按范围过滤。
4. **DOM 保护**：模拟 DOM 已覆盖输入法、人设控件与聊天区重建、Theater 延迟挂载和卸载清理。真实宿主事件顺序及第三方扩展的挂载位置仍需验证。
5. **Deep Clean 编排**：仍缺扫描到审核写入的完整流程、真实宿主网络中断或长时间无回执时的验收。
6. **角色卡写入**：已覆盖多标量、数组条件写入及合并。真实宿主代理对象和服务端写入竞态仍需验证。
7. **后台比较**　Deep Clean 审查已用模拟 Worker 覆盖连续输入、并发编辑、启动失败、取消与应用前等待。真实浏览器中的 Worker 加载、消息传递和 Difference 渲染取消仍需实测。
8. **终稿与保存**：已模拟编辑、目标消失、跨轮续写、Swipe 异步填槽及卸载事件。测试只统计插件发起的保存，真实宿主自身存盘、第三方监听器、分支切换与页面关闭的相对时序仍需核验。
9. **Diff 元数据**　缺少旧阶段迁移、跨 Swipe 撤回保护、裁剪后保留撤回标记及主动重新净化的专项回归。
10. **事件绑定**：顶层 `.off(event, selector)` 重复绑定的幂等性、与其他扩展的选择器冲突和真实传播顺序。
11. **宿主集成**：已模拟 Luker 在同一父节点下替换整个输入表单。真实按钮布局、与快捷回复共存、事件顺序及工具页从确认到助手发现与清理的完整路径仍需核验。
12. **诊断隐私**：旧日志迁移和调试输出已有模拟回归，真实浏览器升级和清空后的存储、控制台与复制内容，以及移动端文件下载仍需核对。

## 新增测试规范

- 优先复用 [tests/helpers/host.mjs](../tests/helpers/host.mjs)：
  - `installFakeHost` 注入 settings/chat/saveChat/context。预设和迁移测试可直接传入待测 settings，角色绑定信息放在 context。模拟 Luker 和 SillyTavern 的首选保存入口时传入 `context.saveChat`，顶层 `saveChat` 对应备用入口；
  - `makeRewriteSettings(subRules, ai)` 为手动写回和终稿测试创建独立配置，默认使用模拟连接、禁用重试。规则和覆盖参数由用例指定。
  - `installDocumentStub()` 提供最小 document，可用 `t.after(installDocumentStub())` 在测试结束时恢复原值。
  - `installHostEvents(t, names)` 提供临时 window 和指定的宿主事件，配合 `bindHostLifecycleEvents()` 触发实际监听器，测试结束后恢复环境；
  - `installChatChangeEvents(t)` 为 `CHAT_CHANGED` 额外模拟预设和 Diff 刷新需要的界面，适合验证同一聊天重开后的旧任务隔离；
  - `installTavernHelper` 注入 `generateRaw` 和空实现的 `stopGenerationById`，验证取消次数时需自行记录调用；
  - `trackTavernHelperReads(t, api)` 返回读取次数查询函数。验证宿主隔离时断言读取次数为零，避免发现逻辑捕获 getter 异常后测试仍通过。
  - `rewriteHosts` 与 `installRewriteHost` 统一模拟 Luker 有无助手、SillyTavern 有无规则路由。表中传输方式只适用于正文改写与 Deep Clean，模型列表在 SillyTavern 上始终由助手提供。
  - `resetHostGlobals` 清理 Luker/CultivationRuleRouter/TavernHelper。
- Deep Clean 请求规划和执行共用 [deep-clean-planning.mjs](../tests/helpers/deep-clean-planning.mjs)，分别按原文和内置预设的目标数量构造批次。
- Deep Clean 写入测试复用 [deep-clean.mjs](../tests/helpers/deep-clean.mjs) 的聊天分支、世界书和写入候选。`fakeFetch` 按 `avatar_url` 和 `file_name` 区分聊天，分别模拟读取、写前重读和保存回执。目录请求须带 `metadata: true`。
- 用 [globals.mjs](../tests/helpers/globals.mjs) 的 `t.after(installGlobals(values))` 安装临时全局变量，或用 `await withGlobals(values, run)` 限定到单个操作。`undefined` 表示临时删除，恢复时使用原属性描述符，不触发 getter。
- 需要控制首个保存或请求的完成时机时，用 [async.mjs](../tests/helpers/async.mjs) 的 `deferred()`。等待外部状态变化用 `waitFor(predicate, timeoutMs)`，默认 500 毫秒超时，失败时附最近的改写阶段。
- 验证定时触发和取消时优先使用 `t.mock.timers`，生产逻辑读取 `Date.now()` 时同步模拟 `Date`。推进时钟后按需等待 Promise 回调完成，避免在冻结的计时器上调用 `waitFor`。
- 终稿测试复用 [finalization.mjs](../tests/helpers/finalization.mjs) 的生成会话、助手回复和进度提示。`startScheduledRewrite(t, payload)` 通过模拟时钟触发零延迟任务。用例自行安排消息与助手响应顺序，在异步回调完成后核对状态。
- Shujuku 回放测试通过 [shujuku.mjs](../tests/helpers/shujuku.mjs) 构造合成存档，各用例保留待验证的日志和版本变化。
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

实测时，将各类日志、Deep Clean 失败记录、AI 上下文导出文件和相关截图统一放在仓库根目录的 `debug/` 下。该目录及其子目录仅供本地排查，由 Git 忽略。不要强制加入提交，分享前先检查并遮蔽私人内容和凭据。

自动化通过后，涉及宿主行为的改动至少检查：

| 场景 | 要点 |
|---|---|
| 启动 | 首次加载、重复启动、守卫内初始化失败后再次触发、按钮同步失败后继续启动。设置迁移发生在守卫外 |
| 范围标签 | 先快捷添加重复或非法标签，核对可见提示和草稿保留。用同名嵌套标签和未闭合后接完整标签的文本，分别检查保护模式和仅处理标签内模式。核对流式预览、终稿、Deep Clean 扫描与审核。只发送 XML 正文时，在 AI 上下文中确认外层保护内容没有进入请求 |
| 内置全局提示词 | 同句包含待改表达和规则明确保留的用法时，核对只改前者、返回完整目标。对比冗余否定铺垫和逐项陈述的否定事实，后者应逐项保留。Deep Clean 同批多条目时，核对各自的规则与上下文没有串用。自动化仅核对提示词和协议，模型执行效果需实测 |
| 流式 AI | 高频预览与跨段正则、停止或切换后无旧帧回绘、提前请求、终稿所有权、取消、空响应、异常 JSON。在两宿主关闭自动改写，仅命中 AI 临时替换时核对终帧和重载后的正文。Luker 自动续写中间轮不提交或保存，合并终稿只处理一次。普通 SillyTavern 主聊天流式期间启动/取消插件 AI 不互相干扰，发送/停止按钮不被后台请求占用 |
| 非流式 AI | 终稿事件上调度符合条件的 AI 任务，核对成功写回、失败回退 Program 和用户编辑后放弃旧结果。新 Swipe 槽未物化时延迟保存 |
| 聊天输入框 | 用中文输入法在句中组词、选字和取消，确认候选阶段不改写。提交变长或缩短的替换后核对光标、选区及发送的正文。开启跳过用户消息后应保持输入原样。末条为系统提示时点击手动改写，核对目标为最近的助手回复。只有系统提示时不应发起请求 |
| 用户编辑 | 自动任务 stale；手动改写保留编辑尾部 |
| Swipe | 切换、删除、Difference 元数据重编号。新建非流式分支，延长渲染监听时间，分别核对普通净化、AI 成功与回退的保存快照和重载后的分支正文 |
| 聊天保存 | 保存或延迟 Swipe 期间切换到同名聊天、重开原聊天、关闭页面、失败重试、integrity 未变化或缺失 |
| Difference | 片段/全文、相关规则、`aiUnchanged` 标记。撤回后缩小保留窗口，确认保护仍有效。编辑正文后主动重新净化，核对使用当前正文。重建工具栏或聊天区后核对按钮无遗漏或重复，检查人设抽屉与可选 Theater 重建后的控件 |
| Deep Clean | 指定角色勾选与取消时核对当前列表、四类计数及搜索结果批量操作。取消初始选择、部分失败、直接应用全失败、V1 迁移失败提示。首批保存后让下一批写入全失败，核对错误页上的已应用、需复核和无回执项，滚动长列表确认可关闭。对象型 Swipe 和 `swipes: null` 存档须保留格式与扩展字段。连续编辑审查块后立即切换分支或应用，确认采用最后一次输入且应用期间无法继续编辑。保存期间编辑宿主消息或切 Swipe，核对正文、显示缓存与复核提示 |
| Deep Clean 内容保护 | 分别开启人设保护和跳过用户消息，以「酒馆全部」和指定角色核对人设排除、聊天内容项和写回位置。已冻结的运行沿用扫描时的设置 |
| Deep Clean AI | 同一批消息对比两种合批模式，切换规则集后核对默认值。分别调小单次条目数和 Max Tokens，检查分组、单条多目标独占与失败范围。模拟 429，核对等待、停止、后续发送时间及失败组不重发。SillyTavern 缺生成或取消能力时，读取前应保留初始选择并允许切换仅程序 |
| Deep Clean 条件写入 | 在 Luker 最后一次重读后并发修改目标条目、重排角色开场白和内嵌条目或切换人设，确认冲突后无整份保存。核对世界书缓存保留其他条目的新编辑，回执异常时提示复核。普通 SillyTavern 仍使用原接口 |
| Deep Clean 停止 | 直接和审核应用分别在重读、保存、V1 迁移后停止。检查没有后续保存或重试，已发请求返回后只显示一次结果，旧运行不覆盖新页面。横屏大字号检查长列表能滚动到关闭按钮 |
| Shujuku V1 迁移 | 打开旧聊天，在迁移成功后首次重读前、后续修改保存时分别从另一端追加消息。核对部分写入提示，确认不采用另一端的版本号、不重试冲突。保留本地编辑并重载后检查新增消息仍在，正常迁移及临时故障重试不重复追加 |
| Shujuku | V1 样本、V2 同楼隐藏再恢复、跨键隐藏后检查旧表不可见、列重排后的隐藏状态、唯一值冲突拒写与同批交换、追加后用宿主重读、行/列/原值变化、arm 后新增日志 |
| UI | 桌面/移动、auto/明/暗主题与不透明弹层、并发确认逐项操作和关闭清理、嵌套风险确认/toast 遮挡、双字号、Esc/焦点恢复/滚动锁、减少动效 |
| 插件快捷键 | 两宿主聊天框保留草稿，在插件内按 Ctrl/Alt+Enter 和方向键，核对无发送、续写、重生成或 Swipe。验证组合输入、普通 Enter、提示词 Ctrl/Cmd+S、楼层数滑块 Esc、导览及嵌套弹窗逐层关闭、未保存提示和关闭后的聊天快捷键 |
| Luker 移动端返回 | 在安卓和鸿蒙客户端排除全屏和网页后退的优先处理后，依次退出导览、确认框、工作区和主窗口。核对聊天未关闭、深度净化任务未被终止、未保存提示有效，随后返回由宿主处理 |
| 规则集绑定 | 从首页和导览打开导入，检查新建、重命名、导出及内置规则集删除保护。给当前角色和补全预设分别绑定不同规则集，选择对应规则集后逐项解绑。核对另一项不受影响，回退后首页卡片、AI 参数与删除和重命名按钮同步。单项或批量开关规则后核对 AI 计数，修改再还原提示词时核对未保存提示 |
| 规则键盘操作 | Tab 可聚焦规则组开关和编辑弹窗内的子规则复选框，仅批量模式可聚焦选择框。空格切换子规则后焦点可见且留在原处，取消编辑后原规则不变 |
| 条件显示和主题 | 窄屏无模型列表时仅显示手填框，切换子规则模式时隐藏无关字段。分别在两宿主的明暗主题下检查人设保护按钮启停时的文字和边框 |
| 主窗口导航 | 两宿主分别以 100% 和 160% 字号检查。窄屏底栏避开系统手势区，软键盘开合后主窗口跟随宿主高度。横屏 844×390 和更矮的窗口可滚动侧栏进入工具页，内容避开屏幕缺口 |
| 工具页窄屏 | 宽度 320–600px 时，分别以 100% 和 160% 字号检查“旧版维护”和“诊断”。说明应正常换行，按钮在说明下方占满行宽，无重叠或横向溢出。超过 600px 后恢复左右排列 |
| AI 进度通知 | Luker 拖动卡片并最小化，核对胶囊旁无独立按钮，跨批次或重试时不自动展开，恢复后可终止当前请求。两宿主分别验证关闭只隐藏、终止只触发一次 |
| 供应商模板 | 旧连接升级后仍为自定义。核对四家模板地址只读、空密钥不请求、拉取后手选模型。切换模板前取消一次再确认，检查旧密钥清空和已保存预设恢复。DeepSeek 核对关闭及三档思考、JSON Object 与提示词约束、流式切换和预设恢复。DeepSeek、OpenAI 先试单条再试小批，Gemini、Anthropic 只拉取模型且阻止 AI 改写。窄屏检查手填框和刷新按钮 |
| 模型列表 | 在两宿主拉取期间修改提示词和手填模型，核对列表与当前选择的提示。再切换连接并重新拉取，确认旧响应不覆盖新列表或状态。手填已有模型名后继续输入，核对焦点。修改采样参数再还原，检查 API 预设与规则集保存提示。另存同名或带修改切换时，用 Esc 和移动端返回取消，确认没有覆盖或丢弃改动 |
| Luker | 有无酒馆助手都不读取助手全局。检查原生按钮、输入区局部和整体重建、快捷回复共存、模型列表与复制。工具页确认旧脚本维护后应提示不可用，不改脚本库 |
| SillyTavern | 检查助手延迟就绪、按钮开关同步失败回滚、同 ID 用户脚本冲突。分别在有无规则路由时检查生成和模型列表，路径见[硬边界](architecture.md#硬边界)第 6 条 |
| SillyTavern 旧脚本维护 | 取消时不调用清理。分别关闭按钮和确认清理，核对只删除完全匹配的自有脚本。检查同 ID 用户脚本和文件夹内其他脚本完整保留，再次清理删除数量为零，缺少读写能力或失败时提示正确 |
| 导览 | 主界面与 Deep Clean 动态目标、手机端可见性、正常/首次/错误层 Esc 只关闭导览并恢复入口焦点，不启动处理 |
| 诊断 | 升级后核对旧请求错误、复制内容和级别 4 的净化输出，点击「清除日志」后检查页面和全局日志，重开诊断后仅见新事件。确认 AI 上下文和 Deep Clean 记录不变。禁用本地存储后核对 Deep Clean 结果和两种清除操作的失败提示。模拟请求失败、写入冲突与部分写入，核对原因、次数和安全 JSON，确认安全日志和 Deep Clean 诊断不含正文或密钥。核对日志复制与导出的事件一致，失败文件仅含最近两次失败，不含会话名、模型名或 AI 上下文。窄屏和大字号下按钮可换行。检查无记录提示、清空与不自动上传 |
| AI 上下文 | 用测试文本分别触发普通改写和 Deep Clean 成功与失败。切换来源，核对独立显示、清除和下载。对照安全失败记录确认没有提示词和回复。核对凭据遮蔽与分享提示。点「导出上下文」，核对本地 JSON 的时间、顺序、提示词、回复和安全错误信息，确认未带出连接配置或原始异常。请求中点「清除上下文」，核对旧请求返回后仍为空，导出提示无记录，新请求仍可记录。核对桌面和移动端下载 |

未在目标宿主执行的项目必须写“未实测”，不能以单元测试代替宿主验收。
