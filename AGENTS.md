# Agent 开发入口

本仓库是 SillyTavern / Luker 扩展“AI八股智能替换”。当前版本以 [manifest.json](manifest.json) 为准。

## 先路由，再阅读

- 先查 [docs/README.md 的任务路由](docs/README.md#任务路由)，只读命中的章节、源码和测试；不要预读全部文档。
- 代码和可执行测试是最终事实。文档与代码冲突时，先核实行为并修正文档。
- 历史与决策是冷资料；只有合并上游、改变产品边界或追查设计原因时才读取。

## 硬约束

- 所有开发、修复、测试、文档和发布准备都在 `test` 分支进行，按问题分批提交。未经用户明确要求不推送。
- `dev` 仅用于发布。只有用户明确确认 `test` 测试完成并同意合并，才能将其合入 `dev` 并按[发布流程](docs/development.md#发布流程)发布新版本。
- `main` 仅作上游同步参考，保持只读。需要吸收上游时，在 `test` 上普通 merge 并逐项取舍。禁止整提交 cherry-pick、全选 `ours`/`theirs` 或 force-push 共享分支。
- 不恢复 TauriTavern、匿名反馈、远程版本检查及其已删除模块。
- 不恢复 main 的 `localEdits`、片段编辑、AI 正文持久化、全局 AI 预设语义或 Playwright/YAML 栈。
- 每套预设继续拥有自己的规则和 AI 配置；保持 Luker native quiet proxy / SillyTavern TavernHelper 路由。
- 保持增量保存、防串聊、integrity 观测和卸载 flush；流式 AI 预览不得成为终稿。
- 保持 Deep Clean 写前重读/指纹/CAS，并如实报告部分失败。
- 按架构导航寻找唯一 owner；不得绕过消息写入、保存队列、Diff 元数据和 Deep Clean 写入边界。
- 不引入运行时依赖、构建步骤，或依赖真实模型、网络、宿主源码 fixture、浏览器自动化的默认测试。
- 不提交本机绝对路径、私有预设、聊天正文、API Key 或诊断正文。
- 不修改 `vendor/`、`.zcode/` 或真实 Luker/SillyTavern 目录。

## 执行与验收

1. 明确行为，按路由找到 owner、相关契约、陷阱和回归测试。
2. 先补测试，再做最小改动；优先复用共享工具和 `tests/helpers/host.mjs`。
3. 运行相关测试，再真实运行完整检查：

   ```sh
   npm test
   git diff --check
   ```

4. 更新受影响的手册；`history.md`、`decisions.md` 只追加，不重写旧记录。
5. 涉及宿主事件、DOM、Swipe、保存、模型或真实 Shujuku 时，在目标 Luker 验证；未执行就明确写“未实测”。
6. 完成时如实报告行为变化、测试结果、文档更新和未验证项；不得把失败或未运行说成通过。
