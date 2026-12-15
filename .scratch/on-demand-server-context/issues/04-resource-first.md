# 04: 主动注册后可先读规范

**What to build:** dynamic 从缓存主动注册 DAM 工具后，Agent 可以把读取规范作为首次服务操作，直接触发连接。在隔离 DSH 中验证从发现工具到读取规范、再到调用业务工具的完整过程。

**Blocked by:** 02 显式加载后查找和读取资源，03 主动注册时同步显示指令

**Status:** ready-for-agent

- [x] 本地模拟 DAM 返回引用 Skill URI 的服务指令、带测试标记的资源和两个只读业务工具。主动注册首次展示业务工具时，同时提供指令和共享资源工具，正文尚未进入上下文。
- [x] 不显式加载、不先调用业务工具，直接读取 URI 能建立连接并读出标记。先列目录或模板也能建立连接。另测跳过阅读仍能调用业务工具，插件不检查 Agent 是否遵守规范。
- [x] 模拟服务休眠、重启并更换指令。由资源读取唤醒时，共享连接的已加载 Agent 获得新指令，其他 Agent 不受影响。卸载后旧注册不再生效。
- [ ] 在隔离 DSH 以 eager 为对照，复跑 01 至 03 的适用场景。分别记录 dynamic 与 lazy 的模型可见指令、业务工具范围、共享资源工具、读取结果和清理结果。主动注册只测 dynamic。
- [x] 核实上千个工具中只选一个时不会附带全量目录，分批加载同一服务不重复追加指令。记录首次加入与最后移除共享资源工具对 lazy 工具清单的影响。
- [ ] 同步加载模式、目录缓存、设计决策和验证记录。完成类型检查、构建、单测和隔离宿主测试，分发产物与源码一致。明确未验证项，不访问真实 DAM，不修改日常实例，不发布插件。

## Comments

**2026-12-15（dev-04，分支 `feat/odsc-04-resource-first`）**

- 改动：只有 `src/lazy-mcp.ts` 的 `registerProactiveMatchesSync` 一处逻辑——主动注册为会话新建视图时，在注册工具定义之后、发布视图之前调用同一个 `registerResources(agent, view)`（经 `agent.ctx.get('mcpResources')`），再发布指令段；登记被拒时撤掉刚注册的工具定义、不发布视图、记一条 warn，不留半成品。资源读取本来就走 `requestResource → liveConnectionFor → ensureConnected / pool.acquire`，所以读 URI / 列目录 / 列模板自然成为首次连接或休眠唤醒的入口；唤醒时由既有 `followReplacedConnection` 把共享连接的会话视图搬到新连接，段落按 `view.connection?.instructions` 读到新措辞。其余是注释、规则文件（`loading-modes-and-carrier.md`、`context-budget.md`）、README（中英各两句）、`docs/design-decisions.md` D64（「待实现」改为「已实现」，写入 lazy 首次/末次与上千工具的实测影响）、`docs/testing.md` 新增一节。没有新增权限检查，不代读、不拦业务调用，不改客户端源码。
- 复选框：第 1、2、3、5 项勾选；**第 4 项未勾**（没有隔离 DSH、没有 eager 对照、没有模型实际调用）；**第 6 项未勾**（类型检查、构建、单测、文档同步、分发产物一致性都做了，但「隔离宿主测试」没有做）。
- 测试（先红后绿）：
  - `tests/mcp-proactive-runtime.spec.ts`：SDK 替身加资源方法；假宿主加按会话分档的 `mcpResources`（默认不挂，新 describe 显式 `resources: true`，既有 85 项断言不变）；新增 describe「reading the specification before any business call」**9 项**，覆盖第 1、2、3、5 项与 lazy 首末变化、无资源服务、拒登记。基线源码下 **7 失败 / 2 通过**（两项为不变的回归守护），实现后 9 项通过。
  - `tests/resource-first.harness.spec.ts`（新文件）**2 项**：真实 Cordis `Context` 与事件总线（`ctx.emit('agent/inbox/claimed')`）、`dsh-scope` 作用域与 effect 释放、Loader + preset registry + 预加载闸门；`tools` / `systemPrompt` / `mcpResources` 为按作用域分档的 Cordis `Service` 替身，mcp-client 为 fixture，`open` 为脚本化服务器。验证 claim 后同一步三样、读 URI 首连、跳过阅读直接调业务工具、`scope.dispose()` 经 effect 撤销、显式 `mcp_load` 接手后一份登记一份段落。**本机用临时 vitest 配置对已安装的 0.1.7-rc.2 包跑过（连同既有 `on-demand-pool.harness.spec.ts` 4 项，共 6 项通过）**；没有在 0.3.0 源码 checkout 上跑过，临时配置已删。
  - 读数：`pnpm run typecheck` 退出码 0；`pnpm test` **48 文件 / 736 项通过**（基线 48 / 727，+9）；`pnpm run test:metadata` 2 项通过；`pnpm run build` 退出码 0、重建两次一致，`lib/index.mjs` SHA-256 `11d2427c12a070749df2662d0765e608c75e5b68a60b433331e30e28f3b216e4`（320963 字节，随源码提交）；`lib/client.js` 只有工作树目录名派生的 CSS 哈希差异，已恢复为集成分支已提交版本、不提交；`git diff --check` 退出码 0。
- 未做：`pnpm run test:harness`（本机无 harness 源码 checkout，配置加载即报 `Set DSH_HARNESS_ROOT to a Harness source checkout`，退出码 1）；隔离 DSH 实例里由模型实际调用资源工具与业务工具的端到端、以 eager 为对照的复跑；真实宿主上共享资源工具的装配时机与宿主权限过滤结果。不访问真实 DAM，不改日常实例，不发布。读数明细见 `docs/testing.md` 的「2026-12-15 主动注册后可先读规范」一节。
- 合并：完成后执行 `git merge feat/on-demand-server-context`，结果 `Already up to date`（集成分支仍在 `ba072b4`，即本分支基线），无冲突，无需复跑。
