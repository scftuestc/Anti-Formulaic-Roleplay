# 测试与验收手册

> 类型：手册 | 状态：current | 最后核对：2026-12-27 | 适用：本文所在分支

按 [architecture 的修改导航](architecture.md#修改导航)定位任务要跑的测试；完整 C-xx 契约到回归测试的映射集中在该文档的契约表，本页不重复。

## 运行方式

```sh
npm test
# 等价于
node --test tests/*.mjs

# 单个文件
node --test tests/persistence.mjs

# 单独运行一个用例，检查是否依赖前序用例
node --test --test-name-pattern="Difference display mode" tests/diff-modal-cache-integration.mjs

# 本地 Node 支持随机排序时，可用固定种子复现顺序问题
node --test --test-randomize --test-random-seed=913 tests/streaming-final-text.mjs
```

- 使用 Node 内置 `node:test` 和 `node:assert/strict`。
- 不安装依赖、不访问网络、不调用真实模型、不要求宿主源码夹具。
- CI 在 Ubuntu 上使用 Node 20 和 22，只运行 `npm test`。测试数量会增长，实际总数以运行结果为准，不要把它当作永久常量。

按[测试分类](#测试分类)定位文件，共享 fake host 见[新增测试规范](#新增测试规范)。宿主行为另按[手工验收矩阵](#手工验收矩阵)验证。

## 测试分类

### 规则、文本与 Diff 基础

| 文件 | 覆盖重点 |
|---|---|
| [rules-input.mjs](../tests/rules-input.mjs) | 替换列表与空候选、简易规则 `\|`、`?`、`{}`、正则校验、跨段捕获、sticky 与 Unicode 零宽保护 |
| [scope-tags.mjs](../tests/scope-tags.mjs) | 标签编辑、分组折叠与启用计数、空范围提示、嵌套与未闭合。保护和仅处理模式下的深度清理扫描、变长投影、XML 提示词遮蔽及注释、变量、代码和 MVU 保护 |
| [text-sentences.mjs](../tests/text-sentences.mjs) | 句末标点、闭合引号/括号、换行和省略号 |
| [diff-compare.mjs](../tests/diff-compare.mjs) | Myers 操作、随机文本重建、片段投影、无共同字符快速路径 |
| [diff-document.mjs](../tests/diff-document.mjs) | 全文阶段展示、未变化阶段省略 |
| [diff-display-blocks.mjs](../tests/diff-display-blocks.mjs) | 逐句/段落显示切块、引号、首尾及纯换行增删的原始坐标、三档渲染与输入不变性 |
| [diff-search-viewer.mjs](../tests/diff-search-viewer.mjs) | Unicode 小写扩长后的原文偏移、同节点与跨节点双向循环、跨条目定位、仅匹配、空白查询与提示文字排除。退出搜索或切换来源、显示模式时清除高亮和隐藏状态，切换模式保留来源。搜索与定位保持正文、坐标和 Diff 元数据不变，不触发聊天保存 |
| [diff-source-filter.mjs](../tests/diff-source-filter.mjs) | 手改阶段派生、来源集合归一、空筛选、不可变输入和手改来源标注 |
| [diff-render-cache.mjs](../tests/diff-render-cache.mjs) | 渲染缓存的消息/分支/模式隔离、完整输入签名、容量与阶段变更失效、旧阶段迁移逐条清缓存、重复迁移不清缓存 |
| [diff-modal-cache-integration.mjs](../tests/diff-modal-cache-integration.mjs) | 按当前 Swipe 撤回并拒绝覆盖手改、查看器复用缓存、Worker 返回后输入/显示模式变化时丢弃旧结果、逐句/片段/全文唯一选中且正文范围匹配、重复选择不比较也不保存设置、来源筛选清除后复用已完成的比较、重算被中断的比较、计数去重、手改与空筛选共存、手改点击隔离及程序规则候选、会话清理 |
| [diff-related-rules.mjs](../tests/diff-related-rules.mjs) | 相关规则评分、简易规则管道字面量 |
| [unchanged-targets.mjs](../tests/unchanged-targets.mjs) | `aiUnchanged` 区间、琥珀标记、重载/撤回/裁剪 |
| [util-primitives.mjs](../tests/util-primitives.mjs) | 共享 record/JSON/ID/正则/HTML 工具 |

### AI 边界、回抄与终稿

| 文件 | 覆盖重点 |
|---|---|
| [boundary-dialogue.mjs](../tests/boundary-dialogue.mjs) | 对白复制裁剪、事实/否定/邻居保护、保守拒绝、幂等 |
| [adjacent-continuation.mjs](../tests/adjacent-continuation.mjs) | 相邻句/逗号连接补充的复制裁剪 |
| [narration-copies.mjs](../tests/narration-copies.mjs) | 叙述复制、引语后缀、源范围不变 |
| [boundary-writeback.mjs](../tests/boundary-writeback.mjs) | 回抄边界纠正请求仅含越界目标，失败后只写回安全部分并更新 Diff |
| [rewrite-targets.mjs](../tests/rewrite-targets.mjs) | 多 XML 内容段的改写目标不跨段、目标缓存结果与原文范围一致 |
| [finalization.mjs](../tests/finalization.mjs) | 终稿归属与延迟回退、编辑和过期保护、调度后切换 Swipe、已发出的手动任务隔离、目标消失时单次提交、删除 Swipe 后的取消与 Diff 重排、裁剪后的分支保护与旧版整条消息保护、主动重新净化使用当前正文 |
| [finalization-requests.mjs](../tests/finalization-requests.mjs) | 调度前与在途取消、编辑后禁止回退、分组重试、格式错误回退及原样响应日志 |
| [finalization-progress.mjs](../tests/finalization-progress.mjs) | 多规则及重叠目标计数、关闭与终止分离、旧通知失效、Luker 最小化与重试、传统 toastr 布局 |
| [streaming-final-text.mjs](../tests/streaming-final-text.mjs) | 同帧合并与过期帧、延迟刷新 Diff 按钮时合并重复请求、分段标签与正则锚点、捕获组和跨保护区匹配、XML 提前调度、AI 预览不落终稿、关闭自动改写、Luker 续写仅保存一次 |
| [manual-rebase.mjs](../tests/manual-rebase.mjs) | 手动改写、编辑后 rebase、取消/过期、空正文、三种 Swipe 形态 |

### 传输、参数、隐私与日志

| 文件 | 覆盖重点 |
|---|---|
| [request-options.mjs](../tests/request-options.mjs) | 请求体与采样预览、零值、附加和排除字段、流式开关、YAML 注入、旧连接兼容、预设快照与套餐密钥错配拦截 |
| [request-native.mjs](../tests/request-native.mjs) | OpenAI、DeepSeek、Gemini、Vertex 与 Claude 的模型和凭据绑定、采样限制、输出上限、思考强度、预算互斥及预览 |
| [request-custom.mjs](../tests/request-custom.mjs) | 自定义接口的输出字段、模型匹配、第三方参数映射、GLM 与千问覆盖、JSON 回退及排除字段 |
| [request-compatible.mjs](../tests/request-compatible.mjs) | GLM、Grok、豆包、OpenRouter、SiliconFlow、百炼、MiniMax 与 Kimi 的站点、模型、密钥隔离和请求参数 |
| [host-fixtures.mjs](../tests/host-fixtures.mjs) | 交替安装宿主与事件源后的逆序恢复、临时字段清理、异步失败后恢复全局属性且不触发 getter、请求取消时保留原始原因 |
| [streaming.mjs](../tests/streaming.mjs) | SSE 单字节分片、UTF-8、CRLF、JSON 回退与中止、Gemini 候选、Anthropic 分块与结束标记、MiniMax 分离推理与空响应分类、推理隔离、CSRF、用量与错误分类、超时和 429 跨批退避及 Retry-After |
| [ai-transport.mjs](../tests/ai-transport.mjs) | 四种宿主环境下每次静默改写仅调用选定路径一次，代理路径不读取 TavernHelper。模型列表鉴权、多站点鉴权、Kimi 原生与 MiniMax、千问兼容请求、Vertex 项目及 Express 分流、助手预检、静默请求按 ID 取消且不打断主聊天 |
| [sillytavern-lifecycle.mjs](../tests/sillytavern-lifecycle.mjs) | 后台停止事件保留主流式状态，其他或无 ID 的停止事件沿用原行为 |
| [privacy.mjs](../tests/privacy.mjs) | 异常、日志、DOM 与通信快照中的正文和凭据脱敏，全局日志清空及 HTTP 状态保留 |
| [luker-host.mjs](../tests/luker-host.mjs) | Luker 识别、静默传输分流、通信快照脱敏、当前聊天 integrity 更新和已移除适配检查 |
| [ai-settings.mjs](../tests/ai-settings.mjs) | 规则工具栏、提示词草稿、API 预设独立保存与切换、确认失效、请求参数校验和错误展开 |
| [ai-provider-controls.mjs](../tests/ai-provider-controls.mjs) | 供应商分组与切换、模型对应的思考控件、站点凭据隔离、DeepSeek 输出方式、GLM 与自定义配置恢复 |
| [ai-model-list.mjs](../tests/ai-model-list.mjs) | 四种宿主环境的模型列表路由、手填焦点和空列表、Vertex 认证、跨预设和连接的迟到响应、鉴权和错误处理 |
| [tavern-helper-boundary.mjs](../tests/tavern-helper-boundary.mjs) | Luker 不读取助手，普通宿主在本窗口或父窗口发现助手，等待就绪、超时与取消，原生按钮与脚本接口隔离 |
| [diagnostics-clipboard.mjs](../tests/diagnostics-clipboard.mjs) | 核对复制、下载与本地版本查询的宿主来源，模拟原生复制、旧宿主回退与不可用错误 |
| [diagnostics-export.mjs](../tests/diagnostics-export.mjs) | 分区清除确认与取消、AI 来源切换和计数、在途清除、日志和上下文详情按需显示、三类导出隔离，最近两次失败、请求白名单与原文边界、旧请求不回填、下载失败 |
| [log-time.mjs](../tests/log-time.mjs) | 跨时区本地时间显示、UTC 保留、连续手动改写日志分组 |
| [diagnostics-throttle.mjs](../tests/diagnostics-throttle.mjs) | 日志合并写入、数量上限、重载顺序、同毫秒事件、实时更新保留展开行与文本转义、清空与删除失败时防止旧记录回流 |

### 聊天保存与分支

| 文件 | 覆盖重点 |
|---|---|
| [persistence.mjs](../tests/persistence.mjs) | 保存入口与备用路径、队列合并与 flush、同名聊天与重开隔离、失败重试、延迟 Swipe 和 integrity |
| [incremental-save-count.mjs](../tests/incremental-save-count.mjs) | 普通净化或 AI 回退与裁剪合并后，核对宿主保存一次及快照内容，未统计入队次数 |
| [host-order.mjs](../tests/host-order.mjs) | 流式与非流式 Swipe 填槽顺序、自动保存与合并、切换、`pagehide` 和 `beforeunload`、超时与重试 |
| [message-branch.mjs](../tests/message-branch.mjs) | 无效消息拒写、字符串与对象 Swipe、仅镜像 `display_text` 并保留其他字段 |

### 深度清理

| 文件 | 覆盖重点 |
|---|---|
| [deep-clean-inventory.mjs](../tests/deep-clean-inventory.mjs) | 角色与聊天去重、实时补录、人设读取、缺键拒绝冻结、目录并发和乱序、失败或取消时中止同批请求 |
| [deep-clean-selection.mjs](../tests/deep-clean-selection.mjs) | 目录迟到、人设与用户消息保护、原索引、冻结前模板及助手预检、取消回退与旧扫描隔离。模拟 Luker 从选择世界书、冻结、扫描到审核和应用，核对编辑、保留原文、条件写入、写后重读与汇总 |
| [deep-clean-planning.mjs](../tests/deep-clean-planning.mjs) | 审核与直接应用分批、V1 同归属不跨批、三种合批上限、DeepSeek 默认值、示例 ID、提示词与输出预算、自定义上限字段切换与省略、超长回退 |
| [deep-clean-execution.mjs](../tests/deep-clean-execution.mjs) | 冻结参数、响应分类与通信记录、部分恢复与跨批预算、截断二分、拒答和仅推理不重试、401/403 拦截、429 退避、超时与停止、稀疏审核 |
| [deep-clean-summary.mjs](../tests/deep-clean-summary.mjs) | 空目录与取消、审核替换、EJS、跨批汇总、AI 改动与写入分计、恢复次数、旧诊断兼容及隐私 |
| [deep-clean-view.mjs](../tests/deep-clean-view.mjs) | 资源选择页的勾选、搜索、保护和冻结，以及请求批次选择与预览 |
| [deep-clean-review-view.mjs](../tests/deep-clean-review-view.mjs) | 审查编辑、比较任务取消、切换与应用前刷新、锁定、停止时的待写入状态和已有回执 |
| [deep-clean-progress-view.mjs](../tests/deep-clean-progress-view.mjs) | 扫描检查点、分组和长标题转义、直接应用的成功与失败播报、进度节点复用、预取和跨批次隔离 |
| [deep-clean-result-view.mjs](../tests/deep-clean-result-view.mjs) | 完成和停止后的写入回执、零命中与部分失败、AI 回退与思考耗尽提示、诊断和失败导出 |
| [deep-clean-write-safety.mjs](../tests/deep-clean-write-safety.mjs) | 世界书、角色卡和人设的写前重读、指纹冲突、条件写入、合并、缓存与回执，四类资源重读期间停止 |
| [world-info-editor.mjs](../tests/world-info-editor.mjs) | 世界书写后同步、同 uid 切书、渲染身份、已选与未选草稿、重绘替换控件后再次编辑、重绘后旧值及重绘失败 |
| [deep-clean-write-chat.mjs](../tests/deep-clean-write-chat.mjs) | 聊天整档重读与写回，跨角色同名聊天隔离、并发编辑与切换、Swipe 形态与无效槽、Luker integrity 和回执 |
| [deep-clean-write-lifecycle.mjs](../tests/deep-clean-write-lifecycle.mjs) | 审核和直接应用的停止、运行隔离、部分写入与跨批回执、预处理异常、存储受限 |
| [deep-clean-v1-retry.mjs](../tests/deep-clean-v1-retry.mjs) | V1 迁移整档复核、混合版本与 V2 约束、拒写不重试、同版本临时失败仅重试一次、停止与部分写入、本地 WASM |
| [shujuku-replay.mjs](../tests/shujuku-replay.mjs) | Late-V1 种子行、V2 分区回放、SQL、Schema 迁移与列映射、批量定位、唯一和 CHECK 约束、追加 revision 后重读 |
| [shujuku-replay-timeline.mjs](../tests/shujuku-replay-timeline.mjs) | 表身份与别名、时间线结构事件、损坏检查点与私有切换拒写、revision 继承 |
| [shujuku-realtime.mjs](../tests/shujuku-realtime.mjs) | 新增日志与回调排队、跨聊天隔离、首行失败重试、后续行拒写或抛错报告 `partial` 并复核原值、外部修改中止 |

### UI、启动与产品边界

| 文件 | 覆盖重点 |
|---|---|
| [font-scale.mjs](../tests/font-scale.mjs) | UI 与 Diff 独立缩放、片段字号基准、固定像素和过小字号检查 |
| [ui-contrast.mjs](../tests/ui-contrast.mjs) | 明暗主题及模拟宿主下的强调色、辅助文字、状态色和危险按钮对比度 |
| [theme-surfaces.mjs](../tests/theme-surfaces.mjs) | 自动主题背景与弹窗不透明、`[hidden]` 优先级、人设按钮配色回退 |
| [theme.mjs](../tests/theme.mjs) | 主题非法值归一、现有 surface 投影、切换循环与保存次数、迁移确认前的启动主题应用 |
| [rules-focus.mjs](../tests/rules-focus.mjs) | 新增规则的滚动与高亮、复选框定位与键盘焦点、批量选择框显隐 |
| [ui-markup.mjs](../tests/ui-markup.mjs) | 导航与设置页阅读顺序、替换提示、诊断中心和净化页、ARIA 和键盘焦点、弹窗滚动锁、风险提示、Difference 控件、移动布局和旧控件移除 |
| [ai-markup.mjs](../tests/ai-markup.mjs) | API 预设栏、规则集提示词、供应商与输出说明、参数控件唯一性、默认收放、移动布局及键盘提示 |
| [ui-layers.mjs](../tests/ui-layers.mjs) | 弹窗、风险确认、导览与 toast 层级，功能和响应式样式不得覆盖根层级 |
| [rules-editor.mjs](../tests/rules-editor.mjs) | 规则卡片按需展开与转义、子规则草稿、随机替换和程序回退、风险提示、取消与 Escape 的返回位置 |
| [rules-batch.mjs](../tests/rules-batch.mjs) | 批选映射、反选与反转、计数、转移、删除及风险确认 |
| [rules-search.mjs](../tests/rules-search.mjs) | 最近回复的 Swipe 与 XML 范围检查、跨组命中与只读约束、查询和编辑保存后返回搜索 |
| [ui-flows.mjs](../tests/ui-flows.mjs) | 弹窗确认队列与关闭清理、焦点恢复、折叠标题的 Tab 顺序、快捷键隔离、工作区 Escape 和 Luker 返回 |
| [guided-tour.mjs](../tests/guided-tour.mjs) | 主界面与深度清理导览文案、Esc 与 Luker 返回协调、首次已读状态和焦点恢复 |
| [event-bindings.mjs](../tests/event-bindings.mjs) | 重复绑定后点击和删除 Swipe 只处理一次，触发提示词快捷保存、Enter 导入、Difference 楼层数提交与回退、范围模式切换和关闭重置，静态检查已移除的入口 |
| [ui-motion.mjs](../tests/ui-motion.mjs) | `prefers-reduced-motion` |
| [boot-guard.mjs](../tests/boot-guard.mjs) | 启动失败重试、并发与重复启动拦截、迁移独立导入、启动时不清理旧脚本 |
| [ai-prompt.mjs](../tests/ai-prompt.mjs) | 事实保护与局部改写优先级、命中位置去重与重叠、重试目标隔离、长片段与转义、普通与多条目输出约束、占位符字面量、示例 ID 和多条目绑定、协议 9 和 10 基础版与附加约束版分别迁移、自定义保留 |
| [removed-features.mjs](../tests/removed-features.mjs) | 单一诊断入口、无版本检查/反馈、已删除模块保持不存在 |
| [display-notification-identity.mjs](../tests/display-notification-identity.mjs) | 延迟显示通知复核聊天、消息、Swipe、正文及生成身份，分两次回调验证通知和快照释放，释放后再挂载 Diff 按钮，异步失败后只释放一次 |
| [composer-button.mjs](../tests/composer-button.mjs) | 双宿主原生按钮、表单延迟挂载与外层容器重建、重复节点与卸载、最近助手消息选择、助手延迟就绪后的手动改写与单次保存、挂载失败保护、旧脚本清理后刷新与切换开关 |
| [legacy-maintenance.mjs](../tests/legacy-maintenance.mjs) | 确认与取消、历史模板与停用副本、嵌套文件夹、同 ID 修改保护、并发编辑、写后重读、部分失败与无法核实、设置页绑定 |
| [diff-button-live.mjs](../tests/diff-button-live.mjs) | 聊天输入框与组合输入保护、光标选区、DOM 重建和按钮投影、单条窗口下占位回复不挤掉上一条入口和记录、保留其他 Swipe、AI 定位不回退、Swipe 显隐与布局就绪后的二次定位、生成结束/停止重投、键盘访问、渲染不改正文、编辑后清缓存 |
| [presets.mjs](../tests/presets.mjs) | 规则集与 API 参数隔离、旧参数移除与提示词继承、Gemini 温度迁移、自动绑定时具名保存与临时草稿保护、确认失效 |
| [preset-save-state.mjs](../tests/preset-save-state.mjs) | 规则集下载保留提示词并排除当前、已保存及嵌套的 API 预设字段，导出不改原设置。规则集保存状态与 AI 计数、提示词比较、临时规则另存、新建确认、当前规则集与绑定状态、角色与补全预设解绑回退、切换期间防误操作、推荐配置恢复与草稿分开备份 |
| [builtin-preset.mjs](../tests/builtin-preset.mjs) | 内置数据同步与摘要、随包文件导入、原厂升级与自定义配置保留、启用规则改写和删除例句的匹配覆盖、易混表达的专项规则及回退、同句台词与标点、XML 正则与否定保护、京味及古风等可选规则的幂等性、新装与补建、删除和重命名保护。匹配覆盖不衡量模型改写准确率 |
| [settings-cleanup.mjs](../tests/settings-cleanup.mjs) | 已移除的中文变体设置字段和 OpenCC 词典本地缓存的清理 |
| [docs-integrity.mjs](../tests/docs-integrity.mjs) | 文档结构、导航和测试清单，检查范围见[文档校验](README.md#校验) |

## 已知缺测区

以下区分缺少的自动回归和需在宿主核验的场景。改动前先补可模拟的回归，已有覆盖见[测试分类](#测试分类)。

1. **Shujuku**　真实存档中模板切换、多代别名与复杂 SQL 的组合。
2. **预设**　导入后的完整 UI 编辑器流程、真实宿主中角色和补全预设切换事件的先后顺序。
3. **范围与保护**　带保护标签的正则已覆盖分段预览与终稿。真实宿主分段回调和第三方标签解析的先后顺序仍需实测。
4. **DOM 保护**　真实输入事件顺序、第三方控件挂载位置与 Theater 重建。
5. **深度清理编排**　模拟流程已覆盖程序处理世界书。多资源与 AI 审核联动、真实宿主网络中断或长时间无回执仍需验收。
6. **角色卡写入**　真实宿主代理对象与服务端写入竞态。
7. **后台比较**　模拟 Worker 已覆盖审查编辑，浏览器加载、消息传递和 Difference 渲染取消仍需实测。
8. **终稿与保存**　自动测试只统计插件发起的保存。宿主存盘、第三方监听器、切换分支与关闭页面的相对时序需实测。
9. **Diff 元数据**　旧 AI 阶段的完整迁移矩阵，以及真实宿主在快速切换或删除 Swipe 时的刷新和存盘时序。
10. **事件绑定**　其他扩展使用相同选择器时的冲突和真实传播顺序。
11. **宿主集成**　输入表单重建后的真实布局、快捷回复共存、事件顺序和旧脚本清理全流程。
12. **诊断隐私**　真实浏览器升级、清空后的存储、控制台、复制和移动端下载。

## 新增测试规范

- 优先复用 [host.mjs](../tests/helpers/host.mjs)。
  - `installFakeHost({ t, chat, settings })` 注入聊天与设置。与 `installHostEvents` 等工具共用同一个 `t` 时，用例结束后按安装的逆序恢复。临时嵌套宿主可省略 `t`，在 `finally` 中调用返回的 `restore()`。角色绑定放入 `context`，`context.saveChat` 是首选，顶层 `saveChat` 是备用。`makeRewriteSettings` 创建独立的模拟连接，默认禁用重试。
  - 只替换部分宿主字段时使用 `installAppContext(t, overrides)`。在用例内多次调用 `initAppContext` 时，先调用 `installAppContext(t)` 或在文件中注册 `beforeEach(installAppContext)`。恢复时删除新增字段，原对象内部的修改需自行清理。
  - `t.after(installDocumentStub())` 注入最小 DOM，测试后恢复原值。用 `installHostEvents` 和 `bindHostLifecycleEvents` 触发真实监听器，`installChatChangeEvents` 补齐切聊时的预设与 Diff 刷新。
  - `installTavernHelper` 的停止方法为空实现，验证取消需自行计数。`trackTavernHelperReads` 可断言零读取。
  - `rewriteHosts` 与 `installRewriteHost` 模拟四种传输环境，模型列表另见[硬边界](architecture.md#硬边界)第 6 条。
- 深度清理请求规划和执行共用 [deep-clean-planning.mjs](../tests/helpers/deep-clean-planning.mjs)，分别按原文和内置预设的目标数量构造批次。
- [deep-clean.mjs](../tests/helpers/deep-clean.mjs) 提供聊天、世界书与写入候选。`installChatHost` 安装指定聊天上下文，`installLiveChat` 默认模拟 Luker 当前聊天。`fakeFetch` 按 `avatar_url` 和 `file_name` 区分聊天，目录请求带 `metadata: true`。
- [diff-viewer.mjs](../tests/helpers/diff-viewer.mjs) 共用 Difference 控件、消息、模式断言和 Worker 任务记录。`waitForComparison(expectedCount)` 核对请求数、等待模拟 Worker 返回并检查释放情况。用 `deferFirst` 控制首次比较与筛选或模式切换的先后顺序。搜索测试单独提供文本树与严格检查偏移的 Range。
- [ai-settings.mjs](../tests/helpers/ai-settings.mjs) 绑定实际 AI 设置事件，`bindLukerSettings` 提供 Luker 表单，`bindSavedSettings` 提供两套 API 预设。[request-options.mjs](../tests/helpers/request-options.mjs) 复用模拟连接和请求构造入口。
- [deep-clean-view.mjs](../tests/helpers/deep-clean-view.mjs) 共用深度清理页面节点和运行状态清理。[ui-flows.mjs](../tests/helpers/ui-flows.mjs) 为规则和弹窗用例按需创建独立控件，同一用例内重复查询复用同一节点，未注册且未创建的节点返回 `null`，传入 `t` 时自动恢复环境。
- 优先触发实际监听器并核对状态、保存次数和取消路径。静态控件用 [markup.mjs](../tests/helpers/markup.mjs) 按唯一 ID、标签和属性核对。只有阅读顺序或布局确有要求时才比较位置。
- [legacy-composer.mjs](../tests/helpers/legacy-composer.mjs) 提供独立的历史脚本样本、模拟脚本库和提示记录，供输入框与维护测试共用。
- [diagnostics.mjs](../tests/helpers/diagnostics.mjs) 模拟诊断列表插入、移除和详情收放，供日志及 AI 上下文回归使用。
- 用 [globals.mjs](../tests/helpers/globals.mjs) 的 `t.after(installGlobals(values))` 安装临时全局变量，或用 `await withGlobals(values, run)` 限定到单个操作。`undefined` 表示临时删除，恢复时使用原属性描述符，不触发 getter。
- [async.mjs](../tests/helpers/async.mjs) 的 `deferred()` 返回 `promise`、`resolve` 和 `reject`，可控制成功与失败时机。`waitForAbort(signal)` 模拟等待取消的请求，保留原始取消原因。模拟响应由测试控制时，用 `t.after` 兜底释放。只需等待本轮 Promise 回调执行完时，用 `node:timers/promises` 的 `setImmediate`，再核对调用记录或等待保存队列清空。
- 验证定时触发和取消时优先使用 `t.mock.timers`，生产逻辑读取 `Date.now()` 时同步模拟 `Date`。分步触发回调并检查中间状态，避免用固定轮数的 Promise 循环猜测任务是否结束。
- 用例需要宿主设置或 DOM 时自行初始化，在恢复 DOM 前执行完待处理的显示回调。切换宿主时一次安装目标环境，同一用例模拟多次请求时复用一个 mock，避免重复覆盖同一全局属性后恢复到中间状态。
- [finalization.mjs](../tests/helpers/finalization.mjs) 的 `setupFinalization(t, options)` 建立生成会话并登记 DOM 清理。`startScheduledRewrite` 用模拟时钟触发零延迟任务。
- Shujuku 回放测试通过 [shujuku.mjs](../tests/helpers/shujuku.mjs) 构造合成存档，各用例保留待验证的日志和版本变化。
- 测试名描述可观察行为，同时断言结果与副作用。边界启发式须覆盖安全裁剪、证据不足时保留原文、幂等和源文本及偏移不变。
- 改保存/分支时同时测试流式、非流式、string swipe、object swipe 和 pending slot。
- 不引入 Playwright、YAML、真实模型或网络 fixture；这些属于单独评估的集成测试，不应污染零依赖默认测试。
- 不在测试里写真实 API Key、聊天记录或用户目录。

## 手工验收矩阵

实测日志、诊断、上下文导出和截图放在仓库根目录的 `debug/`，禁止强制提交。分享前遮蔽私人内容和凭据。

按改动选择受影响的场景。涉及两种宿主的行为分别验收。

| 场景 | 要点 |
|---|---|
| 启动 | 首次加载、重复启动、守卫内初始化失败后再次触发、按钮同步失败后继续启动。设置迁移发生在守卫外 |
| 范围标签 | 核对停用全部标签时两种模式的提示。分组按显示行计数，部分启用时点击分组开关应全部关闭。进入管理时展开各组，完成后恢复折叠状态。重复或非法标签应提示并保留草稿。用同名嵌套、未闭合后接完整标签验证两种模式的流式、终稿、扫描与审核。XML 正文请求排除外层保护内容 |
| 内置全局提示词 | 同句混合待改与保留用法，检查只改目标并返回完整文本。区分否定铺垫与独立事实。核对真实下陷、动物称呼与数量满足的例外，另测同句台词与标点各自改写。边界纠正不强求改动，深度清理多条目不串用规则和上下文 |
| 流式 AI | 高频预览、跨段正则、提前请求、取消、空响应和异常 JSON。停止或切换后无旧帧，关闭自动改写时临时替换不进终稿及存档。Luker 续写中间轮不保存，合并终稿只处理一次，SillyTavern 后台请求不干扰主聊天收发和停止 |
| 非流式 AI | 终稿事件上调度符合条件的 AI 任务，核对成功写回、失败回退 Program 和用户编辑后放弃旧结果。新 Swipe 槽未物化时延迟保存 |
| 聊天输入框 | 中文组词、选字与取消期间不替换，变长或缩短后核对光标、选区和发送正文。跳过用户时保留输入。手动改写跳过末尾系统提示，无助手消息不发请求 |
| 用户编辑 | 自动任务 stale；手动改写保留编辑尾部 |
| Swipe | 切换、删除、Difference 元数据重编号。新建非流式分支，延长渲染监听时间，分别核对普通净化、AI 成功与回退的保存快照和重载后的分支正文 |
| 聊天保存 | 保存或延迟 Swipe 期间切换到同名聊天、重开原聊天、关闭页面、失败重试、integrity 未变化或缺失 |
| Difference | 在「改动明细」中直选逐句/片段/全文，核对当前模式不重复比较及快速切换不显示旧结果；检查相关规则及 `aiUnchanged`。撤回后缩小窗口仍受保护，重新净化使用当前正文。重建工具栏、聊天区、人设抽屉及 Theater 后控件不重不漏。核对最新空回复/占位不显示入口而前轮入口保留，Swipe 显隐时入口不遮挡计数器，生成结束/停止后重投。重复打开同一分支不重复比较；编辑、AI 写回、切换分支和删除 Swipe 后旧缓存失效。用 `İx` 搜索 `x`，确认只高亮末字。带查询切换来源或显示模式，核对搜索清空和来源选择。正文搜索逐条定位、仅匹配开关、空查询和关闭清理，来源标题不参与搜索，隐藏块不被普通定位选中，核对不触发保存且 `del/ins` 坐标与正文不变。常驻程序/AI/手改 chips 核对来源计数去重、空筛选空态、全部来源恢复及新消息不继承筛选。桌面、手机和 auto/明/暗主题下检查主操作、来源区与正文层级，160% 字号下按钮不遮挡正文 |
| 深度清理 | 初始零选中不能扫描。四类独立勾选，切换分类、过滤和批选后核对计数。窄屏展开运行设置，核对导览和取消。核对部分失败与 V1 迁移提示。首批成功后让下批直接写入全失败，核对跨批回执与错误页关闭 |
| 深度清理进度与审核布局 | 在 860px 宽度分别以 100% 和 160% 字号打开，核对运行设置和批次摘要在双栏默认展开、单栏默认收起。检查长来源名和按钮。限流时核对等待时间和组数。展开同一分支的消息，核对顺序和 Swipe。切换对照、原版、净化后、最终，核对本批和下一批分开显示 |
| 深度清理审查与聊天 | 连续编辑立即切换或应用，保留末次输入，应用中禁止编辑。对象 Swipe 和 `swipes: null` 保留格式与扩展字段。保存中编辑或切分支，核对正文、显示缓存与复核提示 |
| 深度清理内容保护 | 分别开启人设保护和跳过用户消息，分别勾选角色和聊天分支，核对人设排除、聊天内容项和写回位置。已冻结的运行沿用扫描时的设置 |
| 深度清理 AI | 同批消息切换规则集，确认档位与生成参数不变。调低单次条目数仅影响“按 AI 设置”，对照“稳定”和“均衡”的固定上限。再调低 Max Tokens 核对提前分组、单条独占和失败范围。模拟 429，核对等待、停止和失败组不重发 |
| 深度清理预检 | 普通 SillyTavern 无规则路由时，模拟助手缺少生成或取消能力。“程序 + AI”保留已加载的目录与选择，不读所选正文，可改用“仅程序”。Luker 和规则路由走代理，不依赖助手 |
| 深度清理条件写入 | 在 Luker 最后一次重读后并发修改目标条目、重排角色开场白和内嵌条目或切换人设，确认冲突后无整份保存。核对世界书缓存保留其他条目的新编辑，回执异常时提示复核。普通 SillyTavern 仍使用原接口 |
| 世界书写后编辑器同步 | 分别在两宿主打开另一同 uid 世界书、重绘中切书、修改已选和未选条目，检查不会串书或覆盖草稿。正常写入核对缓存、旧对象和 textarea。延迟或拒绝重绘，确认不提前成功，失败提示部分写入且不重复应用 |
| 深度清理停止 | 直接和审核应用分别在重读、保存、V1 迁移后停止。检查没有后续保存或重试，已发请求返回后只显示一次结果，旧运行不覆盖新页面。横屏大字号检查长列表能滚动到关闭按钮 |
| 深度清理结束页 | 对照零扫描、零命中与部分失败。核对写入结果、需复核资源和未确认项。仅程序模式不显示 AI 明细。程序 + AI 模式展开明细，分别核对调用次数和写入项数，检查窄屏下的长资源名和两个关闭入口 |
| Shujuku V1 迁移 | 迁移后重读前、后续保存时分别并发追加。冲突提示部分写入，不采用对方版本或重试。保留本地编辑，重载后新增消息仍在，临时故障重试不重复迁移 |
| Shujuku | V1 样本、V2 同楼隐藏再恢复、跨键隐藏后检查旧表不可见、列重排后的隐藏状态、唯一值冲突拒写与同批交换、追加后用宿主重读、行/列/原值变化、arm 后新增日志，首行写入后模拟次行失败，核对部分写入和后续回调的重试范围 |
| UI | 桌面/移动、auto/明/暗主题与不透明弹层、并发确认逐项操作和关闭清理、嵌套风险确认/toast 遮挡、双字号、Esc/焦点恢复/滚动锁、减少动效 |
| 插件快捷键 | 两宿主聊天框保留草稿，在插件内按 Ctrl/Alt+Enter 和方向键，核对无发送、续写、重生成或 Swipe。验证组合输入、普通 Enter、提示词 Ctrl/Cmd+S、楼层数滑块 Esc、导览及嵌套弹窗逐层关闭、未保存提示和关闭后的聊天快捷键 |
| Luker 移动端返回 | 在安卓和鸿蒙客户端排除全屏和网页后退的优先处理后，依次退出导览、确认框、工作区和主窗口。核对聊天未关闭、深度清理任务未被终止、未保存提示有效，随后返回由宿主处理 |
| 推荐配置 | 分别从原厂 v3.11.0、修改开关、提示词和草稿的默认规则集启动。有 Web Crypto 时仅原厂自动更新。核对无 Web Crypto 时的手动入口、取消、另存和恢复，重启后检查备份、绑定及 API 参数 |
| 规则集绑定 | 规则页和导览导入、新建、重命名、导出、内置删除保护。提示词普通/全屏编辑及还原、未保存提示、批量与单项 AI 计数。角色和补全分别绑定、改绑、解绑，核对独立回退、卡片、提示词和操作按钮。展开箭头只查看详情。无角色时仍可查看绑定列表，长名称能换行。临时预览取消或放弃，确认中切换到同目标角色须使旧确认失效 |
| 规则命中 | 切换自动、手动、关闭、空密钥及不同 XML 范围，核对规则页配置提示和「检查最近回复」。分别构造同一子规则重复命中、同目标不同位置和跨组重叠，检查 Swipe 切换与编辑后的取文，比较手动检查与实际进度。确认本地检查不发请求、不写入 |
| 规则页布局 | 对照 AI 页的预设栏和强调色。宽屏双列，窄屏单列，在 320–600px 和 160% 字号下检查长组名、随机回退提示、风险提示、条数和批选操作。点条数只展开或收起本组，点映射编辑后取消合集应保留原值。批选时点映射只勾选分组，反序后选中对象和计数不变 |
| 规则开关与键盘操作 | 长列表滚动后点击组名、开关、批选及子规则，顶栏和列表不跳动。Tab 可达开关与子规则，仅批量模式可达选择框。空格切换后焦点留在原处，取消编辑不改原规则 |
| 条件显示和主题 | 窄屏无模型列表时仅显示手填框，切换子规则模式时隐藏无关字段。三种匹配语法下切换程序和 AI，检查替换项标签、随机与留空说明、正则空列表和草稿保留。分别在两宿主的明暗主题下检查人设保护按钮启停时的文字和边框 |
| 主窗口导航 | 两宿主分别以 100% 和 160% 字号检查。窄屏底栏避开系统手势区，软键盘开合后主窗口跟随宿主高度。横屏 844×390 和更矮的窗口可滚动侧栏进入设置页，内容避开屏幕缺口 |
| AI 页布局 | 宽屏检查页顶 API 预设和保存状态，左列放连接与改写，右列放生成参数与请求设置。核对强调色与设置、净化页一致。320–600px 和 160% 字号下检查单列、长预设名、手填模型与参数编辑。点「参数说明」核对 11 项说明，Esc 返回原按钮。按 Tab 到「高级请求参数」，输入错误配置后确认自动展开和纠错提示 |
| 净化页布局 | 宽屏左侧放范围和标签列表，右侧放保护设置和深度清理。核对两种模式的选中标记与设置页开关使用同一强调色。320–600px 及 160% 字号下检查单列顺序、分组管理、长标签换行和备份提示，滚动到底部应能操作「启动深度清理」 |
| 设置页布局 | 在 100% 和 160% 字号下检查。宽屏时规则集绑定和界面集成等宽，扩展兼容和旧版维护在第二行，诊断中心横跨底部。可用宽度不足时按阅读顺序排成单列。320–600px 下清理和诊断按钮在说明下方占满行宽，字号选项与隐私说明完整可读 |
| AI 进度通知 | Luker 拖动卡片并最小化，核对胶囊旁无独立按钮，跨批次或重试时不自动展开，恢复后可终止当前请求。两宿主分别验证关闭只隐藏、终止只触发一次 |
| Gemini 思考 | 在 AI Studio、Vertex 项目和 Express 间切换。2.5 Flash 关闭后核对零预算或 `none`，2.5 Pro 不提供关闭。3 Flash 选极低，3 Pro 验证只提供低和高两种强度。检查预设恢复、排除字段和请求诊断 |
| Vertex AI | 项目、区域或鉴权方式改变后，即使地址与令牌相同也要丢弃旧列表。令牌过期时停止鉴权失败的批次。Express 和 SillyTavern 手填模型，Luker 分别验证两种鉴权的 JSON 与 SSE。检查通信记录不含项目或凭据 |
| 自定义与 Claude | 切换通用、自动和手动参数匹配，确保地址、密钥和带前缀的模型 ID 不变。检查 Grok、豆包自动匹配和第三方手选格式。验证强度、提示词约束、上限字段与排除项，复核预览及深度清理分批。Claude 分别检查自适应强度、预算过小提示与兼容接口限制。 |
| 智谱 / Z.AI | 切换中国站和国际站标准 API，检查密钥清空、手填和刷新。GLM-4.7 关闭、5.2 选高、5.3 Flash 选低，核对思考与 JSON 字段。SillyTavern 单独保存国际站 Coding Plan 预设，Luker 载入后刷新、改写和深度清理均应在发出请求前停止，不能改走标准站。 |
| 千问 | 在百炼切换 DashScope 和业务空间，取消时原连接不变。换为 QwenCloud 后按地域重填凭据，确认套餐密钥未发出。核对 Qwen4-Max 的强度与总上限，Qwen3.5-Plus 思考时的提示词约束 JSON，以及两宿主手填模型回退。 |
| MiniMax | 选择按量付费站点，核对 M3 开关和 M4 强度、上限字段、固定采样过滤与提示词 JSON。美国托管不应接受订阅密钥或 M3。 |
| 接入站点 | Kimi 中国站和国际站分别刷新模型。切换时先取消再确认，检查地址、凭据清空、迟到列表与 API 预设恢复。K2.6 关闭思考，K3.2 Flash 选择极高，检查两宿主只接收可见正文。 |
| OpenRouter | 检查列表、预设恢复和发送时保留 `厂商/模型:free`。选择思考强度时只发送 `reasoning.effort`，接口默认保留手填预算，切换供应商后清空旧密钥。 |
| SiliconFlow | 在中国站和国际站切换并核对凭据清空，选择带 `Pro/` 前缀的模型。检查 Qwen3 的思考预算、DeepSeek V4 Flash 的强度、R1 的提示词约束 JSON，以及普通和流式请求的正文。 |
| 火山方舟 | 豆包 Seed 2.0 Pro 关闭思考，2.2 Turbo 选最高，检查固定采样过滤。手填 `ep-` 接入点，验证高级强度保留。检查标准地址和 Coding Plan 地址之间不转移密钥。 |
| xAI（Grok） | 两个官方地址间切换需重填凭据。4.3 可关、4.5 可选高、4.6 可选极高，固定推理型号保持默认。核对两宿主的模型列表及请求中无惩罚与停止字段。 |
| 供应商模板 | 「自定义」单独置顶，国内、国外、第三方组内按首字母排序。切换到其他组再恢复 GLM 国际站预设，核对站点、模型和强度。旧自定义连接保持原地址。旧 `gemini` 预设显示 Google AI Studio 和 Gemini Developer API，Anthropic 显示 Claude API。官方模板地址只读、空凭据不请求、拉取后手选。切换取消或确认，复核密钥清空和预设恢复。分别试普通改写和小批深度清理，核对流式与非流式、取消、截断与拒答。检查 OpenAI 推理模型上限、Google AI Studio 两种 JSON 方式和 Anthropic 填 0 时的 4096 上限。检查两宿主的实际协议及密钥隔离 |
| AI 设置交互 | 切换 OpenAI 的 GPT-5、GPT-5.4 和 o3-mini 检查极低、关闭和可用强度，旧连接保持接口默认。DeepSeek 关闭及三档思考、JSON Object 与提示词约束、流式与预设恢复。悬停、点击或 Tab 聚焦核对生成及请求设置说明，勿遮挡温度等输入框。窄屏大字号下检查输出方式名称和说明换行，避免末尾单字成行 |
| 模型列表 | 两宿主拉取中编辑提示词和手填模型，检查刷新、选择提示及焦点。换连接重拉后忽略旧响应。两个 API 预设分别保存零与非零 Max Tokens，对照普通与深度清理预览。核对规则集与 API 参数隔离，Esc 和移动端返回可取消覆盖或放弃修改 |
| Luker | 有无酒馆助手都不读取助手全局。检查原生按钮、输入区局部和整体重建、快捷回复共存、模型列表与复制。设置页确认旧脚本维护后应提示不可用，不改脚本库 |
| SillyTavern | 新装时在有无助手、助手延迟就绪及同 ID 用户脚本存在时切换按钮并刷新，脚本库应保持原样。检查输入框重建后仅一个内置按钮，与快捷回复共存，单击只发起一次手动改写。分别在有无规则路由时检查生成和模型列表，路径见[硬边界](architecture.md#硬边界)第 6 条 |
| SillyTavern 旧脚本维护 | 取消时不调用清理。开关不改脚本库。保持快捷键开启并确认清理，刷新、反复开关后脚本不应复原，内置按钮可用。分别验证已停用的脚本和按钮、文件夹内重复项可清理，同 ID 用户修改和其他脚本保留。再次清理应无写入。检查接口缺失、仍有残留和重读失败时的提示 |
| 导览 | 主界面与深度清理动态目标、手机端可见性、正常/首次/错误层 Esc 只关闭导览并恢复入口焦点，不启动处理 |
| 诊断中心布局 | 宽屏上方为运行日志，下方为 AI 上下文和深度清理诊断，窄屏及大字号下按阅读顺序排为单列。检查切换主题、返回设置、空记录、只有成功记录时不能导出失败记录、展开详情与安全 JSON。清除本地诊断不重置其他区域 |
| 诊断 | 核对旧错误、级别 4 日志和复制导出一致性。点记录展开详情，新事件不打断查看。取消清除后记录不变，确认清日志后全局及面板仅见新事件，另两类记录不变。禁用存储时清除失败须提示。模拟请求失败、冲突、部分写入，核对原因与计数，深度清理的安全 JSON 仅导出最近两次失败，无正文、会话名、模型或密钥。检查空记录、窄屏换行和不自动上传 |
| AI 上下文 | 切换普通改写和深度清理，核对两边条数和成功、部分成功及失败状态。展开才显示请求、回复或错误，收起和关闭后移除正文。清除前确认来源，导出只含当前来源。用测试文本核对分享提示、时间、顺序、提示词、回复和安全错误，排除凭据、配置及原始异常。请求中清空后旧响应不回填，新请求可记录。检查空导出、桌面及移动端下载 |

未在目标宿主执行的项目必须写“未实测”，不能以单元测试代替宿主验收。
