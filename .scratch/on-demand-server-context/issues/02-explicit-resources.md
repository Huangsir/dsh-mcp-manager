# 02: 显式加载后查找和读取资源

**What to build:** Agent 在 dynamic 或 lazy 下显式加载服务后，能用 DSH 原生共享资源工具列出服务资源、查找资源模板和按 URI 读取内容。即使没有服务指令，也能独立完成这些操作。

**Blocked by:** None (can start immediately)

**Status:** ready-for-human

- [ ] 在隔离 DSH 中用本地模拟服务对照 eager，分别验证两种按需模式。首次加载和最后卸载时，三个共享资源工具与服务名清单随可见服务变化。加载多台服务不重复增加工具，lazy 仍代理业务调用。
- [x] 显式加载后无需先调用业务工具即可按 URI 读出测试标记。目录和正文仅在请求时返回，分页和取消行为与原生一致。
- [x] 纯资源服务可按服务名加载。无资源能力的服务也纳入共享工具，列举返回空列表，读取失败可见。仅搜索、收窄未命中和加载失败不新增资源入口。
- [x] 并行加载同一服务不产生重复注册。两个 Agent 共享连接时，未加载方不获得该服务。卸载一方不影响另一方，重连后仍可读，服务移除、模式切换或 Agent 销毁后无残留。
- [x] 资源请求使用现有连接池和凭据。即用即停及空闲关闭后可由读取唤醒，慢读取不会被自动关闭打断，完成、失败或取消后恢复正常回收。错误不泄露凭据。
- [x] 宿主没有可选资源服务时，原有按需加载仍可用，不另建替代工具。权限由 DSH 管理，不添加权限检查或宿主过滤测试。
- [x] 更新 lazy 工具清单与请求缓存影响的说明，记录实测结果，源码变更同步构建分发产物。

## Comments

**2026-12-14（dev-02，分支 `feat/odsc-02-explicit-resources`）**

- 已做：`mcp_load` 成功后经 `agent.ctx.get('mcpResources')` 把服务器登记进调用方会话的作用域（`src/lazy-mcp.ts` 的 `registerResources`），宿主据此在该作用域增减三个共享资源工具，`releaseView` 负责撤销；资源请求经 `requestResource` → `pool.requestResource`，与 `callTool` 同一份进行中计数与空闲计时；无资源能力的服务器列举回空页不联网、读取照发；失败文本去掉本行 `env` / `headers` 的值；宿主没有该服务时跳过登记。README（中英）、`.claude/rules` 两份、AGENTS.md、设计决策 D2 / D8 / D17 / D64 与设置页「延迟加载」的两条说明同步更新。
- 复选框：第 2–7 条勾选。**第 1 条未勾**：其中的行为（首次加载 / 最后卸载时三个共享资源工具与服务器名清单随可见服务变化、多台服务不重复增加工具、`lazy` 仍代理业务调用）由 `tests/mcp-resources.spec.ts` 在假宿主 + 脚本化 SDK 上验证，但「在隔离 DSH 中用本地模拟服务对照 eager」没有做。
- 实际跑过的：
  - 先红后绿：`src/` 暂存回基线、只留新测试时，`tests/mcp-resources.spec.ts` 17 项里 15 项失败（另 2 项是否定断言，基线本来就能过），`tests/mcp-pool.spec.ts` 新增 3 项全部失败，合计 18 失败 / 56 通过；恢复改动后全过。
  - `pnpm run typecheck` 退出码 0；`pnpm test` 47 文件 / 681 项通过（基线 46 / 661）；`pnpm run test:metadata` 2 项通过；`pnpm run build` 退出码 0，重跑逐字节一致，`lib/` 随源码一起提交；`git diff --check` 退出码 0。
- 未验证：`pnpm run test:harness`（本机没有宿主源码 checkout，`DSH_HARNESS_ROOT` 未设置，配置加载即报错、退出码 1，一项都没跑）；真实宿主实例里由模型实际调用资源工具的端到端；设置页改过的两条文案没有在真实浏览器里目测。
- 合并：已把集成分支 `feat/on-demand-server-context`（`ec49c53`，含工单 01）合并进本分支，冲突已解（`src/lazy-mcp.ts`、`docs/design-decisions.md`、`docs/testing.md`、`lib/index.mjs`）；合并后 `pnpm run typecheck` 退出码 0、`pnpm test` 48 文件 / 704 项通过、`pnpm run build` 重跑逐字节一致。
- 读数明细见 `docs/testing.md` 的「2026-12-14 显式加载后查找和读取资源」一节。
