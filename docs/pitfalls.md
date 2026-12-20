# 复发陷阱与防护手册

> 类型：手册/经验库 | 状态：current | 最后核对：2026-12-20 | 适用：dev、test / manifest 3.10.x

按 architecture 的修改导航或下方索引定位 P-xx，只展开相关条目。每条依次记录现象、根因、防护、回归、禁止捷径和剩余风险；代码和测试是最终事实。

## 陷阱索引

| ID | 一句话问题 | 主要回归 |
|---|---|---|
| P-01 | 流式 AI/Program 预览不得落为终稿 | `streaming-final-text` |
| P-02 | deferred apply 失败必须交还 Program | `finalization`、`finalization-requests` |
| P-03 | 用户编辑后自动 AI 不得按旧快照覆盖 | `finalization` |
| P-04 | 定时任务必须可取消、异常不得悬挂 | `finalization-requests` |
| P-05 | 切聊天不能串写，卸载不能丢保存 | `persistence`、`host-order` |
| P-06 | Luker 新 Swipe 槽未物化时只写 `mes` 并延迟保存 | `host-order` |
| P-07 | retention 与 cleanse/apply 不得重复入队 | `incremental-save-count` |
| P-08 | 无异常不等于保存已确认 | `persistence` |
| P-09 | 深度清理不得用局部校验覆盖整份资源 | `deep-clean-write-safety`、`deep-clean-write-chat` |
| P-10 | Shujuku V1 迁移失败不得重复迁移 | `deep-clean-v1-retry` |
| P-11 | 深度清理部分失败不得报告全部成功 | `deep-clean-summary`、`deep-clean-write-lifecycle` |
| P-12 | 任意完整 EJS 模板必须跳过 | `deep-clean-summary` |
| P-13 | 简易规则、空候选和 sticky flag 必须统一语义 | `rules-input` |
| P-14 | 边界回抄只做有证据的裁剪，不能越修越激进 | `boundary-*`、`narration-copies` 等 |
| P-15 | Diff 是持久 schema，字段和迁移必须全链路同步 | `unchanged-targets` 等 |
| P-16 | 不得借合并/重构复活已删除功能 | `removed-features`、`luker-host` |
| P-17 | Shujuku V2 回放和真实存档兼容风险 | `shujuku-replay`、`shujuku-replay-timeline`、`shujuku-realtime` |
| P-18 | 用户正则没有 ReDoS 隔离，不得声称已有防护 | 无专项测试 |
| P-19 | 顶层事件绑定和原生对话框是已知技术债 | `event-bindings`、`guided-tour`，命名空间冲突仍缺测 |
| P-20 | 自动预设绑定不得绕过未保存检查 | `presets` |
| P-21 | 深度清理超时必须用预设配置，停止必须用请求 id | `streaming`、`ai-transport` |
| P-22 | 消息栏原生 button 会带出浏览器默认外观 | `diff-button-live` |
| P-23 | SillyTavern 后台 AI 请求不得占用或干扰宿主生成状态 | `ai-transport`、`sillytavern-lifecycle`、`tavern-helper-boundary`、`composer-button` |
| P-24 | 滚动后点击规则组，透明复选框获得焦点使整窗滚出视口 | `rules-focus` |

索引中的测试名均位于 `tests/`。正文保留证据和剩余风险；不要仅凭这一行的摘要修改防护条件。

## P-01 流式预览被当成终稿写回

- **现象**：AI 规则候选或流式临时替换进入聊天正文，或仅残留在界面，导致显示与保存的正文不一致。
- **根因**：把 `streamingFrame.programText` 直接当成最终 Program 结果；流式 frame 只是视觉投影，包含临时替换和 AI 候选。
- **当前防护**：`chat/cleanse.js` 的 `cleanseMessageDataAtIndex` 始终从源文本调用 `applyScopedReplacements`。绘制前复核当前生成、processor、消息、Swipe 和原文，终稿或宿主报错撤销待绘制帧。Luker 自动续写中间轮也会传 `isFinal: true`，`host/streaming.js` 按外层 `suppressEmit` 将这帧限制为预览。真正终稿也会传 `deferEmit`，不能据此跳过终稿。此时宿主已重绘正文，禁止再次绘制预览，避免正文没变时临时替换残留。
- **回归**：`tests/streaming-final-text.mjs` 模拟两轮生成，使用跨轮匹配、重复执行会再次改变正文的规则，核对原文、Swipe、Diff 和插件保存次数。另模拟两宿主关闭自动改写、仅命中 AI 候选时的终帧显示。
- **禁止**：为了“保持流式视觉一致”直接提交预览帧；在 UI/流式模块里另跑终稿规则。
- **剩余风险**：宿主 processor 的补丁与宿主版本耦合，仍需真机验证。

## P-02 deferred apply 失败却占有终稿

- **现象**：AI 改写失败/过期/未应用，但普通规则没有接管终稿，消息停在旧内容或被错误标记。
- **根因**：忽略 `flushPendingAiRewriteApplyForMessageKey` 的返回值，或在 fallback 未应用时无条件 `return true`。
- **当前防护**：`aiRewrite/finalization.js` 的 `resolveAiRewriteFinalCleanse` 处理延迟结果时核对实际提交或回退是否成功。部分目标未改写或被拒绝时，已提交的结果仍拥有终稿。未提交才交还 Program。AI 已接管终稿时，主动终止定时任务或在途请求均尝试 Program 回退。原目标无法定位且消息仍有效时，由宿主事件或晚到的回退路径执行一次普通净化。
- **回归**：`tests/finalization.mjs`、`tests/finalization-requests.mjs`。
- **禁止**：只判断“有任务”而不判断“写回真的发生”；把 pending apply 的失败当作成功。
- **剩余风险**：部分目标被边界检查拒绝时仍需核对真实宿主顺序。

## P-03 用户编辑后自动任务继续写回

- **现象**：用户手动编辑正文后，自动 AI 仍按旧快照覆盖编辑。
- **根因**：自动任务只比较最初文本；如果直接全量比较，又会把宿主正常追加的尾部误判为 stale。
- **当前防护**：`MESSAGE_EDITED` 按分支标记编辑。宿主终稿事件使用确认前的分支标记，在重置 Diff 前复核目标。已有请求时比对认领正文，尚未认领时保护已编辑的分支，XML 提前调度也不能重新认领。定时任务已因目标失效而结束时，后续终稿事件不能再清除其他分支的阶段。`aiRewrite/task.js` 的 `hasEditedAiRewriteTarget` 也用于写回前复核。
- **回归**：`tests/finalization.mjs` 覆盖编辑、响应、终稿交换顺序，保留旧阶段及其他消息的手动请求。
- **禁止**：绕过任务身份直接写消息；仅凭文本长度或尾部变化判断安全。
- **剩余风险**：其他扩展直接改 `mes` 但不触发 `MESSAGE_EDITED` 时无法证明安全。

## P-04 定时任务无法取消或异常后悬挂

- **现象**：用户取消后定时器仍发起请求；回调抛错后任务永久停在 scheduled。
- **根因**：`setTimeout` 句柄没有保存；回调没有统一 catch。
- **当前防护**：`aiRewrite/runtime.js` 保存 `scheduledRun.timer`，取消时 clear 并终止请求；调度回调有统一错误处理。
- **回归**：`tests/finalization-requests.mjs` 的“cancelling a scheduled automatic run prevents it from starting”。
- **禁止**：使用不可取消的裸 `setTimeout`；在调度任务里吞掉异常。
- **剩余风险**：底层 fetch/TavernHelper 不响应 abort 时，取消只能丢弃结果，不能保证立即停止上游。

## P-05 切换聊天后存错聊天或关闭页面丢保存

- **现象**：净化后快速切聊天，旧内容被写入新聊天；关闭页面丢失最后一次修改。
- **根因**：异步保存没有聊天身份校验；`CHAT_CHANGED` 触发时宿主已经切换，不能在事件里补存旧聊天。
- **当前防护**：`host/context.js` 用群组 ID 或角色头像标识（缺少时用角色 ID）区分同名聊天。保存队列在 `CHAT_CHANGED` 时递增会话序号，防止重开同一聊天后误用旧任务。延迟 Swipe、待保存和重试均核对入队身份，切换后跳过并记录 `discarded-chat-switch`。`pagehide`/`beforeunload` 的 flush 也处理延迟任务并等待在途保存。
- **回归**：`tests/persistence.mjs` 覆盖保存队列。另由 `tests/host-order.mjs` 冻结队列定时器，分别派发两个卸载事件，验证已填槽立即保存、连续事件不重复保存，以及取消生成后仍等待空槽填充。
- **禁止**：在切换事件中保存旧聊天；每个调用点直接 `saveChat`；移除身份守卫；把不同聊天的待保存合并成一条。
- **剩余风险**：同一聊天在保存途中再次入队、且在保存返回前切换聊天时，仍只能放弃并记录，无法补存；宿主是否在调用时冻结保存上下文需真实 Luker 验证。

## P-06 Luker 新 Swipe 槽尚未物化

- **现象**：非流式或流式生成后，保存的 Swipe 数组中新槽是 `null`，界面或下次加载异常。
- **根因**：Luker 和 SillyTavern 的 `saveReply` 先扩展 `swipes`，等消息与渲染事件处理完才把 `mes` 复制到槽。单次定时器可能早于异步监听器结束。
- **当前防护**：`getPendingHostSwipeSlot` 可在 Swipe 消息事件前阻止保存。只有绑定的消息回执允许 `commitCurrentMessageText` 在空槽时只写 `msg.mes`。队列复核真实槽位，目标变化记 `swipe-target-changed`，等满 30 秒仍为空记 `swipe-slot-timeout`，两者均跳过本次保存。
- **回归**：`tests/host-order.mjs` 在 Program、AI 和回退写回后直接观察宿主保存快照。验证自动入队时手动补入队或提前 flush 会掩盖漏存，重复请求合并需单独验证。
- **禁止**：直接写未物化的槽；把 pending slot 当成 `null` 分支拒绝；把延迟保存改成同步保存。
- **剩余风险**：页面若在宿主填槽前关闭，异步 flush 可能来不及完成。超时后需核实宿主存档。

## P-07 retention 与 cleanse 双重入队

- **风险**　净化和裁剪分别入队，可能重复保存。队列合并可能掩盖重复入队。
- **当前防护**　`chat/cleanse.js` 和 `aiRewrite/apply.js` 调用 `maintainDiffRetention({ queueSave: false })`，合并变更后统一入队。独立裁剪保留默认保存行为（C-10）。
- **回归**　`tests/incremental-save-count.mjs` 核对合并后的宿主保存次数和快照。
- **禁止**　在同一操作中重复入队，或从 Diff 渲染、UI 投影触发保存。

## P-08 把“没有异常”当作保存成功

- **现象**：`saveChat` 返回 undefined 或没有抛错，但 Luker integrity 没变，实际没有确认落盘。
- **根因**：Luker 的 `saveChatConditional` 可能内部吞错；integrity 是服务端确认信号，不是普通的返回布尔值。
- **当前防护**：只有保存前后属于同一会话且两次 integrity 均非空、值不同才记 `success`。切换后收到回执、缺失或未变化时记 `unconfirmed`。缺少保存函数记 `unavailable`。同步或异步返回 `false`、抛错或拒绝时只在原会话重试一次，再失败记 `failed`。
- **回归**：`tests/persistence.mjs` 分别记录上下文和备用入口的调用，覆盖上下文更换、保存函数缺失、返回 `false`、抛错重试和 integrity 观测。
- **禁止**：只看函数是否抛错；把 `saveChat` 返回 undefined 当作成功；把 integrity 未变化直接认定为失败并反复重试；把诊断结果展示给用户时泄漏聊天正文。
- **剩余风险**：无 integrity 环境只能报告 `unconfirmed`，无法得到强确认。

<a name="p-09-deep-clean-只校验目标条目就整文件写回"></a>

## P-09 深度清理只校验目标条目就整文件写回

- **现象**：写入世界书/人设/角色时，其他条目或字段的并发修改被整文件覆盖。
- **根因**：读→修改→写之间没有重读完整文档并比较指纹；只校验目标 entry 不够。
- **当前防护**：
  - 世界书 `deepClean/apply/worldBook.js` 写前重读完整文档并比较 `stableStringify`。Luker 在服务端检查目标条目，替换 `content` 后重读核对，用最新整本更新缓存。
  - 人设 `persona.js` 写前重读完整 settings，写前和回执后都复核实时人设条目与当前描述。Luker 条件更新目标描述，同时检查 `user_avatar` 和受影响的当前描述，缺失字段也要检查。
  - 聊天 `chat.js` 按来源重读整个分支，包含聊天头、非目标消息、其他 Swipe 和 Shujuku 数据。保存返回后再次核对实时分支指纹及消息引用，通过后才同步变更、清除对应 `display_text` 并更新 integrity。冲突用 `DeepCleanPartialWriteError` 提醒已写入、需复核，禁止自动重试。
  - 深度清理仅将缺少 `swipes` 或 `swipes: null` 的助手消息视为主分支。数组中的空槽不能作为目标，其他畸形容器跳过。对象型 Swipe 原地修改 `mes`，保留其他扩展字段。清理目标槽与对应 `swipe_info` 的显示缓存，仅当前槽还需核对并同步消息正文和显示缓存。普通聊天的待分配槽仍按 P-06 处理。
  - 角色 `character.js` 按目标字段重读比对。备用开场白和内嵌世界书条目按整数组校验，忽略无关统计字段。Luker 写入时再次检查标量和受影响的整数组，只改目标位置。内嵌条目按唯一 ID 重新定位，不沿用扫描时的下标。精简角色镜像可能缺少正文，单独与自身快照比较。服务器接受请求后重新读取目标值，校验通过且本地未变才同步。
  - Luker 的 `/patch` 在一次请求内执行 `test` 和 `replace`。路径段转义 `~` 和 `/`。409 拒绝写入，成功响应缺少预期回执则报告需复核。接口不可用时也禁止转用无条件保存。
- **回归**：`tests/deep-clean-write-safety.mjs`、`tests/deep-clean-write-chat.mjs`。
- **禁止**：为减少请求删除第二次读取；用只校验目标项的指纹替代完整文档校验。
- **剩余风险**：普通 SillyTavern 仍走世界书编辑、设置保存和角色属性合并接口，最后一次重读与实际写入之间仍有并发窗口。Luker 角色补丁返回 404 也可能是角色已删除，不能据此切回合并接口。

## P-10 Shujuku V1 迁移后保存失败

- **现象**：V1→V2 迁移已经写入，但后续普通变更保存失败；用户重复扫描可能重复迁移或覆盖编辑。
- **根因**：迁移和修改分两次保存。如果把迁移后首次读回的存档当作新基准，另一端的新增消息可能只存在于存档中。此时给实时聊天更新版本号，会让下一次整档保存覆盖那些消息。
- **当前防护**：`deepClean/apply/chat.js` 先在迁移副本上预检全部候选，阻断唯一约束冲突和同隔离区混用 V1/V2 目标。每次写前按 P-09 复核并检查运行归属。
  - 以首次提交的迁移快照为准，只按回执更新 `chat_metadata.integrity`。Luker 回执必须带版本，SillyTavern 未返回版本时保留原值。首次重读、重试重读和写前复查均须匹配同一整档指纹。实时消息的 `Date` 按 JSON 序列化值比较，避免生成时间被误判为变化。
  - Luker 聊天版本冲突返回 409，SillyTavern 返回 400。两种状态都不重试。其他后续保存失败最多重试一次。迁移成功后若停止或发生冲突，保留部分写入回执，提示保留本地编辑、重新加载核对。
- **回归**：`tests/deep-clean-v1-retry.mjs`。
- **禁止**：把“迁移保存成功”当作整个 apply 成功；失败后自动重新迁移；重试前跳过 live chat 比较。
- **剩余风险**：真实 V1 样本和复杂聊天分支仍需要手工验证。

## P-11 深度清理部分失败却报告“全部完成”

- **现象**：有 unit 失败，但完成页显示全部成功；applied/failed/retained 计数重叠。
- **根因**：计数集合不互斥；`unprocessed` 被硬编码；Direct Apply 不检查全部失败。若在内层先记录失败并执行停止清理，外层会把错误误判为主动停止。
- **当前防护**
  - 同一 AI 请求仅部分条目通过时保留有效结果，全部未通过则计为请求失败。`deriveDeepCleanCompletionSummary` 单独统计写入结果和 `failedUnits`。完成页和诊断共用 `hasFailures`，回退成功也报告 AI 失败。
  - 安全 JSON 的 `aiFailureCounts` 逐次记录失败原因，同次同类只计一次，包含部分成功和后来恢复成功的尝试。原计划组最终仍有失败才计为失败或部分成功，未发送的鉴权跳过另记。配置缺失也会触发回退。`aiAttemptCount` 计进入传输层的尝试，无法证明供应商已收到。`recentAiFailures` 按最新在前保留最近 10 次失败或部分成功的主要原因、规模与可用响应统计。区分纯空白、仅推理、明确截断、过滤、拒答、结构不支持、外层或流式 JSON 错误与改写 JSON 错误。`aiRequestMax` 分别记录单次计划条目数、目标数、提示词长度和已取得响应文本长度的最大值（字符串 `length`）。读写本地记录时仅保留固定类别、有效 HTTP 状态、布尔值和数值，不保存正文、异常原文或目标 ID。旧记录缺少这些字段时不推算原因。
  - `writeFailureCounts` 每个失败写入单元只计一次。一个单元可能涉及多项修改，`failedUnitCount` 与 `failedItemCount` 分开统计。`partialWriteUnitCount` 是其中服务端已接受写入、仍需核对的单元数，迁移后的错误可同时保留后续请求的 HTTP 状态。诊断页与安全 JSON 不持久化资源名称、定位信息或失败明细。
  - `shouldAbortDeepCleanDirectApply` 在当前批次写入全部失败时中止。直接写入与预处理错误由外层统一上报。异常中止与主动停止都在清理运行前汇总各批回执，单列无回执项，不将其计入保留原文。错误页保留此前已应用的项数和失败资源明细。诊断保留 `direct_apply_all_failed`，不保存资源明细。本地存储不可用或配额耗尽时仍返回汇总或错误。
  - 直接应用和审核应用停止时等待当前单元返回，按回执区分已应用、失败或需复核。因停止而取消的写入不计失败。停止时有失败才记 `stopped_with_failures`，主动停止不覆盖最近成功记录。
- **排查“输出达到长度限制”**　若同一请求的 `finishReason=length`、`contentType=reasoning_only`、`contentLength=0`，且推理与输出 token 计数相等并大于零，说明本次生成只产生了推理，未返回改写正文。完成页和诊断根据最近失败记录提示关闭思考，AI 上下文按单次请求提示。保留 `output_truncated` 计数，不自动拆批。“稳定”限制每批内容和目标数量，无法限制推理用量。仅凭 `length` 或导出统计无法确定上限由哪一层设置。
  - 先核对「AI → 生成参数」与深度清理的请求预览。Max Tokens 填 0 时插件默认不指定上限，切换规则集不会改变它。对照[请求诊断](architecture.md#6-深度清理)中的设置值和请求值，检查附加参数与排除字段。旧记录缺少这些字段时不推算。
  - 使用 DeepSeek 官方接口时，可选 DeepSeek 模板并关闭思考后小范围复测。`custom` 连接不会按模型名自动套用模板，需核对附加参数及中转是否支持关闭思考。
- **回归**：`tests/deep-clean-summary.mjs`、`tests/deep-clean-view.mjs`、`tests/deep-clean-write-lifecycle.mjs`、`tests/deep-clean-execution.mjs`、`tests/ai-transport.mjs`。
- **禁止**：把写入失败归入保留原文，或把所有 AI 失败项都算成保留原文。
- **剩余风险**：停止无法撤销已发请求。宿主长时间无响应时仍需等待，连接中断后应核对实际存档再决定是否重新扫描。见 [D-015](decisions.md#d-015-deep-clean-停止后保留写入回执)。

## P-12 EJS 模板被当作普通正文

- **现象**：深度清理修改了包含单个 `<%= ... %>` 的模板内容。
- **根因**：旧启发式要求多个标签或代码占比阈值，单标签漏判。
- **当前防护**：`deepClean/contentItems.js` 的 `isSuspectedEjsTemplate` 对任意完整 `<% ... %>` 跳过；Program 处理也复用该标记。
- **回归**：`tests/deep-clean-summary.mjs`。
- **禁止**：用“估计代码占比”代替完整标签检测；只在 UI 层跳过。
- **剩余风险**：不完整/跨行异常模板的识别边界需按真实样本确认。

## P-13 规则输入的隐藏语义

- **现象**：
  - 替换候选因分隔符/尾部换行产生空项，意外删除命中内容；
  - 简易规则里的 `|` 被当正则 alternation；
  - 未闭合 `{` 报错或行为不一致；
  - `?` 在旧/新编译器行为不同；
  - `/a/gy` 只从 `lastIndex` 匹配，静默漏匹配。
- **根因**：两套简单编译器分叉；空字符串既表示“删除”又表示“解析产物”；保存时没有统一校验；sticky flag 未规范化。
- **当前防护**：保存前由 `rules/events.js` 分别调用 `rules/engine.js` 的 `validateSimpleTargetInputs` 和 `rules/regex.js` 的 `validateRegexTargetInput`。简易模式复用 `compileSimpleTargetPattern`，正则模式去掉 `y`、补齐 `g`。零宽匹配的检查范围见 P-18。
- **回归**：`tests/rules-input.mjs`。
- **禁止**：在 `diff/relatedRules.js` 或 UI 预览中另写简易编译器；只修复一条路径。
- **范围标签**由 `scope/model.js` 的 `resolveScopeRanges` 统一配对。取第一个结束标记会漏掉同名嵌套的外层尾部。AI 匹配与提示词在配对前屏蔽变量块和启用保护的注释，回归见 `tests/scope-tags.mjs`。

## P-14 边界回抄启发式越修越激进

- **现象**：为了去掉 AI 抄来的对白/叙述，误删原文事实、否定、相邻目标或引用；或者只修改目标文本却污染 source range。
- **根因**：模型返回是自然语言，边界不可靠；本地只能做有原文锚点、保留后缀和范围证据的裁剪，不能做通用语义去重。
- **当前防护**：`boundaryDialogue.js`、`boundaryCompletion.js`、`narrationCopies.js`、`adjacentContinuation.js` 只在证据充分时裁剪/拒绝；`apply.js` 保持源文本；测试覆盖幂等和源范围不变。
- **回归**：`tests/boundary-dialogue.mjs`、`boundary-writeback.mjs`、`narration-copies.mjs`、`adjacent-continuation.mjs`、`manual-rebase.mjs`。
- **禁止**：
  - 用“相似度”或模糊匹配直接删文本；
  - 在一次修复中同时放宽多个保护条件；
  - 为了消除一次误判删除负面/事实保护；
  - 直接改写 `sourceText` 再把偏移用于原正文。
- **未决点**：dev 当前在每组拒绝项上仍可能发一次 `boundaryRepair` 请求；main fix36 声称移除额外边界/格式纠正请求。两种语义尚未统一，是否继续保留额外模型请求**待确认**。任何调整都要先定策略，再改测试，不能两边混用。

## P-15 Diff 元数据是持久 schema，不是临时对象

- **风险**　写入和读取的格式不一致会使旧阶段失效。裁剪或删除 Swipe 时还可能误删撤回保护、错配分支。
- **迁移**　`migrateChatDiffMetadata` 要求旧 `hasAiTrace`/`finalSource` 记录含原文和 Program 文本。有 AI 轨迹时还需 `finalSource === "program"` 和 AI 文本。不兼容的阶段记录会被删除。旧 `__blai_is_reverted` 独立迁移，保护范围仍跨 Swipe（C-07）。
- **禁止**　绕过 `diff/messageMeta.js` 改字段。变更时同步核对校验、读写、迁移、裁剪和 Swipe 重编号。
- **回归**　`tests/unchanged-targets.mjs` 覆盖分支标记、撤回与裁剪，迁移等见[缺测区](testing.md#已知缺测区)。

## P-16 以“恢复上游完整功能”为由复活已删除模块

- **现象**：合并/重构时重新加入 TauriTavern、匿名反馈、版本检查、manifest helper，或把 main 的全局 AI 预设语义带回 dev。
- **根因**：上游 main 仍包含这些代码；只看文件差异会误以为 dev 缺失。
- **当前防护**：`tests/removed-features.mjs` 检查模块不存在、设置页无反馈/版本入口；`tests/luker-host.mjs` 检查 Tauri 字符串消失；merge 计划要求逐项取舍。
- **回归**：上述两文件。
- **禁止**：整文件采用 main；删除产品边界测试；把已删除模块作为“未使用代码”重新引入。
- **剩余风险**：上游未来版本可能出现新功能，需要重新判断，不是永久黑名单。

## P-17 Shujuku V2 和真实数据格式风险

- **现象**：本地逻辑通过，但真实存档回放失败、写入到错误 sheet/row/column，或日志 revision 不连续。
- **根因**：V2 依赖 checkpoint + log 回放、业务列投影、revision 链和真实隔离数据。合成数据只能覆盖部分协议组合。
- **当前防护**
  - `storageEvidence.js` 分类证据。最新 full 的数据损坏，或 `compatTransitionCheckpoint` / `spv79TransitionCheckpoint` 的截止位置仍覆盖该 full 时，停止回放，禁止回退到旧快照写入。截止位置按宿主消息下标计算，不计聊天头。
  - `logReplay.js` 分隔离区合并新旧单表时间线，结构事件按表头和 `row_id` 复用行。行和元数据操作只能指向已校验的 `sheet_` 表。连续行操作的索引仅在当前隔离区内复用，切换到 SQL、结构事件或替换表前必须先写回回放副本。无法确定旧列去向、事件序号重复或新日志会排在目标表事件之前时拒写。
  - `sheetIdentity.js` 以规范化显示名和 `sourceData.tableAliases` 判断表身份，排除作为键或自身 UID 的别名。结构事件沿用旧名，隐藏按身份处理。缺少模板依据时禁止按字典序挑选活动表。
  - `replay.js` 分开处理宿主可见性、物理列定位与手工写集，重排或缺列时只处理宿主与 SQL 映射都可见的列，写前检查行标识和原值。整批赋值后重新入库校验。`sqlRuntime.js` 装载快照时使用 `INSERT OR ABORT`，防止唯一约束冲突时静默丢行或覆盖行。
  - `realtime.js` 收集新增日志失败时清除本次登记。`updateRow` 抛错或未返回 `true` 时保留登记，等下一次回调重读并核对原值，不立即循环重试。此前已成功写入的行按 `partial` 报告。期间另有新任务登记并收到回调时继续处理新任务。
- **回归**：`tests/shujuku-realtime.mjs` 覆盖 arm 后回调解交织、失败重试、partial 报告和切聊天清理；`tests/deep-clean-v1-retry.mjs` 覆盖 V1 迁移；`tests/shujuku-replay.mjs` 覆盖 V2 回放、迁移契约、冲突拒写与 revision 追加。新增表身份、结构事件与版本继承的用例见 `tests/shujuku-replay-timeline.mjs`。
- **禁止**：用“本地 fixture 通过”宣布兼容；只读 `perSheetCheckpoints` 或按表名排序事件；简化 revision 校验；按行号或 DDL 列顺序猜测单元格位置；把部分写入记成 `no-changes`。
- **剩余风险**：宿主可依赖当前模板区分共享别名的不同表，离线回放可能保守拒绝。复杂历史和新格式仍需在真实存档副本上验证。

## P-18 用户正则没有 ReDoS 隔离

- **现象/风险**：用户输入灾难性回溯正则时，主线程可能长时间阻塞。
- **当前防护**：`compileRegexTarget` 检查空串和固定探测文本，可能漏掉依赖特定上下文的零宽匹配。规则计数、AI 匹配与 Diff 选区遍历用 `matchAll` 跳过零宽命中，避免手动递增一个 UTF-16 单元后在代理对起点反复命中。`applyCompiledReplacementsWithTrackedRanges` 跳过零宽替换并置 `valid: false`。这些检查无法限制回溯耗时。
- **内置整句规则**：以 `[^。！？\n]*` 开头的六条启用目标限定从文本开头、句末标点、换行或 `>` 后尝试，减少长无标点正文的重复扫描。`>` 保留 XML 正文起点。只更新内置数据，不改写已存预设或用户正则。
- **回归**：`tests/rules-input.mjs` 覆盖零宽拒绝、Unicode 零宽命中后的有效匹配和替换防护。`tests/builtin-preset.mjs` 检查整句命中的位置、捕获和 XML 起点。通用 ReDoS 隔离无专项测试。
- **禁止**：声称已有 ReDoS 防护；为了“性能”随意把用户正则放到无界 `exec` 循环。
- **剩余风险**：这是待评估风险，不是已确认事故。是否引入 worker、输入上限或超时需单独决策。

## P-19 顶层事件绑定与原生对话框的遗留问题

- **风险**　多个模块在 `document` 上绑定事件，`.off(event, selector)` 可能解除其他扩展的绑定。规则、预设和 AI 设置仍有原生对话框，在移动端或无头环境下难以控制。
- **当前防护**　新弹窗使用 `ui/modal.js`，切换供应商清除已填连接、API 预设的同名覆盖、放弃改动后切换、删除以及自动预设绑定等操作共用 `ui/notifications.js` 的 `showRiskConfirmModal` 队列。确定、取消、Esc 或背景点击只回答当前问题。程序关闭或重建界面时通过 `onDispose` 取消所有等待中的确认，避免一次点击批准多项操作。
- **快捷键**　两宿主的聊天快捷键在 `document` 冒泡阶段处理。主窗口和弹窗只在打开期间捕获冲突键，保留原生输入、选区和插件局部按键。组合输入中的 Enter 和 Esc 不提交或退出。宿主原生对话框优先，导览优先于底层工作区，楼层数滑块自行处理 Esc。
- **移动端返回**　Luker 安卓和鸿蒙客户端先处理全屏及网页历史。交给网页后，宿主可能直接关闭聊天，不一定派发 Esc。`bindLukerBackHandler` 只在有原回调时接入。最后一层关闭或重置时恢复原回调，若已有其他扩展接管则仅停用本层并透传。不改网页历史。
- **回归**　`tests/event-bindings.mjs` 静态核对绑定、键盘和重置路径。`tests/guided-tour.mjs` 模拟导览与弹窗的 Escape 监听。`tests/ui-flows.mjs` 验证确认顺序、关闭清理、焦点与宿主快捷键隔离。真实传播顺序和命名空间冲突仍缺测。
- **禁止**　未核实选择器冲突范围就批量改绑，或新增裸 `confirm`/`prompt`。
- **剩余风险**：已知技术债，暂缓处理。

## P-20 自动预设绑定绕过未保存检查

- **现象**：切换角色卡或 SillyTavern 对话补全预设时，自动绑定直接替换当前规则和提示词，当前预设里尚未保存的改动被静默丢弃。
- **根因**：`presets/application.js` 的 `applyCharacterPresetBinding` 只比较目标预设名，没有调用 `hasActivePresetUnsavedChanges`；手动切换有确认，自动路径没有。
- **当前防护**：自动绑定在切换前检查未保存改动；有改动时用 `showRiskConfirmModal` 询问是否先保存。确认后复核当前预设和绑定目标未变化，再把当前规则和提示词写回当前预设并保存，最后应用绑定；取消或确认期间上下文已变化则保留当前规则、跳过本次自动绑定，并更新绑定签名避免同一上下文反复提示。
- **回归**：`tests/presets.mjs` 覆盖保存后切换、取消保留、确认期间换预设、无改动直接切换和补全预设绑定。
- **禁止**：静默覆盖未保存改动；在确认前先 `applyPresetByName`；在该路径新增裸 `confirm`。
- **剩余风险**：确认期间快速连续切换聊天时，绑定按队列串行处理，后一次可能再次询问；真实宿主中模态与聊天切换事件的交互未实测。

## P-21 深度清理超时与停止身份

- **现象**：深度清理请求固定 300 秒超时，用户把 AI 超时调短也不生效；停止深度清理时用空 `generation_id` 调用 `stopGenerationById`，可能停错生成或停不掉。
- **根因**：旧路径固定超时，生成配置没有携带请求 ID，取消时也未排除空 ID。
- **当前防护**：`deepClean/aiProcessing.js` 取冻结 API 设置的 `timeoutMs`（1–120 秒），每个请求生成独立 `veridis-deep-clean-*` ID。`aiRewrite/generation.js` 的 `callAiRewriteGenerateRaw` 仅在助手传输中按非空 ID 调用 `stopGenerationById`。
- **回归**：`tests/streaming.mjs` 覆盖 API 预设超时。`tests/ai-transport.mjs` 覆盖空 ID 不停止、按 ID 精确停止。主聊天生成期间通过 `requestDeepCleanStop` 停止后台请求，核对主聊天状态和下一请求是否发出。代理路径直接统计助手全局对象读取次数，避免访问异常被捕获后漏报。
- **禁止**：恢复固定 300 秒；用空 id 调 stop；在代理传输里依赖 `stopGenerationById`。
- **剩余风险**：真实 TavernHelper 是否按 id 精确停止、超时后宿主是否立即中断上游均未实测；代理路径仍只依赖 fetch abort。

## P-22 消息栏原生 button 带出浏览器默认外观

- **现象**：消息操作栏的“净化前文透视”显示为灰色圆角方块，时钟图标几乎不可见，和相邻的宿主图标按钮不一致。
- **根因**：为键盘可访问性把入口从 `<div class="mes_button fa-solid ...">` 改成原生 `<button>` 后，宿主 `.mes_button` 样式仍按 `div` 编写，只设置 cursor/透明度和间距，没有重置原生控件的 `appearance`、背景与边框；浏览器默认的 `buttonface` 背景、outset 边框和默认 padding 直接可见。
- **当前防护**：`styles/diff.css` 的 `.blai-diff-btn` 显式重置 `-webkit-appearance/appearance`、`background`、`border`、`padding`、`margin` 和 `color`，同时保留原生 button 的键盘语义；消息 DOM 仍由 `diff/view.js` 唯一投影。
- **回归**：`tests/diff-button-live.mjs` 的原生键盘控件测试与 `reset native button chrome` 样式断言。
- **禁止**：为消除外观把入口改回不可聚焦的 `div`/`role="button"` 点击模拟；依赖宿主主题替我们重置原生按钮外观。
- **剩余风险**：真实 Luker 主题（尤其自定义主题）下的实际渲染、焦点轮廓和移动端间距未实测；静态 CSS 断言不能替代宿主查看。

## P-23 SillyTavern 后台 AI 请求不得占用或干扰宿主生成状态

- **现象**：普通 SillyTavern 的插件 AI 改写可能让宿主发送按钮进入停止状态，用户停止主聊天会连带取消插件请求；插件按 ID 停止后台请求时又会发出宿主 `GENERATION_STOPPED`，把仍在进行的主聊天流式状态清除。酒馆助手延迟初始化或脚本写入失败时，输入框按钮开关还可能与真实脚本状态不一致。
- **根因**：`generateRaw` 默认 `bindToStopButton` 为 true，插件未传 `should_silence`；同一 AbortSignal 在编排与传输两层重复注册停止监听；宿主停止事件没有区分插件后台 generation ID；脚本同步未等待能力就绪，也未统一处理同步异常和异步拒绝。
- **当前防护**：
  - 助手请求显式设置 `should_silence: true`，取消只由传输层按非空 ID 停止一次。底层兼容空 ID 的调用，此时只要求 `generateRaw`，取消时不调用停止接口。
  - 宿主收到 `veridis-ai-rewrite-*` 或 `veridis-deep-clean-*` 的停止事件时保留主流式状态，其他或无 ID 事件照常处理。
  - 普通消息的 `getAiConfigIssue` 同步检查生成和取消能力，未就绪时可在调度前返回。传输层和深度清理预检可等待助手就绪，默认超时 2 秒。深度清理预检失败时保留初始选择。
  - 启用输入框按钮时遇到同 ID 用户脚本会报错并保留原脚本。开关同步失败恢复原设置，启动同步失败只记录警告。关闭时若无脚本接口，直接返回成功，不保证外部脚本已删除。
  - 关闭按钮和旧版维护共用完整脚本匹配。只比较字段数量会把缺失 `data` 但新增用户字段的脚本误认成自有脚本。空数组、`null` 和缺失字段均不能代替标准的 `data: {}`。
- **回归**：`tests/ai-transport.mjs` 覆盖静默参数、完整请求单次取消、深度清理预检；`tests/sillytavern-lifecycle.mjs` 覆盖后台/宿主停止事件隔离；`tests/tavern-helper-boundary.mjs` 覆盖延迟就绪、超时和取消等待；`tests/composer-button.mjs` 覆盖异步同步、设置回滚与用户脚本保护。
- **禁止**：为统一双宿主而把普通 SillyTavern 改成本插件裸 quiet 代理；恢复非静默后台请求；在两层重复注册停止；忽略所有 `GENERATION_STOPPED`；为开启按钮覆盖同 ID 用户脚本；用无界轮询等待酒馆助手。
- **剩余风险**：真实 SillyTavern 1.19.1 / 酒馆助手 4.13.0 的按钮状态、并发主生成与插件取消、延迟加载、模型供应商差异和脚本树持久化均未实测；合成事件与 fake timers 不替代宿主验收。

## P-24 滚动后点击规则组只剩背景色

- **现象**　在长列表中滚动数屏后点击规则组名称或开关，连顶栏和导航都消失。批量选择框和编辑弹窗的子规则开关也受影响。
- **根因**　可见标签随列表滚动，但绝对定位的透明复选框以外层窗口为定位基准。点击标签会聚焦复选框，浏览器为显示它而滚动外层窗口。`overflow: hidden` 仍允许这种滚动。
- **当前防护**　`styles/home.css` 给这三类标签设置 `position: relative`，让真实输入框随标签滚动。新增同类控件时检查输入框的 `offsetParent` 与标签位置。
- **回归**　`tests/rules-focus.mjs` 检查标签定位与键盘焦点样式。按[手工验收矩阵](testing.md#手工验收矩阵)在列表深处点选，核对开关状态、外层窗口和列表的 `scrollTop`。静态测试无法验证浏览器的自动滚动。
- **禁止捷径**　不要用 `display: none`、强制失焦或点击后重置整窗滚动来掩盖定位错误。

## 维护这份手册

- 防护条件或回归测试变化时，同步更新对应条目的“当前防护/回归”和上方索引。
- 发现尚无修复的失败模式时，记录到 decisions 的开放问题；不得把推测写成已解决。
- 只有形成明确开发阶段或版本节点时才追加 history，不为每次小修复制历史记录。
