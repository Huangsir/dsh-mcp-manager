# 工具缓存自动刷新 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新增或修改连接配置后后台读取工具并更新名册与目录汇总；插件经任意 `pool.acquire` 路径启动或重启某台 MCP 服务器时，复用启动列举更新这一台的工具缓存并校对所有相关会话视图。

**Architecture:** 保存结束由编辑器经 `mcpEntryConfig` 按嵌套数组结构规范化比较后向页面传递可选的列表请求，页面分离「挂载状态」与「最新保存令牌」，复用缓存读取与工具列举 Remote，成功时同步刷新名册与隐藏挂载的 `McpOptimizeSection` 目录汇总，失败时经共用 `failureReason` 展示 `.reason`（仅最近一次保存弹失败提示）。连接池给内部接口 `acquire(key, config, claimId?: string)` 增加可选第三参（向后兼容 2 参调用与 `claim`），在 `enqueue` 串行段内完成 `ready` 直接认领或 `opening` 写入 `pendingClaims`，在 `opener.open` 返回后的同步段合并存活 `carried` 与 `pendingClaims` 并立即回收被 `release`/`retire`/`dispose` 弃用的无主连接，无需任何微任务跳数等待即可对任意层 `async` 包装杜绝误关与 `keep-alive` 泄漏。运行时提取共用校对函数、去掉 `followLiveListing` 的空注册早退、在 `callUpstream` 入口与返回后双检视图存活，并在 `ensureConnected`、`mcp_load`（均先生成 `claimId` 传给 `pool.acquire` 并检查返回连接未关闭）与 `callUpstream`（继续 2 参 `acquire`）三处返回后统一按共享 `claims` Set 切换并校对所有旧连接视图；复用 `connectLazy` 已读列表同步更新内存，SQLite 落盘继续异步完成。

**Tech Stack:** TypeScript、React、Vitest/jsdom、MCP SDK、SQLite、tsdown/rolldown。

**Spec:** `docs/superpowers/specs/2026-12-10-catalog-refresh-design.md`（全部五项取舍及第 2 轮「仅提示最近一次保存失败」策略已于 2026-12-11 由用户确认）

## Global Constraints

- 保存与关窗不等待工具列举；新增保存、编辑时名称或规范化连接配置变化（以及打开时读不到或解析不出原配置）才触发。
- 同一配置有有效缓存（含 0 工具）就跳过；不新增 Remote、设置项、依赖、定时任务或宿主启动扫描；内部 `McpConnectionPool.acquire` 仅增加可选第三参 `claimId?: string`，保持 2 参调用与 `claim` 兼容（`src/index.ts` 与 `package.json` 均不导出该内部接口）。
- 连接或列举失败时缓存（内存与磁盘）保持原样，调用照常报错；保存失败或拉取失败均不回滚已成功的保存。
- 保留当前存储行为：列表成功读到后 `remember` 先更新内存、`flush` 再落盘，磁盘写入失败时内存记录可能已更新；本次不增加数据库事务或内存回滚机制。
- 运行时复用 `connectLazy` 启动阶段已 `await listAllTools(client)` 拿到的列表，不产生额外连接或二次列举，内存同步更新、SQLite 异步落盘；不承诺触发调用不等启动列举。
- 全部加载模式也执行保存后读取；宿主自己管理的全部加载连接不纳入运行时刷新。
- 挑选主动注册工具仍只读本地缓存，不联网；不把已加载且休眠视图上的 `mcp_load` 翻页/加宽改为唤醒服务器。
- 不改 `tools/list_changed` 的现有失效行为，不把 spec / `env` / `headers` 写入日志或错误消息，不顺手修 CSS。
- 留在已建本地分支 `feat/catalog-refresh`，不改日常实例；未经明确授权不推送、打标签、发布或安装。
- 每项源码提交同时带重建的 `lib/`；未跑过的验证不得标记通过。

## Review Focus

1. 编辑器配置规范化与字段边界：省略默认字段（`args: []`/`env: {}`/`cwd: ''`/`headers: {}`）、`env`/`headers` 键序不同或 `http`/`sse`/`streamable-http` 别名不得被误判为变化；嵌套数组序列化保留 `args`/`cwd`/`env` 边界（如 `args: ['/tmp'], cwd: ''` 改为 `args: [], cwd: '/tmp'` 必须判为变化）；空 `command`/`url` 未配置行打开不得抛错卡住加载态（Task 1）。
2. 连续保存与隐藏目录汇总：连续保存两行时，前一行成功仍刷新名册与 `McpOptimizeSection` 目录汇总且不覆盖新提示，前一行晚到失败丢弃且不覆盖新提示（用户已确认保留）；页面卸载后结果全部丢弃；`McpOptimizeSection` 内的 `opt.group.catalog.hint` 与 `opt.catalog.empty` 中文文案不得含「已保存」（Task 1）。
3. 有效空缓存与 Remote `.reason`：命中 `cached: true`（含 `tools: []`）跳过列举；`listMcpTools` 拒绝时优先展示附带 `.reason`，不显示泛化英文句（Task 1）。
4. 连接池可选 `claimId` 原子认领与 `opening` 同步回收：`opening` 期间最后一条 claim 被 `release` 时立即返回不死锁，无新 `pendingClaims` 则 `opener.open` 返回后同步删条目并 `close`（即使 `keep-alive` 也立刻 `closed === 1`）；有新 `claimId`（无论先于 `release`、后于 `release`、或在 `opening` 刚发布 `ready` 后被旧会话 `release`，且外包 5 层 `async` 包装）绝不误关；`stale` 判断必须早于复用 `carried`/合并 `pendingClaims`（`retire` 后 `close` 阻塞期间绝不污染旧 `claims`）；`open` 失败不污染 `carried` 旧 `claims`；`lost` 连接释放不波及无关新连接；`opening` 内绝不 `await enqueue`（不与 `retire` 死锁）；带 `claimId` 返回 `closed` 连接时释放并抛错，且调用点保留 `live.closed` 兜底检查（Task 2、Task 3）。
5. 全唤醒路径、空全量视图恢复、并发/清空竞态与旧句柄入口拦截：`callUpstream`、`ensureConnected`、`mcp_load` 任一路径唤醒休眠连接后，所有共享旧连接 `claims` Set 的会话视图（含空全量视图由另一会话唤醒后）均切换指针并校对，后续经真实 SDK `fallbackNotificationHandler`（fake timers 下以 `vi.advanceTimersByTimeAsync(0)` 确定性推进 `resyncView`）与 `onclose` 仍准确到达；`callUpstream` 在 `held !== undefined` 时不走多余 `await ensureConnected`（入口至 `pool.acquire` 入队间零 `await`，同 tick 并发 `mcp_unload` 必排在 `acquire` 后标 `reclaim`）；并发重启按 `live !== held` 沿用旧 `asked`，三处 `acquire` 均先捕获 `epoch`；卸载/`dispose` 后调用旧句柄在 `callUpstream` 入口即拒且不拉起服务器（Task 3）。

## 文件分工

- `src/client/failure-reason.ts`（新建）：供 `McpEditor` 与 `McpSection` 共用的 `failureReason`（优先读 `.reason`），避免在测试 mock `McpEditor` 时互相耦合。
- `src/client/McpEditor.tsx`：按 `mcpEntryConfig` + 嵌套数组结构（含按键排序 `env`/`headers`）规范化比较连接配置、安全处理未配置行，保存成功后传递可选列举请求。
- `src/client/McpSection.tsx`：分离挂载标记与最新保存令牌，关窗后后台查缓存/列举，成功刷新名册与目录版本号、失败经 `failureReason` 提示（仅最近一次保存）。
- `src/client/McpOptimizeSection.tsx`：接受可选 `catalogVersion?: number`，随目录版本号变化重读 `catalogState()` 更新目录汇总。
- `src/client/locales.ts`：新增 `mcp.notice.toolsFailed`（中英文），同步五处工具缓存旧文案（`opt.catalog.empty` 与 `opt.group.catalog.hint` 避开「已保存」）。
- `src/mcp-pool.ts`：内部 `acquire(key, config, claimId?: string)` 支持可选原子认领；`Pending` 增 `carried`/`previous`/`pendingClaims`/`reclaim`（`Activity` 不增字段），`opening` 返回后同步合并存活 `carried` 与 `pendingClaims` 并回收无主/过期连接，`release` 仅标 `reclaim` 立即返回并隔离 `lost`。
- `src/lazy-mcp.ts`：提取 `reconcileLiveListing`、移除 `followLiveListing` 的 `definitions.size === 0` 早退、新增 `followReplacedConnection`；`ensureConnected` 与 `mcp_load` 改为先生成 `claimId` 再调 `pool.acquire(..., claimId)` 并保留 `live.closed` 返程检查；统一接入三处 `pool.acquire`，补齐 `epoch`、`live !== held` 及 `callUpstream` 入口与返回后双存活检查。
- `tests/mcp-connection-probe.spec.tsx`、`tests/mcp-lifecycle-override.spec.tsx`：编辑器 `onSaved` 传参、等价配置、字段边界、未配置行与后续写入失败。
- `tests/mcp-tool-count.spec.tsx`、`tests/mcp-catalog-controls.spec.tsx`：后台拉取、Remote `.reason`、连续保存分离、卸载与隐藏目录汇总刷新。
- `tests/mcp-pool.spec.ts`：可选 `claimId` 原子认领、5 层 `async` 包装下三种 `release` 时序不误关、无新 claim 立即回收、`open` 失败不污染旧 `claims`、`lost` 隔离与 `retire` 无死锁。
- `tests/mcp-proactive-runtime.spec.ts`、`tests/mcp-load.spec.ts`：真实池休眠/重启、同池多会话 `runAs`、三唤醒路径与真实 SDK `fallbackNotificationHandler`/`onclose`（fake timers 下用 `vi.advanceTimersByTimeAsync(0)`）、`waitForAcquire` 确定性并发 `mcp_load`、另一会话唤醒空全量视图、并发/清空/等待期卸载（断言新客户端 `closed === 1` 及并发新加载不误关）、旧句柄入口拦截、连接与 `listTools` 失败及代理模式。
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
- 新文案 key `mcp.notice.toolsFailed`：中文 `已保存，但工具列表没拉到：{reason}`；英文 `Saved, but the tool list could not be read: {reason}`。同步中英文旧文案 `mcp.row.tools.hint`、`opt.catalog.empty`、`opt.group.catalog.hint`（保留「数据库」「本地」关键词；注意 `opt.catalog.empty` 与 `opt.group.catalog.hint` 渲染在 `McpOptimizeSection` 内，既有 `tests/mcp-catalog-controls.spec.tsx:227` 与 `tests/mcp-loading-mode.spec.tsx:198,399` 禁止整容器包含「已保存」，中文必须改用「保存配置后」措辞）、`mcp.form.probeSuccessLocal`、`mcp.form.probeSuccessRemote`（保留 `{n}` 与未保存提示，英文不得包含 `'cached locally'`）。

- [ ] **Step 1: 补齐编辑器夹具并添加编辑器失败测试。** 在 `tests/mcp-connection-probe.spec.tsx` 与 `tests/mcp-lifecycle-override.spec.tsx` 的 `props()` 夹具中均补齐 `onSaved: vi.fn()`（后者一并补 `readMcpToolsCache: vi.fn(async () => ({ cached: false, tools: [] }))`）。在 `tests/mcp-connection-probe.spec.tsx` 沿用 `mount/configure/click/enter` 覆盖：新增、原样编辑（经 `describeMcp` → `flattenSpec`/`parseSpecText` 往返）、语义等价编辑（省略空 `args`/`env`/`cwd`/`headers`、`env`/`headers` 键序互换、`http`/`sse` 与 `streamable-http` 互换）、仅改描述、改 `command`/`url`/密钥页签凭据/名称、字段边界变化（如 `args: ['/tmp'], cwd: ''` 改为 `args: [], cwd: '/tmp'`，确认嵌套数组序列化不混淆 `args` 与 `cwd`）、打开未配置行（`describeMcp` 返回空 `command` 或空 `url`，确认加载态正常结束无卡死且补全后保存触发读取）、`describeMcp` 失败后填写保存、`onSubmit` 拒绝，以及 `onSubmit` 成功但 `onUpdateDescription` / `onUpdateTools` / `onUpdateLifecycle` 拒绝：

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
  2. 在 `src/client/McpEditor.tsx` 定义纯函数 `normalizedConnectionKey(config: McpEntryConfig): string`，显式用嵌套数组保留 `args` 等字段边界、不拍平（仅驻内存、不落日志）：
     - stdio：`JSON.stringify(['stdio', config.serverName, config.command, config.args, config.cwd, Object.entries(config.env).sort(([a], [b]) => a.localeCompare(b))])`
     - HTTP：`JSON.stringify(['streamable-http', config.serverName, config.url, Object.entries(config.headers).sort(([a], [b]) => a.localeCompare(b))])`
     打开弹窗 `useEffect` 开头将 `openedKey.current = null`；`describeMcp` 成功后在 `try/catch` 内对展示文本执行 `parseSpecText` + `mcpEntryConfig(parsed.spec, initialName)` + `normalizedConnectionKey`（其中 `initialName = (described.serverName || server.serverName).trim()`），解析或校验失败（如未配置行空 `command`/`url`）时静默置 `null` 且确保 `setJson`/`setCredentialBase`/`setProbing(false)` 正常执行。`submit()` 复用已有 `const entryConfig = mcpEntryConfig(spec, serverName)`；全部写入（`onSubmit` 与后续 `onUpdate*`）完成后，若 `mode === 'add' || openedKey.current === null || normalizedConnectionKey(entryConfig) !== openedKey.current` 则调 `onSaved({ spec, serverName })`，否则调无参 `onSaved()`。
  3. 在 `src/client/McpSection.tsx` 维护 `mounted` ref（在 `useEffect` 中置 `true`、卸载清理置 `false`）、`saveListingRun` ref 与 `catalogVersion` state，把 `catalogVersion={catalogVersion}` 传给 `McpOptimizeSection`。`finishEditor(listing?: ListMcpToolsRequest)` 递增 `run = ++saveListingRun.current`、关窗、弹保存提示、调 `refreshMcps()` 并递增 `catalogVersion`；有 `listing` 时启动后台异步任务：先 `readMcpToolsCache(listing).catch(() => ({ cached: false, tools: [] }))`，若命中或已卸载则返回；否则 `await listMcpTools(listing)`，成功且 `mounted.current` 为真时调用 `refreshMcps()` 与 `setCatalogVersion(v => v + 1)`（不检查 `run`，确保前一行成功不被丢弃）；失败时仅在 `mounted.current && saveListingRun.current === run` 下用 `reportRefusal(t('mcp.notice.toolsFailed').replace('{reason}', failureReason(cause)))` 提示。不把 spec 写入日志。
  4. 在 `src/client/McpOptimizeSection.tsx` 接受 `catalogVersion?: number` 并加入 `catalogState()` 的 `useEffect` 依赖。
  5. 在 `src/client/locales.ts` 新增 `mcp.notice.toolsFailed`（中英文）并同步 `mcp.row.tools.hint`、`opt.catalog.empty`、`opt.group.catalog.hint`、`mcp.form.probeSuccessLocal`、`mcp.form.probeSuccessRemote`。
- [ ] **Step 5: 复跑客户端测试与类型检查。** 运行 `pnpm vitest run tests/mcp-connection-probe.spec.tsx tests/mcp-lifecycle-override.spec.tsx tests/mcp-tool-count.spec.tsx tests/mcp-catalog-controls.spec.tsx tests/mcp-loading-mode.spec.tsx tests/mcp-preset-name.spec.tsx tests/client-css.spec.ts` 与 `pnpm run typecheck`，全部通过。不把生产属性 `onSaved` 改成可选来掩盖测试缺口。
- [ ] **Step 6: 构建并本地提交。** 运行 `pnpm run build`，检查 diff 后显式添加本任务文件及 `lib/client.js`；提交 `feat(catalog): read tools asynchronously after saving a server`。

### Task 2: 连接池可选原子认领与重启 `opening` 期间末位释放回收

**Files:**
- Modify: `src/mcp-pool.ts`, `tests/mcp-pool.spec.ts`
- Build: `lib/index.mjs`

**Interfaces:**
- 扩展内部接口 `McpConnectionPool.acquire(key: PoolKey, config: McpEntryConfig, claimId?: string): Promise<PooledConnection>`（`src/index.ts` 与 `package.json` 均未对外导出 `McpConnectionPool`；现有 2 参 `acquire` 与 `claim` 保持完全兼容）。
- 扩展内部 `Pending`（`Activity` **不**新增字段）：
  - `Pending`: `{ readonly connection?: PooledConnection; opening?: Promise<PooledConnection>; readonly carried?: Set<string>; readonly previous?: PooledConnection; readonly pendingClaims?: Set<string>; reclaim?: boolean }`
- 产出供 Task 3 依赖的原子契约：
  - `enqueue` 内命中存活 `ready` 且传 `claimId` 时直接 `existing.claims.add(claimId)` 并清 `state.unclaimed = false`；命中或新建 `opening` 且传 `claimId` 时写入 `pendingClaims`（绝不提前写入 `carried`，防止 `open` 失败污染旧 `claims` Set）。
  - `release` 删空 `claims` 且命中 `entry?.opening !== undefined && entry.carried === connection.claims` 时，仅置 `entry.reclaim = true` 并立即返回（不等待 `opening`，无死锁）；`ready` 释放按 `entry?.connection !== undefined && entry.connection.claims === connection.claims` 确定 `running`，隔离崩溃（`lost`）连接。
  - `opener.open(config)` 返回后的同步段（绝不在 `opening` 内 `await enqueue`，防止与持 `serial` 等 `opening` 的 `retire` 死锁）：**先**检查 `stale = entries.get(id)?.opening !== opening`；仅 `!stale` 时若 `carried` 有存活引用（`size > 0`）则复用之否则新建 `Set`，再合并 `pendingClaims`；而 `stale` 时使用独立空 `Set`（**不碰** `entry.carried`，避免 `retire` 后 `close` 等待期间旧 `claims` 混入新 `pendingClaims` 导致旧会话 `mcp_unload` 误报 `stopped: false`）。随后若 `stale || (entry.reclaim && claims.size === 0)`，先在 `!stale` 时同步 `entries.delete(id)`、调用 `await close(connection)` 并返回已关闭连接；否则同步执行 `watch`/`activity.set`/`entries.set(id, { connection })`/`settle`。
  - `acquire` 在返回前若 `claimId !== undefined && connection.closed`，先经内部 `release` 释放该 `claimId` 再抛出 `the connection to "${connection.serverName}" is already closed`（保留原 `claim` 拒绝语义）。

- [ ] **Step 1: 在 `tests/mcp-pool.spec.ts` 的 `stdio auto-close` 组（fake timers）添加确定性失败测试（不使用固定微任务轮询）。** 定义 5 层异步返回包装辅助 `wrap5 = async (p: Promise<PooledConnection>): Promise<PooledConnection> => { let v = await p; for (let i = 0; i < 4; i += 1) v = await Promise.resolve(v); return v }`；在未 `await` `enqueue` 操作而准备放行 `openGate` 前（此时 `openGate` 仍关、无空闲定时器），均以 `await vi.advanceTimersByTimeAsync(0)` 排空 `serial` 确保目标操作已进入 `opening` 分支后再放行 `openGate`。覆盖以下五个场景：
  1. **重启 `opening` 期间末位释放无死锁且立即回收（`keep-alive` 泄漏复现）**：`idle` 60s 休眠 `first`（`io.closes === 1`）后切策略为 `keep-alive`，用受控 `openGate` 阻塞第 2 次 `io.open`；发起 2 参 `reopened = pool.acquire(identity, stdio())`；在 `openGate` 未放行时 `await pool.release(first, 'session-a')`（`release` 经 `serial` 排在 `acquire` 之后并立刻返回、无死锁）；放行 `openGate` 后 `const fresh = await reopened` **直接**断言（不推进计时器、不轮询微任务）：
     ```ts
     expect(fresh.closed).toBe(true)
     expect(io.closes).toBe(2)
     expect(pool.listingOf(identity)).toBeUndefined()
     ```
  2. **并发带 `claimId` 的新加载在 5 层 `async` 包装与三种 `release` 时序下均不误关**：
     - 顺序 A（新 `acquire(..., 'session-b')` 先于 `release`）：`p1 = pool.acquire(identity, stdio())`、`p2 = wrap5(pool.acquire(identity, stdio(), 'session-b'))`、`await pool.release(first, 'session-a')`（排空前两笔入队），再放行 `openGate`；
     - 顺序 B（`release` 先于新 `acquire(..., 'session-b')`，`openGate` 仍阻塞）：`p1 = pool.acquire(identity, stdio())`、`await pool.release(first, 'session-a')`、`p2 = wrap5(pool.acquire(identity, stdio(), 'session-b'))`，**`await vi.advanceTimersByTimeAsync(0)`** 排空 `serial` 确认 `p2` 已写入 `pendingClaims`，再放行 `openGate`；
     - 顺序 C（`opening` 刚发布 `ready`、`p2` 仍在 5 层返程中时旧会话立刻 `release`）：`p1 = pool.acquire(identity, stdio())`、`p2 = wrap5(pool.acquire(identity, stdio(), 'session-b'))`，**`await vi.advanceTimersByTimeAsync(0)`** 排空 `serial` 确认 `p2` 走的是 `opening` 而非 `ready` 分支，再放行 `openGate`，并在 `await p1` 返回瞬间立刻 `await pool.release(first, 'session-a')`；
     三种顺序在 `const fresh = await p2` 后均断言（并在 `ready` + `inFlight > 0` + `unclaimed: true` 场景一并验证带 `claimId` 的 `acquire` 清除 `unclaimed` 不在调用结束后误关）：
     ```ts
     expect(fresh.closed).toBe(false)
     expect(io.closes).toBe(1)
     expect(fresh.claims).toEqual(new Set(['session-b']))
     // 顺序 A/B 中旧 Set 已空且未被污染：expect(first.claims.size).toBe(0)
     // 顺序 C 中 opening 发布时 session-a 仍存活，fresh 继承同一 Set，随后释放 session-a 后余 session-b
     expect(pool.listingOf(identity)).toBeDefined()
     await pool.release(fresh, 'session-b')
     expect(fresh.closed).toBe(true)
     expect(io.closes).toBe(2)
     ```
  3. **重启 `open` 失败不污染旧 `claims` 且不丢失旧休眠条目**：`first` 休眠后 `p1 = pool.acquire(identity, stdio())`、`p2 = pool.acquire(identity, stdio(), 'session-b')`，`await vi.advanceTimersByTimeAsync(0)` 排空 `serial` 后让第 2 次 `io.open` 拒绝 `spawn failed`；双双拒绝后断言 `first.claims` 仍为 `Set(['session-a'])`（不含 `'session-b'`），恢复 `io.open` 后下一次 `acquire` 仍继承 `Set(['session-a'])` 并可由 `release(next, 'session-a')` 关闭。
  4. **崩溃（`lost`）连接释放隔离**：`first.client.onclose?.()` 丢失后，会话 B 发起带 `'session-b'` 且被 `openGate` 阻塞的新 `acquire`；期间 `await pool.release(first, 'session-a')`（排空 `serial`）；放行 `openGate` 后断言 `fresh.closed === false`、`io.closes === 1`（仅关闭了崩溃的 `first`）、`fresh.claims` 为 `Set(['session-b'])`。
  5. **带 `claimId` 的 `acquire` 遇 `retire` 关闭无死锁、`close` 阻塞期间不污染旧 `claims` 且保留拒绝语义**：`first` 休眠后阻塞第 2 次 `io.open`（`openGate`）并阻塞第 2 个客户端的 `close()`（`closeGate`）；发起 `p1 = pool.acquire(identity, stdio())` 与 `p2 = pool.acquire(identity, stdio(), 'session-b')`，`await vi.advanceTimersByTimeAsync(0)` 排空 `serial`；再发起 `retiring = pool.retire(identity)` 并 **`await vi.advanceTimersByTimeAsync(0)`** 排空 `serial`（确认 `retire` 已删 `entry` 并挂在 `entry.opening` 分支上）；放行 `openGate` 并 `await vi.advanceTimersByTimeAsync(0)` 使 `opening` 停在 `closeGate`——此时断言 **`first.claims` 仍为 `Set(['session-a'])`（不含 `'session-b'`）**，发起 `const releasing = pool.release(first, 'session-a')`（此处不 `await`，它经 `serial` 排在持锁等待 `opening` 的 `retire` 之后，并先于 `p2` 后续内部的 `releaseClaim` 入队）；再放行 `closeGate`，随后 `await retiring` 与 `await releasing` 正常结束无死锁，断言 `first.claims.size === 0`、`await expect(p2).rejects.toThrow(/already closed/)`、`io.closes === 2`（休眠关一次 + 本次退场关一次，无重复关闭）。

- [ ] **Step 2: 运行连接池测试确认新用例失败。** 运行 `pnpm vitest run tests/mcp-pool.spec.ts`，确认场景 1 因 `fresh.closed` 仍为 `false`、`io.closes` 仍为 `1` 而失败，场景 2/5 因不支持第三参 `claimId` 失败。

- [ ] **Step 3: 在 `src/mcp-pool.ts` 实现可选原子认领与 `opening` 同步回收。**
  1. 抽取内部 `releaseClaim(connection: PooledConnection, claimId: string): Promise<void>`（挂在返回对象 `release: releaseClaim` 上并供 `acquire` 复用）：删空 `connection.claims` 后取 `entry = slot === undefined ? undefined : entries.get(slot)`；若 `entry?.opening !== undefined && entry.carried === connection.claims` 则置 `entry.reclaim = true` 并立即返回；否则按 `running = entry?.connection !== undefined && entry.connection.claims === connection.claims ? entry.connection : connection` 执行既有 `closed` / `inFlight` / `close` 逻辑。
  2. 更新 `acquire(key, config, claimId?: string)`：
     - `enqueue` 决策内：`ready` 命中时若 `claimId !== undefined` 则 `existing.claims.add(claimId)` 且 `if (state !== undefined) state.unclaimed = false`；已有 `opening` 时若 `claimId !== undefined` 则 `current.pendingClaims?.add(claimId)`；新建 `opening` 时初始化 `pendingClaims = new Set<string>()`（有 `claimId` 则加入）与 `entry: Pending = { carried, previous: existing, pendingClaims, reclaim: false }`。
     - `opener.open(config)` 返回后的同步段（不 `await enqueue`）：**先**检查 `const stale = entries.get(id)?.opening !== opening`；仅 `!stale` 时按 `entry.carried !== undefined && entry.carried.size > 0 ? entry.carried : new Set<string>()` 构造 `claims` 并合并 `pendingClaims`，而 `stale` 时直接使用独立空 `new Set<string>()`（绝不碰 `entry.carried`）；用该 `claims` 构造 `connection` 后，若 `stale || (entry.reclaim && claims.size === 0)` 则先 `if (!stale) entries.delete(id)`、再 `await close(connection)` 并返回已关闭 `connection`；否则依次 `watch(connection, end)`、`activity.set(...)`、`entries.set(id, { connection })`、`settle(connection)` 并返回 `connection`。
     - `opening` 失败的 `catch` 中经 `enqueue` 读取 `const current = entries.get(id)`（仅 `current?.opening === opening` 时按 `current.carried && current.carried.size > 0 && current.previous` 恢复 `{ connection: current.previous }` 否则 `entries.delete(id)`，保证多等待者失败回滚与结算顺序无关）。
     - `acquire` 返回前统一检查：若 `claimId !== undefined && connection.closed`，先 `await releaseClaim(connection, claimId)` 再抛出 ``new Error(`the connection to "${connection.serverName}" is already closed`)``。

- [ ] **Step 4: 复跑连接池测试与类型检查。** 运行 `pnpm vitest run tests/mcp-pool.spec.ts` 与 `pnpm run typecheck`，全部通过（含既有 `leaves no timer behind` 等全部用例）。
- [ ] **Step 5: 构建并本地提交。** 运行 `pnpm run build`，检查 diff 后显式添加 `src/mcp-pool.ts`、`tests/mcp-pool.spec.ts`、`lib/index.mjs`；提交 `fix(pool): support atomic claim on acquire and reclaim released reopenings`。

### Task 3: 服务器重启后刷新缓存和会话列表

**Files:**
- Modify: `src/lazy-mcp.ts`, `tests/mcp-proactive-runtime.spec.ts`, `tests/mcp-load.spec.ts`, `lib/index.mjs`
- Docs & Rules: `README.md`, `README.en.md`, `docs/design-decisions.md`, `docs/testing.md`, `.claude/rules/connection-pool.md`, `.claude/rules/context-budget.md`, `.claude/rules/settings-ui-and-spec.md`, `.claude/rules/pitfalls-and-decisions.md`, `.claude/rules/testing-and-measurements.md`

**Interfaces:**
- 消费 Task 2 的 `McpConnectionPool.acquire(key, config, claimId?)` 契约（「休眠重启在旧引用仍存活时继承同一 `claims: Set<string>`，无存活旧引用/崩溃/新配置/末位释放重建新建 `Set`」，且带 `claimId` 在 `enqueue` 内原子认领、无新 claim 的 `reclaim` 在 `opening` 结束同步关闭）：
  - `ensureConnected` 与 `mcp_load`（新建视图分支）改为先生成 `claimId` 再调用 `pool.acquire(..., claimId)`，并在返回后保留 ``if (live.closed) { await pool.release(live, claimId); throw new Error(`the connection to "${serverName}" is already closed`) }`` 兜底检查（覆盖外层异步代理返程期间连接掉线）；
  - `callUpstream` 保持 2 参 `pool.acquire(view.poolKey, view.config)`（沿用已有 claim）。
- 在 `registerMcpTools` 内提取并维护以下内部协作函数（均同步、不增加 `await`）：
  - `reconcileLiveListing(view: LoadedView, live: PooledConnection): void`：保存 `before = view.tools`，按 `admittedTools(live.tools, view.filter, view.admits, policyNow())` 更新 `view.tools`/`hidden`/`truncated`，再调用 `followLiveListing(view, before, selection.admitted)`。
  - `followLiveListing`：移除 `view.definitions.size === 0` 早退条件（仅保留 `view.carrier === 'proxy' || adapter === undefined` 或 `view.definitions.size === 0 && admitted.length === 0`），使 0 工具全量视图在服务器新增工具后可正常注册。
  - `followReplacedConnection(live: PooledConnection, epoch: number): boolean`：若 `disposed || live.closed` 直接返回 `false`；收集 `views` 中所有 `holder.connection !== undefined && holder.connection !== live && holder.connection.claims === live.claims` 的存活视图；为空则返回 `false`；否则用捕获的 `epoch` 写 `remember` 一次，再逐个先赋值 `holder.connection = live`、再调 `reconcileLiveListing(holder, live)`，返回 `true`。
- 全部三处 `pool.acquire`（`ensureConnected`、`mcp_load`、`callUpstream`）均在 `await pool.acquire(...)` **之前**捕获 `const epoch = catalog.epoch`，并在返回后调用 `followReplacedConnection(live, epoch)`；`callUpstream` 在**入口**检查 `disposed || views.get(view.agentId)?.get(view.serverName) !== view` 后走互斥分支——仅 `held === undefined` 调 `await ensureConnected(view)`，`held !== undefined` 时从入口检查到 `pool.acquire(view.poolKey, view.config)` 入队间**零 `await`**，返回后调 `followReplacedConnection(live, epoch)`（已以 `disposed || live.closed` 守卫）再**复检** `disposed || views.get(view.agentId)?.get(view.serverName) !== view`，并按 `live !== held` 决定是否使用调用前捕获的 `asked` 过滤 `view.tools`。
- 测试通过真实池生命周期触发休眠与重启，不手工伪造连接指针。

- [ ] **Step 1: 扩展两处运行时测试夹具。**
  1. 在 `tests/mcp-proactive-runtime.spec.ts`：
     - 给 `harness` 选项增加可选 `lifecycle?: (key: PoolKey, config: McpEntryConfig) => McpLifecyclePolicy`（导入 `type PoolKey`、`type McpLifecyclePolicy`）传给真实 `createMcpConnectionPool`；在返回对象上与 `toolsChanged` 并列暴露 `connectionLost: (connection: PooledConnection): void => { lost(connection) }`；
     - 在 `counted` Proxy 拦截 `acquire` 时：先调用 `const pending = target.acquire(...args)`（此时 `pool.acquire` 已同步将其 `enqueue` 排入 `serial`），再通知新增的 `waitForAcquire(count: number): Promise<void>` 等待者（`acquires >= count` 时结算），最后 `lastConnection = await pending`——用于确定性确认并发 `mcp_load` 已越过 `allowedRows`/`describeRow` 的 `await` 实际进入 `pool.acquire`（不使用固定 flush 次数）；
     - 给 `sdk` 增加可选 `listError?: string`（在 mocked `Client.listTools` 抛出）与 `connectGate?: Promise<void>`（在 mocked `Client.connect` 等待），并给 `sdk.clients` 元素类型及 mocked `Client` 补齐 `onclose?: () => void` 与 `fallbackNotificationHandler?: (notification: { method?: string }) => Promise<void>`（与 `tests/mcp-load.spec.ts` 一致，使测试可直接驱动真实池 `watch` 的通知与断线回调）；
     - **在 `beforeEach` 中显式重置新增字段**：`sdk.listError = undefined`、`sdk.connectGate = undefined`。
     - 新测试组使用 `beforeEach(() => { vi.useFakeTimers() })` / `afterEach(() => { vi.useRealTimers() })` 与 `{ mode: 'idle', idleTimeoutSec: 60 }`，`advanceTimersByTimeAsync(60_000)` 产生真实休眠。
  2. 在 `tests/mcp-load.spec.ts`：
     - 给 `harness` 返回对象新增 `runAs(agentId: string, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<any>`（在同一个 `harness` / 同一个 `pool` / 同一个 `registration` 内按传入 `agentId` 构造 `{ agent: { id: agentId, ctx: agentCtx }, signal }` 调用工具；原 `run` 委托给 `runAs('agent-1', name, args, signal)`），支持同池两会话共享连接。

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
2. 空全量视图恢复（C2）：空全量视图自身无已注册工具可触发重启，测试需由**另一会话**唤醒——会话 1 全量加载初始为 `[]` 的 `alpha`（以及另测全量加载 `[YAPI]` 休眠重启清空为 `[]` 再休眠）后，将 `sdk.pages` 改为 `[YAPI, CONSUL]`，再由会话 2 经 `mcp_load`（或主动注册视图的 `ensureConnected`）唤醒同一休眠连接，验证会话 1 的 `h.names(agent1)` 恢复为 `[CONSUL_NAME, YAPI_NAME]` 且 `h.native(agent1, YAPI_NAME).call(...)` 可成功调用。
3. 全唤醒路径与多会话同步（C3）：两会话共享休眠连接，分别由另一会话经 `callUpstream`、主动注册视图 `ensureConnected`、以及新会话 `mcp_load` 唤醒——验证原休眠会话的 `connection` 指针、工具列表与注册同步更新，且之后对新客户端直接触发真实 SDK 回调 `await sdk.clients[1]?.fallbackNotificationHandler?.({ method: 'notifications/tools/list_changed' })` 后以 **`await vi.advanceTimersByTimeAsync(0)`**（fake timers 下不可用裸 `setTimeout(0)`）确定性等待 `resyncView` 完成，再触发 `sdk.clients[1]?.onclose?.()`，验证通知更新与断线撤回均准确到达原会话。
4. 整台加载新增工具补登记；窄加载不扩大范围。
5. 触发调用的工具定义变化且重新登记被拒：本次调用仍按旧定义成功，之后撤掉且 `hidden` 按新列表计算。
6. 并发重启调用（I3）：通过 `connectGate` 让同一会话两笔调用（含定义变化且重登记被拒的工具）并发唤醒休眠连接，验证连接池只新开 1 条连接、未变工具不重复注册、两笔调用均按各自调用前 `asked`（`live !== held`）执行成功。
7. 目录清空竞态（I3）：`ensureConnected` 与 `callUpstream` 等待 `connectGate` 期间调用 `catalog.clear()`，验证放行后旧发现不写回目录（`catalog.size === 0`），但活连接与视图仍正常切换。
8. 等待期卸载、`dispose` 与旧句柄入口拦截（I3 + 第 2–4 轮 I-1/M1）：
   - **单会话等待期 `mcp_unload` 与 `registration.dispose()`**：休眠后将动态策略切为 `keep-alive`（或不推进空闲计时器），设 `sdk.connectGate`，发起 `callUpstream` 后在放行前执行 `mcp_unload`（及另一用例执行 `registration.dispose()`），确认卸载/销毁立即完成不死锁；放行 `connectGate` 后验证调用报 `/no longer loaded/`、不调 `callTool`、无僵尸注册，且**直接断言 `expect(sdk.clients[1]?.closed).toBe(1)`**（无需微任务轮询，无 `keep-alive` 进程泄漏）；
   - **同 tick 并发 `callUpstream` 与 `mcp_unload`（I-1a）**：休眠后切 `keep-alive` 并设 `sdk.connectGate`，在同一同步 tick 内不经任何 `await` 连续调用 `const call = h.native(who, YAPI_NAME).call({}, { signal })` 与 `const unload = h.run('mcp_unload', { server: 'alpha' }, who)`；先 `await unload`（验证立即完成且 `stopped: true`），再放行 `connectGate`，验证 `await expect(call).rejects.toThrow(/no longer loaded/)` 且 **`expect(sdk.clients[1]?.closed).toBe(1)`**（证明 `held !== undefined` 分支入口至 `pool.acquire` 零 `await`，`mcp_unload` 排在 `acquire` 后标 `reclaim`，不泄漏无主进程）；
   - **等待期卸载遇并发新会话 `mcp_load`（M1 确定性时序）**：会话 1 的 `callUpstream` 阻塞于 `connectGate`（确认已进入 `acquire`），期间会话 1 执行 `mcp_unload` 并启动会话 2 `const loadB = h.run('mcp_load', { server: 'alpha' }, agent2)`；在放行 `connectGate` **之前**必须先 **`await h.waitForAcquire(expectedCount)`**（确保会话 2 已完成 `allowedRows`/`describeRow` 并实际进入 `pool.acquire(..., claimId)` 将 `claimId` 记入 `pendingClaims`）；随后放行 `connectGate`，验证会话 1 报 `/no longer loaded/`、会话 2 加载成功且 **`expect(sdk.clients[1]?.closed).toBe(0)`** 并可正常调用工具，待会话 2 卸载后 `expect(sdk.clients[1]?.closed).toBe(1)`；
   - **多会话等待期卸载**：会话 1 与会话 2 共持休眠连接，会话 1 在 `connectGate` 期间 `mcp_unload`，放行后会话 1 报 `/no longer loaded/`，会话 2 正常同步新连接且 `sdk.clients[1]?.closed === 0`；
   - **卸载/`dispose` 后调用旧句柄（入口保护）**：先抓取已注册的 `staleDef = h.native(who, YAPI_NAME)`（休眠后已加载视图，以及未连接的主动注册视图），再执行 `mcp_unload`（或 `registration.dispose()`），随后调用 `staleDef.call({}, { signal })`——验证立刻报 `/no longer loaded/` 且**不触发 `pool.acquire`、不新建客户端**（`sdk.clients.length` 与 `h.acquires()` 均未增加）。
9. 启动与列举失败（M2）：分别以 `sdk.connectError` 与 `sdk.listError` 触发重启失败，验证客户端已关闭、原缓存与注册保留、错误原样抛出，恢复后下一次重启正常更新；成功读取 `[]` 时清空该记录的工具；只刷新已启动服务器，不连接其它行。

- [ ] **Step 3: 给代理模式补失败测试（`tests/mcp-load.spec.ts`）。** 在 `stdio auto-close through the on-demand tools` 组中：
  - 初始 `a,b`，休眠后改为 `a,c`：调用 `a` 成功且缓存为 `a,c`，之后调用 `b` 被拒、全量加载的 `c` 可调用；
  - 休眠后直接调用已移除的 `b`：唤醒后缓存更新为 `a,c`、`b` 报 `/no longer/` 且不发上游；
  - 同池两会话唤醒：通过 `h.runAs('agent-1', 'mcp_load', { server: 'alpha' })` 加载后休眠，改 `sdk.pages` 为 `a,c`，再由 `h.runAs('agent-2', 'mcp_load', { server: 'alpha' })` 唤醒同一池连接——验证 `agent-1` 经 `h.runAs('agent-1', 'mcp_call', ...)` 调用 `b` 被拒、调用 `c` 成功；
  - 保留既有 `per-call` 与 `mcp_unload` 测试，确认已加载休眠视图上的 `mcp_load` 不额外重启进程。

- [ ] **Step 4: 运行新测试确认失败。** 运行 `pnpm vitest run tests/mcp-proactive-runtime.spec.ts tests/mcp-load.spec.ts`，记录实际失败断言。
- [ ] **Step 5: 在 `src/lazy-mcp.ts` 实现共用校对与全路径重启更新。**
  1. 提取 `reconcileLiveListing(view, live)`，去掉 `followLiveListing` 中 `view.definitions.size === 0` 早退（更新其注释说明全量视图会补登记新增工具）。
  2. 新增 `followReplacedConnection(live, epoch)`：开头守卫 `if (disposed || live.closed) return false`，再按共享 `claims` Set 收集存活旧视图，先写一次 `remember`（带捕获 `epoch`），再对每个旧视图先换 `holder.connection = live` 再 `reconcileLiveListing(holder, live)`。
  3. 更新 `ensureConnected`：在 `await pool.acquire` **之前**捕获 `const epoch = catalog.epoch` 并生成 ``const claimId = `${view.agentId}\u0000${(claimSerial += 1)}` ``，调用 `const live = await pool.acquire(view.poolKey, view.config, claimId)`（替代原后置 `pool.claim`）；返回后先检查 `if (live.closed)`（释放并抛 `already closed`，覆盖外层异步代理返程掉线）；若 `disposed` 释放并报错；调 `const replaced = followReplacedConnection(live, epoch)`；再检查当前 `view` 仍在 `views` 中（否则释放并报错）；设置 `view.connection`/`view.claimId`，若 `!replaced` 则 `remember(..., epoch)`，再调 `reconcileLiveListing(view, live)`。
  4. 更新 `mcp_load`（新建视图分支）：在 `await pool.acquire` **之前**生成 `claimId` 并调用 `const connection = await pool.acquire(key, config, claimId)`（替代原后置 `pool.claim`）；返回后检查 `if (connection.closed)`（释放并抛 `already closed`）；随后调用 `const replaced = followReplacedConnection(connection, epoch)`，仅在 `!replaced` 时再调 `remember(..., epoch)`（放在 `narrowing && admitted.length === 0` 早退之前，保证唤醒时其它会话已同步）。
  5. 更新 `callUpstream`：
     - **入口保护**：一进入即检查 `if (disposed || views.get(view.agentId)?.get(view.serverName) !== view)` 并抛出 `MCP server "${view.serverName}" is no longer loaded for this session`，阻止已卸载旧句柄拉起服务器；
     - **互斥分支（入口至 `pool.acquire` 入队零 `await`）**：捕获 `held = view.connection` 与 `asked = view.admits`；仅当 `held === undefined` 时 `live = await ensureConnected(view)`；否则（`held !== undefined`）**不调用** `ensureConnected`，直接同步捕获 `const epoch = catalog.epoch` 并 `live = await pool.acquire(view.poolKey, view.config)`，返回后调 `followReplacedConnection(live, epoch)`（入口已守卫 `disposed || live.closed`，不碰已销毁/已关闭连接或已移出 `views` 的当前视图，同时保留多会话等待期卸载时对另一存活会话的同步）；
     - **返回后保护**：统一复检 `if (disposed || views.get(view.agentId)?.get(view.serverName) !== view)` 并抛出同上错误；
     - 用 `live !== held` 统一判定使用 `view.tools.filter(tool => asked === undefined || asked(tool))` 或 `admittedOf(view)`。保留 `pool.callTool`、claim、取消信号与异常传播。
- [ ] **Step 6: 复跑 Step 4，再跑完整验证。** 运行 `pnpm run typecheck`、`pnpm test`、`pnpm run test:metadata`、`pnpm run build`。需真实宿主源码的 `pnpm run test:harness` 若环境缺失则记为未运行，绝不修改日常实例补测。
- [ ] **Step 7: 同步文档与规则。** 加载 `writing-for-agents` 后再改 `.claude/rules/`：
  - `README.md`、`README.en.md`：说明保存后后台读取缓存与服务器启动/重启刷新这一台（含主动注册前置缓存来源）。
  - `docs/design-decisions.md`：新增 D61（记录保存后自动拉取、五项用户确认取舍、仅提示最近一次保存失败、全唤醒路径重启刷新、内部 `acquire(..., claimId?)` 原子认领与 `opening` 同步回收及不增事务的存储边界）。
  - `.claude/rules/connection-pool.md`：替换「重开后不强制刷新各会话的工具集」旧规则，补充 `callUpstream`/`ensureConnected`/`mcp_load` 经共享 `claims` Set 同步旧视图与缓存的契约，以及内部 `acquire(..., claimId?)` 原子认领与 `opening` 期间末位释放的同步回收契约（无死锁、不污染失败 `carried`、不误关并发新 `claim`、`keep-alive` 不泄漏）。
  - `.claude/rules/context-budget.md`：更新「新鲜度只有服务器声明」中的刷新触发途径与启动复用列举说明。
  - `.claude/rules/settings-ui-and-spec.md`：补充保存后异步读取、名册与目录汇总联动及错误 `.reason` 展示。
  - `.claude/rules/pitfalls-and-decisions.md`：决策索引表补充 D61。
  - `docs/testing.md`、`.claude/rules/testing-and-measurements.md`：仅记录实际跑过的验证结果与未覆盖限制。
- [ ] **Step 8: 检查最终 diff，本地提交代码、文档、测试与 `lib/`。** 提交 `feat(catalog): refresh tool listings when servers restart`。

## 完成前的 neon 代码审查

- [ ] 查询当前可用模型及思考强度，使用 `antigravity / gemini-4-neon / xhigh`（若仍可用），独立审查从 `b221b9c` 到当前分支的全部代码与文档变化，对照设计与本计划。
- [ ] 代码审查报告存入 `.superpowers/sdd/2026-12-10-catalog-refresh/code-review-round-1.md`（不覆盖设计/计划审查记录 `review-round-1.md`–`review-round-4.md`）；明确正确性、范围、并发、凭据、缓存失败与测试缺口。
- [ ] 收到问题先核实，再补失败测试、修复、构建；重新请 neon 审查修复，直至没有阻止交付的问题。
- [ ] 按最后实际改动复跑相关测试与最终必要验证，更新记录；向用户报告结果及未覆盖项，不自动推送或安装。

## 计划自检

- 范围覆盖：保存触发、嵌套数组规范化比较、未配置行、Remote `.reason`、连续保存分离、隐藏目录汇总与「保存配置后」文案约束归 Task 1；内部 `acquire(..., claimId?)` 原子认领与 `opening` 期间末位释放同步回收归 Task 2；空全量视图跨会话唤醒恢复、三处 `pool.acquire` 唤醒路径、`claims` Set 身份同步、并发/清空/等待期卸载及入口旧句柄拦截、确定性 `waitForAcquire` 与 `vi.advanceTimersByTimeAsync(0)` 调度、同池多会话代理模式与文档同步归 Task 3。
- 类型与接口一致：`failureReason` 位于独立纯模块 `src/client/failure-reason.ts`，避免被测试 mock `McpEditor` 影响；`McpOptimizeSectionProps.catalogVersion?: number` 与 `McpSection` 传参匹配；`onSaved: (listing?: ListMcpToolsRequest) => void` 在编辑器、页面与全部夹具中一致；内部 `McpConnectionPool.acquire` 仅增可选第三参 `claimId?: string`，向后兼容现有 2 参调用与 `claim`（`src/index.ts`/`package.json` 未对外导出该接口）。
- Review Focus 闭环：五条高风险边界全部落到所属任务的明确测试步骤与夹具准备（含 5 层 `async` 包装、三种 `release` 时序、`open` 失败与 `lost` 隔离、`retire` 无死锁、`runAs`、`waitForAcquire`、fake timers 下的 `vi.advanceTimersByTimeAsync(0)`、SDK `onclose`/`fallbackNotificationHandler`、`beforeEach` 重置 `listError`/`connectGate`），无「TBD」、固定微任务轮询或泛化验证，无定时器、宿主扫描、新增 Remote、额外设置或数据库回滚。
- 约束对齐：设计稿与本计划对「连接/列举失败缓存不动 vs 写盘失败内存可能先更新」「真实池测试而非池替身」「`connectLazy` 已等待 `listAllTools`」「仅提示最近一次保存失败」及「内部 `acquire(..., claimId?)` 原子认领与同步回收」的表述完全一致。
