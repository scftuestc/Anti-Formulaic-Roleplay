# 开发、分支与发布手册

> 类型：手册 | 状态：current | 最后核对：2026-12-10 | 适用：dev / manifest 3.9.x

本页只维护开发工作流。代码任务先走 [README 的任务路由](README.md#任务路由)，产品硬约束以根目录 AGENTS 和当前代码/测试为准。

## 项目形态

- SillyTavern / Luker 浏览器扩展；manifest 指向根 `index.js` 和 `style.css`。
- 原生 ES modules，无打包、转译、构建步骤或运行时 npm 依赖；`package.json` 只定义测试脚本。
- `vendor/` 是随仓库携带的本地库；`style.css` 通过 `@import` 组合 `styles/*.css`。
- 宿主文件只在根 `index.js` 导入；功能层经 `src/host/appContext.js` 访问宿主。

## 分支模型

- `dev` 是产品、默认和日常开发分支；功能、修复、测试、文档与发布都提交在这里，不为追求线性历史而 rebase 既有历史。
- `main` 是上游/外部贡献同步线；不直接修改、reset、rebase 或提交。
- 吸收 main 时从 `dev` 普通 merge，逐项判断“吸收 / dev 已有 / 保留 dev / 不采用”。禁止整提交 cherry-pick、全选 `ours`/`theirs` 或 force-push 共享分支。
- 原因和既有取舍见 [decisions.md](decisions.md) 的 D-001、D-013；只有合并上游或追查决策时才需要阅读。

合并上游最低要求：

1. 核对两边 HEAD、共同祖先、工作区、main 独有提交和最终内容差异。
2. 以 dev 的产品边界与数据安全机制为基线处理冲突；文本无冲突不等于功能兼容。
3. 合并后运行全量测试，并在真实 Luker 验证宿主路径。

## 本地开发

- 建议 Node 20 或 22，与 CI 一致；不需要 `npm install`，测试命令见 [testing.md](testing.md#运行方式)。
- 将仓库放入宿主第三方扩展目录，或使用本地目录/junction；修改后由宿主重载，本项目不生成 `dist/`。
- 内置规则集数据由 `node scripts/generate-builtin-rules.mjs` 从 `rule set/Default rule set.json` 生成到 `src/presets/builtinRules.js`；修改 JSON 后重新生成并跑 `tests/builtin-preset.mjs`。这是手动同步，不是构建步骤。
- 不修改真实 Luker/SillyTavern 目录中的其他文件来帮助测试。
- 模板由宿主 `renderExtensionTemplateAsync` 渲染；模板目录由 `src/host/extensionIdentity.js` 推导。
- 单元测试不证明真实 DOM、事件、Swipe 或保存兼容；未做宿主验收必须写“未实测”。

## 代码组织与风格

- 沿用 `src/<feature>/` 和一个文件一个主要 owner；新文件顶部用 `Owns ...` 说明拥有/不拥有什么。
- 新行为先补测试；先查 [architecture 的修改导航与共享工具](architecture.md#修改导航)，再新增实现，不跨层写资源。
- ESM；源码 `.js`、测试 `.mjs`；4 空格、单引号、分号；文件名使用 lowerCamelCase 或 feature 名。
- 用户可见文案使用中文；技术注释和测试名可用英文，保留已有英文所有权注释。
- 命名沿用 `get*`、`resolve*`、`build*`、`apply*`、`normalize*`、`validate*`、`bind*`、`render*`、`record*` 的现有语义。
- 仓库没有 ESLint、Prettier 或 TypeScript 强制配置；保持局部风格，不做无关格式化或批量重排。

## 设置与持久数据兼容

- 用户可见名称可以变化；内部设置 `ultimate_purifier*`、DOM id `blai-*`、消息 key `__blai_*` 不随意改名。
- 默认值集中在 `src/settings/defaults.js`，旧设置迁移和形状修复集中在 `src/settings/migration.js`。
- 内置全局提示词升级必须保留旧内置文本作为精确迁移识别常量，并递增 `aiRewritePromptProtocolVersion`；已知内置提示词迁移到当前默认，未决的自定义提示词只能通过一次性确认迁移，不得静默覆盖。
- 新设置字段必须考虑缺省值、旧预设归一、导出脱敏和 fake settings。
- Diff 元数据是持久 schema；新增字段必须同步 canonical 校验、读取、比较、迁移、裁剪和 Swipe 重编号。

## 产品边界与隐私

- 不恢复已删除功能，不采用 main 的不同预设语义；具体边界见根 AGENTS，历史原因见 decisions/history。
- 诊断只在本地查看，不上传；完整 AI 请求/响应正文不持久化，通信监视器只保留内存中的最近记录。
- 运行日志、错误诊断和 Deep Clean 持久诊断必须屏蔽 API Key、Authorization、自定义请求头、含凭据/query 的 URL、prompt、响应预览和聊天正文。用户主动查看的“AI 上下文”仅内存保留最近实际请求/响应供本地显示，请求快照遮蔽 API Key 和自定义请求头等凭据；不自动上传、不持久化，不把这些正文复制到其他诊断通道。
- 不提交真实聊天、私有预设、诊断正文或密钥；不得为减少请求而删除 Deep Clean 并发保护。

## 提交规范

- 使用 Conventional Commits 和现有 scope，如 `fix(chat)`、`fix(ai-rewrite)`、`fix(deep-clean)`、`test(...)`、`docs(...)`、`chore(release)`。
- 一个提交解决一个主要问题；提交体解释边界、失败路径和验证方式。
- 不伪造测试结果，不混入无关格式化、重排或依赖升级。

## 发布流程

1. 确认 `dev` 工作区干净、完整测试真实通过，并核对需要的手工验收。
2. 更新 `manifest.json` 的 `version` 和简短 `update_note`。
3. 追加 [history.md](history.md) 版本节点；有决策变化时追加 [decisions.md](decisions.md)，并检查用户 README 与 current 手册。
4. 创建 `chore(release): bump version to X` 提交和与 manifest 版本一致的 annotated tag；沿用当前签名配置。
5. 在用户明确要求后推送分支和 tag、创建 GitHub Release。当前没有自动 release workflow。
6. 用户安装说明以根 README 为准，发布摘要以 manifest 和 GitHub Release 为准；不要改写历史或把 main 当发布分支。

## 文档维护

按 [docs/README 的更新触发表](README.md#更新触发)更新受影响文档。路径和符号必须能在仓库找到；历史/决策只追加，不重写旧记录。
