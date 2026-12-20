# 当前架构与领域契约

> 类型：手册 | 状态：current | 最后核对：2026-12-20 | 适用：本文所在分支

这是按任务查询的代码地图，不是必读全文。先用下面的导航找到 owner、P-xx 陷阱、C-xx 契约和测试，再读相关源码；代码、测试及模块顶部的 `Owns ...` 注释是最终事实。

## 修改导航

| 要改什么 | owner / 就近说明 | 相关契约与陷阱 | 必跑测试（均在 `tests/`） |
|---|---|---|---|
| 规则语法/替换 | `rules/engine.js`、`regex.js`、`model.js`、`events.js` | C-12～C-13，P-13、P-18 | `rules-input`、`diff-related-rules` |
| 规则卡片、批量操作、编辑与搜索 | `rules/view.js`、`batch.js`、`editorView.js`、`events.js`、`search.js`、`styles/home.css` | C-12、C-13、C-19，P-24 | `ui-flows`、`rules-focus`、`rules-input`、`preset-save-state`、`diff-related-rules` |
| 范围标签/正文保护 | `scope/model.js`、`rules/engine.js`、`aiRewrite/matching.js`、`commentProtection.js`、`aiRewrite/planning.js`、`deepClean/aiPlanning.js`、`scope/events.js`、`scope/view.js`、`dom/protection.js`、`ui/personaProtection.js` | [缺测区](testing.md#已知缺测区) | `scope-tags`、`rules-input`、`rewrite-targets`、`deep-clean-planning`、`diff-button-live` |
| 句子切分/AI 目标 | `text/sentences.js`、`aiRewrite/matching.js` | C-05；P-14 | `text-sentences`、`manual-rebase`、`rewrite-targets`、`boundary-*` |
| AI Prompt/响应协议 | `aiRewrite/planning.js`、`response.js`、`requestOptions.js`，默认全局提示词在 `settings/defaults.js`，默认规则集附加约束在 `presets/builtinPrompt.js` | C-14、C-26 | `request-options`、`boundary-writeback`、`privacy`、`ai-prompt`、`builtin-preset`、`deep-clean-planning`、`deep-clean-execution` |
| 宿主识别/AI 传输/模型列表 | `integrations/luker.js`、`tavernHelper.js`、`aiRewrite/generation.js`、`isolatedRequest.js`、`providers.js`、`modelList.js`、`settingsEvents.js`、`apiPresetEvents.js`、`samplingPreview.js` | [硬边界](#硬边界) 6，C-25、C-28，P-21、P-23 | `luker-host`、`tavern-helper-boundary`、`streaming`、`ai-transport`、`request-options`、`sillytavern-lifecycle` |
| 输入框按钮/旧脚本维护 | `aiRewrite/composerButton.js`、`chat/cleanse.js`、`integrations/legacyMaintenance.js`、`src/events.js` | [硬边界](#硬边界) 9，P-23 | `composer-button`、`legacy-maintenance`、`tavern-helper-boundary`、`boot-guard` |
| AI 回抄/边界 | `aiRewrite/boundary*.js`、`narrationCopies.js`、`adjacentContinuation.js` | C-05、C-14；P-14 | `boundary-dialogue`、`boundary-writeback`、`narration-copies`、`adjacent-continuation` |
| 流式视觉预览 | `host/streaming.js`、`host/generationLifecycle.js`、`rules/engine.js`、`dom/streaming.js` | C-03、C-28，P-01 | `streaming-final-text`、`sillytavern-lifecycle`、`finalization` |
| AI 终稿/取消/写回保存 | `aiRewrite/runtime.js`、`targets.js`、`execution.js`、`finalization.js`、`task.js`、`apply.js`、`host/lifecycleEvents.js`、`chat/cleanse.js` | C-03～C-06、C-10、C-28，P-01～P-04、P-07、P-23 | `finalization`、`finalization-requests`、`finalization-progress`、`streaming-final-text`、`incremental-save-count`、`streaming`、`ai-transport`、`sillytavern-lifecycle` |
| 消息/Swipe | `chat/messageBranch.js`、`chat/display.js`、`host/lifecycleEvents.js` | C-01、C-05、C-09、C-21、C-22，P-03、P-06 | `message-branch`、`host-order`、`finalization`、`manual-rebase`、`display-notification-identity`、`diff-button-live` |
| 消息栏透视按钮 | `diff/view.js`、`dom/observer.js`、`dom/message.js`、`host/lifecycleEvents.js`、`styles/diff.css` | P-22 | `diff-button-live` |
| 聊天保存 | `host/context.js`、`chat/persistence.js`、`host/lifecycleEvents.js` | C-08～C-10；P-05～P-08 | `persistence`、`incremental-save-count`、`host-order` |
| Difference/撤回 | `diff/events.js`、`messageMeta.js`、`state.js`、`compare.js`、`background.js`、`relatedRules.js`、`retention.js` | C-02、C-07、C-10，P-07、P-15 | `diff-compare`、`diff-document`、`diff-related-rules`、`unchanged-targets`、`manual-rebase`、`incremental-save-count` |
| 深度清理 | `deepClean/lifecycle.js`、`batches.js`、`summary.js`，其他入口见[模块所有权](#深度清理与-shujuku) | C-11、C-15～C-18、C-25、C-28，P-09～P-12、P-21、P-23 | `deep-clean-inventory`、`deep-clean-selection`、`deep-clean-planning`、`deep-clean-execution`、`deep-clean-summary`、`deep-clean-view`、`deep-clean-write-safety`、`deep-clean-write-chat`、`deep-clean-write-lifecycle`、`deep-clean-v1-retry`、`streaming`、`ai-transport` |
| Shujuku | `shujuku/storageEvidence.js`、`realtime.js`、`shujuku/deepClean/replay.js`、`logReplay.js`、`sheetIdentity.js`、`v1.js`，SQL 与迁移见[模块所有权](#深度清理与-shujuku) | C-16、C-24，P-10、P-17 | `deep-clean-v1-retry`、`shujuku-realtime`、`shujuku-replay`、`shujuku-replay-timeline` |
| 启动/设置迁移 | 根目录 `index.js`、`host/bootGuard.js`、`extensionIdentity.js`、`settings/defaults.js`、`migration.js` | C-23、C-26、C-27，[兼容规则](development.md#设置与持久数据兼容) | `boot-guard`、`settings-cleanup`、`request-options`、`ai-prompt`、`builtin-preset`、`theme` |
| 预设 | `presets/application.js`、`model.js`、`bindings.js`、`builtin.js`、`view.js`、`events.js` | C-19、C-27，P-20 | `presets`、`builtin-preset`、`preset-save-state` |
| 诊断/隐私 | `aiRewrite/debug.js`、`communicationMonitor.js`、`chat/cleanse.js`、`deepClean/diagnostics.js`、`diagnostics/clipboard.js`、`diagnostics/export.js` | [硬边界](#硬边界) 6、10 | `privacy`、`log-time`、`luker-host`、`diagnostics-clipboard`、`diagnostics-export`、`diagnostics-throttle` |
| 已删除功能防回归 | [产品边界](development.md#产品边界与隐私) | C-20，P-16 | `removed-features`、`luker-host` |
| 共享工具 | `util/primitives.js`、`regex.js`、`ui/html.js` | [共享入口](#共享工具与-canonical-入口) | `util-primitives` |
| UI 弹窗/字号/主题 | `ui/modal.js`、`shell.js`、`notifications.js`、`theme.js`、`fontScale.js`、`styles/*`；`styles/foundation.css` 统一维护弹层根节点层级、插件内 `[hidden]` 规则与宿主人设保护按钮配色 | C-23；P-19（仅相关事件时） | `ui-markup`、`ui-layers`、`ui-flows`、`event-bindings`、`ui-contrast`、`ui-motion`、`font-scale`、`theme-surfaces`、`theme`、`rules-focus` |
| 界面导览 | `ui/tour.js`、`ui/shell.js`、深度清理动态视图 | C-23；P-19（仅相关事件时） | `guided-tour`、`ui-flows`、`ui-layers`、`theme` |

模块路径省略 `src/`，同一格内的单独文件名沿用前一个目录。测试名对应 `tests/<名称>.mjs`。按编号查[陷阱索引](pitfalls.md#陷阱索引)和[领域契约](#不可破坏的领域契约)。缺直接测试时先补测试，跨模块时再查相关数据流和模块所有权。

## 系统分层

```text
SillyTavern / Luker
        │
        ▼
index.js（唯一直接导入宿主模块的组合根）
        │
        ├── host/appContext、host/context（宿主对象与身份读取）
        ├── host/generationLifecycle（一次生成的事务身份）
        ├── host/lifecycleEvents（宿主事件路由）
        └── host/streaming（宿主流式 processor 补丁）
                │
    ┌───────────┼────────────┬──────────────┬───────────────┐
    ▼           ▼            ▼              ▼               ▼
 rules/*     aiRewrite/*    chat/*         diff/*        deepClean/*
 规则执行     AI 编排/传输   净化/写入/保存  阶段记录/透视   扫描/Review/写入
    │           │            │              │               │
    └───────────┴────────────┴──────────────┴───────────────┘
                                   │
                    presets / scope / shujuku / diagnostics / ui
```

核心分层意图：宿主适配 → 纯规则/文本 → AI 编排 → 消息与保存 → 差异展示 → 批量资源处理 → UI 投影。功能层不直接导入宿主模块。

## 模块所有权

### 入口、宿主与启动

| 路径 | 职责 | 关键入口 |
|---|---|---|
| `index.js` | 组合根：导入宿主模块、注入 app context、设置迁移、UI、事件、实时拦截、预设绑定、聊天维护 | 无导出；由 manifest 加载 |
| `src/events.js` | 顶层 UI 事件 binder 的组合根 | `bindEvents` |
| `src/host/appContext.js` | 保存 `index.js` 注入的宿主引用，供功能层读取 | `initAppContext`、`getAppContext`、`getCurrentChatMetadata` |
| `src/host/extensionIdentity.js` | 从模块地址解析扩展标识和模板目录 | `resolveExtensionIdentity` |
| `src/integrations/luker.js` | 以宿主是否提供 `Luker.getContext` 函数识别 Luker。弹窗栈非空期间临时接入已有的 `__lukerHandleBack`，仅处理插件返回时同步返回 `consumed` | `isLukerHost`、`getHostRuntimeLabel`、`bindLukerBackHandler` |
| `src/integrations/tavernHelper.js` | 统一发现 TavernHelper，按能力即时检查或等待就绪（默认超时 2 秒）。Luker 直接返回空值 | `getTavernHelperGlobalApi`、`getTavernHelperGenerationApi`、`getTavernHelperModelApi`、`getTavernHelperScriptApi`、`waitForTavernHelper*Api` |
| `src/integrations/legacyMaintenance.js` | 用户确认后的旧输入框脚本维护；不属于启动或常规运行路径 | `requestLegacyComposerButtonCleanup` |
| `src/integrations/baiBai.js`、`loreFrame.js`、`mvu.js` | 检测柏宝箱、LoreFrame 和 MVU 的集成信号 | `isBaiBaiToolkitInstalled`、`isLoreFrameInstalled`、`getMvuIntegrationSignal` |
| `src/host/context.js` | 读取宿主上下文、聊天/角色/补全预设身份 | `getSillyTavernContextSnapshot`、`getCurrentChatIdentity`、`getCurrentCharacterContext` |
| `src/host/generationLifecycle.js` | 一次生成的注册表：生成 ID、消息绑定、请求 claim、终稿去重、取消、内部写回确认 | `GenerationLifecycleRegistry`、`startGeneration`、`bindMessage`、`claimRequest`、`markFinalSource` |
| `src/host/lifecycleEvents.js` | 宿主生成/流式/消息/Swipe/渲染/聊天切换/卸载事件路由；渲染后只投影 Diff 按钮，不重跑终稿 | `initRealtimeInterceptor`、`bindHostLifecycleEvents` |
| `src/host/streaming.js` | 包装宿主 `streamingProcessor`，合并同帧视觉预览并转交终稿 | `handleStreamingToken`、`injectDiffButtonsStreamingSafe`、内部 processor 补丁 |
| `src/host/bootGuard.js` | 可重试的 `idle → booting → ready` 启动状态机 | `createBootGuard` |
| `src/settings/defaults.js` | 设置命名空间、默认值、AI 采样与请求限制归一、内置提示词迁移识别与协议版本 | `extensionName`、`defaultSettings`、`defaultAiRewriteSettings`、`normalizeAiGenerationSettings` |
| `src/settings/migration.js` | 启动迁移、旧命名空间导入、形状修复 | `ensureSettingsShape`、`migrateOldData` |

### 规则与文本

| 路径 | 职责 | 关键入口 |
|---|---|---|
| `src/rules/engine.js` | Program/流式临时替换的唯一执行器：编译 processor、范围标签、替换候选、追踪范围 | `buildProcessors`、`applyScopedReplacements`、`applyScopedReplacementsWithTrackedRanges`、`applyStreamingProgram` |
| `src/rules/regex.js` | 正则字面量解析、flags 规范化、空匹配拒绝、简易通配。规则计数、AI 匹配和 Diff 选区共用非空匹配遍历 | `compileRegexTarget`、`iterateRuleMatches`、`validateRegexTargetInput`、`buildSimpleWildcardPattern` |
| `src/rules/model.js` | 规则输入文案解析、旧字段迁移、启用风险、启用 AI 子规则计数 | `parseInputToWords`、`normalizeRuleActivationSafety`、`countEnabledAiSubRules` |
| `src/rules/view.js` | 规则页卡片、统计与共用预览文案 | `renderTags`、`applyRuleEnabledStateToDom`、`focusLatestRuleCard` |
| `src/rules/batch.js` | 从规则页复选框读取选择，管理反序、风险确认、批量删除和跨规则集复制或移动 | `bindRuleBatchEvents` |
| `src/rules/editorView.js`、`events.js` | 规则组和子规则编辑器、输入校验与保存。启停子规则时原位更新卡片并保留复选框焦点，协调从搜索或透视进入编辑后的返回路径 | `openEditModal`、`openSingleRuleModal`、`renderSubrulesToModal`、`bindRuleEvents` |
| `src/rules/search.js` | 搜索、结果菜单与搜索状态，选中结果后交回编辑入口 | `bindRuleSearchEvents`、`openRuleSearchModal`、`closeRuleSearchModal` |
| `src/text/sentences.js` | 唯一句子边界实现，AI 目标选择和 Diff 共用 | `splitTextRangeIntoSentences` |
| `src/text/variableUpdates.js` | `<UpdateVariable>` 范围收集与剔除 | `collectVariableUpdateRanges`、`omitVariableUpdates` |
| `src/scope/events.js` | 标签及分组编辑、模式切换和保存。快捷输入失败时提示并保留草稿，编辑器内就地显示校验错误 | `bindScopeEvents`、`persistScopeTags`、`persistGroups` |
| `src/scope/view.js` | 渲染标签与分组，管理编辑器打开和重置 | `renderScopeTagsModal`、`openScopeTagEditor`、`resetScopeTagEditor`、`closeScopeTagsModal` |
| `src/scope/model.js` | 范围标签解析、内置标签合并、COT/MVU 判定。Program 计数、替换与 AI 共用标签边界。启用的标签按名称从内向外配对，标签本身保留。未配对的标记不改变后文的处理范围 | `parseScopeTagInput`、`mergeScopeTagsWithBuiltins`、`resolveScopeRanges` |

### AI 改写

| 路径 | 职责 | 关键入口 |
|---|---|---|
| `src/aiRewrite/index.js` | AI 子系统的公开门面 | runtime/task/debug 的稳定 API |
| `src/aiRewrite/runtime.js` | 自动/手动任务调度、去重与取消、流式提前请求、终稿事件转交 | `markAiRewriteFinalCleanseReady`、`requestManualAiRewriteForMessage`、`scheduleAiRewriteForMessage`、`cancelAiRewriteTask` |
| `src/aiRewrite/targets.js` | 自动与手动改写候选、冻结消息与分支身份、确认及查询活动目标 | `buildAiRewriteTaskCheck`、`validateAiRewriteMessageTarget`、`hasInvalidAiRewriteTarget` |
| `src/aiRewrite/task.js` | 设置快照、配置与生成能力同步检查、分支编辑标记、任务身份、内容新鲜度、手动尾部保留 | `snapshotAiRewriteTaskSettings`、`getAiConfigIssue`、`getTaskFreshnessIssue`、`resolveManualProgramTail` |
| `src/aiRewrite/matching.js` | AI 规则编译、XML 范围、变量/注释/代码保护、命中与句子目标 | `collectAiMatches`、`buildRewriteItems`、`resolveRewriteTrackedRanges` |
| `src/aiRewrite/planning.js` | Prompt 渲染、上下文窗口、`locked_context`、保护范围。只展开模板自身的占位符，规则 JSON 与标注原文按字面插入。输出示例取本次首个目标的真实 ID，另列全部必需 ID | `collectPromptProtectedRanges`、`groupRewriteItemsByPrompt`、`renderPrompt`、`renderMultiItemPromptPure` |
| `src/aiRewrite/commentProtection.js` | 匹配、提示词和写回共用的注释区间及遮蔽逻辑 | `collectXmlCommentRanges`、`maskXmlCommentRanges` |
| `src/aiRewrite/status.js` | 关闭只隐藏本次进度，仅当前通知能向调度层发出终止请求。Luker 的终止按钮放在完整卡片内，同一任务就地刷新以保留最小化状态和拖动位置。传统 toastr 沿用原布局 | `showAiRewriteProgress`、`notifyAiRewriteStatus`、`clearAiRewriteStatusToast` |
| `src/aiRewrite/execution.js` | 普通消息分组执行、超时与取消、边界纠正、重试。每次运行独立保留已成功分组，协议错误不重试 | `executeAiRewriteRequests`、`cancelActiveAiRewriteRequest` |
| `src/aiRewrite/generation.js` | 改写请求编排、传输选择和按 ID 取消，深度清理复用底层调用 | `buildAiRequestParameters`、`getAiRewriteTransport`、`requestAiRewrite`、`callAiRewriteGenerateRaw` |
| `src/aiRewrite/samplingPreview.js` | 复用请求构造与供应商过滤，仅展示允许的数值及输出上限。预览不发送请求，不推断服务端默认值 | `formatAiSamplingPreview` |
| `src/aiRewrite/responseDiagnostics.js` | 从 JSON、流式增量和助手结果提取有限的响应类型、结束原因、长度和令牌用量，不保存正文或推理内容 | `collectAiResponseDiagnostics`、`projectAiResponseDiagnostics` |
| `src/aiRewrite/deepSeek.js` | 仅官方 DeepSeek 模板应用思考、输出格式和采样约束。Luker 原生路径由宿主转换思考参数，兼容路径经附加主体传入 | `applyDeepSeekOptions` |
| `src/aiRewrite/isolatedRequest.js` | quiet chat-completions 代理、SSE 处理和 Luker 的自定义及供应商模型列表 | `hasRuleRouter`、`requestAiRewriteViaProxy`、`requestAiModelListViaProxy` |
| `src/aiRewrite/providers.js` | 供应商模板、固定地址与改写能力。DeepSeek 思考强度和 JSON 模式归连接所有，未配置时关闭思考并使用 JSON Object。API 预设、迁移、普通改写任务和深度清理共用连接快照。旧配置保留自定义地址，规则集不保存供应商 | `getAiProvider`、`getAiProviderIssue`、`resolveAiEndpoint`、`snapshotAiConnection` |
| `src/aiRewrite/settingsEvents.js` | 切换供应商时退出当前 API 预设，有输入时先确认再清空密钥、模型和请求参数。AI 设置输入仅刷新相关字段和保存提示。切换 API 预设后同步模型、生成参数和请求预览 | `bindAiSettingsEvents`、`updateAiRewriteSetting`、`syncAiRewriteSettingsUI` |
| `src/aiRewrite/modelList.js` | 模型拉取、连接状态与手填模型。按请求序号、启用状态、供应商、地址和密钥核对响应，切换 API 预设时即使连接相同也废弃旧请求 | `runAiModelsHealthCheck`、`resetAiApiCheckState`、`syncAiModelControl` |
| `src/aiRewrite/apiPresetEvents.js` | API 预设选择、另存、重命名和删除。覆盖、放弃修改和删除共用确认队列，操作前复核 AI 设置、当前选择和目标预设 | `bindAiApiPresetEvents`、`syncAiApiPresetSelect` |
| `src/aiRewrite/apiPresets.js` | 迁移与表单共用 API 预设和模型列表归一化。API 预设保存连接、模型、采样与请求限制，独立判断未保存状态 | `normalizeAiApiPresetEntry`、`normalizeAiModelOptions`、`syncAiApiPresetLabel` |
| `src/aiRewrite/requestOptions.js` | 附加/排除参数、YAML/JSON、原型污染防护 | `parseAiRequestOptions` |
| `src/aiRewrite/response.js` | 严格 JSON 响应协议；识别宿主 `[API 错误]` 文本，不把错误当改写结果 | `parseAiResponse`、`validateAiRewriteResponse` |
| `src/aiRewrite/finalization.js` | 终稿归属、延迟提交、失败与取消时的 Program 回退。需要新请求时交回调度层 | `resolveAiRewriteFinalCleanse`、`finishAiRewriteRequest`、`failAiRewriteRequest` |
| `src/aiRewrite/apply.js` | 合成 AI/fallback 文本、重跑 Program、保留手写尾部、边界修剪、元数据与消息原子提交 | `applyAcceptedRewrites`、`applyProgramFallbackRewrites` |
| `src/aiRewrite/boundaryDialogue.js`、`boundaryCompletion.js`、`narrationCopies.js`、`adjacentContinuation.js`、`boundaryRepair.js` | 回抄边界防护、锚定补全、二次纠正请求 | 各模块 `trim*` / `repair*` 入口 |
| `src/aiRewrite/composerButton.js` | Luker 观察 `send_form` 子树和父节点的直接子节点，表单被替换后重新绑定观察并恢复按钮。负责开关失败回滚、手动改写事件和旧脚本匹配。两宿主的输入框按钮经 `chat/cleanse.js` 选择最近的助手回复，跳过用户和系统消息，无目标则不请求。同步与旧版维护逐层核对自有字段、容器类型和值，忽略字段顺序，保留任何不完全匹配的同 ID 脚本 | `syncComposerButton`、`updateComposerButtonSetting`、`cleanupLegacyComposerButtonScript`、`bindComposerButtonAiRewriteEvent` |
| `src/aiRewrite/debug.js`、`communicationMonitor.js` | 运行日志保留最近 60 条及另存的 160 条关键事件。新事件带级别和同毫秒序号，合并时只去除两份日志中的同一事件。展示按任务分组，区分 AI 写入、原样保留和程序回退。清除时使旧写入任务失效，分别删除两份本地日志。删除受阻时返回失败，当前页面仍清空缓存，后续事件从空日志开始记录。普通改写和深度清理在内存中各保留最近 10 条 AI 通信，按来源切换、清除和导出。`beginAiCommunication` 在发出请求时记录当前清除次数，清除前已发出的请求即使晚到也不再写入面板，不中断实际改写 | `recordAiRewriteDebug`、`clearAiRewriteDebugLog`、`formatAiCommunicationRecords`、`getAiCommunicationExportRecords` |

### 聊天、差异与保存

| 路径 | 职责 | 关键入口 |
|---|---|---|
| `src/chat/cleanse.js` | 普通消息终稿净化、全局维护、Diff 按钮前置 | `cleanseMessageDataAtIndex`、`performIncrementalCleanse`、`performGlobalChatMaintenance` |
| `src/chat/messageBranch.js` | 分支 key 解析、消息/Swipe 原子写入、Swipe extra 的 `display_text` 镜像 | `getMessageDiffBranchKey`、`commitCurrentMessageText`、`syncCurrentSwipeExtra` |
| `src/chat/persistence.js` | 增量保存队列、合并、身份守卫、单次重试、integrity 观测、卸载 flush | `queueIncrementalChatSave`、`queueIncrementalChatSaveAfterHostSwipeSlot`、`flushIncrementalChatSave` |
| `src/chat/display.js` | 宿主消息 DOM 刷新、扩展兼容补偿和延迟渲染/更新通知的身份复核 | `refreshMessageDisplay` |
| `src/diff/messageMeta.js` | 每分支阶段记录、canonical 校验、`aiUnchanged`、裁剪、旧元数据迁移 | `getMessageDiffMeta`、`writeMessageDiffProgram`、`writeMessageDiffAiStage`、`pruneChatDiffMetadata` |
| `src/diff/state.js`、`events.js` | 查看器状态、阶段选择、撤回、重新净化、手动 AI | `getDiffComparisonForMessage`、`refreshDiffViewer`、`bindDiffEvents`、`recleanseDiffMessageAtIndex` |
| `src/diff/compare.js` | Myers diff、差异渲染、未修改目标投影 | `getTextDiffOperations`、`renderDiffDocument` |
| `src/diff/background.js`、`worker.js` | Difference 文档渲染和深度清理审核共用的 Worker 调度与取消 | `renderDiffDocumentInBackground`、`compareTextPairsInBackground` |
| `src/diff/relatedRules.js` | 根据选区和上下文查找相关规则 | `findRelatedRulesForDiffChange` |
| `src/diff/tracking.js`、`retention.js` | 选出窗口内最近的非用户消息，裁剪窗口外的阶段记录 | `getLatestAssistantMessageIndices`、`maintainDiffRetention` |
| `src/dom/observer.js`、`src/dom/protection.js` | 按宿主挂载点重绑聊天区、人设抽屉和 Theater。只在已有 Theater 容器等待 Shadow Root 时每 800 毫秒检查该节点，连接后停止，卸载时解除观察。仅处理宿主 `#send_form` 当前的 `textarea#send_textarea`，跳过用户消息时不改写。组合输入期间暂停替换，结束后优先处理末次 `input`，没有该事件时只补处理仍连接且内容未变的输入框。通过 `applyScopedReplacementsWithTrackedRanges` 校正光标和选区 | `initDomObserver`、`isAllowedChatInputElement` |
| `src/diff/view.js` | 消息、工具栏或 Swipe 控件重建后更新透视按钮，同轮共用追踪集合。正文变化及自身按钮插入不触发刷新 | `ensureMessageDiffButton`、`injectDiffButtons` |
| `src/dom/message.js` | 按 `mesid`、`data-mesid`、`messageid`、`data-message-id` 依次识别消息，忽略空值，缺少有效标识时才按聊天区顺序定位 | `getMessageDomNode`、`resolveMessageIndexFromDomNode` |

### 深度清理与 Shujuku

| 路径 | 职责 | 关键入口 |
|---|---|---|
| `src/deepClean/lifecycle.js` | 深度清理状态机、传输预检、批次推进、Review/Direct 与终态诊断。冻结后的运行必须明确停止 | `runDeepCleanScan`、`runDeepCleanProgramProcessing`、`runDeepCleanApply`、`requestDeepCleanStop` |
| `src/deepClean/selection.js` | 按用户顺序去重选择，按角色分组展开关联。冻结时从当前目录按键取首条聊天，缺失则中止。开启人设保护时不加载人设目录，冻结时复核保护开关并记录跳过用户消息选项。取消初始选择只清理未冻结的状态 | `startDeepCleanRun`、`cancelDeepCleanInitialSelection`、`freezeDeepCleanInput` |
| `src/deepClean/state.js` | 冻结快照、当前运行归属、阶段切换与释放。已停止或被替换的任务不能推进阶段 | `isCurrentDeepCleanRun`、`setDeepCleanPhase`、`releaseDeepCleanRun` |
| `src/deepClean/batches.js` | 分批范围、Shujuku V1 跨批检查与单批候选处理。审核每批源文本上限 90,000，仅程序直接应用为 100,000。单条超限独占一批 | `planDeepCleanBatch`、`assertLateV1FitsOneApplyBatch`、`processDeepCleanBatch` |
| `src/deepClean/summary.js` | 批次写入状态、Direct Apply 全失败判定和跨批次统计。独立统计 AI 请求结果和最终写入。跨批只累计 AI 计数、失败与超限条目编号和写入回执，不保留旧批次的候选或审核会话 | `getDeepCleanUnitBatchStage`、`shouldAbortDeepCleanDirectApply`、`deriveDeepCleanCompletionSummary` |
| `src/deepClean/view.js` | 资源选择与视图公共入口。指定角色勾选同步当前列表、四个页签计数和总数，搜索只刷新对应列表 | `renderDeepCleanInitialSelection`、`updateDeepCleanSelectionProjection` |
| `src/deepClean/workspaceView.js` | 工作区开闭、标题、内容项标识和文本转义 | `openDeepCleanInitialSelection`、`setDeepCleanWorkspaceHeader`、`deepCleanReviewIdentity` |
| `src/deepClean/progressView.js` | 扫描、批次、下一批和应用进度。冻结统计与身份仅作弱引用展示缓存，运行、阶段、批次或字段失配时完整重建 | `renderDeepCleanScanProgress`、`renderDeepCleanBatchProgress`、`renderDeepCleanLookaheadProgress`、`renderDeepCleanApplyProgress` |
| `src/deepClean/reviewView.js` | 按冻结顺序显示审查项、可编辑差异块和下一批进度 | `renderDeepCleanReview` |
| `src/deepClean/resultView.js` | 扫描结果、错误与停止或完成后的回执显示 | `renderDeepCleanScanResult`、`showDeepCleanInitialSelectionError`、`renderDeepCleanStopped`、`renderDeepCleanComplete` |
| `src/deepClean/inventory.js` | 每批至多并发读取 3 个角色聊天目录，按宿主顺序建索引，失败或取消时中止同批请求。重复键保留首项，当前聊天补充实时关联。Luker 无聊天返回空数组，收到 `{ error: true }` 时报告角色索引失败。仅普通 SillyTavern 将该响应兼容为聊天目录不存在 | `loadDeepCleanResourceInventory` |
| `src/deepClean/contentItems.js` | 展开资源为内容项并标记 EJS。按冻结设置跳过用户消息，沿用原分支索引和完整 Shujuku 回放输入 | `readDeepCleanContentItems`、`isSuspectedEjsTemplate` |
| `src/deepClean/scan.js`、`programProcessing.js`、`aiPlanning.js`、`aiProcessing.js` | 扫描、Program 候选、AI 请求规划与执行。仅冻结的候选数组按条目编号缓存索引，规划、执行和审核复用。首次回退才复制索引，保留原有结果顺序 | `scanDeepCleanContentItems`、`processDeepCleanProgramCandidates`、`indexDeepCleanCandidates`、`planDeepCleanAiRequests`、`executeDeepCleanAiRequests` |
| `src/deepClean/review.js` | 按冻结顺序定位审查项。同一项、块与分支的连续输入合并 120 毫秒，导航、切换视图或分支及应用前立即比较并等待最新结果。应用先锁定纯文本编辑区，停止时取消排队和在途的比较 | `createDeepCleanReviewSession`、`waitForDeepCleanReviewEdits` |
| `src/deepClean/apply/index.js` | 按资源分组写入单元并聚合结果，失败时保留单元分类与部分写入标记 | `persistDeepCleanReview`、`persistDeepCleanProposedBatch` |
| `src/deepClean/apply/chat.js`、`worldBook.js`、`persona.js`、`character.js` | 各资源的实际写入、重读与并发校验 | `applyBranchUnit` 等 |
| `src/deepClean/writeErrors.js` | 各资源与 Shujuku 共用的写入失败类别、部分写入和停止信号，按明确的错误类型或 HTTP 状态分类 | `DeepCleanWriteError`、`getDeepCleanWriteFailure` |
| `src/deepClean/apply/io.js` | 共享请求、写前停止检查、Luker 条件补丁与回执校验 | `assertDeepCleanWriteAllowed`、`postLukerPatch` |
| `src/shujuku/realtime.js` | 最新回复的 Shujuku 实时单元格改写 | `markLatestMessageShujukuRewritePending`、`registerShujukuTableUpdateCallback` |
| `src/shujuku/deepClean/logReplay.js` | 每次读写按隔离区一次收集日志帧、选择完整检查点、按序回放操作 | `collectIsolationFrames`、`replayIsolationSlot` |
| `src/shujuku/deepClean/sheetIdentity.js` | 显示名与显式表别名匹配、回放期间的表键重定向和歧义检查 | `resolveSnapshotKeys`、`resolveReplaySheetKey`、`assertDistinctSheetIdentities` |
| `src/shujuku/deepClean/replay.js` | V1/V2 业务列投影、V2 单元格定位与追加日志 | `projectLateV1ShujukuCells`、`readCurrentShujukuV2Cells`、`applyCurrentShujukuV2CellChanges` |
| `src/shujuku/deepClean/ddl.js` | SQL 结构与 DDL 解析、表头匹配 | `parseDdlColumnInfos`、`matchesHeader` |
| `src/shujuku/deepClean/sqlRuntime.js` | 校验快照、创建与导出内存 SQLite 库、列映射 | `createSqlRuntime`、`materializeRuntime`、`createInsertPlan` |
| `src/shujuku/deepClean/sqlMutations.js` | 日志 SQL 分句、表列别名重绑定与事务执行 | `runSqlOperation` |
| `src/shujuku/deepClean/schemaMigration.js` | V2 日志中表结构迁移的两版契约、摘要和候选校验 | `applySchemaMigration` |
| `src/shujuku/deepClean/v1.js` | Late-V1 证据、Guide 解析、迁移到 V2 | `readLateShujukuV1Cells`、`prepareLateShujukuV1Migration` |
| `src/shujuku/storageEvidence.js` | V1/V2/top-level legacy 证据分类 | `hasShujukuV1TableEvidence`、`hasShujukuV2TableEvidence` |

### 预设、UI、诊断与其他

| 路径 | 职责 | 关键入口 |
|---|---|---|
| `src/presets/application.js` | 应用规则集及其提示词。切换、绑定、导入预览及新建和删除后统一刷新工具栏和规则卡片。`rules/view.js` 在整页刷新或局部开关时同步合集数、启用的 AI 项数及保存提示 | `applyPresetByName`、`applyCharacterPresetBinding`、`refreshPresetUI` |
| `src/presets/model.js` | 规则集序列化、提示词归一、规则和提示词快照比较、导入格式兼容 | `buildPresetEntry`、`hasPresetContentChanges`、`normalizePresetAiRewriteSettings`、`applyPresetAiSettings` |
| `src/presets/events.js` | 规则页的规则集操作和设置页绑定直接使用可见按钮。保存按钮和关闭前确认保存共用同一操作，临时规则仍走命名流程 | `bindPresetEvents`、`saveCurrentPreset` |
| `src/presets/view.js` | 直接更新可见按钮的禁用、按下状态与提示。仅编辑规则集提示词时可复用上次规则比较结果，规则变更或保存快照替换后重新比较。切换和放弃改动前始终核对当前内容 | `syncPresetSaveStateUI`、`updateToolbarUI`、`refreshCharacterBindingUI` |
| `src/presets/builtin.js` | 内置默认预设身份、构造、补建与删除/重命名保护 | `builtinPresetName`、`buildBuiltinPresetEntry`、`ensureBuiltinPreset`、`isBuiltinPreset`、`getPresetMutationBlockReason` |
| `src/presets/builtinPrompt.js` | 默认规则集附加约束，供预设构造和旧版提示词识别共用 | `withBuiltinPresetConstraints` |
| `src/presets/builtinRules.js` | 由 `rule set/Default rule set.json` 生成的内置规则与提示词协议版本，不手改 | `builtinDefaultRules`、`builtinDefaultAiRewrite` |
| `src/ui/shell.js` | 创建面板和投影当前页面。`styles/shell.css` 的 `.blai-app-shell` 按宿主 `--doc-height` 和四边安全区布局，缺省高度为 `100dvh`，以网格布局进入弹窗栈，Esc 与关闭按钮共用 `src/events.js` 的未保存检查 | `setupUI`、`openPurifierWindow`、`showResponsivePage` |
| `src/ui/modal.js` | 统一主窗口、弹窗和全屏工作区的焦点、宿主快捷键隔离、用户取消、程序关闭和滚动锁。`onRequestClose` 处理来源返回，`onClose` 保持既有关闭回调语义，`onDispose` 在实际关闭或重置时清理等待中的操作。工作区不启用背景点击关闭，导览显示时将 Esc 和 Tab 让给导览。Luker 返回先让宿主原生对话框处理，再依次退出导览或栈顶窗口 | `openModal`、`closeModal`、`closeAllModals` |
| `src/ui/notifications.js` | 普通 toast 与共享确认队列，每次只显示并结算一个请求，程序关闭时取消全部等待 | `showToast`、`confirmAction`、`showRiskConfirmModal` |
| `src/ui/tour.js` | 主界面与深度清理导览的步骤、动态目标、教学预览和独立图层；消费自身 Esc、恢复入口焦点，不启动真实处理 | `offerMainTourFirstUse`、`offerDeepCleanTourFirstUse`、`bindTourEvents`、`closeGuidedTour` |
| `src/ui/theme.js` | 统一应用 `auto`/`light`/`dark` 到主界面、modal shell、非 shell 弹层和 toast；启动确认前与主题切换共用同一入口 | `applyThemeMode`、`bindThemeEvents` |
| `src/ui/html.js`、`motion.js`、`fontScale.js` | HTML 转义、减少动效、双字号 | `safeHtml`、`prefersReducedMotion`、`normalizeUiFontScale` |
| `src/ui/personaProtection.js` | 同步宿主人设抽屉与插件内的人设保护开关 | `syncPersonaDescriptionProtectionControl` |
| `src/diagnostics/*` | 本地诊断工作区、字段校验与 JSON 导出。`index.js` 注入宿主 `copyText` 和 `download`，仅非 Luker 缺少复制函数时回退到助手。版本取自宿主已加载的本地清单，取不到时省略 | `bindDiagnosticsEvents`、`renderDiagnostics`、`copyDiagnosticText`、`downloadDiagnosticReport` |
| `src/util/primitives.js`、`regex.js` | 纯共享工具 | `isRecord`、`cloneJson`、`createId`、`escapeRegExp` |

## 硬边界

这些边界不是风格偏好，而是防止数据损坏和重复实现的结构约束：

1. **宿主导入只在 `index.js`。** `src/**` 通过 `host/appContext` / `host/context` 读取宿主，不直接 import SillyTavern 文件。
2. **普通聊天正文写入只允许 `chat/messageBranch.js`。** AI 写回、净化、Diff 撤回都调用 `commitCurrentMessageText` 或 `setCurrentSwipeText`。深度清理的冻结分支写入是明确例外。
3. **普通聊天保存只允许 `chat/persistence.js` 入队。** 其他模块不得直接调用 `saveChat`。深度清理独立走 `/api/chats/save`，保留 `force: false` 和宿主版本检查。写前重读不能替代服务端原子版本校验。
4. **Diff 阶段元数据只允许 `diff/messageMeta.js` 写入。** 新字段必须同时更新 canonical 校验、读取、比较、迁移、裁剪和 Swipe 重编号。
5. **Program 规则只允许 `rules/engine.js` 执行。** AI 匹配、深度清理、DOM 预览和流式预览都必须复用同一编译/替换语义。
6. **生成和模型列表分别选择传输。** 改写与深度清理经 `aiRewrite/generation.js`，Luker 或检测到 `CultivationRuleRouter` 时走 `isolatedRequest.js` 的 quiet 代理，其余走 TavernHelper。模型列表由 `aiRewrite/modelList.js` 分派，仅 Luker 走代理，其他宿主调用助手的 `getModelList`。Luker 的四个内置模板只向 `/status` 发送对应来源、固定地址和非空插件密钥，防止回退到宿主密钥。自定义连接沿用原鉴权。DeepSeek 在 Luker 上经原生 `deepseek` 来源生成，固定 `base_url` 并提供非空 `proxy_password`，在 SillyTavern 上仍走 `custom`。OpenAI 使用兼容对话补全生成，Gemini、Anthropic 仅开放模型列表。UI、深度清理和诊断不得自行向模型服务发起 HTTP 请求。全局助手发现统一经 `integrations/tavernHelper.js`，Luker 不读助手全局对象。
7. **深度清理资源写入只允许 `deepClean/apply/*` 的 unit。** 不得在扫描、Review 或 UI 中直接写世界书/人设/角色/聊天。
8. **Shujuku 持久结构只允许 `src/shujuku/**` 解释。** 上层只消费单元格读取/写入结果。
9. **UI 只投影状态和转发动作，不决定净化、AI 或保存策略。** Luker 输入框按钮只管理自己的 `#blai-composer-button-bar`。普通 SillyTavern 在启动和切换开关时同步助手脚本。另有设置页旧脚本维护，须经用户确认。同步与维护都只删除完全匹配的自有脚本，保留同 ID 的用户修改。
10. **运行日志、错误诊断和深度清理持久诊断不得保存或展示原始提示词、响应正文片段、API Key、Authorization 或含凭据的 URL。** JSON 解析错误仅记录类别和长度，请求异常经 `aiRewrite/debug.js` 的 `safeAiRequestError` 提取取消状态或 HTTP 状态码，禁止透传外部异常文本。新旧请求失败记录共用 `sanitizeDebugDetails`，仅保留限定的标识、计数、状态码和已知原因。普通增量净化的调试日志只记录索引和预览开关。运行日志复制与导出共用 `getShareableRuntimeEvents`，仅保留已知阶段、受限标识、计数和枚举。深度清理导出仅读取最近两条失败记录，排除成功记录和模型名。这两种导出均不得读取界面正文或 AI 上下文。

    “AI 上下文”单独保存在内存中，不自动落盘或上传。普通改写面板快照按字段白名单遮蔽连接地址、密钥、请求头和附加参数。深度清理仅记录实际尝试的请求，快照只取提示词，按最终校验结果区分成功、部分成功和失败，只有成功才保留回复。仅用户点击「导出上下文」时，`getAiCommunicationExportRecords` 从两种传输的快照中提取提示词，按最新记录在前导出时间、耗时、状态及回复或安全错误信息。提示词与回复保留原文，操作区须提示隐私风险。禁止整份导出请求配置、任务标识、原始异常或宿主 `[API 错误]` 文本。

## 关键数据流

### 1. 启动

`index.js` 先通过 `initAppContext` 注入宿主引用，完成设置迁移和形状修复。注册 `APP_READY` 监听后，若 `#send_textarea` 已存在则立即尝试启动。

两种触发都经 `bootGuard.run` → `setupUI` → `applyThemeMode` → 按需确认自定义提示词迁移 → `bindEvents` 和 `bindUiFontScaleEvents` → `syncComposerButton` → `initRealtimeInterceptor` → `updateToolbarUI` → `applyCharacterPresetBinding` → `performGlobalChatMaintenance`。

按钮同步失败只记录警告，启动继续。守卫内未捕获的异常会让守卫回到 `idle`，允许下次触发时重试。前置设置迁移不在重试范围内。

### 2. Program 终稿净化

宿主消息事件 → `finalizeGenerationMessage`（`host/lifecycleEvents.js`）→ 核对分支及用户编辑 → 更新旧阶段并询问 `markAiRewriteFinalCleanseReady`：

- 目标失效或用户已改动正文时，保留原有 Diff，丢弃本次自动任务。
- 校验通过且 AI 不拥有终稿时，`performIncrementalCleanse` → `applyScopedReplacements` → `commitCurrentMessageText` → 写 Program 阶段元数据 → 裁剪 → 有变化时合并入队（C-10）。
- 流式期间，普通进度在同一动画帧内只对宿主最新提交的完整正文执行一次 `applyStreamingProgram`，仅更新视觉预览。AI 范围检测随宿主进度执行。无 `requestAnimationFrame` 时同步预览。`isFinal` 先撤销待绘制帧，真正终帧保留宿主刚渲染的正文，不再覆盖为临时候选。
- Luker 自动续写中间轮的 `suppressEmit` 限制该轮末帧只做预览。续写沿用同一消息和 Swipe，换用新的生成会话与流式处理器。末轮以宿主拼接的完整正文为准，随后收到的 `MESSAGE_RECEIVED` 不重复净化（P-01）。

### 3. 自动 AI 改写

`GENERATION_STARTED` 时 `handleAiRewriteGenerationStarted` 清理旧任务。流式生成可在 XML 范围闭合时通过 `maybeNotifyAiRewriteReadyFromStreamingText` 提前调度。没有提前请求时（含非流式），`markAiRewriteFinalCleanseReady` 在终稿事件上检查任务并尝试调度。

两条路径都经 `scheduleAiRewriteForMessage` 认领请求 → `renderPrompt` → `requestAiRewrite` → `parseAiResponse` → 边界检查和必要的二次纠正 → `applyAcceptedRewrites` 或回退。

最终写回必须等 `finalCleanse`，并在提交前校验消息引用、分支、当前正文和前一阶段。目标失效、分支变化或用户编辑时放弃写回。仅原 AI 范围无法定位时，仍有效的终稿交给 `performIncrementalCleanse` 执行独立 Program 规则。

### 4. 手动 AI 改写

输入框按钮或 Difference 弹窗 → `requestManualAiRewriteForMessage` → 根据保留阶段和当前正文决定使用原文还是 `rebaseFromCurrentText` → 请求/解析/边界防护 → `applyRewritePlan` 原子提交。

用户编辑后的手动改写必须保留编辑后的正文事实和宿主追加尾部，不能把旧 `originalMes` 直接写回。

### 5. Difference、撤回与保留

净化与 AI 写回按分支记录 `originalMes → aiMes|null → programMes`。查看器选定阶段对，交给 Worker 调用 `compare.js` 渲染。深度清理审核复用同一路径获取差异操作。每次请求各用一个 Worker，完成、失败或取消后终止。

仅当当前正文仍等于记录的 `programMes` 时才能撤回。移出保留窗口时可删去比较文本，仍须保留撤回标记。重新净化见 C-07，旧记录迁移见 [陷阱索引](pitfalls.md#陷阱索引) P-15。

### 6. 深度清理

`startDeepCleanRun` 加载资源目录 → 选择资源 → 预检 → 冻结输入 → 读取所选正文与扫描 → 程序处理（可选 AI）→ 审核或直接应用 → 分单元写入 → 汇总。

“程序 + AI”走助手时先等待生成和取消能力，再检查供应商。模板错误优先返回。代理路径无需等待助手。预检失败时保留选择，不冻结输入或读取所选正文（C-25、C-28）。

两种应用方式共用 `persistApplyBatch`，无全局回滚。各资源写前复核见 [P-09](pitfalls.md#p-09-深度清理只校验目标条目就整文件写回)。服务端已接受写入但校验或实时同步失败时提示复核。写入中停止会进入 `stopping`，取消 AI 预处理、阻止后续保存，等当前回执返回后汇总并释放运行。被替换的运行只能收集自己的回执，不能更新新工作区或写终态诊断。

仅发送 XML 正文时，`aiPlanning.js` 先在完整 Program 候选上计算提示词保护范围，再将保护范围和改写目标一起映射到各正文段。即使外层标签位于截取范围之外，`locked_context` 也会遮蔽受保护的内容。

`selection.js` 冻结所选规则集的规则和提示词。普通改写和深度清理都用 `normalizeAiGenerationSettings` 从当前 AI 设置取七项采样、超时、重试、单次目标数和上下文限制。深度清理将它们和连接一起冻结在 `aiConnection` 中，规划、执行和诊断不重读表单。多条请求保留每项完整来源，仍由合批预算控制。

`aiPlanning.js` 按顺序扩展候选组，提示词超限时二分查找能放下的最长前缀，请求串行执行。界面、规划和新诊断记录共用 `resolveDeepCleanAiBatchMode`。切换规则集保留 `aiBatchMode`，选择仅限本次运行，不改预设或普通聊天。

- **合批**　新建的 DeepSeek 连接用 `preferStableBatch` 标记默认“稳定”，其余默认“按 AI 设置”（内部值 `preset`），后者按冻结的 `maxItemsPerRequest` 限制每组目标数。“稳定”每组最多 10 条内容、20 个改写目标，“均衡”每组最多 20 条内容、40 个改写目标。均按投影后的 `rewriteItems` 计数，重复命中同一目标只算一次。
- **长度**　合批来源总长上限 40,000。`renderMultiItemPromptPure` 渲染的完整提示词上限 50,000，均按字符串 `length` 计。单条超过合批限制时独占请求，单条提示词超限则保留投影并回退 Program，不拆分。
- **输出估算**　目标 ID 与原文组成紧凑 JSON，含转义和分隔符，按每个 UTF-16 码元 1 token 估算。`maxTokens` 对应 `max_tokens`，附加参数可覆盖，排除优先。DeepSeek 模板过滤 `max_completion_tokens`，其余连接与 `max_completion_tokens` 取最小正值，无正值则不限。只影响合批，不改请求参数。参数解析失败由执行阶段报告并回退。
- **请求诊断**　`diagnostics/fields.js` 从冻结的 API 参数和构造好的请求提取 `configuredMaxTokens`、`requestMaxTokens`、可选的 `requestMaxCompletionTokens` 与 `thinkingMode`。AI 上下文和最近失败按次记录，`summary.aiRequestSettings` 保留最后一次调用的设置。`unset` 表示插件未指定 `max_tokens`，思考模式 `default` 表示未指定开关或强度。仅保留数值与已知枚举，无法据此推断宿主或服务端的最终限制。
- **恢复**　冻结的 API 参数 `maxRetries` 为 0 时禁用恢复。其余情况每个计划组最多恢复一轮，全程共享两次额外调用预算，预读与跨批不重置。空白、空响应、改写 JSON 或条目校验失败时只重发失败条目，沿用原 ID 和范围。明确截断且至少有两条内容、余下预算足两次时，按条目二分，两个子组依次发送，不递归拆分。每次尝试独立计时和记录，整组结束再回退并推进进度。拒答、过滤、仅推理、超时、用户停止和 HTTP 错误不重试。即使同时标记截断也不重发拒答或仅推理的响应。原文定位失配的条目直接回退，不影响同组可恢复的条目。
- **鉴权**　HTTP 401 或 403 会停止同一冻结输入下的后续 AI 调用，包含预读批次。未发送的组记录 `auth_blocked` 并回退程序结果，不增加实际调用数。新一轮重新检查。
- **限流**　`aiProcessing.js` 遇 HTTP 429 时该组失败并回退，不重发。下次请求前按 `Retry-After` 秒数或日期等待，最多 60 秒。无有效时长时，连续 429 依次等待 1、2、4、8 秒，之后保持 8 秒，遇其他结果重置。按冻结输入隔离，跨审核批次只等剩余时间，末组不空等。等待可停止，结束后才开始计算请求超时。

### 7. Shujuku

- V2 按隔离区一次收集，只保留最近 full checkpoint 及后续帧。末帧没有 `headRevision` 时，追加沿用同一隔离区最近的版本。按 Shujuku 2.1.5 的 `getOrderedFrameSheetCheckpointRecords_ACU` 合并旧 `perSheetCheckpoints` 和新 `sheetTimelineEvents`。无时间线的快照先应用，再按 `afterSeq` 穿插日志，同序先处理旧快照，新事件按 `ordinal` 排序。连续行操作在本次回放的私有副本上按表复用有序行索引，每次更新校验行标识和宽度。遇到非行操作、单表检查点或回放结束时按序写回副本并清空索引。连续 SQL 复用内存库，遇到表检查点、结构化操作或回放结束时导出并关闭，异常退出也释放实例。
- 表身份按隔离区解析。单表事件和整表替换唯一命中已有表时沿用其键，后续日志与待生效事件检查跟随重定向。隐藏事件移除同名或显式别名直接命中的全部表。活动表归属不明、隐藏只覆盖关联表的一部分或后续操作需要猜测保留键时，停止扫描和写入。历史帧保留原样。
- 读写按 SQLite 校验的物理列定位，保留源列顺序。Shujuku 按 DDL 位置或表头隐藏的列、入库映射命中隐藏物理名的列均排除。`manual_crud` 的 `writeSet.columnKey` 使用显示表头。每次写入只为本次目标表建立行与可见列索引，逐格复核表、行、列和原值，同一行只生成一次更新。每个隔离区按本次写入的最终值重建 SQLite 快照，允许同批交换唯一值。所有目标隔离区校验通过后才把日志和版本更新写回分支副本。
- Late-V1 只在一次重建内复用列映射和单元格。迁移前重新读取并重建证据，校验冻结目标后生成 V2 checkpoint。在迁移副本上预检整组修改，首次保存仅写迁移。随后按 C-16 校验分支，再应用修改。
- 实时路径只处理登记后新增的日志。收集目标时若无法确认版本连续性，清除本次登记。写入中断与重试见 C-24、P-17。

### 8. 保存

普通聊天修改 → `queueIncrementalChatSave` 绑定聊天身份 → 同一会话内合并/派发 → 调用宿主保存 → 比较同一会话的 integrity。每次派发或重试都重新获取当前上下文，优先调用 `context.saveChat()`，仅在该方法缺失时使用入口注入的 `saveChat`。明确失败时仅在原会话重试一次。卸载时 flush。切换后无法派发的任务记录 `discarded-chat-switch`，已发出但无法核实的回执记 `unconfirmed`。

Program、AI 和回退共用槽位检查。新 Swipe 数组已扩展、槽仍为空时，队列保留消息引用与索引及 Swipe 编号，等宿主填入字符串或含 `mes` 的对象。排队后的派发和重试都复查，flush 也不能强存空槽。异常退出见 [P-06](pitfalls.md#p-06-luker-新-swipe-槽尚未物化)。

## 不可破坏的领域契约

| ID | 契约 | 实现 owner | 回归证据 |
|---|---|---|---|
| C-01 | 分支 key 只能是 `main`、`swipe:<n>` 或 `null`；`null` 不得被当作可写分支 | `chat/messageBranch.js` | `tests/message-branch.mjs`、`tests/host-order.mjs` |
| C-02 | 阶段记录必须 canonical；`aiUnchanged` 只接受合法区间和 `boundary-risk`/`unchanged` | `diff/messageMeta.js` | `tests/unchanged-targets.mjs` |
| C-03 | 阶段来源不可混用；Program 终稿从源文本重算，流式 AI 候选不得落盘 | `chat/cleanse.js`、`aiRewrite/apply.js`、`rules/engine.js` | `tests/streaming-final-text.mjs` |
| C-04 | 一条消息的终稿只能有一个所有者：AI 或 Program；延迟结果按实际提交确认归属，部分目标保留原文也不得重复提交。失败或被取消必须交还 Program，用户已编辑时不得回写 | `aiRewrite/finalization.js`、`host/lifecycleEvents.js` | `tests/finalization.mjs`、`tests/finalization-requests.mjs`、`tests/finalization-progress.mjs` |
| C-05 | 写回前必须校验消息、分支、当前正文和前一阶段；任一不符即 stale | `aiRewrite/apply.js`、`aiRewrite/task.js` | `tests/finalization.mjs`、`tests/boundary-writeback.mjs` |
| C-06 | 用户编辑后自动任务必须 stale；不能只靠宿主尾部追加判断 | `host/lifecycleEvents.js`、`aiRewrite/task.js` | `tests/finalization.mjs`、`tests/finalization-requests.mjs` |
| C-07 | 撤回后跳过普通净化和 AI 改写。用户主动重新净化以当前正文为源，成功写入新阶段后解除当前分支及旧版消息级保护 | `diff/messageMeta.js`、`diff/events.js`、`chat/cleanse.js`、`aiRewrite/targets.js` | `tests/unchanged-targets.mjs`、`tests/manual-rebase.mjs`（部分覆盖，见[缺测区](testing.md#已知缺测区)） |
| C-08 | 保存队列按聊天身份合并与守卫：不同聊天不得互相覆盖或静默丢弃；延迟 Swipe 保存纳入 flush；失败最多重试一次；卸载 flush | `chat/persistence.js` | `tests/persistence.mjs`、`tests/host-order.mjs` |
| C-09 | Luker 新 Swipe 槽未物化时只能写 `mes`，保存要等宿主填充 | `chat/messageBranch.js`、`chat/persistence.js` | `tests/host-order.mjs` |
| C-10 | 增量净化或 AI 写回合并裁剪结果，每次操作最多入队一次。独立调整保留窗口时，裁剪有变化可自行入队 | `chat/cleanse.js`、`aiRewrite/apply.js`、`diff/retention.js` | `tests/incremental-save-count.mjs`（统计宿主保存） |
| C-11 | EJS 模板内容必须跳过；任意完整 `<% ... %>` 都算模板 | `deepClean/contentItems.js`、`deepClean/programProcessing.js` | `tests/deep-clean-summary.mjs` |
| C-12 | Program、AI、Diff 直接使用各自编译器校验过的正则。简易规则统一由 `compileSimpleTargetPattern` 拒绝空匹配。`\|` 和未闭合的 `{` 按字面匹配，`?` 保留可选量词语义 | `rules/engine.js`、`rules/regex.js` | `tests/rules-input.mjs` |
| C-13 | 正则移除 sticky `y` 并补齐 `g`。编译时拒绝匹配空串或在探测文本上产生零宽匹配的规则。运行时仍须跳过零宽替换并标记追踪结果无效 | `rules/regex.js`、`rules/engine.js` | `tests/rules-input.mjs` |
| C-14 | AI 响应必须是单个 JSON 对象，id 数量/未知 id/值类型严格校验；宿主 `[API 错误]` 文本必须识别为格式错误，不得当作改写结果 | `aiRewrite/response.js` | `tests/boundary-writeback.mjs`、`tests/privacy.mjs` |
| C-15 | 深度清理世界书/人设/聊天写前重读并比较完整指纹。Luker 世界书、人设和角色卡在服务端校验旧值后更新指定字段，失败不得回退整份保存或无条件合并。聊天按实际来源复核实时分支或存档，Luker 读写都要求 integrity。深度清理按原格式写回字符串或对象型 Swipe，见 P-09。保存后冲突保留实时编辑并报告需复核 | `deepClean/apply/*` | `tests/deep-clean-write-safety.mjs`、`tests/deep-clean-write-chat.mjs` |
| C-16 | Shujuku V1 迁移只写一次。后续修改和重试均以迁移快照及回执版本为准，重读整分支并复核实时聊天。指纹不符或宿主拒写（400、409）立即停止，其他保存失败最多重试一次。迁移已写入但修改未确认时提示核对，禁止重复迁移 | `deepClean/apply/chat.js`、`shujuku/deepClean/v1.js` | `tests/deep-clean-v1-retry.mjs` |
| C-17 | AI 计划组结果、实际调用与最终写入分开统计。按程序候选判定 AI 是否改动，不依赖审核和保存结果。超限、鉴权跳过和恢复见 P-11。直接应用遇整批写入全失败时中止。停止或异常时按跨批回执汇总，无回执项不得推算为保留原文 | `deepClean/aiProcessing.js`、`deepClean/summary.js`、`deepClean/lifecycle.js` | `tests/deep-clean-execution.mjs`、`tests/deep-clean-summary.mjs`、`tests/deep-clean-view.mjs` |
| C-18 | 初始选择取消或被替换时中止目录请求和助手预检。冻结前核对选择，读取、扫描、批处理、预处理与写入单元之间核对运行归属。每次实际保存前再次检查，包括 V1 迁移、后续修改和重试。旧任务不得开始下一次写入、发布进度、结果或覆盖新工作区 | `deepClean/selection.js`、`deepClean/state.js`、`deepClean/lifecycle.js`、`deepClean/apply/*` | `tests/deep-clean-summary.mjs`、`tests/deep-clean-selection.mjs`、`tests/deep-clean-write-safety.mjs`、`tests/deep-clean-write-lifecycle.mjs`、`tests/deep-clean-v1-retry.mjs` |
| C-19 | 规则集只保存规则和提示词。迁移时移除旧规则集内的生成参数，不把它们转入 API 预设。连接、模型、采样与请求限制随 API 预设管理。具名规则集有改动时显示未保存。自动绑定前先确认保存改动或放弃临时草稿，取消保留现场（P-20）。临时规则保存或非空时新建均另存当前快照。已有规则集存在改动时，新建须先确认保存，取消则保留现场。角色和补全预设分别解绑，按角色、补全预设、全局默认的顺序选择有效规则集 | `settings/migration.js`、`presets/application.js`、`presets/model.js`、`presets/view.js`、`presets/events.js` | `tests/presets.mjs`、`tests/preset-save-state.mjs`，导出见[缺测区](testing.md#已知缺测区) |
| C-20 | 已移除的 TauriTavern、匿名反馈、版本检查、manifest helper 不得重新出现 | 产品边界 | `tests/removed-features.mjs`、`tests/luker-host.mjs` |
| C-21 | Swipe extra 同步只允许镜像或删除 `display_text`，不得覆盖其他扩展的分支字段 | `chat/messageBranch.js` | `tests/message-branch.mjs` |
| C-22 | 用户或角色的渲染通知与 `MESSAGE_UPDATED` 共用延迟调度，渲染通知优先。发送前复核聊天、消息、Swipe、正文和生成身份。过期跳过发送，监听器失败也要释放显示 | `chat/display.js` | `tests/display-notification-identity.mjs` |
| C-23 | 跟随宿主主题时，插件主面板和模态卡必须使用不透明的宿主 tint，不得继承宿主玻璃表面的透明度；`auto` 的强调色、辅助文字和状态色必须向宿主正文色/实色背景收敛，不能假定宿主强调色本身可读；UI 建立后、迁移确认前必须通过共享入口应用持久化主题，modal shell 复用共享 class 接收主题 | 根目录 `index.js`、`src/ui/theme.js`、`styles/foundation.css` | `tests/theme-surfaces.mjs`、`tests/ui-contrast.mjs`、`tests/theme.mjs` |
| C-24 | Shujuku 实时写入失败后等待下一次回调重新校验。已有行写入成功时，中断须报告 `partial`。新登记的回调不能因旧任务失败而丢失 | `shujuku/realtime.js` | `tests/shujuku-realtime.mjs` |
| C-25 | 深度清理 AI 使用冻结的 API 超时 `timeoutMs`。缺少连接、请求失败和超时统一回退，主动停止丢弃当前响应。每个请求必须有独立非空 `generation_id`，空 id 不得调用 `stopGenerationById` | `deepClean/aiProcessing.js`、`aiRewrite/generation.js` | `tests/streaming.mjs`、`tests/ai-transport.mjs`、`tests/deep-clean-execution.mjs` |
| C-26 | 升级内置全局提示词时递增 `aiRewritePromptProtocolVersion` 并保留旧文本。按规范化后的完整文本精确识别，基础版与含默认规则集附加约束的版本分别升级，保留原有约束。未知且未决的自定义提示词只能通过一次性确认迁移，不得静默覆盖 | `settings/defaults.js`、`settings/migration.js`、`presets/model.js`、`presets/builtinPrompt.js` | `tests/ai-prompt.mjs`、`tests/builtin-preset.mjs` |
| C-27 | 内置默认预设固定名为 `默认规则集`；新安装迁移激活它，补建时不替换已有规则列表，字段迁移见 C-19、C-26；删除/重命名入口必须拒绝该名称；缺失时补建并在其仍为 active 时恢复规则 | `presets/builtin.js`、`settings/migration.js`、`presets/events.js` | `tests/builtin-preset.mjs` |
| C-28 | 使用助手的后台 AI 和深度清理请求须具备 `generateRaw` 与 `stopGenerationById`，静默运行并使用独立非空 generation ID。取消只在传输层按 ID 停止一次。插件后台停止事件不得清除宿主主流式状态。Luker 不探测也不等待助手 | `aiRewrite/generation.js`、`integrations/tavernHelper.js`、`host/lifecycleEvents.js` | `tests/ai-transport.mjs`、`tests/sillytavern-lifecycle.mjs`、`tests/tavern-helper-boundary.mjs` |

## 共享工具与 canonical 入口

| 需求 | 使用 | 不要重复实现 |
|---|---|---|
| record 判断/JSON 克隆/ID | `src/util/primitives.js` 的 `isRecord`、`cloneJson`、`createId` | 手写 `typeof === 'object'` 判断或 `JSON.parse(JSON.stringify())` |
| 正则转义 | `src/util/regex.js` 的 `escapeRegExp` | 复制转义表 |
| HTML 转义 | `src/ui/html.js` 的 `safeHtml`，需保留数字 0 时先转成字符串 | 各模块自写 replace 链 |
| 句子边界 | `src/text/sentences.js` 的 `splitTextRangeIntoSentences` | 另起 `Intl.Segmenter` 或局部切句 |
| 变量块 | `src/text/variableUpdates.js` | 新写 `<UpdateVariable>` 正则 |
| 宿主对象 | `src/host/appContext.js`、`context.js`；TavernHelper 全局对象经 `integrations/tavernHelper.js` | 直接 import 宿主文件、在功能层散查 TavernHelper |
| 输入框手动 AI 改写 | `src/aiRewrite/composerButton.js` | 新写请求、共享 `#qr--bar`、删除非 canonical 外部脚本 |
| 弹窗 | `src/ui/modal.js` | 自己设置 `display:flex`、监听 Esc、锁定滚动；独立导览图层沿用 `ui/tour.js` 的 Escape 协调，不重复接管 |
| 弹层根节点视觉层级 | `styles/foundation.css` 的 overlay-root 规则 | 在功能样式或移动端媒体查询中覆盖根节点 `z-index`；工作区内部层级仍可局部管理 |
| 普通通知/确认 | `src/ui/notifications.js`，带终止按钮的常驻 AI 进度由 `src/aiRewrite/status.js` 管理 | 裸 `confirm`/`alert`（永久存盘失败提示除外） |
| 规则执行 | `src/rules/engine.js` | 复制替换循环或自写 simpleregex |
| 差异算法 | `src/diff/compare.js` | 手写 LCS/HTML diff |
| 预设序列化 | `src/presets/model.js` | 自写规则集配置归一 |
| 深度清理 HTTP/CAS | `src/deepClean/apply/io.js` | 自写 header、stableStringify |
| Shujuku 证据分类 | `src/shujuku/storageEvidence.js` | 凭字段猜 V1/V2 |
| 测试宿主 | `tests/helpers/host.mjs` | 每个测试复制一套 fake settings/chat |

### 已知兼容别名和重复

- `src/diff/compare.js` 的 `escapeHtml` 只是 `safeHtml` 的本地别名；新代码用 `ui/html.js`。
- `src/presets/model.js` 的 `deepClone` 是 `cloneJson` 的兼容别名。
- `src/aiRewrite/matching.js` 的 `escapeRegExp` 是兼容再导出。
- `src/deepClean/apply/io.js` 再导出 `isRecord`/`cloneJson`，供 apply 层使用；新代码优先直接从 `util/primitives.js` 导入。

## 风险热点

先从[修改导航](#修改导航)定位契约与回归，再按[陷阱索引](pitfalls.md#陷阱索引)查失败模式。改动 AI 边界时跑全套边界测试并核对源文本不变（P-14）。宿主流式处理器只在宿主层安装，UI 不重复挂载。涉及真实存档、宿主时序或多种保护范围叠加时，先查[已知缺测区](testing.md#已知缺测区)。
