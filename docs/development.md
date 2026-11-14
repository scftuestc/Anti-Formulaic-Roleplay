# 开发、分支与发布手册

> 类型：手册 | 状态：current | 最后核对：2026-11-14 | 适用：dev / manifest 3.7.x

## 项目形态

这是一个 SillyTavern / Luker 浏览器扩展：

- 入口由 `manifest.json` 指向 `index.js` 和 `style.css`。
- 源码是原生 ES modules，没有打包器、转译器和构建步骤。
- 没有运行时 npm 依赖；`package.json` 只定义测试脚本。
- `vendor/` 中的 SQL.js、pinyin-pro 是随仓库携带的本地库，不是 npm 依赖。
- `style.css` 通过 `@import` 组合 `styles/*.css`。
- 宿主文件只允许在根目录 `index.js` 中导入；功能层通过 `src/host/appContext.js` 使用宿主能力。

## 分支模型

### `dev`

- 产品分支、默认分支和日常开发分支。
- 功能、修复、测试、文档和发布版本都提交在这里。
- 不要为了“保持线性”而 rebase dev 的既有历史。

### `main`

- 上游/外部贡献同步线，不是本项目的日常开发分支。
- 不直接修改、reset、rebase 或提交到 `main`。
- 需要吸收上游内容时，从 `dev` 发起普通 merge，逐项审查后只保留符合当前产品的修改。
- 禁止把整个 main 压缩提交直接 cherry-pick 到 dev，也禁止用 `ours`/`theirs` 一键吞并。
- 历史决策见 [decisions.md](decisions.md) 的 D-001、D-013。

### 合并上游时的最低要求

1. 先确认当前 `dev`、`main`、共同祖先和工作区状态。
2. 分别列出 main 独有的提交和两边的最终内容差异。
3. 按“已吸收 / dev 已有等价实现 / dev 更完整保留 / 明确不采用”逐项记录。
4. 处理冲突时以 dev 的产品边界和数据安全机制为基线。
5. 合并后运行全量测试，并在真实 Luker 验证宿主相关路径。
6. 不把“没有文本冲突”当作功能审查完成。

## 本地开发

### 环境

- 建议使用 Node 20 或 22，与 CI 矩阵一致。
- 不需要 `npm install`；测试使用 Node 内置 `node:test`。
- 推荐用 Node 自带的测试运行器直接执行，不引入 Jest/Vitest/Playwright。

### 加载到宿主

- 将仓库目录放入 SillyTavern 的第三方扩展目录，或使用本地目录/junction。
- 修改后由宿主重新加载扩展；本项目不生成 `dist/`。
- 不要修改真实 Luker/SillyTavern 目录中的其他文件来“帮助”本仓库测试。
- 模板由宿主的 `renderExtensionTemplateAsync` 渲染；模板目录通过 `src/host/extensionIdentity.js` 推导。

### 基本检查

```sh
npm test
git diff --check
```

需要执行单个测试文件时：

```sh
node --test tests/persistence.mjs
```

宿主交互、DOM、Swipe 时序和真实保存行为，测试通过后仍需在目标宿主手工验证。

## 代码组织

- 一个文件一个主要 owner；沿用 `src/<feature>/` 分组。
- 新文件顶部写 `Owns ...` 或等价注释，说明“拥有什么、不拥有什么”。
- 先查找共享工具和现有 owner，再新增实现；入口见 [architecture.md](architecture.md) 的“共享工具与 canonical 入口”。
- 不跨层直接调用宿主或写资源；边界见 architecture 的“硬边界”。
- 新行为先补测试，再改实现；修复回归时优先用现有 fake host，不要复制一套宿主 stub。
- 不在本仓库引入运行时依赖或构建产物。确有需要时先记录决策，不要静默改变部署方式。

## 风格约定

实际仓库风格：

- ESM；源码 `.js`，测试 `.mjs`。
- 4 空格缩进、单引号、分号。
- 文件名和目录名使用 lowerCamelCase 或 feature 名称。
- 用户可见文案使用中文；技术注释、测试名可使用英文；已有模块的英文所有权注释保留。
- 导出命名倾向：`get*` 读取、`resolve*` 推导、`build*` 构造、`apply*` 执行、`normalize*` 归一、`validate*` 校验、`bind*` 绑定、`render*` 投影、`record*` 记录。
- 没有 ESLint/Prettier/TypeScript 配置；不要声称仓库强制了 lint。

不要模仿少数文件中的单行多语句写法。新代码按主流风格写，并保持改动局部化。

## 设置和数据兼容

- 用户可见名称可变，但内部命名空间 `ultimate_purifier*`、DOM id `blai-*`、消息元数据 `__blai_*` 不应随意改动。
- 旧设置迁移集中在 `src/settings/migration.js`；默认值集中在该文件的 settings defaults。
- 新增设置字段必须考虑：
  - 旧设置缺失时的默认值；
  - 旧 API 预设/规则预设的归一；
  - 导出时是否应剥离连接凭据；
  - 测试中的 fake settings 是否需要更新。
- Diff 元数据格式是持久数据。新增字段必须同步 canonical 校验、读取、比较、迁移、裁剪和 Swipe 重编号，不能只改写入端。

## 产品边界

以下内容已经删除，并且有测试防止复活：

- TauriTavern 宿主适配；
- 匿名反馈提交、附件上传和反馈 workspace；
- 远程版本检查/更新入口；
- `src/update/status.js`、`src/feedback/client.js`、`src/feedback/payload.js`、`src/host/extensionManifest.js` 等模块。

不要因为上游 main 仍包含它们就恢复。当前产品定位、Luker 路由、本地诊断和零依赖测试见 [decisions.md](decisions.md)。

## 隐私与安全

- 诊断只在本地查看，不上传、不自动提交。
- 不把完整 AI 请求/响应正文写入 localStorage；当前通信监视器只保留内存中的最近记录。
- 获取诊断或构造日志时，屏蔽：
  - API Key、Authorization；
  - 自定义请求头；
  - 含凭据/query 的 Base URL；
  - prompt、response preview 和聊天正文。
- 不把真实聊天、私有预设、诊断正文或密钥提交进 Git。
- Deep Clean 的写入使用重读/指纹/CAS；不要为了“少一次请求”删掉并发保护。

## 提交规范

- 使用 Conventional Commits，常用 scope：`fix(chat)`、`fix(ai-rewrite)`、`fix(deep-clean)`、`fix(rules)`、`fix(ui)`、`test(...)`、`docs(...)`、`refactor(...)`、`chore(release)`。
- 一个提交解决一个主要问题；提交体解释边界条件、失败路径和验证方式。
- 不伪造测试结果；未在真实 Luker 验证时明确写“未实测”。
- 发布提交使用 `chore(release): bump version to X`。
- 不添加无关格式化、批量重排或依赖升级来稀释行为改动。

## 发布流程

1. 确认 `dev` 工作区干净，完整测试通过。
2. 更新 `manifest.json` 的 `version` 和简短 `update_note`。
3. 更新 [history.md](history.md) 的版本节点，并在需要时更新 [decisions.md](decisions.md)。
4. 确认 README/文档没有与当前产品矛盾。
5. 提交 release commit。
6. 创建 annotated tag；历史做法是 `v3.6`、`v3.7`、`v3.7.1`，较新的 tag 带签名。
7. 推送分支和 tag，创建 GitHub Release。当前没有自动 release workflow，不能描述为全自动发布。
8. 用户向的安装/使用信息以根 `README.md` 为准；发布摘要以 `manifest.update_note` 和 GitHub Release 为准。

不要为了发布而改写历史，不要把 `main` 当作发布分支。

## 文档更新

修改代码时检查 [docs/README.md](README.md) 的更新触发表：

- 架构、owner、主流程、持久契约变化 → 更新 [architecture.md](architecture.md)；
- 分支、命令、发布、风格变化 → 更新本文；
- 测试或 CI 变化 → 更新 [testing.md](testing.md)；
- 发现新的回归模式 → 更新 [pitfalls.md](pitfalls.md)；
- 新版本或阶段完成 → 追加 [history.md](history.md)；
- 不可逆或跨功能取舍 → 追加 [decisions.md](decisions.md)。

文档中的路径和符号必须能在仓库中找到；不要写本机绝对路径或依赖上下文的聊天记录。
