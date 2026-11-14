# Agent 开发入口

本仓库是 SillyTavern / Luker 扩展“AI八股智能替换”。当前版本以 [manifest.json](manifest.json) 为准，不要凭本文或记忆猜版本。

## 开始前

按顺序阅读：

1. [docs/README.md](docs/README.md)：文档索引、事实优先级和维护规则。
2. [docs/architecture.md](docs/architecture.md)：模块所有权、关键流程和不可破坏的契约。
3. [docs/development.md](docs/development.md)：分支、无构建开发、提交和发布。
4. 按任务阅读 [docs/testing.md](docs/testing.md)、[docs/pitfalls.md](docs/pitfalls.md)、[docs/history.md](docs/history.md)、[docs/decisions.md](docs/decisions.md)。

代码和测试是最终事实；文档过时时要修正文档，不能反向迁就错误文档。

## 分支纪律

- 日常开发只在 `dev`。
- `main` 是上游/外部贡献同步线。不要修改、reset、rebase 或直接提交到 `main`。
- 吸收 main 时从 `dev` 发起普通 merge，逐项判断是否采用；禁止整提交 cherry-pick、全选 `ours`/`theirs`。
- 不要 force-push 共享分支。

## 硬约束

不要恢复或重写以下产品边界：

- TauriTavern 宿主适配；
- 匿名反馈上传、附件和旧反馈 workspace；
- 远程版本检查和更新入口；
- `src/update/status.js`、`src/feedback/client.js`、`src/feedback/payload.js`、`src/host/extensionManifest.js` 等已删除模块。

不要改变：

- 每套预设拥有自己的规则和 AI 配置；
- Luker native quiet proxy / 普通 SillyTavern TavernHelper 的路由；
- 增量保存队列、防串聊、integrity 观测、卸载 flush；
- 流式 AI 预览不得成为终稿；
- Deep Clean 写前重读/指纹/CAS 和部分失败如实报告；
- 已删除的 main 功能（`localEdits`、片段编辑、AI 正文持久化、全局 AI 预设语义、Playwright/YAML 栈）。

不要引入：

- 运行时 npm 依赖、构建步骤、打包器；
- 测试对真实模型、网络、宿主源码 fixture 或浏览器自动化的依赖；
- 本机绝对路径、私有预设、聊天正文、API Key、诊断正文。

不要修改 `vendor/`、`.zcode/` 或真实 Luker/SillyTavern 目录。

## 修改时先找 owner

- 规则执行：`src/rules/engine.js`
- AI 编排/终稿：`src/aiRewrite/runtime.js`、`apply.js`
- AI 传输：`src/aiRewrite/generation.js`、`isolatedRequest.js`
- 消息/Swipe 写入：`src/chat/messageBranch.js`
- 聊天保存：`src/chat/persistence.js`
- Diff 元数据：`src/diff/messageMeta.js`
- Deep Clean 编排/写入：`src/deepClean/lifecycle.js`、`src/deepClean/apply/*`
- Shujuku：`src/shujuku/*`
- 宿主访问：`src/host/appContext.js`、`context.js`

先搜索共享工具，再决定是否新增实现。完整清单见 [docs/architecture.md](docs/architecture.md)。

## 工作流程

1. 复现或明确行为，找到对应 owner 和回归测试。
2. 先加/补测试；修复回归时优先使用 `tests/helpers/host.mjs`。
3. 做最小改动，保持写入边界和产品边界。
4. 运行相关测试，再运行全量测试：

   ```sh
   npm test
   git diff --check
   ```

5. 涉及宿主事件、DOM、Swipe、保存、模型或真实 Shujuku 时，在目标 Luker 手工验证；无法验证就写“未实测”。
6. 更新受影响的文档；历史/决策只追加，不重写旧记录。

## 完成前检查

- [ ] 行为变化有测试或明确说明为什么不能自动测试。
- [ ] `npm test` 真实通过；没有伪造、跳过或把失败说成通过。
- [ ] 没有重新引入已删除功能或新依赖。
- [ ] 没有直接写宿主/聊天/Diff 元数据绕过唯一 owner。
- [ ] 没有泄漏密钥、正文或本机路径。
- [ ] 相关 `docs/` 手册已更新；历史/决策按 append-only 规则处理。
- [ ] 未在真实 Luker 验证的项目已明确标注。
