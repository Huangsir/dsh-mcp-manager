# 工具缓存自动刷新 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新增或修改连接配置后后台读取工具并更新名册与目录汇总；插件经任意 `pool.acquire` 路径启动或重启某台 MCP 服务器时，复用启动列举更新这一台的工具缓存并校对所有相关会话视图。

**Architecture:** 保存结束由编辑器经 `mcpEntryConfig` 规范化比较后向页面传递可选的列表请求，页面分离「挂载状态」与「最新保存令牌」，复用缓存读取与工具列举 Remote，成功时同步刷新名册与隐藏挂载的 `McpOptimizeSection` 目录汇总，失败时经共用 `failureReason` 展示 `.reason`。运行时提取共用校对函数并去掉 `followLiveListing` 的空注册早退，在 `ensureConnected`、`mcp_load` 与 `callUpstream` 三处 `pool.acquire` 返回后统一按连接池继承的共享 `claims` Set 切换并校对所有旧连接视图；复用 `connectLazy` 已读列表同步更新内存，SQLite 落盘继续异步完成。

**Tech Stack:** TypeScript、React、Vitest/jsdom、MCP SDK、SQLite、tsdown/rolldown。

**Spec:** `docs/superpowers/specs/2026-12-10-catalog-refresh-design.md`（全部五项取舍已于 2026-12-11 由用户确认）

## Global Constraints

- 保存与关窗不等待工具列举；新增保存、编辑时名称或规范化连接配置变化（以及打开时读不到或解析不出原配置）才触发。
- 同一配置有有效缓存（含 0 工具）就跳过；不新增 Remote、设置项、依赖、定时任务或宿主启动扫描。
- 连接或列举失败时缓存（内存与磁盘）保持原样，调用照常报错；保存失败或拉取失败均不回滚已成功的保存。
- 保留当前存储行为：列表成功读到后 `remember` 先更新内存、`flush` 再落盘，磁盘写入失败时内存记录可能已更新；本次不增加数据库事务或内存回滚机制。
- 运行时复用 `connectLazy` 启动阶段已 `await listAllTools(client)` 拿到的列表，不产生额外连接或二次列举，内存同步更新、SQLite 异步落盘；不承诺触发调用不等启动列举。
- 全部加载模式也执行保存后读取；宿主自己管理的全部加载连接不纳入运行时刷新。
- 挑选主动注册工具仍只读本地缓存，不联网；不把已加载且休眠视图上的 `mcp_load` 翻页/加宽改为唤醒服务器。
- 不改 `tools/list_changed` 的现有失效行为，不把 spec / `env` / `headers` 写入日志或错误消息，不顺手修 CSS。
- 留在已建本地分支 `feat/catalog-refresh`，不改日常实例；未经明确授权不推送、打标签、发布或安装。
- 每项源码提交同时带重建的 `lib/`；未跑过的验证不得标记通过。

## Review Focus

1. 编辑器配置规范化与未配置行保护：省略默认字段（`args: []`/`env: {}`/`cwd: ''`/`headers: {}`）、`env`/`headers` 键序不同或 `http`/`sse`/`streamable-http` 别名不得被误判为变化；空 `command`/`url` 未配置行打开不得抛错卡住加载态（Task 1）。
2. 连续保存与隐藏目录汇总：连续保存两行时，前一行成功仍刷新名册与 `McpOptimizeSection` 目录汇总且不覆盖新提示，前一行晚到失败不覆盖新提示；页面卸载后结果全部丢弃（Task 1）。
3. 有效空缓存与 Remote `.reason`：命中 `cached: true`（含 `tools: []`）跳过列举；`listMcpTools` 拒绝时优先展示附带 `.reason`，不显示泛化英文句（Task 1）。
4. 全唤醒路径与空全量视图恢复：`callUpstream`、`ensureConnected`、`mcp_load` 任一路径唤醒休眠连接后，所有共享旧连接 `claims` Set 的会话视图均切换指针并校对（含全量视图从 0 工具恢复），不漏掉后续 `list_changed` / `connectionLost`（Task 2）。
5. 并发重启、清空竞态与等待期卸载/`dispose`：并发重启每笔调用按各自 `live !== held` 决定沿用旧 `asked`；三处 `acquire` 均先捕获 `epoch` 防清空后旧发现回写；等待期间卸载或 `dispose` 不再注册僵尸工具也不转发 `callTool`（Task 2）。

## 文件分工

- `src/client/failure-reason.ts`（新建）：供 `McpEditor` 与 `McpSection` 共用的 `failureReason`（优先读 `.reason`），避免在测试 mock `McpEditor` 时互相耦合。
- `src/client/McpEditor.tsx`：按 `mcpEntryConfig` + 排序 `env`/`headers` 规范化比较连接配置、安全处理未配置行，保存成功后传递可选列举请求。
- `src/client/McpSection.tsx`：分离挂载标记与最新保存令牌，关窗后后台查缓存/列举，成功刷新名册与目录版本号、失败经 `failureReason` 提示。
- `src/client/McpOptimizeSection.tsx`：接受可选 `catalogVersion?: number`，随目录版本号变化重读 `catalogState()` 更新目录汇总。
- `src/client/locales.ts`：新增 `mcp.notice.toolsFailed`（中英文），同步五处工具缓存旧文案。
- `src/lazy-mcp.ts`：提取 `reconcileLiveListing`、移除 `followLiveListing` 的 `definitions.size === 0` 早退、新增 `followReplacedConnection`，统一接入三处 `pool.acquire` 并补齐 `epoch` / 存活 / `live !== held` 保护。
- `tests/mcp-connection-probe.spec.tsx`、`tests/mcp-lifecycle-override.spec.tsx`：编辑器 `onSaved` 传参、等价配置、未配置行与后续写入失败。
- `tests/mcp-tool-count.spec.tsx`、`tests/mcp-catalog-controls.spec.tsx`：后台拉取、Remote `.reason`、连续保存分离、卸载与隐藏目录汇总刷新。
- `tests/mcp-proactive-runtime.spec.ts`、`tests/mcp-load.spec.ts`：真实池休眠/重启、三唤醒路径、空全量视图恢复、并发/清空/卸载竞态、连接与 `listTools` 失败及代理模式。
- README 中英文、`docs/design-decisions.md`、`docs/testing.md` 及 `.claude/rules/`（含 `connection-pool.md`、`context-budget.md`、`settings-ui-and-spec.md`、`pitfalls-and-decisions.md`、`testing-and-measurements.md`）；`lib/`：构建结果。

### Task 1: 保存完成后异步读取工具

**Files:**
- Create: `src/client/failure-reason.ts`
- Modify: `src/client/McpEditor.tsx`, `src/client/McpSection.tsx`, `src/client/McpOptimizeSection.tsx`, `src/client/locales.ts`
- Test: `tests/mcp-connection-probe.spec.tsx`, `tests/mcp-lifecycle-override.spec.tsx`, `tests/mcp-tool-count.spec.tsx`, `tests/mcp-catalog-controls.spec.tsx`
- Build: `lib/client.js`

**Interfaces:**
- 消费现有 `ListMcpToolsRequest`、`readMcpToolsCache(request)`、`listMcpTools(request)`、`mcpEntryConfig(spec, serverName)`，不新增或修改 Remote。
- `src/client/failure-reason.ts` 导出 `failureReason(cause: unknown): string`：若 `(cause as { reason?: unknown })?.reason` 为非空字符串则返回它，否则返回 `cause instanceof Error ? cause.message : String(cause)`。`McpEditor.tsx` 改用此导出；`McpSection.tsx` 保存后拉取失败使用此导出（保留 `McpSection.tsx` 其它无关操作的 `failureText`，避免改变 `writeGlobalOne` 等将 `rowId` 放入 `details.reason` 的既有错误文案）。
- `McpEditorProps.onSaved` 签名为 `onSaved: (listing?: ListMcpToolsRequest) => void`。
- `McpSection.tsx` 的 `finishEditor(listing?: ListMcpToolsRequest): void` 保持同步返回、即时关窗、弹保存提示、调 `refreshMcps()` 并递增 `catalogVersion`；后台异步任务不返回给保存链路等待。
- `McpOptimizeSectionProps` 新增可选属性 `readonly catalogVersion?: number`，加入 `catalogState()` 的 `useEffect` 依赖数组（受既有 `catalogAction.current !== null` 与 `catalogGeneration` 保护）。
- 新文案 key `mcp.notice.toolsFailed`：中文 `已保存，但工具列表没拉到：{reason}`；英文 `Saved, but the tool list could not be read: {reason}`。同步中英文旧文案 `mcp.row.tools.hint`、`opt.catalog.empty`、`opt.group.catalog.hint`（保留「数据库」「本地」关键词）、`mcp.form.probeSuccessLocal`、`mcp.form.probeSuccessRemote`（保留 `{n}` 与未保存提示，英文不得包含 `'cached locally'`）。

- [ ] **Step 1: 补齐编辑器夹具并添加编辑器失败测试。** 在 `tests/mcp-connection-probe.spec.tsx` 与 `tests/mcp-lifecycle-override.spec.tsx` 的 `props()` 夹具中均补齐 `onSaved: vi.fn()`（后者一并补 `readMcpToolsCache: vi.fn(async () => ({ cached: false, tools: [] }))`）。在 `tests/mcp-connection-probe.spec.tsx` 沿用 `mount/configure/click/enter` 覆盖：新增、原样编辑（经 `describeMcp` → `flattenSpec`/`parseSpecText` 往返）、语义等价编辑（省略空 `args`/`env`/`cwd`/`headers`、`env`/`headers` 键序互换、`http`/`sse` 与 `streamable-http` 互换）、仅改描述、改 `command`/`url`/密钥页签凭据/名称、打开未配置行（`describeMcp` 返回空 `command` 或空 `url`，确认加载态正常结束无卡死且补全后保存触发读取）、`describeMcp` 失败后填写保存、`onSubmit` 拒绝，以及 `onSubmit` 成功但 `onUpdateDescription` / `onUpdateTools` / `onUpdateLifecycle` 拒绝：

```ts
expect(onSaved).toHaveBeenCalledWith({ spec: localSpec, serverName: 'fixture' }) // 新增
expect(onSaved).toHaveBeenCalledWith() // 原样编辑、等价配置改写或仅改描述
expect(onSaved).toHaveBeenCalledWith({ spec: changedSpec, serverName: changedName }) // 连接变化或未配置行补全
expect(onSaved).not.toHaveBeenCalled() // onSubmit 或后续 onUpdate* 拒绝
```

- [ ] **Step 2: 添加页面后台拉取与目录汇总失败测试。** 在 `tests/mcp-tool-count.spec.tsx` 的 `props(...)` 夹具补齐默认 `readMcpToolsCache` 与 `listMcpTools` mock（允许单测覆盖）；扩展 `McpEditor` 替身捕获 `onSaved` 与 `open`，扩展 `McpOptimizeSection` 替身捕获 `catalogVersion`，Toast 替身渲染 `text`。在 `tests/mcp-catalog-controls.spec.tsx` 补 `catalogVersion` 递增触发 `catalogState()` 更新总数（且手动刷新/清空进行中不打断）的用例。页面测试用受控 Promise 覆盖：无缓存时未拉完编辑器已关、拉完更新名册且递增 `catalogVersion` 且无额外成功 Toast；有缓存（含 `tools: []`）跳过 `listMcpTools`；无 `listing` 参数不调两者；`readMcpToolsCache` 拒绝回退为调一次 `listMcpTools`；`listMcpTools` 拒绝且错误带 `.reason` 时优先展示 `.reason`（中英文）而不含泛化英文句；连续保存两行时前一行成功仍刷新名册与 `catalogVersion` 且不覆盖第二行保存提示、前一行晚到失败丢弃且不覆盖第二行提示；卸载后返回（包括 `readMcpToolsCache` 未完成即卸载）不做任何状态更新也不再调 `listMcpTools`；`eager` 模式下同样执行保存后规则：

```ts
expect(listMcpTools).toHaveBeenCalledWith(listing) // cached:false
expect(editor.open).toBe(false) // 列举 Promise 仍未完成
expect(listMcpTools).not.toHaveBeenCalled() // cached:true，即使 tools:[]
expect(rowText).toContain(zh['mcp.row.tools'].replace('{n}', '2')) // 成功后的名册
expect(capturedCatalogVersion).toBeGreaterThan(beforeVersion) // 通知隐藏目录汇总重读
expect(toastText).toContain('已保存，但工具列表没拉到：spawn uvx ENOENT') // Remote .reason
expect(toastText).not.toContain('did not answer a tool listing') // 不展示泛化英文句
```

- [ ] **Step 3: 运行上述测试，确认新增断言失败。** 运行 `pnpm vitest run tests/mcp-connection-probe.spec.tsx tests/mcp-lifecycle-override.spec.tsx tests/mcp-tool-count.spec.tsx tests/mcp-catalog-controls.spec.tsx`；记录实际失败原因，确认既有测试未因缺夹具字段误报。
- [ ] **Step 4: 实现共用 `failureReason`、编辑器传参、页面后台读取、目录汇总联动与文案同步。**
  1. 新建 `src/client/failure-reason.ts` 导出 `failureReason(cause: unknown): string`，让 `McpEditor.tsx` 删除本地副本并改用该导入。
  2. 在 `src/client/McpEditor.tsx` 定义纯函数 `normalizedConnectionKey(config: McpEntryConfig): string`（按 `transport`、`serverName`、传输字段与按键排序后的 `env`/`headers` 序列序列化，仅驻内存、不落日志）。打开弹窗 `useEffect` 开头将 `openedKey.current = null`；`describeMcp` 成功后在 `try/catch` 内对展示文本执行 `parseSpecText` + `mcpEntryConfig(parsed.spec, initialName)` + `normalizedConnectionKey`（其中 `initialName = (described.serverName || server.serverName).trim()`），解析或校验失败（如未配置行空 `command`/`url`）时静默置 `null` 且确保 `setJson`/`setCredentialBase`/`setProbing(false)` 正常执行。`submit()` 复用已有 `const entryConfig = mcpEntryConfig(spec, serverName)`；全部写入（`onSubmit` 与后续 `onUpdate*`）完成后，若 `mode === 'add' || openedKey.current === null || normalizedConnectionKey(entryConfig) !== openedKey.current` 则调 `onSaved({ spec, serverName })`，否则调无参 `onSaved()`。
  3. 在 `src/client/McpSection.tsx` 维护 `mounted` ref（在 `useEffect` 中置 `true`、卸载清理置 `false`）、`saveListingRun` ref 与 `catalogVersion` state，把 `catalogVersion={catalogVersion}` 传给 `McpOptimizeSection`。`finishEditor(listing?: ListMcpToolsRequest)` 递增 `run = ++saveListingRun.current`、关窗、弹保存提示、调 `refreshMcps()` 并递增 `catalogVersion`；有 `listing` 时启动后台异步任务：先 `readMcpToolsCache(listing).catch(() => ({ cached: false, tools: [] }))`，若命中或已卸载则返回；否则 `await listMcpTools(listing)`，成功且 `mounted.current` 为真时调用 `refreshMcps()` 与 `setCatalogVersion(v => v + 1)`（不检查 `run`，确保前一行成功不被丢弃）；失败时仅在 `mounted.current && saveListingRun.current === run` 下用 `reportRefusal(t('mcp.notice.toolsFailed').replace('{reason}', failureReason(cause)))` 提示。不把 spec 写入日志。
  4. 在 `src/client/McpOptimizeSection.tsx` 接受 `catalogVersion?: number` 并加入 `catalogState()` 的 `useEffect` 依赖。
  5. 在 `src/client/locales.ts` 新增 `mcp.notice.toolsFailed`（中英文）并同步 `mcp.row.tools.hint`、`opt.catalog.empty`、`opt.group.catalog.hint`、`mcp.form.probeSuccessLocal`、`mcp.form.probeSuccessRemote`。
- [ ] **Step 5: 复跑客户端测试与类型检查。** 运行 `pnpm vitest run tests/mcp-connection-probe.spec.tsx tests/mcp-lifecycle-override.spec.tsx tests/mcp-tool-count.spec.tsx tests/mcp-catalog-controls.spec.tsx tests/mcp-loading-mode.spec.tsx tests/mcp-preset-name.spec.tsx tests/client-css.spec.ts` 与 `pnpm run typecheck`，全部通过。不把生产属性 `onSaved` 改成可选来掩盖测试缺口。
- [ ] **Step 6: 构建并本地提交。** 运行 `pnpm run build`，检查 diff 后显式添加本任务文件及 `lib/client.js`；提交 `feat(catalog): read tools asynchronously after saving a server`。

### Task 2: 服务器重启后刷新缓存和会话列表

**Files:**
- Modify: `src/lazy-mcp.ts`, `tests/mcp-proactive-runtime.spec.ts`, `tests/mcp-load.spec.ts`, `lib/index.mjs`
- Docs & Rules: `README.md`, `README.en.md`, `docs/design-decisions.md`, `docs/testing.md`, `.claude/rules/connection-pool.md`, `.claude/rules/context-budget.md`, `.claude/rules/settings-ui-and-spec.md`, `.claude/rules/pitfalls-and-decisions.md`, `.claude/rules/testing-and-measurements.md`

**Interfaces:**
- 消费现有 `PooledConnection`（含 `src/mcp-pool.ts` 保证的「休眠重启继承同一 `claims: Set<string>`，崩溃/新配置/末位释放重建新建 `Set`」契约）、`LoadedView`、`admittedTools`、`followLiveListing`、内部 `remember(rowKey, discovery, config, epoch)`。
- 在 `registerMcpTools` 内提取并维护以下内部协作函数（均同步、不增加 `await`）：
  - `reconcileLiveListing(view: LoadedView, live: PooledConnection): void`：保存 `before = view.tools`，按 `admittedTools(live.tools, view.filter, view.admits, policyNow())` 更新 `view.tools`/`hidden`/`truncated`，再调用 `followLiveListing(view, before, selection.admitted)`。
  - `followLiveListing`：移除 `view.definitions.size === 0` 早退条件（仅保留 `view.carrier === 'proxy' || adapter === undefined` 或 `view.definitions.size === 0 && admitted.length === 0`），使 0 工具全量视图在服务器新增工具后可正常注册。
  - `followReplacedConnection(live: PooledConnection, epoch: number): boolean`：若 `disposed` 直接返回 `false`；收集 `views` 中所有 `holder.connection !== undefined && holder.connection !== live && holder.connection.claims === live.claims` 的存活视图；为空则返回 `false`；否则用捕获的 `epoch` 写 `remember` 一次，再逐个先赋值 `holder.connection = live`、再调 `reconcileLiveListing(holder, live)`，返回 `true`。
- 全部三处 `pool.acquire`（`ensureConnected`、`mcp_load`、`callUpstream`）均在 `await pool.acquire(...)` **之前**捕获 `const epoch = catalog.epoch`，并在返回后调用 `followReplacedConnection(live, epoch)`；`callUpstream` 返回后检查 `disposed || views.get(view.agentId)?.get(view.serverName) !== view`（与 `ensureConnected` 一致），并按 `live !== held` 决定是否使用调用前捕获的 `asked` 过滤 `view.tools`。
- 不改变 `McpConnectionPool` 接口；测试通过真实池生命周期触发休眠与重启，不手工伪造连接指针。

- [ ] **Step 1: 扩展运行时夹具。** 在 `tests/mcp-proactive-runtime.spec.ts`：给 `harness` 增加可选 `lifecycle?: (key: PoolKey, config: McpEntryConfig) => McpLifecyclePolicy` 传给真实 `createMcpConnectionPool`；给 `sdk` 增加可选 `listError?: string`（在 `listTools` 抛出）与 `connectGate?: Promise<void>`（在 `connect` 等待，用于确定性构造并发重启、等待期 `catalog.clear()`、`mcp_unload` 与 `registration.dispose()`）。测试使用 fake timers 与 `{ mode: 'idle', idleTimeoutSec: 60 }`，`advanceTimersByTimeAsync(60_000)` 产生真实休眠。
- [ ] **Step 2: 写运行时失败测试（`tests/mcp-proactive-runtime.spec.ts`）。** 初始列表 `[YAPI, CONSUL]`，连接后休眠，再改变 `sdk.pages`；覆盖以下核心断言与全部边界场景：

```ts
expect(catalog.peek(configOf('alpha'))?.tools).toEqual(nextTools)
expect(h.native(who, CONSUL_NAME)).toBe(oldConsul) // 未变工具保留身份
expect(step.resolve(YAPI_NAME)).toBeUndefined() // 定义改变后同一步不能再次解析
expect(h.native(who, YAPI_NAME).description).toBe('live wording')
await expect(step.call(YAPI_NAME)).rejects.toThrow(/no longer/) // 撤销的触发调用
expect(sdk.clients[1]?.calls).toEqual([]) // 撤销后不发往服务器
```

必测场景清单：
1. 重启后未变工具保留注册对象身份、改定义替换、已撤工具触发调用报错且不发上游、目录同步更新。
2. 空全量视图恢复（C2）：全量加载初始为 `[]`（或第 1 次重启变为 `[]` 后），第 2 次重启服务器返回 `[YAPI, CONSUL]`，验证新工具全部注册进会话 `ToolRegistry` 且可调用。
3. 全唤醒路径与多会话同步（C3）：两会话共享休眠连接，分别由另一会话经 `callUpstream`、主动注册视图 `ensureConnected`、以及新会话 `mcp_load` 唤醒——验证原休眠会话的 `connection` 指针、工具列表与注册同步更新，且之后对新连接触发 `toolsChanged` 与 `connectionLost` 均能正确到达该原会话。
4. 整台加载新增工具补登记；窄加载不扩大范围。
5. 触发调用的工具定义变化且重新登记被拒：本次调用仍按旧定义成功，之后撤掉且 `hidden` 按新列表计算。
6. 并发重启调用（I3）：通过 `connectGate` 让同一会话两笔调用（含定义变化且重登记被拒的工具）并发唤醒休眠连接，验证连接池只新开 1 条连接、未变工具不重复注册、两笔调用均按各自调用前 `asked`（`live !== held`）执行成功。
7. 目录清空竞态（I3）：`ensureConnected` 与 `callUpstream` 等待 `connectGate` 期间调用 `catalog.clear()`，验证放行后旧发现不写回目录（`catalog.size === 0`），但活连接与视图仍正常切换。
8. 等待期卸载与 `dispose`（I3）：`callUpstream` 等待 `connectGate` 期间执行 `mcp_unload`（单会话与多会话各测）或 `registration.dispose()`，验证被卸载调用报 `/no longer loaded/`、不调 `callTool`、不在已卸载会话残留僵尸注册（多会话下仍存活的另一会话正常同步新连接）。
9. 启动与列举失败（M2）：分别以 `sdk.connectError` 与 `sdk.listError` 触发重启失败，验证客户端已关闭、原缓存与注册保留、错误原样抛出，恢复后下一次重启正常更新；成功读取 `[]` 时清空该记录的工具；只刷新已启动服务器，不连接其它行。

- [ ] **Step 3: 给代理模式补失败测试（`tests/mcp-load.spec.ts`）。** 在 `stdio auto-close through the on-demand tools` 组中：
  - 初始 `a,b`，休眠后改为 `a,c`：调用 `a` 成功且缓存为 `a,c`，之后调用 `b` 被拒、全量加载的 `c` 可调用；
  - 休眠后直接调用已移除的 `b`：唤醒后缓存更新为 `a,c`、`b` 报 `/no longer/` 且不发上游；
  - 会话 1 加载 `alpha` 后休眠，会话 2 通过 `mcp_load` 唤醒：验证会话 1 的代理视图同步更新为 `a,c`（调用 `b` 被拒、调用 `c` 成功）。
  - 保留既有 `per-call` 与 `mcp_unload` 测试，确认已加载休眠视图上的 `mcp_load` 不额外重启进程。

- [ ] **Step 4: 运行新测试确认失败。** 运行 `pnpm vitest run tests/mcp-proactive-runtime.spec.ts tests/mcp-load.spec.ts`，记录实际失败断言。
- [ ] **Step 5: 在 `src/lazy-mcp.ts` 实现共用校对与全路径重启更新。**
  1. 提取 `reconcileLiveListing(view, live)`，去掉 `followLiveListing` 中 `view.definitions.size === 0` 早退（更新其注释说明全量视图会补登记新增工具）。
  2. 新增 `followReplacedConnection(live, epoch)`，按共享 `claims` Set 收集存活旧视图，先写一次 `remember`（带捕获 `epoch`），再对每个旧视图先换 `holder.connection = live` 再 `reconcileLiveListing(holder, live)`。
  3. 更新 `ensureConnected`：在 `await pool.acquire` 之前捕获 `const epoch = catalog.epoch`；`pool.claim` 后若 `disposed` 释放并报错；调 `const replaced = followReplacedConnection(live, epoch)`；再检查当前 `view` 仍在 `views` 中（否则释放并报错）；设置 `view.connection`/`view.claimId`，若 `!replaced` 则 `remember(..., epoch)`，再调 `reconcileLiveListing(view, live)`。
  4. 更新 `mcp_load`（新建视图分支）：`pool.claim` 之后调用 `const replaced = followReplacedConnection(connection, epoch)`，仅在 `!replaced` 时再调 `remember(..., epoch)`（放在 `narrowing && admitted.length === 0` 早退之前，保证唤醒时其它会话已同步）。
  5. 更新 `callUpstream`：进入时捕获 `held`、`asked`；`held !== undefined` 分支在 `await pool.acquire` 前捕获 `const epoch = catalog.epoch`，返回后调用 `followReplacedConnection(live, epoch)`；检查 `if (disposed || views.get(view.agentId)?.get(view.serverName) !== view)` 并抛出 `no longer loaded for this session`；用 `live !== held` 统一判定使用 `view.tools.filter(tool => asked === undefined || asked(tool))` 或 `admittedOf(view)`。保留 `pool.callTool`、claim、取消信号与异常传播。
- [ ] **Step 6: 复跑 Step 4，再跑完整验证。** 运行 `pnpm run typecheck`、`pnpm test`、`pnpm run test:metadata`、`pnpm run build`。需真实宿主源码的 `pnpm run test:harness` 若环境缺失则记为未运行，绝不修改日常实例补测。
- [ ] **Step 7: 同步文档与规则。** 加载 `writing-for-agents` 后再改 `.claude/rules/`：
  - `README.md`、`README.en.md`：说明保存后后台读取缓存与服务器启动/重启刷新这一台（含主动注册前置缓存来源）。
  - `docs/design-decisions.md`：新增 D61（记录保存后自动拉取、五项用户确认取舍、全唤醒路径重启刷新及不增事务的存储边界）。
  - `.claude/rules/connection-pool.md`：替换「重开后不强制刷新各会话的工具集」旧规则，补充 `callUpstream`/`ensureConnected`/`mcp_load` 经共享 `claims` Set 同步旧视图与缓存的契约。
  - `.claude/rules/context-budget.md`：更新「新鲜度只有服务器声明」中的刷新触发途径与启动复用列举说明。
  - `.claude/rules/settings-ui-and-spec.md`：补充保存后异步读取、名册与目录汇总联动及错误 `.reason` 展示。
  - `.claude/rules/pitfalls-and-decisions.md`：决策索引表补充 D61。
  - `docs/testing.md`、`.claude/rules/testing-and-measurements.md`：仅记录实际跑过的验证结果与未覆盖限制。
- [ ] **Step 8: 检查最终 diff，本地提交代码、文档、测试与 `lib/`。** 提交 `feat(catalog): refresh tool listings when servers restart`。

## 完成前的 neon 代码审查

- [ ] 查询当前可用模型及思考强度，使用 `antigravity / gemini-4-neon / xhigh`（若仍可用），独立审查从 `b221b9c` 到当前分支的全部代码与文档变化，对照设计与本计划。
- [ ] 代码审查报告存入 `.superpowers/sdd/2026-12-10-catalog-refresh/code-review-round-1.md`（不覆盖设计/计划审查记录 `review-round-1.md`）；明确正确性、范围、并发、凭据、缓存失败与测试缺口。
- [ ] 收到问题先核实，再补失败测试、修复、构建；重新请 neon 审查修复，直至没有阻止交付的问题。
- [ ] 按最后实际改动复跑相关测试与最终必要验证，更新记录；向用户报告结果及未覆盖项，不自动推送或安装。

## 计划自检

- 范围覆盖：保存触发、规范化比较、未配置行、Remote `.reason`、连续保存分离、隐藏目录汇总归 Task 1；空全量视图恢复、三处 `pool.acquire` 唤醒路径、`claims` Set 身份同步、并发/清空/卸载竞态、代理模式与文档同步归 Task 2。
- 类型与接口一致：`failureReason` 位于独立纯模块 `src/client/failure-reason.ts`，避免被测试 mock `McpEditor` 影响；`McpOptimizeSectionProps.catalogVersion?: number` 与 `McpSection` 传参匹配；`onSaved: (listing?: ListMcpToolsRequest) => void` 在编辑器、页面与全部夹具中一致。
- Review Focus 闭环：五条高风险边界全部落到所属任务的明确测试步骤，无「TBD」或泛化验证，无定时器、宿主扫描、新增 Remote、额外设置或数据库回滚。
- 约束对齐：设计稿与本计划对「连接/列举失败缓存不动 vs 写盘失败内存可能先更新」及「真实池测试而非池替身」「`connectLazy` 已等待 `listAllTools`」的表述完全一致。
