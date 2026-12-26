---
name: 插件界面
---

# 插件界面

由 `import-design-system.mjs` 从 `styles/foundation.css` 与 `styles/diff.css` 导入后，按实际弹窗用途整理；自动生成的重复选择器名称改为语义角色。本文件仅供设计稿核对，不改变产品代码。

## Colors

| Token | Value | Use |
| --- | --- | --- |
| `--bg-base` | `#1C1D1A` | 深色主题的底层背景，取自插件暗色变量 |
| `--bg-surface` | `#252622` | 深色主题的弹窗与卡片背景 |
| `--accent-color` | `#D4B872` | 深色主题的唯一交互强调色 |
| `--text-main` | `#E0E3DD` | 正文与标题 |
| `--text-secondary` | `#9B9E98` | 次级说明、计数与未激活控件 |
| `--border-color` | `#383A35` | 分隔线、输入框与按钮边界 |
| `--status-warning` | `#E0B36A` | AI 未修改标记 |
| `--source-program` | `#A3BFA7` | 程序改写，基于现有 `diff.css` 来源色在深色稿中的可读取值 |
| `--source-ai` | `#B8ABDD` | AI 改写，基于现有 `diff.css` 来源色在深色稿中的可读取值 |
| `--source-manual` | `#98B4D1` | 手改，基于现有 `diff.css` 来源色在深色稿中的可读取值 |
| `--overlay` | `#11120F` | 设计稿的半透明模态遮罩 |
| `--light-bg-base` | `#F5F7F4` | 插件浅色主题背景 |
| `--light-bg-surface` | `#FFFFFF` | 插件浅色主题表面 |
| `--light-accent-color` | `#5C7662` | 插件浅色主题交互强调 |
| `--light-text-main` | `#3A403C` | 插件浅色主题正文 |
| `--light-text-secondary` | `#657068` | 插件浅色主题次级文字 |
| `--light-border-color` | `#E2E8E4` | 插件浅色主题边界 |
| `--light-status-warning` | `#8A6A2F` | 浅色主题 AI 未修改标记 |
| `--light-source-program` | `#416C4E` | 浅色主题程序改写可读色 |
| `--light-source-ai` | `#62548E` | 浅色主题 AI 改写可读色 |
| `--light-source-manual` | `#466785` | 浅色主题手改可读色 |
| `--light-overlay` | `#555B55` | 浅色主题模态遮罩 |

## Fonts

| Token | Value | Use |
| --- | --- | --- |
| `--font-ui` | `"Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif` | 标题、正文、控件，沿用宿主系统字体策略 |
| `--font-numeric` | `"Cascadia Mono", "SFMono-Regular", Consolas, monospace` | 定位计数与编号 |

## Spacing

| Token | Value | Use |
| --- | --- | --- |
| `--space-1` | `4px` | 紧密间距 |
| `--space-2` | `8px` | 图标与文字、控件组间距 |
| `--space-3` | `12px` | 控件内边距、正文块间距 |
| `--space-4` | `16px` | 工具栏内边距 |
| `--space-5` | `20px` | 桌面弹窗主间距 |
| `--space-6` | `24px` | 安全边距与大区间距 |

## Radii

| Token | Value | Use |
| --- | --- | --- |
| `--radius-control` | `6px` | 小按钮与筛选 |
| `--radius-block` | `10px` | 正文块与输入框 |
| `--radius-modal` | `12px` | 弹窗 |

## Usage

深色稿沿用插件暗色主题的灰绿底色和暖金强调；来源色仅用于区分程序、AI、手改，不代替文字标签。实施时映射现有主题变量，不写死深色值。字体只使用本机可用的中文系统字体，不引入网络字体。正文块不使用左边框括号或大面积彩底；动画仅用于按钮反馈，不改变阅读位置。所有示例正文和计数均为演示数据。
