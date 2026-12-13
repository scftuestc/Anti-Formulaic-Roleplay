# 测试与验收手册

> 类型：手册 | 状态：current | 最后核对：2026-12-13 | 适用：dev / manifest 3.9.x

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

完整逐文件清单见下文分类；运行方式和共享 fake host 入口见 [tests/README.md](../tests/README.md)。测试通过不等于真实 SillyTavern/Luker 兼容；宿主行为必须手工验证。

## 测试分类

### 规则、文本与 Diff 基础

| 文件 | 覆盖重点 |
|---|---|
| [rules-input.mjs](../tests/rules-input.mjs) | 替换列表分隔符/空候选、简易规则 `|`、`?`、`{}`、保存前校验、sticky 正则、零宽 lookaround 拒绝、范围投影 |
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
| [finalization.mjs](../tests/finalization.mjs) | 延迟 apply 失败、fallback、用户编辑后 stale、定时任务取消、运行中请求取消后交还 Program |
| [streaming-final-text.mjs](../tests/streaming-final-text.mjs) | 终稿只跑 Program，不写入流式 AI 候选 |
| [manual-rebase.mjs](../tests/manual-rebase.mjs) | 手动改写、编辑后 rebase、取消/过期、空正文、三种 Swipe 形态 |

### 传输、参数、隐私与日志

| 文件 | 覆盖重点 |
|---|---|
| [request-options.mjs](../tests/request-options.mjs) | provider 参数、false/0 保留、排除字段、流式开关、YAML 注入、请求快照 |
| [streaming.mjs](../tests/streaming.mjs) | SSE 分片/UTF-8/CRLF、DONE、JSON fallback、abort、代理不读取 TavernHelper、普通 SillyTavern 静默生成与单次按 ID 停止、Deep Clean 传输预检/预设超时/停止/独立 generation_id |
| [sillytavern-lifecycle.mjs](../tests/sillytavern-lifecycle.mjs) | 插件后台 generation ID 的停止事件不清除宿主主流式状态；其他/无 ID 停止事件保留原行为 |
| [privacy.mjs](../tests/privacy.mjs) | 不保留 raw preview、Base URL/密钥脱敏、宿主 API 错误文本分类 |
| [luker-host.mjs](../tests/luker-host.mjs) | Luker 检测/传输路由/custom 模型列表与鉴权、请求头脱敏/integrity、Tauri 已移除 |
| [tavern-helper-boundary.mjs](../tests/tavern-helper-boundary.mjs) | Luker 在读取 TavernHelper 全局前拒绝发现；AI 配置和旧剪贴板回退不探测助手；普通 SillyTavern 保留全局/父窗口发现；延迟能力就绪、2 秒超时与中止等待；功能层无散查 |
| [diagnostics-clipboard.mjs](../tests/diagnostics-clipboard.mjs) | 诊断复制优先宿主剪贴板，不检查 TavernHelper；旧宿主回退与不可用错误 |
| [log-time.mjs](../tests/log-time.mjs) | 本地时间显示、UTC 保留、按任务分组 |
| [diagnostics-throttle.mjs](../tests/diagnostics-throttle.mjs) | 连续诊断事件合并 localStorage 写入、保留最近窗口 |

### 聊天保存与分支

| 文件 | 覆盖重点 |
|---|---|
| [persistence.mjs](../tests/persistence.mjs) | 请求合并、flush、延迟 Swipe 保存、跨聊天派发与 `discarded-chat-switch`、重试一次、integrity success/unconfirmed/failed、卸载 flush |
| [incremental-save-count.mjs](../tests/incremental-save-count.mjs) | 一次净化/一次 AI apply 只入队一次保存，包括 retention 变化 |
| [host-order.mjs](../tests/host-order.mjs) | 流式/非流式 Swipe 槽顺序、宿主填充前延迟保存、>0 索引的 pending 槽分支 |
| [message-branch.mjs](../tests/message-branch.mjs) | 非 record 消息拒绝、string/object Swipe 语义、Swipe extra 只镜像 `display_text` 并保留其他分支字段 |

### Deep Clean

| 文件 | 覆盖重点 |
|---|---|
| [deep-clean-summary.mjs](../tests/deep-clean-summary.mjs) | run ownership、仅初始选择可取消、计数互斥、部分/全部失败、EJS、完成页文案 |
| [deep-clean-view.mjs](../tests/deep-clean-view.mjs) | 资源选择/搜索局部更新、选中顺序与输入复用；扫描/批处理/Apply 固定进度字段、冻结统计/身份缓存、阶段/批次回退和 Lookahead 跳过 |
| [deep-clean-write-safety.mjs](../tests/deep-clean-write-safety.mjs) | 世界书/人设/聊天写前重读、并发修改拒绝、Luker integrity |
| [deep-clean-v1-retry.mjs](../tests/deep-clean-v1-retry.mjs) | Shujuku V1 迁移、保存失败重试一次、重试前重查 live chat、WASM 加载 |
| [shujuku-realtime.mjs](../tests/shujuku-realtime.mjs) | arm 后新增日志、处理中回调排空、`updateRow` 失败保留 pending、partial 报告、切聊天清理 |

### UI、启动与产品边界

| 文件 | 覆盖重点 |
|---|---|
| [font-scale.mjs](../tests/font-scale.mjs) | 字号归一、UI/Diff 独立单次缩放、片段基准字号、模板无固定 px、样式表无 10/11px 文字基准 |
| [ui-contrast.mjs](../tests/ui-contrast.mjs) | 明暗主题状态色和实心危险按钮对比度；`auto` 在代表性浅/深宿主配色下的强调色、辅助文字和状态色对比度 |
| [theme-surfaces.mjs](../tests/theme-surfaces.mjs) | `auto` 主题不透明宿主 tint、模态卡不继承玻璃透明度 |
| [theme.mjs](../tests/theme.mjs) | 主题非法值归一、现有 surface 投影、切换循环与保存次数、迁移确认前的启动主题应用 |
| [rules-focus.mjs](../tests/rules-focus.mjs) | 新增规则后滚动当前页面板、卡片高亮、映射列表滚动条 |
| [ui-markup.mjs](../tests/ui-markup.mjs) | modal/工作区 ARIA、关闭按钮与移动端图标按钮可访问名、焦点样式、无引用 AI 组件样式与已移除简繁 UI 缺失 |
| [ui-layers.mjs](../tests/ui-layers.mjs) | 搜索/编辑器、Difference/相关规则、共享风险确认与 toast 的层级关系；响应式规则不得分散覆盖根节点层级，失效内联/open-class 残留保持移除 |
| [ui-flows.mjs](../tests/ui-flows.mjs) | 编辑器取消与来源返回、工作区焦点循环/恢复、嵌套 Esc、Deep Clean 关闭不停止活动运行、主窗口子弹窗清理 |
| [guided-tour.mjs](../tests/guided-tour.mjs) | 内置规则集/保存/透视入口文案；导览与底层工作区的 Escape 协调、首次欢迎和错误层关闭后的焦点恢复；合成 DOM 不替代真实传播验收 |
| [event-bindings.mjs](../tests/event-bindings.mjs) | 静态锁定废弃 Escape/Scope 绑定的移除，以及提示词保存、Enter 导入、Difference Escape 和主窗口重置等保留路径；不替代真实事件传播验收 |
| [ui-motion.mjs](../tests/ui-motion.mjs) | `prefers-reduced-motion` |
| [boot-guard.mjs](../tests/boot-guard.mjs) | 启动失败可重试、迁移可脱离宿主导入、index 使用 guard |
| [ai-prompt.mjs](../tests/ai-prompt.mjs) | 默认全局提示词内容、协议版本、旧内置提示词迁移、自定义提示词保留 |
| [removed-features.mjs](../tests/removed-features.mjs) | 单一诊断入口、无版本检查/反馈、已删除模块保持不存在 |
| [display-notification-identity.mjs](../tests/display-notification-identity.mjs) | 延迟渲染/更新通知的聊天、消息、Swipe、正文、生成身份复核与显示释放 |
| [composer-button.mjs](../tests/composer-button.mjs) | Luker 原生输入框按钮开关、稳定 DOM/局部重建、可访问名、一次点击复用现有事件、最新助手选择、无目标不请求；显式清理的 canonical 精确匹配、删除计数、不可用与失败传播；普通 SillyTavern 延迟 helper、异步同步失败恢复设置、同 ID 自定义脚本保护；合成 DOM 不替代宿主布局/传播验收 |
| [legacy-maintenance.mjs](../tests/legacy-maintenance.mjs) | 旧脚本维护取消前不调用清理；确认后区分无变化、已清理、助手不可用和失败；工具页显式入口及启动无自动检查 |
| [diff-button-live.mjs](../tests/diff-button-live.mjs) | 工具栏局部重建后的按钮投影、原生键盘控件和可访问名、原生按钮外观重置、消息外变更忽略、渲染事件只投影不改正文、编辑后清除 `display_text` 并按 `mes` 重渲染 |
| [presets.mjs](../tests/presets.mjs) | 旧数组预设迁移/导入继承当前 AI 生成配置；自动角色/补全预设绑定在未保存改动时确认保存或跳过 |
| [preset-save-state.mjs](../tests/preset-save-state.mjs) | 规则与预设所属 AI 设置的未保存投影、手动保存后复位、临时规则、状态 ARIA 和规则集术语 |
| [builtin-preset.mjs](../tests/builtin-preset.mjs) | 内置默认规则集数据一致性、核心规则计数、新装/升级/补建迁移、删除与重命名保护 |
| [settings-cleanup.mjs](../tests/settings-cleanup.mjs) | 已移除的中文变体设置字段和 OpenCC 词典本地缓存的清理 |
| [docs-integrity.mjs](../tests/docs-integrity.mjs) | 文档索引、元信息、相对链接、章节锚点、任务路由和本机路径泄漏 |

## 已知缺测区

以下指所列行为缺少直接回归，不等同于模块未被 import 或完全无间接覆盖；改动前应先补测试，而不是假设行为已被锁定。

1. **Shujuku V2**：realtime 行更新已有 `tests/shujuku-realtime.mjs`；V2 回放、混合 V1/V2 证据、多 isolation、V1 同 owner 跨 batch 仍缺直接测试。
2. **预设**：旧数组迁移与导入构建的 AI 配置继承、自动绑定未保存检查已有 `tests/presets.mjs`；内置默认规则集的补建、激活和删除/重命名保护已有 `tests/builtin-preset.mjs`；导出不泄漏连接字段、导入后的完整 UI 编辑器流程、全局默认与角色/补全预设的优先级仍缺直接测试。
3. **范围与保护**：`protect`/`cleanse-inside` 范围标签、未闭合标签、嵌套标签、代码块/注释/变量块/MVU 的交互缺组合测试。
4. **DOM 保护**：`dom/observer.js` 已测 Diff 按钮投影和消息外 mutation；宿主输入重写、theater/Shadow DOM 观察与卸载清理仍缺直接测试。`dom/protection.js` 的宿主选择器和跳过用户消息行为也缺直接测试。
5. **Deep Clean 编排**：`scan.js`、`programProcessing.js`、`aiPlanning.js`、`review.js`、`apply/index.js` 缺完整流程测试。
6. **角色卡写入**：`deepClean/apply/character.js` 的目标字段并发修改/合并行为缺直接测试，不同于世界书/人设/聊天已有测试。
7. **Deep Clean Review 编辑**：可编辑比较的取消、竞争和等待编辑完成缺测试。
8. **终稿组合**：`partial`、`unchanged-targets` 等所有 pending apply 结果与 final cleanse 的组合未完全覆盖。
9. **Diff 元数据迁移**：旧 `hasAiTrace/finalSource` 到 canonical 的破坏性迁移缺专门测试。
10. **事件绑定**：废弃绑定与保留键盘路径已有 `tests/event-bindings.mjs` 静态回归；导览与 modal 的 Escape 组合已有 `tests/guided-tour.mjs`；顶层 `.off(selector)` 的幂等性、与其它扩展 selector 冲突和真实传播顺序仍缺测试。
11. **真实宿主**：没有自动测试能证明 SillyTavern/Luker 的 DOM、事件顺序和保存行为。

## 新增测试规范

- 优先复用 [tests/helpers/host.mjs](../tests/helpers/host.mjs)：
  - `installFakeHost` 注入 settings/chat/saveChat/context；
  - `installDocumentStub` 提供最小 document；
  - `installTavernHelper` 替换生成 API；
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
| 启动 | 首次加载、重复启动、设置迁移失败后可重试 |
| 流式 AI | 提前请求、终稿所有权、取消、空响应、异常 JSON；普通 SillyTavern 主聊天流式期间启动/取消插件 AI 不互相干扰，发送/停止按钮不被后台请求占用 |
| 非流式 AI | 新 Swipe 槽未物化、延迟保存、终稿只跑 Program |
| 用户编辑 | 自动任务 stale；手动改写保留编辑尾部 |
| Swipe | 切换、删除、非流式槽位、Difference 元数据重编号 |
| 聊天保存 | 保存中切聊天、关闭页面、失败重试、integrity 未变化 |
| Difference | 片段/全文、撤回、重净化、相关规则、`aiUnchanged` 标记 |
| Deep Clean | 初始选择取消、运行中停止、并发修改拒绝、部分失败、Direct Apply 全失败、V1 迁移失败提示；普通 SillyTavern 缺少生成/取消能力时在读取资源前提示并保留初始选择，可切换仅程序 |
| Shujuku | V1 样本、V2 追加、行/列/原值变化、arm 后新增日志 |
| UI | 桌面/移动、auto/明/暗主题与不透明弹层、嵌套风险确认/toast 遮挡、双字号、真实 Esc/焦点恢复/滚动锁、减少动效；Luker 无 TavernHelper 的输入框按钮/模型拉取/复制，输入区局部与整体重建、快捷回复共存；Luker 安装酒馆助手时启动仍不读取其全局/脚本库，工具页确认后的 canonical 旧脚本清理、取消/失败提示；普通 SillyTavern 延迟助手、按钮同步失败恢复、同 ID 用户脚本冲突、模型拉取与生成 |
| 导览 | 主界面与 Deep Clean 动态目标、手机端可见性、正常/首次/错误层 Esc 只关闭导览并恢复入口焦点，不启动处理 |
| 诊断 | 安全日志和 Deep Clean 诊断不含正文/密钥；AI 上下文仅内存显示请求凭据已遮蔽的请求/响应正文；分组复制、清空、不自动上传 |

未在目标宿主执行的项目必须写“未实测”，不能以单元测试代替宿主验收。
