# 工具缓存自动刷新 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新增或修改连接配置后后台读取工具；插件启动或重新启动某台 MCP 服务器时更新这一台的工具缓存。

**Architecture:** 保存结束由编辑器向页面传递可选的列表请求，页面复用缓存读取与工具列举 Remote，完成后重读名册。运行时复用首次连接的校对逻辑，在池返回新连接时同步更新所有持有旧连接的视图；持久化继续由现有目录库异步完成。

**Tech Stack:** TypeScript、React、Vitest/jsdom、MCP SDK、SQLite、tsdown/rolldown。

**Spec:** `docs/superpowers/specs/2026-12-10-catalog-refresh-design.md`

## Global Constraints

- 保存与关窗不等待工具列举；新增保存、编辑时名称或连接配置变化才触发。
- 同一配置有有效缓存就复用；不新增 Remote、设置项、依赖、定时任务或宿主启动扫描。
- 连接或列举失败保持旧缓存，调用照常报错；不回滚已成功的保存。
- 保留当前存储行为：列表成功读到后磁盘写入失败，内存记录可能已更新，提示持久化失败；本次不增加数据库事务或回滚机制。
- 全部加载模式也执行保存后读取；宿主自己管理的全部加载连接不纳入运行时刷新。
- 挑选主动注册工具仍只读本地缓存，不联网。
- 不改 `tools/list_changed` 的现有失效行为，不顺手修 CSS。
- 留在已建本地分支 `feat/catalog-refresh`，不改日常实例；未经明确授权不推送、打标签、发布或安装。
- 每项源码提交同时带重建的 `lib/`；未跑过的验证不得标记通过。

## Review Focus

1. 编辑器展示配置经过 flatten/parse：未修改直接保存不能被误判为连接变化（Task 1）。
2. 列表请求晚于另一次保存或页面卸载返回：不能覆盖新提示或写页面状态（Task 1）。
3. 有缓存且工具数为 0：有效空列表仍应跳过连接（Task 1）。
4. 多个会话共享休眠连接：重启后各自过滤与注册都更新，不能只更新调用者（Task 2）。
5. 重启时工具定义变化、撤销或注册被拒：保持首次连接的调用规则与未变工具对象身份（Task 2）。

## 文件分工

- `src/client/McpEditor.tsx`：比较打开时与保存时的连接配置，传递保存后的列举请求。
- `src/client/McpSection.tsx`：关窗后后台读取、完成后更新名册、失败提示。
- `src/client/locales.ts`：中英文失败提示与目录空态文字。
- `src/lazy-mcp.ts`：共享首次连接校对逻辑，重启时更新缓存与所有相关视图。
- `tests/mcp-connection-probe.spec.tsx`：编辑器保存触发条件。
- `tests/mcp-tool-count.spec.tsx`：后台列举与名册计数、失败与过期结果。
- `tests/mcp-proactive-runtime.spec.ts`：真实池自动休眠/重启、多会话注册与调用。
- `tests/mcp-load.spec.ts`：代理模式的重启列表更新。
- README 中英文、`docs/design-decisions.md`、`docs/testing.md` 及相关 `.claude/rules/`：行为与验证记录；`lib/`：构建结果。

### Task 1: 保存完成后异步读取工具

**Files:** Modify `src/client/McpEditor.tsx`, `src/client/McpSection.tsx`, `src/client/locales.ts`, `tests/mcp-connection-probe.spec.tsx`, `tests/mcp-tool-count.spec.tsx`, `lib/client.js`。

**Interfaces:**
- 消费现有 `ListMcpToolsRequest`、`readMcpToolsCache(request)`、`listMcpTools(request)`，不改 Remote。
- 修改编辑器属性为 `onSaved: (listing?: ListMcpToolsRequest) => void`。
- 页面 `finishEditor(listing?: ListMcpToolsRequest): void` 保留即时关闭、保存提示与名册刷新；异步工作不返回给保存链路等待。
- 新文案 key `mcp.notice.toolsFailed`：中文 `已保存，但工具列表没拉到：{reason}`；英文 `Saved, but the tool list could not be read: {reason}`。

- [ ] **Step 1: 添加编辑器失败测试。** 在现有真实编辑器夹具补齐 `onSaved: vi.fn()`；沿用 `mount/configure/click/enter`。新增、原样编辑、仅改描述、改 command/url/凭据/名称、读取原配置失败后填写保存，以及保存被拒分别断言：

```ts
expect(onSaved).toHaveBeenCalledWith({ spec: localSpec, serverName: 'fixture' }) // 新增
expect(onSaved).toHaveBeenCalledWith() // 原样编辑或仅描述变化
expect(onSaved).toHaveBeenCalledWith({ spec: changedSpec, serverName: changedName }) // 连接变化
expect(onSaved).not.toHaveBeenCalled() // onSubmit 拒绝
```

原样编辑用 `describeMcp` 返回的配置经过页面自己的展示与解析后保存，不能在测试里绕过它。

- [ ] **Step 2: 添加页面失败测试。** 扩展替身编辑器捕获 `onSaved` 与 `open`，Toast 替身渲染 text。用受控 Promise 证明列表未完成时编辑器已关闭；完成后名册显示新数字。分别覆盖无缓存、有缓存（含 0 工具）、无 listing 参数、列举失败、再次保存后旧请求返回、卸载后返回以及 eager 模式。

```ts
expect(listMcpTools).toHaveBeenCalledWith(listing) // cached:false
expect(editor.open).toBe(false) // 列举 Promise 仍未完成
expect(listMcpTools).not.toHaveBeenCalled() // cached:true，即使 tools:[]
expect(rowText).toContain(zh['mcp.row.tools'].replace('{n}', '2')) // 成功后的名册
expect(toastText).toContain('已保存，但工具列表没拉到：offline') // 失败
```

缓存读取失败沿用工具页签现有行为：尝试实际列举一次。过期结果不刷新名册、不覆盖新提示；已经发出的 Remote 不声称被取消。

- [ ] **Step 3: 运行上述测试，确认新增断言失败。** `pnpm vitest run tests/mcp-connection-probe.spec.tsx tests/mcp-tool-count.spec.tsx`；记录实际失败原因，不将夹具缺字段误算作业务失败。
- [ ] **Step 4: 实现编辑器传参。** 打开时重置原配置标记；`describeMcp` 成功后将展示文本通过 `parseSpecText` 归一，再用现有 `listingKey` 记录名称与配置。保存的最终 `spec`（含凭据合并）与它比较；新增或不相等传 `{spec, serverName}`，否则调用无参 `onSaved()`。仅在全部保存写入成功后调用。
- [ ] **Step 5: 实现页面后台读取。** `finishEditor` 先完成原有关窗和保存提示，再后台读缓存；无缓存才列举；当前请求完成后重读名册。使用一个请求标记在下一次保存和卸载时失效，失败用现有错误提示位置与 `failureText` 展示。不把 spec 写入日志。更新中英文目录空态，包含“保存后读取”这个来源。
- [ ] **Step 6: 复跑 Step 3 与 `pnpm run typecheck`，全部通过。** 若先前测试缺 `onSaved`，只补测试默认回调，不把生产属性改成可选来掩盖问题。
- [ ] **Step 7: 构建并本地提交。** `pnpm run build`，检查 diff 后显式添加本任务文件及 `lib/`；提交 `feat(catalog): read tools asynchronously after saving a server`。

### Task 2: 服务器重启后刷新缓存和会话列表

**Files:** Modify `src/lazy-mcp.ts`, `tests/mcp-proactive-runtime.spec.ts`, `tests/mcp-load.spec.ts`, `lib/index.mjs`；修改行为文档与规则记录。

**Interfaces:**
- 消费现有 `PooledConnection`、`LoadedView`、`admittedTools`、`followLiveListing`、内部 `remember(rowKey, record, config, epoch)`。
- 在 `registerMcpTools` 内提取 `reconcileLiveListing(view: LoadedView, live: PooledConnection): void`：更新 tools/hidden/truncated，再 `followLiveListing`。首次连接和重启共用，不增加 await。
- 不改变连接池接口；测试通过真实池生命周期让连接重启，而非手工伪造连接指针。

- [ ] **Step 1: 扩展运行时夹具。** 给 `harness` 增加可选 `lifecycle?: (key: PoolKey, config: McpEntryConfig) => McpLifecyclePolicy` 并传入真实池；其余沿用 `sdk.pages`、`sdk.connectError`、`h.step` 与传入的 `McpCatalog`。测试用 fake timers 与 `{mode:'idle', idleTimeoutSec:60}`，`advanceTimersByTimeAsync(60_000)` 产生真实休眠。
- [ ] **Step 2: 写失败测试。** 初始列表 `[YAPI, CONSUL]`，连接后休眠，再改变 `sdk.pages`；覆盖以下断言：

```ts
expect(catalog.peek(configOf('alpha'))?.tools).toEqual(nextTools)
expect(h.native(who, CONSUL_NAME)).toBe(oldConsul) // 未变工具保留身份
expect(step.resolve(YAPI_NAME)).toBeUndefined() // 定义改变后同一步不能再次解析
expect(h.native(who, YAPI_NAME).description).toBe('live wording')
await expect(step.call(YAPI_NAME)).rejects.toThrow(/no longer/) // 撤销的触发调用
expect(sdk.clients[1]?.calls).toEqual([]) // 撤销后不发往服务器
```

分别测试：两会话共享旧连接都换成新列表；全量加载增加新工具、窄加载不扩大；触发调用的工具改定义且重新注册被拒时本次仍能执行、之后撤掉；连接失败原缓存与注册保留且错误原样返回；成功读取空列表时清空该记录的工具；只更新已启动服务器，不连接其它行。并发重启调用验证连接池只开启一次、未变工具不重新注册。

- [ ] **Step 3: 给代理模式补失败测试。** 在 `mcp-load.spec.ts` 的自动关闭组中，初始 `a,b`，休眠后改为 `a,c`；调用 a 成功且缓存为 a,c，之后调用 b 被拒、全量加载的 c 可调用。现有即用即停与卸载测试继续保留。
- [ ] **Step 4: 运行新测试确认失败。** `pnpm vitest run tests/mcp-proactive-runtime.spec.ts tests/mcp-load.spec.ts`，记录失败断言。
- [ ] **Step 5: 实现共用校对与重启更新。** 提取首次连接的同步校对块。`callUpstream` 返回连接不同于视图所持连接时，捕获旧连接，写新缓存一次，并给所有指向旧连接的 holder 换指针、执行校对。触发本次新连接的调用以调用前 `asked` 筛选更新后的 `view.tools`；正常复用连接仍用 `admittedOf(view)`。保留 `pool.callTool`、claim、信号与异常传播。
- [ ] **Step 6: 复跑 Step 4，再跑完整验证。** `pnpm run typecheck`、`pnpm test`、`pnpm run test:metadata`、`pnpm run build`。需真实宿主源码的测试若环境缺失，记为未运行，不修改日常实例补测。
- [ ] **Step 7: 同步文档。** README 中英文说明保存后缓存与每次启动刷新；`docs/design-decisions.md` 新增 D61；更新 `.claude/rules/context-budget.md` 与 `settings-ui-and-spec.md` 对应行为、`pitfalls-and-decisions.md` 决策索引。`docs/testing.md` 和 `testing-and-measurements.md` 仅记实际测试结果及限制。加载 writing-for-agents 后再改规则文件。
- [ ] **Step 8: 检查最终 diff，本地提交代码、文档、测试与 `lib/`。** 提交 `feat(catalog): refresh tool listings when servers restart`。

## 完成前的 neon 审查

- [ ] 查询当前可用模型及思考强度，使用 `antigravity / gemini-4-neon / xhigh`（若仍可用），独立审查从 `b221b9c` 到当前分支的全部变化，对照设计与本计划。
- [ ] 报告存入 `.superpowers/sdd/2026-12-10-catalog-refresh/review-round-1.md`；明确正确性、范围、并发、凭据、缓存失败与测试缺口。
- [ ] 收到问题先核实，再补失败测试、修复、构建；重新请 neon 审查修复，直至没有阻止交付的问题。
- [ ] 按最后实际改动复跑相关测试与最终必要验证，更新记录；向用户报告结果及未覆盖项，不自动推送或安装。

## 计划自检

- 保存触发、缓存复用、失败提示与过期页面结果归 Task 1；首次/再次连接、所有视图与缓存、代理模式归 Task 2。
- 接口沿用现有请求类型；两项之间无新增接口依赖。
- Review Focus 五项均有对应测试；无定时器、宿主扫描、额外设置或数据库回滚。
- 设计稿中“缓存库不可写也保证缓存完全不动”的说法与现有 `remember` 后 `flush` 的实现不符，本计划明确保留现状并修正文档。
