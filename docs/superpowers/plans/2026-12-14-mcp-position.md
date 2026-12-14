# MCP 位置 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在设置页和可选左侧导航中打开同一 MCP 管理界面。

**Architecture:** 现有配置表单保存 position。保留 settings.section，按配置配对注册 main 和 sidebar.panellist。

**Tech Stack:** TypeScript、React、Cordis、Vitest、Chromium

**Spec:** docs/superpowers/specs/2026-12-14-mcp-position-design.md

## Global Constraints

复用控制器，保持弹窗交互。不修改日常实例。

## Review Focus

- 旧配置默认仅设置页。
- 重新加载时能恢复侧栏。
- 切回时不留下空白面板。
- 两个入口都能查看和编辑服务器。
- 宽窄窗口下列表可滚动且不遮挡操作。

### Task 1: 位置与导航

- [ ] 在 tests/mcp-position.spec.ts 和 tests/mcp-loading-mode.spec.tsx 覆盖默认值、选择、恢复和切回，先运行 `pnpm exec vitest run tests/mcp-position.spec.ts tests/mcp-loading-mode.spec.tsx` 确认缺少入口。
- [ ] 在 src/settings.ts 和 src/client/settings-controller.ts 接入 position，提供 setMcpPosition(position: 'sidebar' | 'settings')。在 src/client/index.ts 绑定导航，在 src/client/McpSection.tsx 与 locales.ts 增加双语控件。复测通过。

### Task 2: 主区域适配

- [ ] 在 tests/mcp-loading-mode.spec.tsx 验证主页面和弹窗均可进入列表与编辑窗口。
- [ ] 在 src/client/McpSection.tsx 和 McpSection.module.css 增加主区域样式，按可用宽度排列标题与页签。
- [ ] 运行 `pnpm run typecheck && pnpm run build && pnpm test && pnpm run test:metadata`，预期全通过。在隔离浏览器中检查宽窄布局和滚动，复核与 b6d15d4 的差异。
