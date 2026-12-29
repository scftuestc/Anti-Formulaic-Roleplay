# 当前架构与领域契约

> 类型：手册 | 状态：current | 最后核对：2026-12-30 | 适用：本文所在分支

按[修改导航](#修改导航)查 owner、陷阱、契约和测试。以源码与可执行测试为准。

## 修改导航

| 要改什么 | owner / 就近说明 | 相关契约与陷阱 | 必跑测试（均在 `tests/`） |
|---|---|---|---|
| 规则语法/替换 | `rules/engine.js`、`regex.js`、`model.js`、`events.js` | C-12～C-13，P-13、P-18 | `rules-input`、`util-primitives`、`diff-related-rules` |
| 规则卡片、批量操作、编辑与搜索 | `rules/state.js`、`view.js`、`inspection.js`、`batch.js`、`editorView.js`、`replacementEditor.js`、`events.js`、`subruleEvents.js`、`search.js`、主页见 `styles/home.css`，编辑、搜索、转移与导入弹窗见 `styles/ruleEditor.css`，最近回复检查见 `aiRewrite/targets.js` | C-12、C-13、C-19，P-24 | `rules-editor`、`rules-batch`、`rules-search`、`rules-focus`、`rules-input`、`preset-save-state`、`diff-related-rules` |
| 范围标签/正文保护 | `scope/model.js`、`scope/inspection.js`、`rules/engine.js`、`aiRewrite/matching.js`、`commentProtection.js`、`aiRewrite/planning.js`、`deepClean/aiPlanning.js`、`scope/events.js`、`scope/view.js`、`styles/clean.css`、`dom/protection.js`、`ui/personaProtection.js` | P-29、P-30、[缺测区](testing.md#已知缺测区) | `finalization`、`scope-tags`、`scope-inspection`、`rules-input`、`rewrite-targets`、`deep-clean-planning`、`composer-input`、`diff-button-live` |
| 句子切分/AI 目标 | `text/sentences.js`、`text/replacements.js`、`aiRewrite/matching.js`、`aiRewrite/targetRanges.js` | C-05；P-14 | `text-sentences`、`util-primitives`、`manual-*`、`rewrite-targets`、`boundary-*` |
| AI Prompt/响应协议 | `aiRewrite/planning.js`、`response.js`、`requestOptions.js`，默认全局提示词在 `settings/defaults.js`，默认规则集附加约束在 `presets/builtinPrompt.js` | C-14、C-26 | `request-options`、`boundary-writeback`、`privacy`、`ai-prompt`、`builtin-preset`、`deep-clean-planning`、`deep-clean-execution`、`deep-clean-projection`、`deep-clean-recovery` |
| 宿主识别、生成与模型列表 | `integrations/luker.js`、`tavernHelper.js`、`aiRewrite/generation.js`、`isolatedRequest.js`、`nativeResponse.js`、`modelList.js`、`connectionTest.js` | [硬边界](#硬边界) 6，C-25、C-28，P-21、P-23 | `luker-host`、`ai-model-list`、`tavern-helper-boundary`、`streaming`、`ai-transport*`、`sillytavern-lifecycle` |
| 供应商、请求参数与 API 预设 | `aiRewrite/providers.js`、`providerOptions.js`、`requestOptions.js`、`apiPresets.js`、`settingsEvents.js`、`connectionEvents.js`、`connectionView.js`、`apiPresetEvents.js`、`samplingPreview.js` | [供应商与请求参数](#供应商与请求参数)，C-19、C-25 | `request-*`、`ai-settings`、`ai-provider-controls`、`ai-model-list`、`ai-markup`、`ai-transport` |
| 输入框按钮/旧脚本维护 | `aiRewrite/composerButton.js`、`diff/tracking.js`、`integrations/legacyMaintenance.js`、`src/events.js` | [硬边界](#硬边界) 9，P-23 | `composer-button`、`legacy-maintenance`、`event-bindings`、`tavern-helper-boundary`、`boot-guard` |
| AI 回抄/边界 | `aiRewrite/boundary*.js`、`narrationCopies.js`、`adjacentContinuation.js` | C-05、C-14；P-14 | `boundary-dialogue`、`boundary-writeback`、`manual-boundary`、`narration-copies`、`adjacent-continuation` |
| 流式视觉预览 | `host/streaming.js`、`host/generationLifecycle.js`、`rules/engine.js`、`dom/streaming.js` | C-03、C-28，P-01 | `streaming-final-text`、`sillytavern-lifecycle`、`finalization` |
| AI 终稿/取消/写回保存 | `aiRewrite/runtime.js`、`targets.js`、`execution.js`、`finalization.js`、`task.js`、`apply.js`、`host/lifecycleEvents.js`、`host/messageEvents.js`、`chat/cleanse.js` | C-03～C-06、C-10、C-28，P-01～P-04、P-07、P-23 | `finalization*`、`streaming-final-text`、`incremental-save-count`、`streaming`、`ai-transport-cancellation`、`manual-*`、`sillytavern-lifecycle` |
| 消息/Swipe | `chat/messageBranch.js`、`chat/display.js`、`host/lifecycleEvents.js`、`host/messageEvents.js` | C-01、C-05、C-09、C-21、C-22，P-03、P-06 | `message-branch`、`host-order`、`finalization`、`manual-*`、`display-notification-identity`、`diff-button-live`、`event-bindings` |
| 消息栏透视按钮 | `diff/view.js`、`tracking.js`、`bottomEntryPlacement.js`、`dom/observer.js`、`dom/message.js`、`host/lifecycleEvents.js`、`host/messageEvents.js`、`styles/diff.css` | P-22、P-25、P-27 | `diff-button-live`、`display-notification-identity` |
| 聊天保存 | `host/context.js`、`chat/persistence.js`、`host/lifecycleEvents.js` | C-08～C-10；P-05～P-08 | `persistence`、`incremental-save-count`、`host-order` |
| Difference/撤回 | `diff/events.js`、`viewer.js`、`navigation.js`、`relatedView.js`、`messageMeta.js`、`state.js`、`sourceFilter.js`、`compare.js`、`sentenceBlocks.js`、`search.js`、`ui/searchInput.js`、`background.js`、`renderCache.js`、`relatedRules.js`、`retention.js` | C-02、C-07、C-10、C-29，P-07、P-15 | `diff-*`、`finalization`、`unchanged-targets`、`manual-*`、`incremental-save-count` |
| 深度清理 | `deepClean/lifecycle.js`、`batches.js`、`aiProcessing.js`、`aiRequest.js`、`summary.js`，资源选择见 `selectionEvents.js`、`selection.js`、`view.js` 和 `ui/searchInput.js`，工作区样式见 `styles/deepClean.css`，其他入口见[模块所有权](#深度清理与-shujuku) | C-11、C-15～C-18、C-25、C-28，P-09～P-12、P-21、P-23、P-28 | `deep-clean-*`、`world-info-editor`、`streaming`、`ai-transport*`、`diagnostics-deep-clean` |
| Shujuku | `shujuku/storageEvidence.js`、`realtime.js`、`columnVisibility.js`、`shujuku/deepClean/replay.js`、`logReplay.js`、`sheetIdentity.js`、`v1Replay.js`、`v1.js`，SQL 与迁移见[模块所有权](#深度清理与-shujuku) | C-16、C-24，P-10、P-17 | `deep-clean-v1-retry`、`shujuku-realtime*`、`shujuku-replay*` |
| 启动/设置迁移 | 根目录 `index.js`、`host/bootGuard.js`、`extensionIdentity.js`、`settings/defaults.js`、`migration.js` | C-23、C-26、C-27，[兼容规则](development.md#设置与持久数据兼容) | `boot-guard`、`settings-cleanup`、`request-options`、`ai-prompt`、`builtin-preset`、`theme` |
| 世界书编辑器写后同步 | 根目录 `index.js`、`host/worldInfoEditor.js`、`deepClean/apply/worldBook.js` | C-15、P-09，[硬边界](#硬边界) 1、7 | `world-info-editor`、`deep-clean-write-safety`、`deep-clean-write-lifecycle` |
| 规则集与自动绑定 | `presets/application.js`、`model.js`、`bindings.js`、`state.js`、`builtin.js`、`view.js`、`events.js`、`draft.js`、`importExport.js`、`aiRewrite/promptEditor.js` | C-19、C-27，P-20 | `presets`、`builtin-preset`、`preset-*`、`event-bindings`、`ai-settings` |
| 诊断/隐私 | `src/log.js`、`aiRewrite/logTime.js`、`debug.js`、`communicationMonitor.js`、`chat/cleanse.js`、`deepClean/diagnostics.js`、`diagnostics/runtimeLogView.js`、`diagnostics/view.js`、`logView.js`、`requestView.js`、`records.js`、`events.js`、`styles/diagnostics.css`、`diagnostics/clipboard.js`、`diagnostics/export.js` | [硬边界](#硬边界) 6、10 | `privacy`、`log-time`、`luker-host`、`diagnostics-*` |
| 已删除功能防回归 | [产品边界](development.md#产品边界与隐私) | C-20，P-16 | `removed-features`、`luker-host` |
| 共享工具 | `util/primitives.js`、`regex.js`、`ui/html.js` | [共享入口](#共享工具与-canonical-入口) | `util-primitives` |
| UI 弹窗/字号/主题 | `ui/modal.js`、`inlineHelp.js`、`shell.js`、`tools.js`、`notifications.js`、`theme.js`、`fontScale.js`、样式入口 `style.css`，共享层级、复选框定位、控件和预设栏见 `styles/foundation.css` | C-23、P-26，P-19（仅相关事件时） | `ui-markup`、`ai-markup`、`ui-layers`、`ui-flows`、`event-bindings`、`ui-contrast`、`ui-motion`、`font-scale`、`theme-surfaces`、`theme`、`rules-focus` |
| 界面导览 | `ui/tour.js`、`ui/tourContent.js`、`ui/shell.js`、深度清理动态视图 | C-23；P-19（仅相关事件时） | `guided-tour`、`ui-flows`、`ui-layers`、`theme` |
| 测试宿主与异步工具 | `tests/helpers/host.mjs`、`globals.mjs`、`async.mjs` | [隔离与等待](testing.md#新增测试规范) | `host-fixtures`，再跑受影响的用例 |
| 开发文档 | [文档地图](README.md#文档地图) | [校验范围](README.md#校验) | `docs-integrity` |

模块默认相对 `src/`，同格省略目录的文件沿用前一个目录。测试名对应 `tests/<名称>.mjs`，末尾 `*` 表示同前缀全部文件。按编号查[陷阱索引](pitfalls.md#陷阱索引)和[领域契约](#不可破坏的领域契约)。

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
 规则执行     AI 编排/传输   改写/写入/保存  阶段记录/透视   扫描/Review/写入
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
| `index.js` | 组合根，注入宿主并按[启动流程](#1-启动)装配扩展 | 无导出；由 manifest 加载 |
| `src/events.js` | 顶层 UI 事件 binder 的组合根 | `bindEvents` |
| `src/host/appContext.js` | 保存 `index.js` 注入的宿主引用，供功能层读取 | `initAppContext`、`getAppContext`、`getCurrentChatMetadata` |
| `src/host/worldInfoEditor.js` | 写后同步世界书缓存、旧对象与编辑器，保护本地草稿（P-09） | `createWorldInfoCacheSynchronizer` |
| `src/host/extensionIdentity.js` | 从模块地址解析扩展标识和模板目录 | `resolveExtensionIdentity` |
| `src/integrations/luker.js` | 识别 `Luker.getContext`。弹窗栈临时接入已有返回回调，仅消费插件返回 | `isLukerHost`、`getHostRuntimeLabel`、`bindLukerBackHandler` |
| `src/integrations/tavernHelper.js` | 统一发现 TavernHelper，按能力即时检查或等待就绪（默认超时 2 秒）。Luker 直接返回空值 | `getTavernHelperGlobalApi`、`getTavernHelperGenerationApi`、`getTavernHelperModelApi`、`getTavernHelperScriptApi`、`waitForTavernHelper*Api` |
| `src/integrations/legacyMaintenance.js` | 用户确认后等待酒馆助手读写接口。按更新回调收到的最新脚本树递归清理，写后重读并报告残留或无法核实（P-23） | `requestLegacyComposerButtonCleanup` |
| `src/integrations/baiBai.js`、`loreFrame.js`、`mvu.js` | 检测柏宝箱、LoreFrame 和 MVU 的集成信号 | `isBaiBaiToolkitInstalled`、`isLoreFrameInstalled`、`getMvuIntegrationSignal` |
| `src/host/context.js` | 读取宿主上下文、聊天/角色/补全预设身份 | `getSillyTavernContextSnapshot`、`getCurrentChatIdentity`、`getCurrentCharacterContext` |
| `src/host/generationLifecycle.js` | 管理生成 ID、消息绑定、请求归属、终稿去重、取消和内部写回确认。绑定时排除 `is_user` 为真或 `role` 为 `user` 的消息 | `GenerationLifecycleRegistry`、`startGeneration`、`bindMessage`、`claimRequest`、`markFinalSource` |
| `src/host/lifecycleEvents.js` | 生成、消息、Swipe、渲染、切聊与卸载路由。同一事件源只绑定一次，渲染后仅投影 Diff 按钮 | `initRealtimeInterceptor`、`bindHostLifecycleEvents` |
| `src/host/messageEvents.js` | 处理消息接收、编辑失效与渲染后按钮投影。终稿绑定消息，去重后决定交给 AI 或程序清理 | `onMessageReceived`、`onMessageEdited`、`projectDiffButtonFromPayload`、`finalizeGenerationMessage` |
| `src/host/streaming.js` | 包装宿主 `streamingProcessor`，合并同帧视觉预览并转交终稿 | `handleStreamingToken`、`injectDiffButtonsStreamingSafe`、内部 processor 补丁 |
| `src/host/streamingState.js` | 生成开始到终稿或结束的状态标记，仅由宿主生命周期事件维护 | `streamingRuntimeState` |
| `src/dom/streaming.js` | 用宿主格式化器绘制已计算的预览帧 | `renderStreamingProgram` |
| `src/host/bootGuard.js` | 可重试的 `idle → booting → ready` 启动状态机 | `createBootGuard` |
| `src/settings/defaults.js` | 设置命名空间、默认值、AI 采样与请求限制归一、内置提示词迁移识别与协议版本 | `extensionName`、`defaultSettings`、`defaultAiRewriteSettings`、`normalizeAiGenerationSettings` |
| `src/settings/migration.js` | 旧命名空间导入后由迁移流程统一修复设置形状，绑定清理由 `presets/bindings.js` 负责 | `ensureSettingsShape`、`migrateOldData` |
| `src/log.js` | 按日志级别输出到控制台，调用方负责脱敏 | `logger` |

### 规则与文本

| 路径 | 职责 | 关键入口 |
|---|---|---|
| `src/rules/state.js` | 管理程序与流式处理器缓存、规则编辑状态。文本、简易、正则规则共用 `processorsDirty`，下次使用时同时重建两套处理器 | `programRuntimeState`、`rulesUiState`、`markProcessorsDirty`、`markRulesDataDirty` |
| `src/rules/engine.js` | Program/流式临时替换的唯一执行器：编译 processor、范围标签、替换候选、追踪范围 | `buildProcessors`、`applyScopedReplacements`、`applyScopedReplacementsWithTrackedRanges`、`applyStreamingProgram` |
| `src/rules/regex.js` | 正则与简易通配编译，规则计数、AI 和 Diff 共用非空匹配遍历 | `compileRegexTarget`、`iterateRuleMatches`、`validateRegexTargetInput`、`buildSimpleWildcardPattern` |
| `src/rules/model.js` | 规则输入文案解析、旧字段迁移、启用风险、启用 AI 子规则计数 | `parseInputToWords`、`normalizeRuleActivationSafety`、`countEnabledAiSubRules` |
| `src/rules/inspection.js` | 本地样例复用程序编译、非空遍历、占位保护和候选解析。最近回复按可编辑范围逐条检查，结果只含定位与原因 | `testRuleSample`、`inspectProgramRules` |
| `src/rules/view.js` | 卡片与开启计数、风险、展示排序、联合命中。折叠优先展示首条已开启规则的备注，展开保持原编号 | `renderRuleGrid`、`toggleRulePreview`、`getRuleReplacementPreviewText`、`formatAiRuleStatus`、`formatAiRuleInspection`、`showRuleReport`、`applyRuleDisplaySort`、`syncBatchSelectionUi`、`applyRuleEnabledStateToDom`、`focusLatestRuleCard` |
| `src/rules/batch.js` | 按原始索引读批选，管理实际反序、启停确认、批量删除和跨规则集复制或移动。启停仅在需要风险确认时创建快照并在确认后复核 | `bindRuleBatchEvents` |
| `src/rules/editorView.js`、`events.js` | 规则组草稿、来源复核、保存与焦点。编辑返回路径只记录模式，区分搜索中的组、单条与改写明细 | `openEditModal`、`openSingleRuleModal`、`renderSubRulesToModal`、`bindRuleEvents` |
| `src/rules/subruleEvents.js` | 子规则校验、模式切换、样例与提交。直接编辑仍调用规则组的保存入口 | `bindSubRuleEvents` |
| `src/rules/replacementEditor.js` | 正则替换候选的识别、编辑、索引与未提交输入 | `setSingleRuleReplacementEditor`、`getSingleRuleReplacementValues`、`hasPendingRegexReplacementInput` |
| `src/rules/search.js` | 组名命中只显示一个组入口，独立命中的规则按原编号列出。叠加筛选后只列符合条件的规则。中文选词不提交查询，编辑返回保留查询和筛选 | `bindRuleSearchEvents`、`openRuleSearchModal`、`closeRuleSearchModal` |
| `src/text/sentences.js` | AI 与 Diff 共用的句子切分。显示分块另见 `diff/sentenceBlocks.js` | `splitTextRangeIntoSentences` |
| `src/text/replacements.js` | 按原文坐标校验非空区间，筛除冲突并一次拼接。仅选中有效区间后才取回退值 | `isValidTextRange`、`applyTextReplacements` |
| `src/text/variableUpdates.js` | `<UpdateVariable>` 范围收集与剔除 | `collectVariableUpdateRanges`、`omitVariableUpdates` |
| `src/scope/events.js` | 标签与分组编辑、保存、手动恢复内置项。模式切换与删除复核确认对象，合并项一并校验后保存 | `bindScopeEvents`、`persistScopeTags`、`persistGroups` |
| `src/scope/view.js` | 渲染标签、分组和只读检查报告，管理编辑器打开和重置 | `showScopeInspection`、`renderScopePage`、`openScopeTagEditor`、`resetScopeTagEditor`、`closeScopeTagsModal` |
| `src/scope/model.js` | Program 与 AI 共用标签边界。按名称由内向外配对，保留标记，孤立标记不影响后文。含内置标签与 COT/MVU 判定 | `getScopeTagRows`、`parseScopeTagInput`、`mergeScopeTagsWithBuiltins`、`resolveScopeRanges` |
| `src/scope/inspection.js` | 只检查当前分支的最近助手回复，复用程序计数、AI 正文分段、可编辑区和规则匹配，返回标签与命中摘要。不得执行替换、抽取候选、返回正文、写入或请求模型 | `inspectLatestScope`、`getScopeConflict` |

### AI 改写

| 路径 | 职责 | 关键入口 |
|---|---|---|
| `src/aiRewrite/index.js` | AI 子系统的公开门面 | runtime/task/debug 的稳定 API |
| `src/aiRewrite/state.js` | 调度、运行、待写入的任务与已编辑消息标记 | `aiRewriteState` |
| `src/aiRewrite/runtime.js` | 自动/手动任务调度、去重与取消、流式提前请求、终稿事件转交 | `markAiRewriteFinalCleanseReady`、`requestManualAiRewriteForMessage`、`scheduleAiRewriteForMessage`、`cancelAiRewriteTask` |
| `src/aiRewrite/targets.js` | 自动与手动改写候选、冻结消息与分支身份、确认及查询活动目标。最近回复检查复用手动取文和范围，仅返回状态与命中统计，不抽取回退候选、不调度请求 | `buildAiRewriteTaskCheck`、`inspectLatestAiRuleHits`、`validateAiRewriteMessageTarget`、`hasInvalidAiRewriteTarget` |
| `src/aiRewrite/task.js` | 采集配置和编辑标记，核对能力、身份、正文与手动尾部。工具栏仅校验设置，实际任务和主动检查另核对宿主能力 | `snapshotAiRewriteTaskSettings`、`getAiSettingsIssue`、`getAiConfigIssue`、`getTaskFreshnessIssue`、`resolveManualProgramTail` |
| `src/aiRewrite/matching.js` | AI 规则编译、XML 范围、变量/注释/代码保护、命中与请求项组装。按组和子规则索引去重，区分同一目标内命中区间重叠与分离 | `collectAiMatches`、`buildRewriteItems`、`getMultiRuleTargets`、`resolveRewriteTrackedRanges` |
| `src/aiRewrite/targetRanges.js` | 在可编辑范围内扩展句子、定位目标，将程序替换后的命中投影到新句子并合并重叠目标 | `collectRewriteTargets`、`resolveTargetRanges`、`materializeProjectedRewriteItems` |
| `src/aiRewrite/planning.js` | 上下文窗口与 `locked_context`。规则表只收集非空改写要求，不附带本地候选和回退值。按目标和规则生成 `rewrite_matches`，仅展开模板占位符，示例用首个真实 ID 并列全量 ID | `collectPromptProtectedRanges`、`projectBodyRequestSource`、`groupRewriteItemsByPrompt`、`renderPrompt`、`renderMultiItemPromptPure` |
| `src/aiRewrite/commentProtection.js` | 匹配、提示词和写回共用的注释区间及遮蔽逻辑 | `collectXmlCommentRanges`、`maskXmlCommentRanges` |
| `src/aiRewrite/status.js` | 进度显示实际多规则目标数和重叠数。关闭只隐藏，终止仅针对当前任务。Luker 卡片更新保留最小化状态与位置 | `showAiRewriteProgress`、`notifyAiRewriteStatus`、`clearAiRewriteStatusToast` |
| `src/aiRewrite/execution.js` | 普通消息分组、超时、取消、边界纠正。重试保留已成功组，跳过协议错误 | `executeAiRewriteRequests`、`cancelActiveAiRewriteRequest` |
| `src/aiRewrite/generation.js` | 改写请求编排、传输选择和按 ID 取消，深度清理复用底层调用 | `buildAiRequestParameters`、`getAiRewriteTransport`、`requestAiRewrite`、`callAiRewriteGenerateRaw` |
| `src/aiRewrite/samplingPreview.js` | 预览过滤后的采样、输出上限、思考档位或预算，显示配置错误，不发请求 | `formatAiSamplingPreview` |
| `src/aiRewrite/responseDiagnostics.js` | 提取响应类型、结束原因、长度与用量，排除正文和推理 | `collectAiResponseDiagnostics`、`projectAiResponseDiagnostics` |
| `src/aiRewrite/nativeResponse.js` | 解析 Gemini 候选和 Anthropic 内容块，将原生结束原因及用量映射到共享诊断，只返回可见文字 | `readGeminiResponsePart`、`readClaudeResponsePart` |
| `src/aiRewrite/deepSeek.js` | 官方模板的思考、输出和采样约束。原生由 Luker 转换，兼容路径用附加参数 | `applyDeepSeekOptions` |
| `src/aiRewrite/providerOptions.js` | 模板参数过滤、原生来源和输出上限转换。自定义匹配只复用兼容参数策略 | `applyProviderOptions` |
| `src/aiRewrite/customProfile.js` | 自定义参数策略与上限。默认通用，匹配用模型名副本，第三方格式手选，硅基流动保留路径 | `customProfileId`、`resolveCustomProfile`、`applyCustomThinking`、`applyCustomLimit` |
| `src/aiRewrite/isolatedRequest.js` | quiet chat-completions 代理、SSE 处理和 Luker 的自定义及供应商模型列表 | `hasRuleRouter`、`requestAiRewriteViaProxy`、`requestAiModelListViaProxy` |
| `src/aiRewrite/providers.js` | 供应商分组、站点、模型和凭据校验、连接快照。预设按 ID 读取。DeepSeek 默认关闭思考，使用 JSON Object | `aiProviderGroups`、`getAiProvider`、`getAiProviderIssue`、`getAiCredentialIssue`、`resolveAiEndpoint`、`snapshotAiConnection` |
| `src/aiRewrite/vertex.js` | Vertex AI 鉴权、项目和区域校验及官方端点派生 | `vertexSettings`、`getVertexIssue`、`vertexOrigin`、`vertexEndpoint` |
| `src/aiRewrite/siliconFlow.js` | 硅基流动思考开关、强度和预算互斥、采样范围及 JSON 回退 | `siliconFlowThinking`、`applySiliconFlowOptions`、`siliconFlowPromptOnly` |
| `src/aiRewrite/glm.js` | GLM 思考开关、强度、JSON 能力及采样限制 | `glmThinking`、`glmThinkingPreview`、`glmJsonOutput`、`applyGlmOptions` |
| `src/aiRewrite/qwen.js` | 百炼工作空间域名、QwenCloud 地域、千问思考开关、有效强度、预算互斥及思考时的 JSON 兼容策略 | `bailianWorkspaceUrl`、`qwenThinking`、`applyQwenOptions` |
| `src/aiRewrite/geminiThinking.js` | Gemini 型号档位、原生预算或强度、兼容协议映射和请求诊断读取 | `geminiThinking`、`applyGeminiThinking`、`readGeminiThinkingMode` |
| `src/aiRewrite/thinking.js` | 根据宿主和模型提供思考档位，按 OpenAI 对话模型限制强度，映射 Claude 自适应强度或预算。预设保留跨宿主档位，请求只用当前支持的值 | `getThinkingOptions`、`applyClaudeThinking` |
| `src/aiRewrite/settingsEvents.js` | 协调配置写入、改写范围、数值、参数帮助与保存提示 | `bindAiSettingsEvents`、`updateAiRewriteSetting`、`syncAiRewriteSettingsUi` |
| `src/aiRewrite/connectionEvents.js`、`connectionView.js` | 供应商、站点、凭据、模型与请求参数表单。清空已有连接输入前确认，成功切换退出当前 API 预设 | `bindConnectionEvents`、`applyConnectionChange`、`syncConnectionUi`、`syncRequestOptionsValidation` |
| `src/aiRewrite/promptEditor.js` | 规则集提示词、恢复默认与全屏草稿。应用前核对当前规则集和原提示词 | `bindPromptEditor` |
| `src/aiRewrite/connectionTest.js` | 测试连接的确认、固定示例、超时和状态隔离。复用生成路由和响应校验（C-28） | `bindConnectionTest` |
| `src/aiRewrite/modelList.js` | 模型列表与手填。按序号、连接和 Vertex 身份过滤迟到响应。切换 API 预设使旧请求失效 | `runAiModelsHealthCheck`、`resetAiApiCheckState`、`syncAiModelControl` |
| `src/aiRewrite/apiPresetEvents.js` | API 预设增删改与选择，异步确认后复核设置、当前选择、目标和连接草稿 | `bindAiApiPresetEvents`、`syncAiApiPresetSelect` |
| `src/aiRewrite/apiPresets.js` | API 预设与模型列表归一、切换确认与独立保存状态提示（C-19） | `normalizeAiApiPresetEntry`、`normalizeAiModelOptions`、`syncAiApiPresetLabel` |
| `src/aiRewrite/requestOptions.js` | 附加/排除参数、YAML/JSON、原型污染防护和实际输出上限 | `parseAiRequestOptions`、`getAiRequestLimits` |
| `src/aiRewrite/response.js` | 严格 JSON 响应协议；识别宿主 `[API 错误]` 文本，不把错误当改写结果 | `parseAiResponse`、`validateAiRewriteResponse` |
| `src/aiRewrite/finalization.js` | 终稿归属、延迟提交、失败与取消时的 Program 回退。需要新请求时交回调度层 | `resolveAiRewriteFinalCleanse`、`finishAiRewriteRequest`、`failAiRewriteRequest` |
| `src/aiRewrite/apply.js` | 合成 AI/fallback 文本、重跑 Program、保留手写尾部、边界修剪、元数据与消息原子提交 | `applyAcceptedRewrites`、`applyProgramFallbackRewrites` |
| `src/aiRewrite/boundaryDialogue.js`、`boundaryCompletion.js`、`narrationCopies.js`、`adjacentContinuation.js`、`boundaryRepair.js` | 回抄边界防护、锚定补全、二次纠正请求 | 各模块 `trim*` / `repair*` 入口 |
| `src/aiRewrite/composerButton.js` | 两宿主共用原生按钮。`send_form` 出现后观察表单子树及各级祖先的直接子节点，兼容整个输入区重建。点击时用 `isRewriteEligibleMessage` 选择最近的助手回复，按标志和角色跳过用户和系统消息 | `syncComposerButton`、`updateComposerButtonSetting`、`requestLatestMessageRewrite` |
| `src/aiRewrite/debug.js`、`communicationMonitor.js` | 最近 60 条日志与 160 条关键事件按时间和同毫秒序号去重，旧记录用时间、阶段和详情。可分享事件的阶段和来源使用独立允许列表。清除时作废待写日志，删除失败须报告并清空页面缓存。两类 AI 通信各留最近 10 条，按来源清除时拒绝迟到记录，不取消改写（硬边界 10） | `recordAiRewriteDebug`、`clearAiRewriteDebugLog`、`formatAiCommunicationRecords`、`getAiCommunicationExportRecords` |
| `src/diagnostics/runtimeLogView.js` | 运行日志按任务展示，组内最新在前。保存事件独立显示，无法归属的事件不推断楼层。筛选只改变可见步骤，复制和导出的范围与顺序不变 | `groupDebugDisplayEvents`、`formatDebugDisplayEvents`、`renderRuntimeEvents`、`refreshMountedDebugDisplay` |
| `src/aiRewrite/logTime.js` | 按设备时区展示时间，保留原始时间戳 | `formatLocalLogTime` |

### 聊天、差异与保存

| 路径 | 职责 | 关键入口 |
|---|---|---|
| `src/chat/cleanse.js` | 普通消息终稿改写、全局维护、Diff 按钮前置。增量和手动路径共用 `commitProgramCleanse`，按消息提交返回的分支键写入阶段 | `cleanseMessageDataAtIndex`、`performIncrementalCleanse`、`performGlobalChatMaintenance` |
| `src/chat/messageBranch.js` | 分支 key 解析、消息/Swipe 原子写入、Swipe extra 的 `display_text` 镜像 | `getMessageDiffBranchKey`、`commitCurrentMessageText`、`syncCurrentSwipeExtra` |
| `src/chat/persistence.js` | 增量保存队列、合并、身份守卫、单次重试、integrity 观测、卸载 flush | `queueIncrementalChatSave`、`queueIncrementalChatSaveAfterHostSwipeSlot`、`flushIncrementalChatSave` |
| `src/chat/display.js` | 宿主消息 DOM 刷新、扩展兼容补偿和延迟渲染/更新通知的身份复核 | `refreshMessageDisplay` |
| `src/diff/messageMeta.js` | 每分支阶段记录、canonical 校验、`aiUnchanged`、裁剪、旧元数据迁移 | `getMessageDiffMeta`、`writeMessageDiffProgram`、`writeMessageDiffAiStage`、`pruneChatDiffMetadata` |
| `src/diff/state.js`、`events.js` | 查看器状态、阶段选择与筛选重置，菜单、撤回、重新改写和手动 AI | `getDiffComparisonForMessage`、`resetDiffSourceFilter`、`closeDiffViewer`、`refreshDiffViewer`、`bindDiffEvents`、`recleanseDiffMessageAtIndex` |
| `src/diff/viewer.js` | 弹窗与比较任务生命周期、缓存复用、过期结果复核和渲染 | `bindDiffViewer` |
| `src/diff/navigation.js` | 导航和来源统计共享本次可见改动列表。搜索计数直接使用本次命中标记数量 | `bindDiffNavigation` |
| `src/diff/relatedView.js` | 将选中改动转成查找条件，展示候选并打开对应规则 | `bindDiffRelatedEvents`、`syncDiffRelatedModeState` |
| `src/diff/compare.js` | Myers diff、差异渲染、未修改目标投影 | `getTextDiffOperations`、`renderDiffDocument` |
| `src/diff/sentenceBlocks.js` | 仅用于显示的逐句/段落切块与引号边界，不改变 AI 目标句语义 | `splitDisplayIntoSentenceUnits`、`splitDisplayIntoParagraphUnits` |
| `src/diff/search.js` | 正文搜索、命中时还原 UTF-16 偏移。每次查询复用同一个 Range，逆序标记后按正文顺序导航 | `findSearchHitMarks`、`clearSearchMarks`、`clearSearchState` |
| `src/diff/sourceFilter.js` | 按传入的来源集合归一程序、AI 和手改，`null` 表示未筛选，空数组表示不显示任何来源。查看器与后台比较共享判断 | `getVisibleDiffSections`、`isDiffSectionVisible`、`sameVisibleSections` |
| `src/diff/background.js`、`worker.js` | Difference 文档渲染和深度清理审核共用的 Worker 调度与取消 | `renderDiffDocumentInBackground`、`compareTextPairsInBackground` |
| `src/diff/renderCache.js` | 按消息弱引用缓存有限份渲染结果（C-29） | `getCachedDiffRender`、`setCachedDiffRender`、`clearDiffRenderCache` |
| `src/diff/relatedRules.js` | 根据选区和上下文查找相关规则 | `findRelatedRulesForDiffChange` |
| `src/diff/tracking.js`、`retention.js` | 区分按钮窗口与裁剪范围。最新非用户消息为空或 `...` 时隐藏入口，不挤占前一条名额，保留该楼已有分支。调小前预览与实际裁剪共用同一窗口和分支筛选，确认后核对聊天和目标（P-15）。按 `is_user !== true` 追踪，AI 回退和 Shujuku 共用最新消息判定 | `isTrackableDiffMessage`、`isLatestTrackableDiffMessage`、`getLatestNonUserMessageIndices`、`getRetainedDiffIndices`、`shouldShowDiffEntry`、`previewDiffRetention`、`maintainDiffRetention` |
| `src/dom/observer.js`、`src/dom/protection.js` | 按挂载点重绑聊天区、人设抽屉与 Theater。仅等待已有容器的 Shadow Root 时轮询，卸载清理。仅处理当前发送框，尊重跳过用户选项。输入法合成后优先等末次输入，补处理前复核节点和内容，按追踪区间校正选区 | `initDomObserver`、`isAllowedChatInputElement` |
| `src/diff/view.js`、`bottomEntryPlacement.js` | 消息、工具栏、Swipe 重建后投影按钮。按可见 Swipe 定位，隐藏时独立行仅挂在正文列 `.mes_block` 内，移出范围后移除空行。流式仅重定位，结束/停止后重投 | `ensureMessageDiffButton`、`injectDiffButtons`、`placeBottomDiffButton` |
| `src/dom/message.js` | 依次读 `mesid`、`data-mesid`、`messageid`、`data-message-id`，无有效标识才按顺序定位 | `getMessageDomNode`、`resolveMessageIndexFromDomNode` |

### 深度清理与 Shujuku

| 路径 | 职责 | 关键入口 |
|---|---|---|
| `src/deepClean/events.js` | 绑定工作区、扫描、审核、应用与停止操作 | `bindDeepCleanEvents` |
| `src/deepClean/selectionEvents.js` | 资源切换、搜索、勾选与本次运行选项，变更交给选择逻辑和视图更新 | `bindDeepCleanSelectionEvents` |
| `src/deepClean/lifecycle.js` | 运行状态机、传输预检、扫描后返回选择、批次调度、停止与终态诊断 | `runDeepCleanScan`、`returnToDeepCleanSelection`、`runDeepCleanProgramProcessing`、`runDeepCleanApply`、`requestDeepCleanStop` |
| `src/deepClean/selection.js` | 按四类独立勾选，保留用户顺序并去重。单项核对目录索引和键，批选统一校验。冻结时复查目录键和人设保护，记录跳过用户选项。保护开启时不加载人设目录 | `startDeepCleanRun`、`cancelDeepCleanInitialSelection`、`freezeDeepCleanInput` |
| `src/deepClean/state.js` | `initialSelection` 仅保存可编辑选择，`activeRun` 持有运行对象。仅当前运行能推进阶段或释放工作区，停止后只允许收尾 | `beginDeepCleanSelection`、`isCurrentDeepCleanRun`、`setDeepCleanPhase`、`releaseDeepCleanRun` |
| `src/deepClean/batches.js` | 按原文 `length` 分批，审核上限 90,000，纯程序直接应用 100,000。单条超限独占。同角色、聊天和隔离区的 V1 单元格不得跨批 | `planDeepCleanBatch`、`assertLateV1FitsOneApplyBatch`、`processDeepCleanBatch` |
| `src/deepClean/summary.js` | 应用单元与跨批汇总（C-17）。按回执去重，在释放运行前生成按资源分组的位置和状态，不保留正文、候选或审核会话 | `getDeepCleanUnitBatchStage`、`shouldAbortDeepCleanDirectApply`、`deriveDeepCleanCompletionSummary` |
| `src/deepClean/diagnostics.js` | 安全字段投影、本地读写和清除，保留最近一次正常和两次异常记录（P-11） | `projectDeepCleanSafeDiagnostic`、`recordDeepCleanSuccess`、`recordDeepCleanFailure` |
| `src/deepClean/view.js` | 运行设置始终展开，按处理模式显示对应选项。单项勾选只移动原行并更新计数和扫描按钮，已选项优先，组内按目录顺序。聊天搜索匹配角色显示名，批选按最新搜索词刷新一次 | `renderDeepCleanInitialSelection`、`updateDeepCleanSelectionProjection` |
| `src/deepClean/workspaceView.js` | 工作区开闭、标题、共用问号和文本转义 | `openDeepCleanInitialSelection`、`setDeepCleanWorkspaceHeader`、`renderOptionHelpButton` |
| `src/deepClean/itemIdentity.js` | 处理、审核和保存明细共用的位置标签。按角色区分同名聊天，条目附带编号 | `deepCleanBatchIdentity`、`deepCleanReceiptIdentity` |
| `src/deepClean/progressView.js` | 扫描、处理与保存共用步骤视图，按冻结顺序合并相邻同源标题，缓存批次列表。运行、阶段、批次或字段不匹配时重建进度 | `renderDeepCleanScanProgress`、`renderDeepCleanBatchProgress`、`renderDeepCleanLookaheadProgress`、`renderDeepCleanApplyProgress` |
| `src/deepClean/reviewView.js` | 按冻结顺序显示审核项、查看统计与下一批摘要。仅「对照编辑」可编辑，翻页不改变保存范围 | `renderDeepCleanReview` |
| `src/deepClean/resultView.js` | 扫描与结束页。保存状态独立于 AI 诊断，停止或中断单列未确认项（C-17） | `renderDeepCleanScanResult`、`showDeepCleanInitialSelectionError`、`renderDeepCleanStopped`、`renderDeepCleanComplete` |
| `src/deepClean/receiptView.js` | 展示复核位置和建议，区分明确拒写与写入待确认。按资源展开后每页展示 50 项 | `renderFailedResources`、`renderSaveDetails`、`bindSaveDetails` |
| `src/deepClean/inventory.js` | 每批并发读取至多 3 个角色目录，按宿主顺序取首项并补录当前聊天，不建立跨类选择索引。失败或取消时中止同批。仅普通 SillyTavern 将 `{ error: true }` 兼容为空目录 | `loadDeepCleanResourceInventory` |
| `src/deepClean/contentItems.js` | 展开角色、聊天、人设、世界书和 Shujuku 内容，标记 EJS | `readDeepCleanContentItems`、`isSuspectedEjsTemplate` |
| `src/deepClean/scan.js`、`programProcessing.js`、`aiPlanning.js`、`aiProcessing.js` | 扫描、程序候选、AI 规划、批次进度与跨批恢复预算。只缓存冻结候选的有序索引，首次回退才复制 | `scanDeepCleanContentItems`、`processDeepCleanProgramCandidates`、`indexDeepCleanCandidates`、`planDeepCleanAiRequests`、`executeDeepCleanAiRequests` |
| `src/deepClean/aiRequest.js` | 单次 AI 请求的等待、超时、响应归属和逐项校验。按程序候选复核目标投影，生成 AI 结果或程序回退 | `attemptDeepCleanRequest`、`getDeepCleanAiTransportIssue`、`buildProgramFallback` |
| `src/deepClean/review.js` | 按冻结顺序定位、记录已查看项、恢复整项。同项同块同分支合并 120 毫秒输入，切换、重选与应用前等待比较。应用时锁定编辑，停止时取消比较 | `createDeepCleanReviewSession`、`waitForDeepCleanReviewEdits`、`resetDeepCleanReviewItem` |
| `src/deepClean/apply/index.js` | 审核和直接应用共用变更收集，跳过未修改项，按资源分组写入单元并聚合结果，失败时保留单元分类与部分写入标记 | `persistDeepCleanReview`、`persistDeepCleanProposedBatch` |
| `src/deepClean/apply/chat.js`、`worldBook.js`、`persona.js`、`character.js` | 各资源的实际写入、重读与并发校验 | `applyBranchUnit`、`applyWorldBookUnit`、`applyPersonaUnit`、`applyCharacterUnit` |
| `src/deepClean/writeErrors.js` | 按错误类型或 HTTP 状态区分失败、部分写入及停止 | `DeepCleanWriteError`、`getDeepCleanWriteFailure` |
| `src/deepClean/apply/io.js` | 共享请求、写前停止检查、Luker 条件补丁、回执校验与写后同步异常分类 | `assertDeepCleanWriteAllowed`、`postLukerPatch`、`syncAfterConfirmedWrite` |
| `src/shujuku/realtime.js` | 最新回复的 Shujuku 实时单元格改写。只从登记后 revision 连续的新增日志推导目标。表名与行 ID 索引仅在一次候选收集内复用，按表和行合并改写，逐行重新导出复核 | `markLatestMessageShujukuRewritePending`、`registerShujukuTableUpdateCallback` |
| `src/shujuku/columnVisibility.js` | 实时导出与离线回放共用隐藏列判断，结合表头、DDL 位置和物理列映射 | `resolveHiddenColumnIndexes` |
| `src/shujuku/deepClean/logReplay.js` | 每次读写按隔离区一次收集日志帧、选择完整检查点、按序回放操作 | `collectIsolationFrames`、`replayIsolationSlot` |
| `src/shujuku/deepClean/sheetIdentity.js` | 显示名与显式表别名匹配、回放期间的表键重定向和歧义检查 | `resolveSnapshotKeys`、`resolveReplaySheetKey`、`assertDistinctSheetIdentities` |
| `src/shujuku/deepClean/replay.js` | V1/V2 业务列投影、V2 单元格定位与追加日志 | `projectLateV1ShujukuCells`、`readCurrentShujukuV2Cells`、`applyCurrentShujukuV2CellChanges` |
| `src/shujuku/deepClean/ddl.js` | SQL 结构与 DDL 解析、表头匹配 | `parseDdlColumnInfos`、`matchesHeader` |
| `src/shujuku/deepClean/sqlRuntime.js` | 校验快照、创建与导出内存 SQLite 库、列映射，与 V1 共用显示名规范化 | `createSqlRuntime`、`materializeRuntime`、`createInsertPlan`、`canonicalizeDisplayName` |
| `src/shujuku/deepClean/sqlMutations.js` | 日志 SQL 分句、表列别名重绑定与事务执行 | `runSqlOperation` |
| `src/shujuku/deepClean/schemaMigration.js` | V2 日志中表结构迁移的两版契约、摘要和候选校验 | `applySchemaMigration` |
| `src/shujuku/deepClean/v1Replay.js` | 只读解析 Late-V1 隔离数据和 Guide，重建表格并定位迁移目标 | `readIsolatedData`、`reconstructLateV1`、`resolveV1MigrationTarget` |
| `src/shujuku/deepClean/v1.js` | 从重建结果提取单元格，核对快照并准备迁移到 V2 | `readLateShujukuV1Cells`、`prepareLateShujukuV1Migration` |
| `src/shujuku/deepClean/locks.js` | 读取对应聊天和隔离区的身份锁或旧位置锁，保存前复核 | `readChatLocks`、`lockedCells`、`guardChatLocks` |
| `src/shujuku/deepClean/nativeSwipe.js` | 深度清理的原生 Swipe 绑定和多候选归档校验、更新 | `planSwipeBodyChanges`、`prepareSwipeFrameChange` |
| `src/shujuku/storageEvidence.js` | V1/V2/top-level legacy 证据分类、零层历史保护范围、追平状态与宿主指纹 | `hasShujukuV1TableEvidence`、`hasShujukuV2TableEvidence`、`protectedShujukuPrefix`、`hasPendingShujukuCatchUp`、`shujukuFingerprint` |

### 预设、UI、诊断与其他

| 路径 | 职责 | 关键入口 |
|---|---|---|
| `src/presets/application.js` | 应用规则和提示词，统一刷新工具栏与卡片。自动绑定保护见 P-20 | `applyPresetByName`、`applyCharacterPresetBinding`、`refreshPresetUi` |
| `src/presets/bindings.js` | 检查绑定、按优先级选取规则集并清理无效引用 | `getPresetBindingResolution`、`getPresetForCharacter`、`cleanupInvalidPresetBindings` |
| `src/presets/state.js` | 界面刷新标记、规则比较缓存、绑定签名和导入草稿。跳过自动切换的提示只保留在运行时 | `presetsRuntimeState`、`markPresetsUiDirty` |
| `src/presets/model.js` | 规则集序列化、提示词归一、规则和提示词快照比较、导入格式兼容 | `buildPresetEntry`、`hasPresetContentChanges`、`snapshotPresetDraft`、`normalizePresetAiRewriteSettings`、`applyPresetAiSettings` |
| `src/presets/events.js` | 规则集保存、关闭确认、绑定与推荐配置恢复。更换默认、改绑或移除另一类绑定需确认并复核目标（P-20）。新建前确认保存具名改动，临时规则另存（C-19、C-27） | `bindPresetEvents`、`saveCurrentPreset`、`confirmPresetClose` |
| `src/presets/draft.js` | 切换与导入共用草稿保护，异步确认后复核当前配置、草稿、已保存内容及目标 | `guardDraft`、`needsProtection`、`protectDraft` |
| `src/presets/importExport.js` | 规则集文件读写、导入选择与临时使用，递归清除当前及上游旧版的连接字段、请求头与代理凭据 | `bindPresetFileEvents`、`extractPresetImportAiRewriteSettings` |
| `src/presets/view.js` | 区分已保存、未保存、临时规则和实际绑定。只改提示词可复用规则比较，切换或放弃前复核 | `syncPresetSaveStateUi`、`updateToolbarUi`、`refreshCharacterBindingUi` |
| `src/presets/builtin.js` | 默认预设身份、构造、补建、原厂版本核验与升级、删除和重命名保护 | `builtinPresetName`、`builtinRulesVersion`、`buildBuiltinPresetEntry`、`ensureBuiltinPreset`、`upgradeBuiltinPreset`、`installBuiltinPreset`、`isBundledPresetPayload`、`getPresetMutationBlockReason` |
| `src/presets/builtinPrompt.js` | 默认规则集附加约束，供预设构造和旧版提示词识别共用 | `withBuiltinPresetConstraints` |
| `src/presets/builtinRules.js` | 由 `rule set/Default rule set.json` 生成的内置规则与提示词协议版本，不手改 | `builtinDefaultRules`、`builtinDefaultAiRewrite` |
| `src/ui/shell.js` | 面板与页面切换，离开 AI 配置或关闭主窗口时重新遮住密钥。按 `--doc-height` 或 `100dvh` 及安全区布局。主窗口的关闭、Esc 和 Luker 返回共用未保存检查，取消后仍保留关闭回调 | `setupUi`、`openPurifierWindow`、`showResponsivePage` |
| `src/ui/modal.js` | 焦点、快捷键隔离和滚动锁。`onRequestClose` 处理返回，`onClose` 回调，`onDispose` 清理关闭或重置时的等待任务。工作区禁用背景关闭。返回顺序见 P-19 | `openModal`、`closeModal`、`closeAllModals` |
| `src/ui/searchInput.js` | 合并改写明细和深度清理资源的连续搜索输入，输入法组词时暂缓检索。明细退出时取消，资源列表忽略已移除的输入框 | `bindSearchInput` |
| `src/ui/notifications.js` | 普通 toast 与共享确认队列，每次只显示并结算一个请求，程序关闭时取消全部等待 | `showToast`、`confirmAction`、`showRiskConfirmModal` |
| `src/ui/tour.js`、`tourContent.js` | 主窗口完整与按页导览、独立深度清理导览。按页复用完整步骤，页名来自 `shell.js`。首次与重看分开，仅首次写已有的 `guidedTourSeen` 标志。Esc、Tab、Luker 返回只操作当前导览，关闭恢复入口焦点。教学数据固定，提示只读界面开关，不加载聊天、启动处理或写入资源 | `offerMainTourFirstUse`、`offerDeepCleanTourFirstUse`、`bindTourEvents`、`closeGuidedTour` |
| `src/ui/theme.js` | 主界面、弹层与通知共用主题入口（C-23） | `applyThemeMode`、`bindThemeEvents` |
| `src/ui/html.js`、`motion.js`、`fontScale.js` | HTML 转义、减少动效、双字号 | `safeHtml`、`prefersReducedMotion`、`normalizeUiFontScale` |
| `src/ui/inlineHelp.js` | 规则配置、AI 配置、改写配置、设置和深度清理共用的行内问号。静态插槽和动态标题复用同一按钮，样式由 `styles/foundation.css` 提供，弹窗负责 Esc 和 Luker 返回优先级 | `renderInlineHelpButton`、`bindInlineHelp`、`bindInlineHelpSlots`、`dismissInlineHelp` |
| `src/ui/tools.js` | 设置页绑定与保留数量说明、AI 配置和 Shujuku 接口就绪提示、旧版维护可见性。仅投影视图，不请求模型、探查脚本或读写数据库 | `bindToolsHelp`、`refreshToolsAvailability` |
| `src/ui/personaProtection.js` | 同步宿主人设抽屉与插件内的人设保护开关 | `syncPersonaDescriptionProtectionControl` |
| `src/diagnostics/deepCleanView.js` | 深度清理记录按结束时间倒序展示，分列 AI 处理和保存回执，由 `view.js` 将安全 JSON 按钮绑定到卡片对应的脱敏记录 | `deepCleanPanel` |
| `src/diagnostics/*` | 本地诊断、复制和导出。三个面板不挂载行内问号，保留上限和导出范围就地展示，结果说明随对应记录展开。`records.js` 按记录复用展开行，正文和技术详情按需填入纯文本。`logView.js` 分组筛选，`requestView.js` 区分收到回复和校验结果，`advice.js` 共用异常建议。分区确认清除。复制和下载由宿主注入，非 Luker 缺复制时回退助手。本地版本缺失时省略 | `bindDiagnosticsEvents`、`renderDiagnostics`、`renderDiagnosticList`、`copyDiagnosticText`、`downloadDiagnosticReport` |
| `src/util/primitives.js`、`regex.js` | 纯共享工具 | `isRecord`、`cloneJson`、`stableStringify`、`createId`、`upperBoundByEnd`、`escapeRegExp` |

## 硬边界

以下约束用于防止数据损坏和重复实现。

1. **宿主导入只在 `index.js`。** `src/**` 通过 `host/appContext` / `host/context` 读取宿主，不直接 import SillyTavern 文件。
2. **普通聊天正文写入只允许 `chat/messageBranch.js`。** AI 写回、改写、Diff 撤回都调用 `commitCurrentMessageText` 或 `setCurrentSwipeText`。深度清理的冻结分支写入是明确例外。
3. **普通聊天保存只允许 `chat/persistence.js` 入队。** 其他模块不得直接调用 `saveChat`。深度清理独立走 `/api/chats/save`，保留 `force: false` 和宿主版本检查。写前重读不能替代服务端原子版本校验。
4. **Diff 阶段元数据只允许 `diff/messageMeta.js` 写入。** 新字段必须同时更新 canonical 校验、读取、比较、迁移、裁剪和 Swipe 重编号。
5. **Program 规则只允许 `rules/engine.js` 执行。** AI 匹配、深度清理、DOM 预览和流式预览都必须复用同一编译/替换语义。

   - 规则配置页的「检查规则命中」只走 `inspectLatestAiRuleHits` 的 `inspectOnly` 分支。选定消息和 Swipe 后复用手动取文，先检查程序规则，再判断 AI 正文范围。缺少完整标签不丢弃程序结果。可展示规则索引和合并统计，不回传消息正文、提示词、请求参数或模型凭据。
   - 单条「测试匹配」只在编辑弹窗内用样例。按原样例逐项匹配，重叠取前，仅用首候选示意，不抽签、不执行串联替换、不更改运行缓存。两种检查均不请求模型、不写消息、不落盘。

6. **生成与模型列表分开选路。** 日常改写、深度清理和测试连接由 `aiRewrite/generation.js` 选路。Luker 或存在 `CultivationRuleRouter` 时用 `isolatedRequest.js` 的 quiet 代理，其余走 TavernHelper（C-28）。`modelList.js` 仅在 Luker 用代理，其他宿主经助手 `getModelList`。手填例外见[供应商与请求参数](#供应商与请求参数)。助手发现统一经 `integrations/tavernHelper.js`。禁止 UI、诊断或深度清理直连服务。
7. **深度清理资源写入只允许 `deepClean/apply/*` 的 unit。** 不得在扫描、Review 或 UI 中直接写世界书/人设/角色/聊天。
8. **Shujuku 持久结构只允许 `src/shujuku/**` 解释。** 上层只消费单元格读取/写入结果。
9. **UI 仅投影与转发。** 两宿主的输入框按钮只管理 `#blai-composer-button-bar`，启动、开关和表单重建均不访问脚本库。点击直接进入手动改写流程。仅在用户确认旧版维护后才可清理匹配的自有脚本（P-23）。
10. **日志与持久诊断不得包含正文、凭据、请求头及含凭据的 URL。** `safeAiRequestError` 仅提取取消或 HTTP 状态，JSON 错误保留类别和长度。新旧事件经 `sanitizeDebugDetails` 限定标识、计数和已知原因。程序替换调试仅记录索引和预览开关。复制与导出共用 `getShareableRuntimeEvents` 白名单。深度清理仅导出最近两次异常记录，不含模型名。两类安全导出均不得读取页面正文或 AI 请求记录。

    **AI 请求记录单独处理。** 通信仅存内存，不自动上传。日常改写遮蔽地址、密钥、请求头与附加参数。深度清理只取实际尝试的提示词，按最终校验记成功、部分成功或失败，仅成功保留回复。日常改写收到非空回复后还需校验，不能由请求推断应用或保存成功。界面按请求开始时间倒序展示，等待中的请求单独计数。导出使用原有 v1 类型 `ai-context` 和 `deep-clean-ai-context`。确认前说明来源、条数和隐私风险，确认后核对来源与记录身份。`getAiCommunicationExportRecords` 沿用完成顺序，最新在前，仅提取时间、耗时、状态、可用诊断字段、原始提示词、原始回复或安全错误，排除请求配置、任务标识、原始异常和宿主 API 错误正文。

### 供应商与请求参数

「改写配置」管理日常改写开关、自动触发与全局正文标签（P-30）。`scope/view.js` 按当前启用的 AI 子规则汇总空候选风险，按合集与子规则索引去重，不抽取候选。「AI 配置」保存当前连接与参数，写入具名 API 预设需显式操作。未关联时，对照当前供应商的初始配置和目标预设，切换前确认已有凭据或将被覆盖的自定义项。预设差异只展示字段名。

刷新列表和测试连接独立于日常开关。列表请求发出后最多等 15 秒。超时或切换连接时，Luker 取消代理请求，酒馆助手的迟到结果不再写回。刷新失败保留当前列表与手填模型，界面不回显请求地址或异常正文。测试先检查配置和宿主能力，用户确认后才发一条固定示例，要求返回非空 `probe`。不读取聊天或规则提示词，不进入终稿、保存或 AI 请求正文记录。请求沿用当前参数和超时，配置变更时取消旧测试，忽略迟到结果。拉取列表成功不能替代生成验证。

`resolveAiEndpoint` 按 API 预设的供应商和站点解析地址。模板地址不符或 `getAiCredentialIssue` 识别出错配时清空请求凭据，不根据密钥推测站点。ChatGPT 和 Claude Code 订阅不能代替平台 API Key。自定义连接保留原地址和鉴权，参数匹配不改变模型 ID 或传输。第三方模板不按模型名改走原厂站点。

下表按 Luker 的生成来源列出模板，模型列表默认用同一来源向 `/status` 提交站点和插件凭据。SillyTavern 的代理和助手生成均走 `custom` 对话补全。模板走兼容接口时显式覆盖鉴权，防止沿用主聊天凭据。切换供应商、站点或 Vertex 鉴权后，旧模型列表失效。

| 模板 | Luker 生成 | 站点、列表和参数例外 |
|---|---|---|
| DeepSeek / OpenAI | `deepseek` / `openai` | OpenAI 对话模板用 `max_completion_tokens`，按模型限制采样与推理强度 |
| Google AI Studio | `makersuite` | 保留 `gemini` 标识，去掉模型前缀 `models/`。仅用 Gemini Developer API，SillyTavern 列表与生成用 `/v1beta/openai`，不转交 Vertex |
| Vertex 项目 | `openai` | 冻结项目、区域和 OAuth 令牌，走 `endpoints/openapi`，只加一次 `google/`。列表用 `vertexai`，SillyTavern 手填模型 |
| Vertex Express | `vertexai` | 仅 Luker，手填模型。固定官方 `reverse_proxy`，清除宿主 Authorization，用 `x-goog-api-key` 和 Gemini 解析 |
| Anthropic | `claude` | 原生 Messages，用提示词约束 JSON。模板缺正数上限或排除 `max_tokens` 时补 4096 |
| 月之暗面 | `moonshot` | 开放平台拒绝 Kimi Code 凭据。K2.5/2.6 用开关，K3 按型号限制强度，排除宿主补入的冲突字段 |
| 智谱 / Z.AI | `zai` | 列表用 `custom`。国际站 Coding Plan 仅 SillyTavern。Luker 保留预设，拦截刷新、预检和生成，禁止改走标准站。GLM 的 JSON 能力见 `glmJsonOutput` |
| xAI | `xai` | 两个官方站点显式选择。Grok 按型号过滤惩罚、停止与强度参数，接口默认时阻止宿主推断强度 |
| 百炼 / QwenCloud | `custom` | 分用 `bailian` 和 `qwencloud`。百炼允许 DashScope 或校验后的业务空间，QwenCloud 限本平台地域。拒绝套餐凭据。列表失败手填，不跨站。部分 Max、Plus、Flash 使用总输出上限 |
| MiniMax | `custom` | 中国站和国际站可用 M Plan 或按量密钥。美国托管限按量 M4 系列，M4-Highspeed 也仅限按量。M2 分离推理，M3 开关、M3.1 Flash 与 M4 强度按型号过滤。提示词约束 JSON |
| 火山方舟 | `custom` | 仅标准对话接口。豆包 Seed 按型号过滤采样，显式开关和强度互斥，不凭 `ep-` 名称推断强度 |
| OpenRouter | `custom` | 保留模型全名。与自定义同名格式共用 `reasoning.effort`，显式强度清除冲突开关和预算 |
| SiliconFlow | `custom` | 两站显式选择，保留 `Pro/`。开关、强度与独立预算按型号过滤。DeepSeek R1 系列与原版 V3 用提示词约束 JSON |

- Gemini 原生采样和 JSON MIME 类型写入 `generationConfig`。显式思考档位用 `thinkingConfig`，2.5 用预算，后续型号用强度。兼容接口用 `reasoning_effort`，Vertex 项目零预算和 XHIGH 用 `extra_body.google.thinking_config`。显式选择只保留一套控制，接口默认保留高级参数。
- 原生流式只读 Gemini 首个候选或 Claude 文本块。均需结束原因，Claude 另需 `message_stop`。推理、工具、过滤、拒答和截断不能代替正文。两种输出方式均校验 JSON 与目标 ID。
- 请求流式但代理未返回 `Content-Type` 时，最多探测前 1024 字节。首个非空白字符为 `{` 时按 JSON 解析，其他情况继续走 SSE。兼容接口在 `choices` 中返回的 `max_tokens`、`refusal` 和 `tool_use` 分别按截断、拒答和不支持的响应处理，后续结束帧不能将它们改判为成功。
- 上限由 `providerOptions.js` 转换。OpenAI、非 M2 的 MiniMax 和适用的千问模板使用 `max_completion_tokens`。火山方舟与 OpenRouter 填入有效总上限时移除 `max_tokens`。自定义可选单字段或全部省略。合批和诊断见[深度清理](#6-深度清理)。

## 关键数据流

### 1. 启动

`index.js` 注入宿主，导入旧设置，调用 `migrateOldData`。迁移内部执行一次 `ensureSettingsShape`。注册 `APP_READY` 后，已有 `#send_textarea` 时也会立即尝试启动。

`bootGuard.run` → 等待同一次预设迁移（C-27）→ `setupUi` → 应用主题 → 按需确认提示词迁移 → 绑定事件与字号 → 同步输入框按钮 → 安装实时拦截 → 更新工具栏 → 应用绑定 → 全局维护。

按钮同步失败仅警告。守卫内异常使状态回到 `idle`，下次触发可重试。重试不重新发起迁移，也不重复绑定同一事件源（P-19）。

### 2. Program 终稿改写

宿主消息事件 → `finalizeGenerationMessage`（`host/messageEvents.js`）→ 核对分支及用户编辑 → 更新旧阶段并询问 `markAiRewriteFinalCleanseReady`：

- 目标失效或用户已改动正文时，保留原有 Diff，丢弃本次自动任务。
- 校验通过且 AI 不拥有终稿时，`performIncrementalCleanse` → `applyScopedReplacements` → `commitCurrentMessageText` → 写 Program 阶段元数据 → 裁剪 → 有变化时合并入队（C-10）。
- 程序规则按处理器串行执行。每轮按输入坐标记录变长替换和累计偏移，保护区按起点顺序检查。该轮结束后统一投影追踪区间和保护区。落在替换内部的边界向两侧展开，已删除的命中保持为空。
- 流式 `applyStreamingProgram` 仅预览，同帧合并取最新完整正文，缺少 `requestAnimationFrame` 则同步。随机候选只从上一帧按处理器、范围起点和命中位置查找，命中文本一致才复用。AI 范围检测逐次执行。`isFinal` 撤销待绘帧，终帧保留宿主正文。
- Luker 自动续写中间轮的 `suppressEmit` 限制该轮末帧只做预览。续写沿用同一消息和 Swipe，换用新的生成会话与流式处理器。末轮以宿主拼接的完整正文为准，随后收到的 `MESSAGE_RECEIVED` 不重复改写（P-01）。

### 3. 自动 AI 改写

普通请求、边界纠正与深度清理按本次目标重建命中表，独立于保存的提示词模板。可编辑范围、XML 正文段和句子各自有序且互不重叠。按区间终点二分定位后仍须检查起点，换行等间隙不属于相邻句子。每条位置相对目标正文，使用从零开始、左闭右开的 UTF-16 区间。相同规则同一位置去重，重叠和重复出现分别保留。超过 80 个 UTF-16 单元只列区间。命中表计入请求预算，不改变响应或写回边界。

`GENERATION_STARTED` 时 `handleAiRewriteGenerationStarted` 清理旧任务。流式生成可在 XML 范围闭合时通过 `maybeNotifyAiRewriteReadyFromStreamingText` 提前调度。没有提前请求时（含非流式），`markAiRewriteFinalCleanseReady` 在终稿事件上检查任务并尝试调度。

提前请求冻结宿主已提交的完整原文，在原文上匹配并计算保护范围。启用的范围标签、受保护的注释或变量块尚未闭合时，等终稿重新判断。首次请求和边界纠正都用 `projectBodyRequestSource` 将目标和保护范围映射到 XML 正文。AI 写回和程序回退按完整终稿复核目标仍在可编辑区间内。

两条路径都经 `scheduleAiRewriteForMessage` 认领请求 → `renderPrompt` → `requestAiRewrite` → `parseAiResponse` → 边界检查和必要的二次纠正 → `applyAcceptedRewrites` 或回退。

等 `finalCleanse` 后按 C-04、C-05 复核归属和目标。只有 AI 范围丢失而终稿仍有效时，交给 `performIncrementalCleanse` 独立改写。

### 4. 手动 AI 改写

输入框按钮或 Difference 弹窗 → `requestManualAiRewriteForMessage` → 根据保留阶段和当前正文决定使用原文还是 `rebaseFromCurrentText` → 请求/解析/边界防护 → `applyRewritePlan` 原子提交。

用户编辑后的手动改写必须保留编辑后的正文事实和宿主追加尾部，不能把旧 `originalMes` 直接写回。

### 5. Difference、撤回与保留

- **比较输入**　分支记录 `originalMes → aiMes → programMes`，无 AI 时跳过中间阶段。手改由 `programMes` 与当前正文派生，不推测相关规则。先按来源选阶段对，未筛选时全部可见，取消所有来源显示空态且不启动比较。新消息重置筛选。
- **渲染**　逐句、片段、全文只改变显示。重复选中当前模式不比较。缓存未命中时按请求创建 Worker，完成、失败或取消即终止。返回后重建输入，按 C-29 复核。深度清理审核复用 Worker 调度获取差异操作。
- **定位**　切块前按阶段和连续改动起点分组。来源计数和导航只取可见组，同一替换的 `del/ins` 共计一次，保留各自坐标。
- **搜索**　仅在单个正文文本节点内匹配，排除标题、空态和查询提示。小写转换扩长时映回原文 UTF-16 偏移再加临时 `<mark>`。搜索按命中定位，「仅匹配」控制块显隐。关闭或重绘时清理查询、高亮与隐藏状态，切换模式保留来源。
- **撤回**　仅当正文仍等于 `programMes` 时允许。移出窗口可裁剪比较文本，须保留撤回标记。重新改写见 C-07，迁移、缓存失效和 Swipe 删除见 [陷阱索引](pitfalls.md#陷阱索引) P-15。

### 6. 深度清理

`startDeepCleanRun` 加载资源目录 → 选择资源 → 预检 → 冻结输入 → 读取所选正文与扫描 → 程序处理（可选 AI）→ 审核或直接应用 → 分单元写入 → 汇总。

开始选择或从扫描结果返回时，`beginDeepCleanSelection` 解除旧运行的归属。预检通过后清空可编辑选择，交给 `activeRun`。缺少正文标签时可恢复 `returnSelection` 中的选择，重新扫描仍须重读资源。

“程序 + AI”走助手时先等待生成和取消能力，再检查供应商。模板错误优先返回。代理路径无需等待助手。预检失败时保留选择，不冻结输入或读取所选正文（C-25、C-28）。

两种应用共用 `persistApplyBatch`，无全局回滚。按 [P-09](pitfalls.md#p-09-深度清理只校验目标条目就整文件写回) 写前复核。服务端已接受但校验或同步失败须提示复核。写入时停止进入 `stopping`，取消预处理并阻止后续保存，等回执后汇总释放。旧运行仅收集自身回执，不写终态诊断（C-18）。

扫描和候选生成共用 `scan.js` 中的 `createDeepCleanMatcherSettings`，每批只构造一次范围设置。仅「程序 + AI」可选择整条消息。「仅程序」的 AI 规则本地替换固定使用正文范围，普通程序规则仍遵守自身的范围设置（P-28）。正文标签沿用当前 AI 配置，留空时使用 `content`。

程序替换后，`materializeProjectedRewriteItems` 按目标 ID 和命中序号索引投影区间，核对句子边界与命中归属后，去掉已删除的命中和失去全部命中的目标。投影后相交的目标合并并沿用首个 ID，相邻目标独立。命中表使用合并后目标内的相对坐标，回退使用完整程序候选上的坐标。

仅发送 XML 正文时，`aiPlanning.js` 复用 `aiRewrite/planning.js` 的 `projectBodyRequestSource`。即使外层标签位于截取范围之外，`locked_context` 也会遮蔽受保护的内容。

扫描结果按冻结输入说明处理和保存方式。主统计按扫描项数、命中项数和命中项完整原文的 `length` 之和展示，同一项只累计一次。角色卡内嵌世界书随角色卡统计，各 Swipe 分别计项。规则明细按原文匹配次数统计，保留重叠匹配和受保护项的原有计数。实际改动与写入以处理结果和回执为准。

`emptyFallbackHitCount` 复用本次 AI 规则匹配，统计未设程序回退候选或候选含空项的命中次数，排除处理时跳过的 EJS、MVU 项。扫描不抽取随机候选，不预演替换。仅程序在本地替换，程序 + AI 在改写失败或请求超限回退时才有此风险。风险次数不预测最终删除次数，也不参与分批、审核或写入。

扫描复用 AI 匹配器的 XML 解析结果，`missingBodyCount` 只统计允许 AI 处理但未找到正文的非空聊天消息。仅在有此提醒的 `scan-result` 阶段允许返回。返回时以新的选择对象恢复资源目录、勾选和本次选项，丢弃上次扫描结果。再次扫描须重新预检、冻结和读取正文。开始处理后释放返回所需的选择快照（C-18）。零命中也保留缺标签提醒。取消或关闭扫描结果时走停止流程释放快照，不启动处理。

完成时命中项分为已保存、保持原文和需复核。中断时无保存回执的项归入未确认。AI 计划组失败或部分成功仍进异常记录。完成页和诊断中心都按保存回执判断写入状态。AI 失败项分别与三类最终结果取交集，位置和原始异常仅供当前页面查看，不进入诊断或导出。

诊断继续使用 v1 的 `lastSuccess` 和 `recentFailures`。`summary` 只增补可选的非负整数 `unconfirmedItemCount` 和 `aiFailedReviewItemCount`，缺字段不补零。展示时合并三个位置，按 `endedAt` 倒序，时间无效的排在末尾。展开安全 JSON 复用展示时的脱敏记录，避免存储轮换后摘要与明细错位。导出沿用 `deep-clean-failures`、原文件名前缀和 `recentFailures` 顺序，重新读取安全投影并去除模型名。

审核会话只在工作区显示对应项时按索引去重计数，每批独立。查看状态不代表同意修改，也不筛选写入项。有未查看项时先确认，取消保留当前审核状态。确认返回后复核会话，整项重选还要复核当前索引，避免过期操作影响新内容。

「原始内容」和「改写结果」分别取冻结原文与初始候选，「保存预览」和写入共用审核结果。首次手动修改某段时才保留其初始文本片段。整项重选恢复未变化段及两侧候选，再统一选中原文或改写结果，手动删空或切到另一侧也需确认。重选不重新运行规则或 AI。

`selection.js` 冻结规则集与提示词。两条改写路径均用 `normalizeAiGenerationSettings` 取当前 AI 参数。深度清理将参数与连接冻结在 `aiConnection` 中，后续不重读表单。多条请求保留每项完整来源。

`aiPlanning.js` 按序扩组，超长时二分查找可容纳的最长前缀，串行请求。界面、规划和诊断共用 `deepCleanAiBatchLimits` 和 `resolveDeepCleanAiBatchMode`。所有供应商每次新建运行均默认「稳定」，切换规则集保留本次 `aiBatchMode`。旧连接及 API 预设中的 `preferStableBatch` 在设置规范化时移除。旧诊断缺失或含未知档位时保持缺省，不补写默认值。

- **合批**　「保守」上限 5 条内容、10 个目标，「稳定」上限 10 条、20 个目标，「均衡」上限 20 条、40 个目标。仅「跟随 AI 配置」沿用 `preset` 标识并读取冻结的 `aiConnection.maxItemsPerRequest`，不另限内容条数。按投影后的 `rewriteItems` 计数，同目标多次命中只算一次。档位不改变审核和保存分批。
- **长度**　按字符串 `length` 计，合批来源限 40,000，`renderMultiItemPromptPure` 完整提示词限 50,000。单条超合批限制独占请求，提示词超限则保留投影并直接回退。
- **输出估算**　按目标 ID 和原文的紧凑 JSON 计入转义和分隔符，每 UTF-16 码元估 1 token。合批、预览与诊断共用 `buildAiRequestParameters` 和 `getAiRequestLimits`。从过滤后的 `max_tokens`、`max_completion_tokens` 取最小正数，两者均无有效值时不按输出限制合批。参数解析失败留到执行阶段回退。
- **请求诊断**　`diagnostics/fields.js` 取 `configuredMaxTokens`、`requestMaxTokens`、可选 `requestMaxCompletionTokens` 和 `thinkingMode`。上下文及近期失败逐次记录，`summary.aiRequestSettings` 取末次。`unset` 和 `default` 分别表示未指定 `max_tokens` 和思考模式，不能推断服务端实际限制。
- **恢复**　`maxRetries` 为 0 时禁用。每组最多恢复一轮，全程含预读共享两次额外调用。空白、空响应、JSON 或条目错误仅按原 ID 与范围重发失败条目。明确截断且至少两条、预算足两次时，按条目二分串行发送，不递归。拒答、过滤、仅推理、超时、停止和 HTTP 错误均不重发，截断标记不能覆盖这些限制。定位失配单独回退。逐次计时，整组结束再推进进度。
- **鉴权**　HTTP 401 或 403 会停止同一冻结输入下的后续 AI 调用，包含预读批次。未发送的组记录 `auth_blocked` 并回退程序结果，不增加实际调用数。新一轮重新检查。
- **限流**　HTTP 429 回退且不重发。后续请求前按 `Retry-After` 秒数或日期等待，最长 60 秒。无有效值时连续等待 1、2、4、8 秒，封顶 8 秒，其他结果重置。同一冻结输入跨批只等剩余时间，末组不等待。等待可停止，结束后才计算请求超时。

### 7. Shujuku

- 零层模式的逻辑表只读。普通消息与深度清理均保护物理历史；确认退出后按 `activationMessageCount` 保留原始楼层，允许后续消息和普通表格。手动追平的临时基底尚未完成时停止该隔离区回放。
- 实时改写按宿主公开锁视图判断。深度清理从宿主可见的对应 Profile 取锁，按聊天、隔离区、表和行列身份过滤。保存前再核对锁设置。原生 Swipe 单候选同步正文指纹和版本，多候选按原正文关联，表格更新仅替换通过校验的末楼活动候选帧。回执后再同步当前聊天。
- V2 按隔离区一次收集最近完整检查点及后续帧，末帧缺 `headRevision` 时沿用本区最近版本。按 `getOrderedFrameSheetCheckpointRecords_ACU` 合并新旧时间线。先应用无时间线快照，再按 `afterSeq` 穿插日志。同序先旧快照，新事件按 `ordinal` 排序。
- 连续行操作在私有副本上按表复用有序索引，逐次校验行标识和宽度。遇非行操作、单表检查点或结束时写回并清索引。连续 SQL 复用内存库，表检查点、结构化操作或结束时导出并关闭，异常也释放。
- Shujuku 2.2.2 的 `mate.sqliteTextHydrationMode: preserve_text` 使用绑定参数装载快照，旧档沿用数字字面量。原生表缺 DDL 时按表头生成临时物理列，持久化保留原表头。已有 DDL 损坏时拒绝回放。结构事件先保留同名列，再用 `sourceData.columnAliases` 唯一匹配历史列，SQL 重绑定复用实际入库映射。
- 单表事件与整表替换按区解析，唯一匹配时沿用原键，日志和待生效事件跟随重定向。隐藏同名或显式别名直接命中的全部表。归属不明、仅部分关联表隐藏或需猜键时拒绝扫描与写入。历史帧不变。
- 按 SQLite 物理列和源顺序定位，排除 DDL 位置、表头或映射物理名命中的隐藏列。`manual_crud` 的 `writeSet.columnKey` 用显示表头。仅索引目标表，逐格复核表、行、列和原值，每行合并一次。各区按最终值重建 SQLite 快照，允许同批交换唯一值。全区通过才更新分支副本的日志和版本。
- Late-V1 只在一次重建内复用列映射和单元格。收集迁移证据时逐条累计 AI 楼层，计入没有表记录的助手消息，排除聊天头和用户消息，计至跳层设置选定的目标。迁移前重新读取并重建证据，校验冻结目标后生成 V2 checkpoint。在迁移副本上预检整组修改，首次保存仅写迁移。随后按 C-16 校验分支，再应用修改。
- 实时路径优先用 `getTableHistoryContext()` 固定聊天、角色、群组和隔离区，空串为默认区。只有没有此接口的旧版才回退到全局设置或消息身份。逐条记录消息、Swipe 和日志边界，跳过 `persisted: false` 通知。新增 `sql_sheet_batch` 仅在有完整基底时对比本区回放中同一语句批次前后的 SQLite 值，随后同结构化日志一起核对实时导出和锁。首次绑定与 Late-V1 迁移见 P-17，逐行写入中断与重试见 C-24。

### 8. 保存

普通聊天修改 → `queueIncrementalChatSave` 绑定聊天身份 → 同一会话内合并/派发 → 调用宿主保存 → 比较同一会话的 integrity。每次派发或重试都重新获取当前上下文，优先调用 `context.saveChat()`，仅在该方法缺失时使用入口注入的 `saveChat`。明确失败时仅在原会话重试一次。卸载时 flush。切换后无法派发的任务记录 `discarded-chat-switch`，已发出但无法核实的回执记 `unconfirmed`。

Program、AI 和回退共用槽位检查。新 Swipe 数组已扩展、槽仍为空时，队列保留消息引用与索引及 Swipe 编号，等宿主填入字符串或含 `mes` 的对象。排队后的派发和重试都复查，flush 也不能强存空槽。异常退出见 [P-06](pitfalls.md#p-06-luker-新-swipe-槽尚未物化)。

## 不可破坏的领域契约

| ID | 契约 | 实现 owner | 回归证据 |
|---|---|---|---|
| C-01 | 分支 key 只能是 `main`、`swipe:<n>` 或 `null`；`null` 不得被当作可写分支 | `chat/messageBranch.js` | `tests/message-branch.mjs`、`tests/host-order.mjs` |
| C-02 | 阶段记录必须 canonical；`aiUnchanged` 只接受合法区间和 `boundary-risk`/`unchanged` | `diff/messageMeta.js` | `tests/unchanged-targets.mjs` |
| C-03 | 阶段来源不可混用；Program 终稿从源文本重算，流式 AI 候选不得落盘 | `chat/cleanse.js`、`aiRewrite/apply.js`、`rules/engine.js` | `tests/streaming-final-text.mjs` |
| C-04 | 终稿唯一归属以实际提交为准。部分保留不重复写回，失败或取消交还 Program，用户已编辑则放弃旧任务 | `aiRewrite/finalization.js`、`host/messageEvents.js` | `tests/finalization.mjs`、`tests/finalization-requests.mjs`、`tests/finalization-progress.mjs` |
| C-05 | 写回前必须校验消息、分支、当前正文和前一阶段；任一不符即 stale | `aiRewrite/apply.js`、`aiRewrite/task.js` | `tests/finalization.mjs`、`tests/boundary-writeback.mjs`、`tests/manual-rebase.mjs`、`tests/manual-boundary.mjs` |
| C-06 | 用户编辑后自动任务必须 stale；不能只靠宿主尾部追加判断 | `host/messageEvents.js`、`aiRewrite/task.js` | `tests/finalization.mjs`、`tests/finalization-requests.mjs` |
| C-07 | 撤回后跳过程序替换和 AI 改写。用户主动重新改写以当前正文为源，成功写入新阶段后解除当前分支及旧版消息级保护 | `diff/messageMeta.js`、`diff/events.js`、`chat/cleanse.js`、`aiRewrite/targets.js` | `tests/unchanged-targets.mjs`、`tests/diff-modal-cache-integration.mjs`、`tests/finalization.mjs`、`tests/manual-rebase.mjs` |
| C-08 | 保存队列按聊天身份合并，不同聊天不得互相覆盖或静默丢弃。卸载时 flush 包括延迟 Swipe 保存。失败最多重试一次，日志不输出宿主异常原文或对象 | `chat/persistence.js` | `tests/persistence.mjs`、`tests/host-order.mjs` |
| C-09 | Luker 新 Swipe 槽未物化时正文只写 `mes`，同步清除过期的消息显示缓存。禁止补建槽位或写 `swipe_info`，保存要等宿主填充 | `chat/messageBranch.js`、`chat/persistence.js` | `tests/host-order.mjs` |
| C-10 | 聊天维护先迁移 Diff 再裁剪。维护、增量改写和 AI 写回各自合并裁剪结果，每次操作最多入队一次。独立调整保留窗口时，裁剪有变化可自行入队 | `chat/cleanse.js`、`aiRewrite/apply.js`、`diff/retention.js` | `tests/incremental-save-count.mjs`（统计插件发起的模拟保存） |
| C-11 | EJS 模板内容必须跳过；任意完整 `<% ... %>` 都算模板 | `deepClean/contentItems.js`、`deepClean/programProcessing.js` | `tests/deep-clean-summary.mjs` |
| C-12 | Program、AI、Diff 直接使用各自编译器校验过的正则。简易规则统一由 `compileSimpleTargetPattern` 拒绝空匹配。`\|` 和未闭合的 `{` 按字面匹配，`?` 保留可选量词语义 | `rules/engine.js`、`rules/regex.js` | `tests/rules-input.mjs` |
| C-13 | 正则移除 sticky `y` 并补齐 `g`。编译时拒绝匹配空串或在探测文本上产生零宽匹配的规则。运行时仍须跳过零宽替换并标记追踪结果无效 | `rules/regex.js`、`rules/engine.js` | `tests/rules-input.mjs` |
| C-14 | AI 响应必须是单个 JSON 对象，id 数量/未知 id/值类型严格校验；宿主 `[API 错误]` 文本必须识别为格式错误，不得当作改写结果 | `aiRewrite/response.js` | `tests/boundary-writeback.mjs`、`tests/privacy.mjs` |
| C-15 | 写前重读并核对资源指纹。Luker 的世界书、人设、角色只允许条件更新。聊天复核分支或存档，保留 Swipe 格式，Luker 要求 integrity。世界书须等待缓存和编辑器同步。已写入后校验或同步失败须保留本地修改、报告部分写入，不得自动重发（P-09） | `deepClean/apply/*`、`host/worldInfoEditor.js` | `tests/deep-clean-write-safety.mjs`、`tests/deep-clean-write-chat.mjs`、`tests/world-info-editor.mjs` |
| C-16 | V1 迁移只写一次。按迁移快照与回执版本重读整分支并复核实时聊天。指纹不符或 400/409 停止，仅后续修改的保存请求失败时最多重试一次。任一步收到成功回执后若同步失败，报告部分写入并停止。已迁移但修改未确认须提示核对 | `deepClean/apply/chat.js`、`shujuku/deepClean/v1Replay.js`、`shujuku/deepClean/v1.js` | `tests/deep-clean-v1-retry.mjs` |
| C-17 | AI 计划组结果、实际调用与最终写入分开统计。按程序候选判定 AI 是否改动，不依赖审核和保存结果。超限、鉴权跳过和恢复见 P-11。直接应用遇整批写入全失败时中止。停止或异常时按跨批回执汇总，无回执项不得推算为保留原文 | `deepClean/aiProcessing.js`、`deepClean/aiRequest.js`、`deepClean/summary.js`、`deepClean/lifecycle.js` | `tests/deep-clean-execution.mjs`、`tests/deep-clean-recovery.mjs`、`tests/deep-clean-failures.mjs`、`tests/deep-clean-review-results.mjs`、`tests/deep-clean-summary.mjs`、`tests/deep-clean-progress-view.mjs`、`tests/deep-clean-result-view.mjs` |
| C-18 | 取消或替换初始选择时中止目录读取和预检。冻结前核对选择，各阶段与每次保存前复核运行归属，含 V1 迁移与重试。旧任务不得继续写入或更新工作区 | `deepClean/selection.js`、`deepClean/state.js`、`deepClean/lifecycle.js`、`deepClean/apply/*` | `tests/deep-clean-summary.mjs`、`tests/deep-clean-selection.mjs`、`tests/deep-clean-write-safety.mjs`、`tests/deep-clean-write-lifecycle.mjs`、`tests/deep-clean-v1-retry.mjs` |
| C-19 | 规则集只存规则和提示词，导入导出递归清除规则内的 API 预设字段。连接、模型、采样与请求限制归 API 预设，旧规则集生成参数移除而不转入。`aiRewrite.xmlScopeTag` 属于全局改写配置，旧 API 预设范围仅供迁移和对照（P-30）。自动绑定依次查角色、补全预设、全局默认，可分别解绑。当前工作配置与具名快照独立，自动绑定、手动切换、导入、备份、恢复及删除须在确认后复核草稿、来源和目标的内容。切换保护见 P-20 | `settings/migration.js`、`presets/model.js`、`presets/events.js`、`presets/draft.js`、`presets/importExport.js`、`presets/bindings.js`、`presets/application.js`、`aiRewrite/apiPresets.js` | `tests/presets.mjs`、`tests/preset-save-state.mjs`、`tests/preset-bindings.mjs`、`tests/preset-actions.mjs`、`tests/ai-settings.mjs` |
| C-20 | 已移除的 TauriTavern、匿名反馈、版本检查、manifest helper 不得重新出现 | 产品边界 | `tests/removed-features.mjs`、`tests/luker-host.mjs` |
| C-21 | 普通消息正文变更时清除消息和已落槽的当前 Swipe 的 `display_text`。仅修正 Swipe 时保留消息显示并同步 `swipe_info`。仅改元数据时保留缓存。不得覆盖其他分支和扩展字段 | `chat/messageBranch.js` | `tests/message-branch.mjs`、`tests/incremental-save-count.mjs` |
| C-22 | 用户或角色的渲染通知与 `MESSAGE_UPDATED` 共用延迟调度，渲染通知优先。发送前复核聊天、消息、Swipe、正文和生成身份。过期跳过发送，监听器失败也要释放显示 | `chat/display.js` | `tests/display-notification-identity.mjs` |
| C-23 | UI 建立后、迁移确认前统一应用持久主题。弹层复用主题 class。`auto` 使用不透明宿主 tint，强调、辅助与状态色按正文及实色背景保证对比 | 根目录 `index.js`、`src/ui/theme.js`、`styles/foundation.css` | `tests/theme-surfaces.mjs`、`tests/ui-contrast.mjs`、`tests/theme.mjs` |
| C-24 | Shujuku 实时登记与回调均核对日志末项和非空帧版本，拒绝损坏的完整检查点。新帧和无版本的空帧继承同区最近已验证版本，包括登记后的跨帧推进。首次派发前复核来源和父版本。逐行写前复核隔离身份、全聊天同区追平状态、表锁、隐藏列和原值。写入失败后等待下一次回调重新校验，跳过本次登记内已确认的行。中断前已有写入成功才报告 `partial`。新登记的回调不能因旧任务失败而丢失 | `shujuku/realtime.js` | `tests/shujuku-realtime-source.mjs`、`tests/shujuku-realtime.mjs`、`tests/shujuku-realtime-retry.mjs` |
| C-25 | 深度清理使用冻结的 `timeoutMs`。缺连接、请求失败或超时回退，主动停止丢弃响应。每次请求使用独立非空 `generation_id`（C-28） | `deepClean/aiRequest.js`、`aiRewrite/generation.js` | `tests/streaming.mjs`、`tests/ai-transport-cancellation.mjs`、`tests/deep-clean-execution.mjs`、`tests/deep-clean-failures.mjs` |
| C-26 | 内置提示词按位置判定，事实、意愿与实指保护优先，存疑处保留。普通、深度清理及边界纠正请求都要遵守保留例外。升级时递增 `aiRewritePromptProtocolVersion` 并保留旧文本，按规范化全文分别匹配基础版与带附加约束版。未决自定义提示词须一次性确认 | `settings/defaults.js`、`settings/migration.js`、`presets/model.js`、`presets/builtinPrompt.js`、`aiRewrite/planning.js`、`aiRewrite/boundaryRepair.js` | `tests/ai-prompt.mjs`、`tests/builtin-preset.mjs`、`tests/boundary-writeback.mjs` |
| C-27 | `默认规则集` 禁删禁改名。新装激活，缺失补建。自动升级须匹配原厂提示词、无本预设草稿。规则已是新版时只补版本号，替换旧规则须核验原厂摘要。手动恢复需确认，可分别备份已保存内容和草稿。详见[推荐规则升级](development.md#推荐规则升级) | `presets/builtin.js`、`settings/migration.js`、`presets/events.js`、`presets/view.js` | `tests/builtin-preset.mjs`、`tests/preset-actions.mjs` |
| C-28 | 助手须具备 `generateRaw` 和 `stopGenerationById`。后台请求静默且 ID 独立非空，同一毫秒内的重试也使用不同 ID。超时或取消后立即结束本地等待，仅传输层按 ID 停止一次，忽略迟到响应。测试连接用 `veridis-ai-rewrite-probe-*`。后台停止不影响主流式，Luker 不探测也不等待助手 | `aiRewrite/connectionTest.js`、`aiRewrite/generation.js`、`integrations/tavernHelper.js`、`host/lifecycleEvents.js` | `tests/ai-transport.mjs`、`tests/ai-transport-cancellation.mjs`、`tests/sillytavern-lifecycle.mjs`、`tests/tavern-helper-boundary.mjs`、`tests/ai-model-list.mjs` |
| C-29 | 改写明细的搜索、筛选和手改展示不写消息或阶段。缓存复用与异步结果须匹配消息、分支、模式、来源和完整比较输入。派生 HTML 仅存内存。撤回、加载、缺记录或比较失败时同步清空来源统计与导航 | `diff/state.js`、`diff/viewer.js`、`diff/navigation.js`、`diff/sourceFilter.js`、`diff/search.js`、`diff/renderCache.js` | `tests/diff-search-viewer.mjs`、`tests/diff-modal-cache-integration.mjs`、`tests/diff-render-cache.mjs` |

## 共享工具与 canonical 入口

| 需求 | 使用 | 不要重复实现 |
|---|---|---|
| record 判断/JSON 克隆与稳定序列化/ID | `src/util/primitives.js` 的 `isRecord`、`cloneJson`、`stableStringify`、`createId` | 手写 `typeof === 'object'` 判断或 `JSON.parse(JSON.stringify())` |
| 正则转义 | `src/util/regex.js` 的 `escapeRegExp` | 复制转义表 |
| HTML 转义 | `src/ui/html.js` 的 `safeHtml`，需保留数字 0 时先转成字符串 | 各模块自写 replace 链 |
| 句子边界 | `src/text/sentences.js` 的 `splitTextRangeIntoSentences` | 另起 `Intl.Segmenter` 或局部切句 |
| AI 改写与回退拼接 | `src/text/replacements.js` 的 `applyTextReplacements`。优先靠右区间，同起点取较长者，允许相邻和空串删除 | 逐段改写原文后再算坐标，或跳过深度清理对整项投影的预先校验 |
| 有序区间定位 | `src/util/primitives.js` 的 `upperBoundByEnd` 返回首个终点大于给定位置的索引，无结果时返回数组长度 | 对终点无序的区间直接二分，或为每次命中重扫整表 |
| 变量块 | `src/text/variableUpdates.js` | 新写 `<UpdateVariable>` 正则 |
| 宿主对象 | `src/host/appContext.js`、`context.js`；TavernHelper 全局对象经 `integrations/tavernHelper.js` | 直接 import 宿主文件、在功能层散查 TavernHelper |
| 输入框手动 AI 改写 | `src/aiRewrite/composerButton.js` | 新写请求、共享 `#qr--bar`、同步助手脚本或监听旧脚本事件 |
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
- `src/aiRewrite/matching.js` 兼容再导出 `escapeRegExp` 和 `materializeProjectedRewriteItems`。
- `src/deepClean/apply/io.js` 再导出 `isRecord`/`cloneJson`/`stableStringify`，供 apply 层使用。新代码优先直接从 `util/primitives.js` 导入。

## 风险热点

按[修改导航](#修改导航)查契约和[陷阱索引](pitfalls.md#陷阱索引)。边界变更须跑全套边界测试并确认源文本未变（P-14）。流式处理器仅由宿主层安装。真实存档与时序另查[缺测区](testing.md#已知缺测区)。
