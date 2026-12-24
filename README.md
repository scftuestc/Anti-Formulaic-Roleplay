<h1 align="center">
  <img src="images/veridis-logo-128.png" width="80" height="80" alt=""><br>
  AI八股智能替换
</h1>

<p align="center">
  适用于 <strong>SillyTavern</strong> 和 <strong>Luker</strong> 的文本净化扩展<br>
  用规则统一标点和用词，也可以让 AI 精简角色回复里的套话。
</p>

<p align="center">
  <code>等等...我想起来了。</code> → <code>等等……我想起来了。</code>
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="#调整规则">调整规则</a> ·
  <a href="#ai-改写">AI 改写</a> ·
  <a href="#深度清理">深度清理</a> ·
  <a href="#常见问题">常见问题</a>
</p>

> 本项目仅限非商业使用。修改、分享或转载前请阅读[许可与版权](#许可与版权)。

## 快速开始

在酒馆的扩展管理器中选择「安装扩展」，粘贴下面的地址，安装后刷新页面。

```text
https://github.com/scftuestc/Anti-Formulaic-Roleplay.git
```

1. **打开面板**　从「扩展设置 → AI八股智能替换 → 打开 AI 八股替换」进入，也可以点「魔杖菜单 → 词汇映射」。
2. **试试默认规则**　首次安装会自动启用「默认规则集」。直接开始聊天即可，无需配置 AI。
3. **对比和撤回**　在最近一条助手回复旁点「净化前文透视」查看改动。想恢复原文，点「撤回净化」。

## 调整规则

| 我想…… | 这样做 |
| --- | --- |
| 统一某个词的写法 | 在「规则」选「程序替换」，填写「查找内容」和「替换为」。**留空「替换为」会删除匹配的文字** |
| 用别人分享的规则 | 在「规则」导入规则集文件 |
| 给角色单独配规则 | 选好规则集，在「设置 → 规则集绑定」点「当前角色」一行 |
| 保留自己的发言和人设 | 在「净化」开启「跳过用户消息」和「保护人设描述」 |
| 跳过某些段落 | 在「净化 → 标签作用范围」选择「保护特定标签」，再在「应用标签列表」启用相应标签 |

在「规则」页保存规则集和提示词。在「AI」页顶部点「保存预设」保存 API 连接和生成参数，点「＋」可另存为新预设。普通改写和深度清理共用当前 AI 设置，切换规则集不会改变模型或参数。

从旧版升级时，规则集里的生成参数不会转入 API 预设。需要沿用这些参数，请先记下数值，升级后在「AI」页核对并保存。

「已绑定」表示正在使用当前规则集，再点一次可解绑。「改绑」会把原绑定换成当前规则集。右侧箭头只展开详情。同一规则集不能同时绑定角色和对话补全预设。

自动切换规则集前，插件会询问是否保存当前改动。如果当前使用的是临时规则，确认切换会放弃临时规则和提示词。想保留时，请取消切换并先另存为规则集。

## AI 改写

想让 AI 结合上下文精简套话，可以先试一条回复。Luker 无需酒馆助手，SillyTavern 通常需要先启用酒馆助手（TavernHelper）。

> 改写时，命中的文字、上下文和改写要求会发给所选服务。切换供应商或接入站点会清空当前密钥和模型，想保留原连接请先另存为 API 预设。

1. **改为手动**　在「AI」页的「改写设置」中打开「启用改写」，关闭「自动触发 AI 改写」。
2. **连接模型**　在「API 连接」中根据凭据来源选择供应商和接入站点。填入对应凭据，点「刷新模型列表」并选择文本对话模型。也可以手填模型 ID。
3. **查看效果**　在「净化前文透视」里点「AI 改写」。满意后再开启自动触发。

桌面和手机都能在「AI」页直接调整生成参数和请求设置。点「参数说明」可查看各项的作用。需要附加或排除请求字段时，展开「请求设置」下的「高级请求参数」。配置有误时会自动展开并提示原因。

「自定义」单独置顶。官方供应商先列国内，再列国外，组内按名称首字母排序，中文取拼音。国际站仍在对应供应商的「接入站点」中选择。

请按密钥的签发平台选择模板。官方模板会拦截已识别的套餐密钥误用，不会用其他站点的密钥重试。

| 凭据 | 模板与填写方式 |
|---|---|
| [阿里云百炼](https://help.aliyun.com/zh/model-studio/regions/) | 选「阿里云百炼（Qwen）」。在「接入站点」选「填写业务空间域名…」并粘贴控制台的 API Host，或选密钥所在地域的 DashScope 站点。 |
| [DeepSeek 开放平台](https://api-docs.deepseek.com/zh-cn/quick_start/your_first_api_call/) | 选「DeepSeek」。使用其他平台提供的 DeepSeek 模型时，按实际接入平台选择。 |
| [MiniMax 开放平台](https://platform.minimax.cn/docs/api-reference/text-openai-api) | 选「MiniMax」和密钥所属站点。M3 可开关思考，M3.1 Flash 与 M4 可调强度。若无列表，手填模型 ID。 |
| [QwenCloud](https://docs.qwencloud.com/developer-guides/getting-started/regions) | 选「QwenCloud」和签发密钥的地域。默认新加坡。 |
| [Kimi 开放平台](https://platform.kimi.com/docs/api/models-overview) | 选「月之暗面（Kimi）」和对应站点。K2.5、K2.6 可开关思考，K3 系列可调强度。 |
| [智谱中国站](https://docs.bigmodel.cn/cn/coding-plan/notice/api-key-management) 或 [Z.AI 国际站](https://docs.z.ai/api-reference/llm/chat-completion) | 选「智谱 / Z.AI（GLM）」和密钥所属站点。默认中国站标准 API。列表不可用时可手填 `glm-4.7-flash`、`glm-5.2` 等对话模型。 |
| [Claude Console](https://code.claude.com/docs/en/legal-and-compliance) | 选「Anthropic」，填 Claude API Key。请勿粘贴 Claude Code 登录令牌。 |
| [AI Studio 密钥](https://ai.google.dev/gemini-api/docs/api-key) | 选「Google AI Studio」。原「Gemini」预设可继续使用。 |
| [Google Cloud OAuth 访问令牌](https://cloud.google.com/vertex-ai/generative-ai/docs/start/openai) | 选「Google Vertex AI」的项目模式，填项目 ID、区域（默认 `global`）和令牌。令牌过期后手动更新。Luker 可刷新模型，SillyTavern 请手填。 |
| [Vertex AI Express API Key](https://cloud.google.com/vertex-ai/generative-ai/docs/start/express-mode/vertex-ai-express-mode-api-reference) | 在 Luker 选「Google Vertex AI」的 Express 模式，填密钥并手填 Gemini 模型 ID。 |
| [OpenAI API](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform) | 选「OpenAI」。API 与 ChatGPT 订阅分开计费。 |

**千问接口**　使用按量付费密钥。百炼 [Coding Plan](https://help.aliyun.com/zh/model-studio/coding-plan) 和 [Token Plan](https://help.aliyun.com/zh/model-studio/token-plan-permissions-and-usage)、[QwenCloud Token Plan](https://docs.qwencloud.com/token-plan/token-plan-permissions-and-usage) 有专用地址和交互使用限制，不适用于插件自动改写或批量清理。模型列表不可用时，手填所在地域支持的模型 ID，如 `qwen-plus`。部分开源型号需开启「流式返回」。

**MiniMax**　中国站和国际站各自的[订阅与按量付费共用地址](https://platform.minimax.cn/docs/m-plan/other-tools)，密钥决定扣费渠道。[M Plan](https://platform.minimax.cn/docs/m-plan/faq) 面向个人交互，自动改写和批量清理建议用按量密钥。[美国托管](https://platform.minimax.io/docs/api-reference/text-openai-api)仅支持按量付费的 M4 和 M4 Highspeed。

**Kimi**　[Kimi Code](https://www.kimi.com/help/kimi-code/membership-guide) 的编程会员密钥与开放平台分开使用。请勿将会员密钥填入改写模板。

**GLM 计费**　两站的标准 API 可能产生按量费用。SillyTavern 还可在「接入站点」选择 [Z.AI 国际站 Coding Plan](https://docs.z.ai/devpack/tool/others)，请填写对应密钥。Luker 载入该预设时会停止请求并保留原地址。[智谱中国站 Coding Plan](https://docs.bigmodel.cn/cn/coding-plan/tool/others) 的工具名单未列出这两种宿主，模板不提供该端点。

**Vertex AI**　目前支持 Google 的 Gemini 文本模型。手填示例为 `gemini-2.5-flash`，实际可用模型取决于项目和区域。凭据随连接保存在宿主设置中，请勿粘贴服务账号 JSON。

想直接改写最近一条助手回复，可在「设置」开启「输入框 AI 改写按钮」。SillyTavern 和 Luker 都内置了这个按钮，无需额外脚本。

从旧版升级的 SillyTavern 用户若看到两个「AI 改写」按钮，或曾在酒馆助手里停用旧脚本，可在「设置 → 旧版维护」点击「检查并清理」。确认后会删除匹配的旧脚本，包括已停用的副本。改过内容、名称或数据的脚本会保留，内置改写按钮不受影响。新安装无需操作。

以上模板都可用于普通改写和深度清理。DeepSeek、OpenAI、Kimi、千问和两种 Google 模板默认要求接口返回 JSON。若模型不支持，在「输出方式」选择「提示词约束 JSON」。MiniMax 和 Anthropic 自动使用提示词约束。Anthropic 的 Max Tokens 填 0 时按 4096 处理。插件会检查返回格式和改写目标。

「OpenAI 兼容」表示请求格式，密钥仍由所选供应商提供。使用中转或自建服务时，选「自定义」并填写支持 OpenAI 对话补全的服务地址。

**自定义连接的参数匹配**　默认「通用」保留原参数。选择「按模型名匹配」可识别 GPT 和 o 系列、DeepSeek、Gemini、Claude、Kimi、MiniMax、GLM 及部分 Qwen 型号，无法识别时回到通用。匹配只影响请求参数，不更换服务地址、密钥或模型 ID。中转使用别名时，可以手动选择参数格式。

- 例如，中转模型名为 `gateway/deepseek-v4-pro` 时，选择自动匹配后即可设置思考强度。服务不接受 JSON Object 时，改选「提示词约束 JSON」。
- [GLM 思考模式](https://docs.z.ai/guides/capabilities/thinking)按型号匹配。GLM-4.5 至 4.7、5 和 5.1 可开关思考，5.2 还可选高或最高。手填 5.2 的 `reasoning_effort` 时，预览按[实际档位](https://docs.bigmodel.cn/api-reference/模型-api/对话补全)显示，`none` 和 `minimal` 对应关闭，`low` 和 `medium` 对应高，`xhigh` 对应最高。5.3 和 5.4 始终思考，可选低、高、最高。5.3 以前使用提示词约束 JSON。
- 通用模式通过 `reasoning_effort` 传递强度。使用 OpenRouter 的 `reasoning.effort` 时手选「OpenRouter」。Qwen 按型号提供开关或强度选项，选择强度会替换手填的思考预算。旧型号思考时若不支持 JSON Object，预览会显示「提示词约束 JSON」。以服务实际支持的字段为准。
- 选「接口默认」保留手填的思考参数。选择具体档位会替换冲突的思考字段。设置随 API 预设保存。
- 「输出上限字段」默认跟随参数匹配。中转只接受特定字段时，选 `max_tokens` 或 `max_completion_tokens`，同名附加值优先于 Max Tokens。排除所选字段、填 0 且没有同名附加值，或选择「不发送上限」时，两种字段都会省略。Claude 预算型思考需要明确的输出上限。

**OpenAI 思考模式**　选好模型后，在「思考模式」中调整[推理强度](https://developers.openai.com/api/docs/guides/reasoning)。例如 GPT-5.4 可以关闭思考，GPT-5 的「极低」仍允许推理，o3-mini 可选低、中、高。沿用「接口默认」不会额外指定强度。思考与正文共用输出上限。

**Google 思考模式**　Google AI Studio 和 Vertex AI 都按 Gemini 型号显示[可用档位](https://docs.cloud.google.com/gemini/platform/models/capabilities/thinking)。2.5 的低、中、高对应 1024、8192、24576 个思考令牌，请为正文留足输出空间。2.5 Flash 可以关闭，2.5 Pro 不能关闭。3 系列按强度设置，「极低」仍可能思考。

**Claude 思考模式**　先选模型，再看「思考模式」提供的档位。「接口默认」保留手填的高级参数。Luker 可为支持自适应思考的型号设置强度。预算型模型的低、中、高分别使用输出上限的 25%、50%、75%，最低 1024 个令牌，Max Tokens 须大于 1024。请为改写正文留出空间。SillyTavern 走 [Claude 兼容接口](https://platform.claude.com/docs/en/api/openai-sdk)，部分型号只能开启思考或沿用默认设置。

## 深度清理

> [!WARNING]
> **请先备份。** 默认的「仅程序 → 直接应用」会在确认扫描结果后跳过预览，按批保存。中途停止或出错，已保存的批次不会自动撤销。

从「净化 → 启动深度清理」进入。深度清理会一并处理所选聊天关联的 Shujuku 数据，不包括群聊。

1. **核对范围**　建议先选「当前聊天」，再核对勾选的聊天分支、角色卡、User 设定和世界书。
2. **先看效果**　选择「仅程序 → 批改后应用」或「程序 + AI」，点「开始深度清理」并核对扫描结果。
3. **逐批保存**　查看差异，按需保留原文或手动编辑，确认后点「正式应用本批修改」。

## 常见问题

<details>
<summary>为什么 AI 没有改动回复？</summary>

AI 只改写命中 AI 规则的句子。默认规则集只在 `<content>…</content>` 中查找。如果回复没有这对标签，清空「AI → XML 处理触发范围」即可在回复结束后检查整条消息。

</details>

<details>
<summary>为什么不能撤回，或找不到以前的对比？</summary>

只有对比记录还在、正文仍与净化结果一致时才能撤回。撤回后，点「重新净化」可再次处理。

「设置 → 净化结果楼层数」决定保留多少条最近的记录。调大数值无法找回已清除的记录。

</details>

<details>
<summary>遇到报错，怎样导出排查记录？</summary>

打开「设置 → 诊断中心」。普通净化或改写报错时，选「运行日志 → 导出日志」。深度清理报错时，选「深度清理诊断 → 导出失败记录」。

**「AI 上下文」可能包含私人聊天原文。** 分享文件或截图前，请检查并遮住私人内容和密钥。

</details>

## 开发与测试

参与开发请先读 [AGENTS.md](AGENTS.md)，再从[开发文档中心](docs/README.md)按任务查找架构、测试和提交流程。

## 来源与署名

本项目基于 Veridis 的 [Veridis Rewrite](https://github.com/The-Veridis-Lion/Veridis-Rewrite) 修改，原作者为 Veridis。修改与再发布请遵守下方许可。

## 许可与版权

本插件允许在**修改后**进行非商业性质的二次发布，但必须遵守以下规则：

- **禁止任何商业使用**：不得以任何形式将本插件、本插件的修改版或其代码用于直接或间接商业获利，包括但不限于出售、付费分发、付费下载、订阅服务、商业产品捆绑、收费整合、商业推广或其他盈利性用途。
- **禁止直接二传本体**：未经修改的原版插件不得原样转载、搬运、镜像、重新打包或二次发布。
- **修改后二传需署名**：如对插件进行实质修改后再次发布，必须保留原作者署名，并明确附上原项目的 **Discord** 与 **GitHub** 链接，不得移除、隐藏或模糊原始来源信息。
- **禁止在中国大陆社交媒体平台传播**：不得将本插件原版、修改版或重新打包版本发布、转载、上传或分发至面向中国大陆地区运营的社交媒体、内容社区及类似公开传播平台。
- **不得通过修改规避许可限制**：对插件进行改名、换皮、简单删改、重新打包或其他形式的修改，不会解除上述非商业、署名及传播限制。
- **预设修改与分享欢迎**：仅针对插件使用的规则预设、AI 预设等独立预设文件，可以自由修改与分享，无需遵守“禁止直接二传插件本体”和“修改后二传需署名”的限制；但**不得将插件本体或其代码作为预设的一部分重新分发，且商业使用限制仍然适用**。
