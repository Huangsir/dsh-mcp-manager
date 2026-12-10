# 主动注册 MCP 工具实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `dsh-mcp-manager` 的 `dynamic` 模式下增加「主动注册」三选设置（`off` / `hint` / `auto`，默认 `auto`），基于本地目录缓存与现有 `matchTools` 在 `agent/inbox/claimed` 与 `step/end` 同步完成工具挑选、原生注册（延迟到真实调用才连池）或上下文线索注入，并同步更新设置页 UI 与中英文 README。

**Architecture:** 在纯策略层（`src/mcp-optimize.ts`）增加 `optimize.proactive` 收敛；新建宿主侧纯模块 `src/mcp-proactive.ts` 负责有界对话线索提取、缓存候选过滤与 BM25 挑选、线索文本渲染；在 `src/lazy-mcp.ts` 泛化 `LoadedView` 支持「未连接缓存视图 ↔ 已连接池视图」平滑升级与 `mcp_load` / `mcp_unload` 共享状态，并在 `refresh()` 预热 `adapter` 与内存允许行快照，使 `agent/inbox/claimed` 与 `session/event`（追加 `tool/result` 标 dirty、`step/end` 统一刷新）全程零 `await` 同步完成注册或更新 `systemPrompt.context`。浏览器设置页在 `McpOptimizeSection.tsx` 增加仅在 `dynamic` 下显示的三段控件，不把搜索/词干依赖带入 `lib/client.js`。

**Tech Stack:** TypeScript 6、Vitest + jsdom、React 18、`@deepseek-ai/cordis`、`@deepseek-ai/dsh-scope`、`@deepseek-ai/dsh-tools`、`@deepseek-ai/dsh-system-prompt`、`@deepseek-ai/dsh-agent`、`@deepseek-ai/dsh-client-ui-primitives`、`tsdown`、`rolldown`。

**Spec:** `docs/superpowers/specs/2026-12-10-proactive-registration-design.md`

**执行记录（2026-12-10）：** 已按本计划实现。实现与审查中改掉的计划细节——待匹配消息在 `turn/start` 与 `step/end` 清空（不是 `step/start`）、未加 `agent/created` 监听、第一次连上服务器时按它当前的列表校对注册、启动时读自身服务不走严格查找等——以 `docs/design-decisions.md` 的 D60 与 `docs/testing.md` 的 D60 一节为准；下文保留原样，作为当时的计划。

## Global Constraints

- **范围**：仅修改 `dsh-mcp-manager` 插件，不修改、不停止、不重启或部署日常使用的 DSH 宿主实例。
- **配置单源**：`optimize.proactive`（`'off' | 'hint' | 'auto'`，默认 `'auto'`）的默认值、枚举与归一规则只在 `src/mcp-optimize.ts` 实现；浏览器包不复制默认值，也不得引入 `src/mcp-search.ts` / `src/mcp-proactive.ts` / `wink-porter2-stemmer`。
- **模式与活设置**：本版主动注册仅在 `dynamic` 模式下生效；`proactive` 在调用点读活值，**不**纳入 `mcpRegistrationKey`，修改 `proactive` 不得重建 `registerMcpTools` 或释放已有会话连接。设置页遵循 D42：非 `dynamic` 加载方式下隐藏该行（不置灰、不留占位说明），保留已存值。
- **本地挑选与无网络**：复用 `matchTools`，数量复用 `optimize.pageSize`，不引入分数阈值、主弱信号加权或跨服务器自动降级；不沿用 `searchIndex` 的联网索引行为，不因 HTTP `ttlMs` 过期自动联网，未缓存工具不参与主动选择；无命中不推荐。
- **同步时序与零 `await`**：`agent/inbox/claimed` 同步早于 `tools.resolve`；`session/event` 仅在 `type === 'tool/result'` 且 `surfaceOp === 'append'` 时标记 dirty，`step/end` 统一读取 `agent.session.deriveMessages()` 并同步匹配/注册，早于下一次 `tools.resolve`。`createMcpToolDefinition` 适配器、允许行配置快照和规则 reader 必须事先准备在内存里，同步回调不得 `await`。不通过 `tools.register` 的 `when` 条件执行连接或修改注册。
- **只加不减与延迟连接**：`auto` 用缓存定义经 `createMcpToolDefinition` 同步注册进调用方 `agent.ctx.get('tools')`（不得用插件 root ctx）；已注册工具在会话内保持，不因换话题自动卸载；`pageSize` 是单次选择上限而非整场累计上限。真实调用时走 `pool.acquire` + `pool.claim` + `pool.callTool`，失败或不兼容直接返回真实错误，不伪装成功、不额外重试。
- **凭据纪律与不写声明**：`env` / `headers` 的值不落日志、不进错误消息；不破坏闸门「不写声明」红线。
- **工作区保留项**：`README.md` 与 `README.en.md` 已有未提交的「系统提示里的服务器清单 / The server list in the system prompt」段落必须完整保留；`src/client/locales.ts` 已有 `'opt.search': '工具检索（mcp_search）'` 改名必须保留（同步补齐英文标签）。
- **构建与授权边界**：代码完成后运行 `pnpm run typecheck`、`pnpm test`、`pnpm run test:metadata`、`pnpm run build`（保证 `lib/index.mjs`、`lib/client.js` 与源码同步且 `HANDOFF_ID === 'dsh-mcp-manager'`）；**禁止擅自执行 `git commit`、`git push`、打 tag、发版或安装到日常 profile——均标为另行授权**。

## Review Focus

1. **空白/纯停用词线索与 `runtime-context` 自放大**：`matchTools(tools, '')` 对空白查询会返回全部工具，且 DSH 会在历史中写入 `source.kind === 'runtime-context'`（含本插件输出的线索文本）及 `form === 'snapshot' | 'instructions' | 'catalog'` 的系统注入消息；若不拦截空白查询或不过滤这些消息，会误注册全量工具或让旧线索循环放大。→ 固定在 Task 2（`tests/mcp-proactive.spec.ts`）。
2. **未连接缓存视图上的并发真实调用**：同一会话对同一台主动注册服务器并发发起两次工具调用时，若未串行化首次连接与 claim 登记，会向池登记两个 `claimId` 导致 `mcp_unload` 无法停止进程。→ 固定在 Task 3（`tests/mcp-proactive-runtime.spec.ts`）。
3. **压缩/裁剪产生的 `tool/result` 替换事件误触发**：`dsh-compaction-tool-result-pruner` 会发射 `type: 'tool/result'` 且 `surfaceOp: { op: 'replace', ... }` 的 `session/event`；若不限定 `surfaceOp === 'append'`，压缩裁剪会误标 dirty 触发多余匹配。→ 固定在 Task 4（`tests/mcp-proactive-runtime.spec.ts`）。
4. **同作用域外部重名工具或损坏缓存 schema 在同步事件里抛错**：`ToolsService.register` 在同层重名或非法 schema 时同步抛错；若未在主动注册路径跳过外部已注册同名工具并兜底捕获告警，会打断正常步骤或留下半截注册。→ 固定在 Task 3 与 Task 4（`tests/mcp-proactive-runtime.spec.ts`）。
5. **未配置完整行、未缓存行与已过期 HTTP 目录的静默跳过**：包含未解析 `${env:...}` 的行、未缓存行或 HTTP `serverTtlMs` 已过期行，在同步挑选阶段不得发起网络连接（即使 `searchIndex: true`）也不得抛错。→ 固定在 Task 4（`tests/mcp-proactive-runtime.spec.ts`）。

---

## File Structure

- **Modify `src/mcp-optimize.ts`**: 新增 `McpProactiveMode`、`MCP_PROACTIVE_MODES`、`McpOptimizeFlags.proactive`（默认 `'auto'`）与 `parseMcpOptimizeFlags` 归一；保持 `mcpRegistrationKey` 仅依赖 `flags.search`。
- **Modify `src/index.ts`**: 导出 `MCP_PROACTIVE_MODES` 与 `type McpProactiveMode`。
- **Create `src/mcp-proactive.ts`**: 宿主侧纯模块（可导入 `src/mcp-search.ts`、`src/mcp-optimize.ts`、`src/mcp-tool-filter.ts`、`src/mcp-tool-name.ts`，不碰 Cordis/SDK/UI），负责：
  - `extractProactiveQuery(history, claimed?)`：从有效历史与本次 claimed 消息提取有界近期文本（仅用户消息与工具结果，排除 `runtime-context` 及 `snapshot`/`instructions`/`catalog` 形态，保留 URL）。
  - `selectProactiveTools(query, servers, policy)`：空白查询返回空；按行过滤与注解策略筛候选、按服务器优先级去重公钥名、复用 `matchTools` 排序并截取前 `policy.pageSize` 个。
  - `renderProactiveHints(matches)`：生成含 `server`、`tool`、`description` 与 `mcp_load({ server, tool })` 调用方式的线索文本；无命中返回 `''`。
- **Modify `src/lazy-mcp.ts`**:
  - 提取共享作用域过滤/排序函数 `visibleRowsForScope` 供 `allowedRows`、`inventorySection` 与主动挑选复用。
  - `listMcpRows` 在全局行上保留 `globalConfig`，`refresh()` 在异步阶段预热 `adapter`（`dynamic` 模式）与可运行行的内存快照 `preparedRows`。
  - 泛化 `LoadedView`（`agentId`、`serverName`、`connection?: PooledConnection`、`claimId?: string`、`connecting?: Promise<PooledConnection>`）并抽取共享 `ensureConnected` 与 `registerProactiveMatchesSync`，使 `auto` 同步注册、`callUpstream` 首次调用连接、`mcp_load` 升级/加宽、`mcp_unload` 释放与 `resyncView` 共用同一份会话视图和工具身份。
  - 仅在 `onDemandMode === 'dynamic'` 时挂载同步监听：`agent/inbox/claimed`、`agent/created`、`session/event`（`tool/result` append 标 dirty、`step/end` 统一刷新、`step/start` 清理本步 `pendingClaimed`）以及 `systemPrompt.context`（`mcp-manager:proactive-hints`，`order: 300`，`interpolate: false`）。
- **Modify `src/client/locales.ts`**: 保留中文 `'opt.search': '工具检索（mcp_search）'`，同步更新英文 `'opt.search': 'Tool search (mcp_search)'`，补齐中英文 `opt.proactive*` 字典键并更新 `opt.pageSize.desc`。
- **Modify `src/client/McpOptimizeSection.tsx` & `src/client/McpOptimizeSection.module.css`**: 在「工具检索」分组顶部增加仅 `dynamic` 模式下显示的 `proactive` 三段控件（复用 `SegmentedControl` + `MCP_PROACTIVE_MODES` + 每档 `role="tabpanel"`），遵守 `tests/client-css.spec.ts` 全部守卫。
- **Modify `README.md` & `README.en.md`**: 保留现有未提交的服务器清单说明段落，新增中英文「主动注册 / Proactive registration」说明。
- **Modify `docs/design-decisions.md` & `docs/testing.md`**: 记录 D60 决策及验证结果、YApi/中文误选案例与 309 工具本地耗时实测。
- **Tests**: 修改 `tests/mcp-optimize.spec.ts`、`tests/mcp-catalog-controls.spec.tsx`；新增 `tests/mcp-proactive.spec.ts`、`tests/mcp-proactive-runtime.spec.ts`。

---

### Task 1: Policy setting `optimize.proactive` (`src/mcp-optimize.ts`, `src/index.ts`)

**Files:**
- Modify: `src/mcp-optimize.ts:55-190`
- Modify: `src/index.ts:61-80`
- Test: `tests/mcp-optimize.spec.ts`

**Interfaces:**
- Consumes: existing `McpOptimizeFlags`, `MCP_OPTIMIZE_DEFAULTS`, `parseMcpOptimizeFlags`, `mcpRegistrationKey` in `src/mcp-optimize.ts`
- Produces:
  - `export type McpProactiveMode = 'off' | 'hint' | 'auto'`
  - `export const MCP_PROACTIVE_MODES: readonly McpProactiveMode[] = Object.freeze(['off', 'hint', 'auto'] as const)`
  - `McpOptimizeFlags.proactive: McpProactiveMode`
  - `MCP_OPTIMIZE_DEFAULTS.proactive === 'auto'`
  - `parseMcpOptimizeFlags(value: unknown): McpOptimizeFlags` (converges invalid `proactive` to `'auto'`)
  - `mcpRegistrationKey(flags: McpOptimizeFlags): string` (unchanged by `flags.proactive`)

- [ ] **Step 1: Write the failing tests in `tests/mcp-optimize.spec.ts`**

Add tests covering `proactive` default (`'auto'`), valid values (`'off'`, `'hint'`, `'auto'`), malformed convergence, and `mcpRegistrationKey` invariance:

```ts
it('defaults proactive to auto and converges unknown values back to auto', () => {
  expect(MCP_OPTIMIZE_DEFAULTS.proactive).toBe('auto')
  expect(parseMcpOptimizeFlags({}).proactive).toBe('auto')
  expect(parseMcpOptimizeFlags({ proactive: 'off' }).proactive).toBe('off')
  expect(parseMcpOptimizeFlags({ proactive: 'hint' }).proactive).toBe('hint')
  expect(parseMcpOptimizeFlags({ proactive: 'auto' }).proactive).toBe('auto')
  expect(parseMcpOptimizeFlags({ proactive: 'eager' }).proactive).toBe('auto')
  expect(parseMcpOptimizeFlags({ proactive: true }).proactive).toBe('auto')
})

it('does not change mcpRegistrationKey when proactive changes', () => {
  const base = MCP_OPTIMIZE_DEFAULTS
  expect(mcpRegistrationKey(base)).toBe(mcpRegistrationKey({ ...base, proactive: 'off' }))
  expect(mcpRegistrationKey(base)).toBe(mcpRegistrationKey({ ...base, proactive: 'hint' }))
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test tests/mcp-optimize.spec.ts`
Expected: FAIL (`MCP_OPTIMIZE_DEFAULTS.proactive` is `undefined`)

- [ ] **Step 3: Implement `McpProactiveMode` and `proactive` parsing in `src/mcp-optimize.ts` and re-export in `src/index.ts`**

In `src/mcp-optimize.ts`:
- Export `McpProactiveMode = 'off' | 'hint' | 'auto'` and `MCP_PROACTIVE_MODES: readonly McpProactiveMode[] = Object.freeze(['off', 'hint', 'auto'] as const)`.
- Add `readonly proactive: McpProactiveMode` to `McpOptimizeFlags` and `proactive: 'auto'` to `MCP_OPTIMIZE_DEFAULTS`.
- Add helper `readProactiveMode(value: unknown, fallback: McpProactiveMode): McpProactiveMode` checking `MCP_PROACTIVE_MODES.includes(value as McpProactiveMode)` and wire it in `parseMcpOptimizeFlags`.
- Keep `mcpRegistrationKey` returning `flags.search ? 'search' : 'plain'` (live-read policy, no registration rebuild).
- In `src/index.ts`, re-export `MCP_PROACTIVE_MODES` and `type McpProactiveMode` from `./mcp-optimize.ts`.

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `pnpm test tests/mcp-optimize.spec.ts && pnpm run typecheck`
Expected: PASS (0 errors)

---

### Task 2: Pure proactive query extraction, selection, and hint rendering (`src/mcp-proactive.ts`)

**Files:**
- Create: `src/mcp-proactive.ts`
- Test: `tests/mcp-proactive.spec.ts`

**Interfaces:**
- Consumes:
  - `matchTools` from `./mcp-search.ts`
  - `applyAnnotationPolicy`, `type McpOptimizeFlags`, `type PolicyTool` from `./mcp-optimize.ts`
  - `filterMcpTools`, `type McpToolFilter` from `./mcp-tool-filter.ts`
  - `mcpToolPublicName` from `./mcp-tool-name.ts`
  - `type LazyTool` from `./mcp-carrier.ts`
  - `type McpEntryConfig` from `./mcp-config.ts`
- Produces (exported from `src/mcp-proactive.ts`):
  - `PROACTIVE_MAX_MESSAGES = 6`, `PROACTIVE_MAX_MESSAGE_CHARS = 1000`, `PROACTIVE_MAX_QUERY_CHARS = 3000`, `PROACTIVE_HINT_DESC_CHARS = 120`
  - `export interface ProactiveContentBlock { readonly type?: string; readonly text?: string }`
  - `export interface ProactiveMessage { readonly id?: string; readonly role: string; readonly source?: { readonly kind?: string; readonly form?: string }; readonly content: readonly ProactiveContentBlock[] }`
  - `export interface ProactiveServerCandidate { readonly rowKey: string; readonly serverName: string; readonly config: McpEntryConfig; readonly tools: readonly LazyTool[]; readonly filter: McpToolFilter }`
  - `export interface ProactiveToolMatch extends PolicyTool { readonly rowKey: string; readonly serverName: string; readonly publicName: string; readonly config: McpEntryConfig; readonly filter: McpToolFilter; readonly tool: LazyTool }`
  - `export function extractProactiveQuery(history: readonly ProactiveMessage[], claimed?: readonly ProactiveMessage[]): string`
  - `export function selectProactiveTools(query: string, servers: readonly ProactiveServerCandidate[], policy: McpOptimizeFlags): readonly ProactiveToolMatch[]`
  - `export function renderProactiveHints(matches: readonly ProactiveToolMatch[]): string`

- [ ] **Step 1: Write the failing unit tests in `tests/mcp-proactive.spec.ts`**

Include tests for every behavior plus Review Focus #1 and the spec's YApi URL / Chinese non-URL / 309-tool timing checks:

```ts
describe('extractProactiveQuery', () => {
  it('keeps recent user and tool-result text, preserves URLs, and deduplicates claimed ids', () => {
    const history = [
      { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '看一下 https://yapi.internal/project/12/interface/api/99' }] },
      { id: 'a1', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: 'assistant prose ignored' }] },
      { id: 't1', role: 'tool', source: { kind: 'tool' }, content: [{ type: 'text', text: '接口返回 yapi_get_interface' }] },
    ]
    const claimed = [
      { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '看一下 https://yapi.internal/project/12/interface/api/99' }] },
      { id: 'u2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '再查一下接口详情' }] },
    ]
    const query = extractProactiveQuery(history, claimed)
    expect(query).toContain('https://yapi.internal/project/12/interface/api/99')
    expect(query).toContain('yapi_get_interface')
    expect(query).toContain('再查一下接口详情')
    expect(query).not.toContain('assistant prose ignored')
    expect(query.match(/yapi\.internal/g)).toHaveLength(1)
  })

  it('ignores runtime-context and snapshot/instructions/catalog user messages to prevent self-amplification', () => {
    const history = [
      { role: 'user', source: { kind: 'runtime-context', form: 'snapshot' }, content: [{ type: 'text', text: '<system-reminder>yapi_get_interface</system-reminder>' }] },
      { role: 'user', source: { kind: 'skill-catalog', form: 'catalog' }, content: [{ type: 'text', text: 'jira create_issue' }] },
      { role: 'user', source: { kind: 'compact-checkpoint' }, content: [{ type: 'text', text: '摘要：继续排查 gitlab merge request' }] },
    ]
    const query = extractProactiveQuery(history)
    expect(query).toBe('摘要：继续排查 gitlab merge request')
  })

  it('bounds message count and total length favoring newest messages', () => {
    const history = Array.from({ length: 10 }, (_, i) => ({
      id: `m${i}`, role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text: `msg${i} ${'x'.repeat(1500)}` }],
    }))
    const query = extractProactiveQuery(history)
    expect(query.length).toBeLessThanOrEqual(PROACTIVE_MAX_QUERY_CHARS)
    expect(query).toContain('msg9')
    expect(query).not.toContain('msg0')
  })
})

describe('selectProactiveTools', () => {
  it('returns empty for blank or stop-word-only queries (never widens to all tools)', () => {
    expect(selectProactiveTools('   ', [yapiServer], MCP_OPTIMIZE_DEFAULTS)).toEqual([])
    expect(selectProactiveTools('the and for', [yapiServer], MCP_OPTIMIZE_DEFAULTS)).toEqual([])
  })

  it('applies row tool filter, hideDestructive policy, priority deduplication, and pageSize cap', () => {
    const serverA = makeServer('row-a', 'svc', [
      { name: 'list_items', description: 'List items' },
      { name: 'delete_item', description: 'Delete item', annotations: { destructiveHint: true } },
      { name: 'hidden_item', description: 'Hidden item' },
      { name: 'get_item', description: 'Get item' },
    ], parseMcpToolFilter(['!hidden_item']))
    const serverB = makeServer('row-b', 'svc', [
      { name: 'list_items', description: 'Duplicate shadowed item' },
    ])
    const matches = selectProactiveTools('item', [serverA, serverB], {
      ...MCP_OPTIMIZE_DEFAULTS,
      hideDestructive: true,
      pageSize: 1,
    })
    expect(matches).toHaveLength(1)
    expect(matches[0]?.rowKey).toBe('row-a')
    expect(matches.map(m => m.tool.name)).not.toContain('delete_item')
    expect(matches.map(m => m.tool.name)).not.toContain('hidden_item')
  })

  it('matches YApi URL cue to YApi tools and records Chinese non-URL known false-positive behavior', () => {
    const yapi = makeServer('global:yapi', 'yapi', [
      { name: 'yapi_get_interface', description: 'Get YApi interface definition by id' },
    ])
    const other = makeServer('global:notes', 'notes', [
      { name: 'create_note', description: '创建项目记录与普通笔记' },
    ])
    const yapiHits = selectProactiveTools(
      '请帮我查一下 https://yapi.example.com/project/10/interface/api/20',
      [yapi, other],
      MCP_OPTIMIZE_DEFAULTS,
    )
    expect(yapiHits[0]?.tool.name).toBe('yapi_get_interface')

    // Known Chinese non-URL false positive (no unverified score threshold added):
    const cnHits = selectProactiveTools('今天帮我看下项目进度', [yapi, other], MCP_OPTIMIZE_DEFAULTS)
    expect(cnHits.map(m => m.tool.name)).toContain('create_note')
  })

  it('runs local selection over 309 tools synchronously and caps at pageSize', () => {
    const servers = Array.from({ length: 10 }, (_, s) => makeServer(
      `global:s${s}`,
      `s${s}`,
      Array.from({ length: s === 9 ? 39 : 30 }, (_, t) => ({
        name: `tool_${s}_${t}`,
        description: `Operate on resource ${s} action ${t}`,
      })),
    ))
    const hits = selectProactiveTools('resource 3 action 5', servers, { ...MCP_OPTIMIZE_DEFAULTS, pageSize: 10 })
    expect(hits.length).toBeGreaterThan(0)
    expect(hits.length).toBeLessThanOrEqual(10)
  })
})

describe('renderProactiveHints', () => {
  it('returns empty string for empty matches and renders server, tool, clipped description, and mcp_load usage', () => {
    expect(renderProactiveHints([])).toBe('')
    const text = renderProactiveHints([match])
    expect(text).toContain('mcp_load')
    expect(text).toContain(match.serverName)
    expect(text).toContain(match.tool.name)
    expect(text).toContain('查看接口文档')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test tests/mcp-proactive.spec.ts`
Expected: FAIL (`Cannot find module '../src/mcp-proactive.ts'`)

- [ ] **Step 3: Implement `src/mcp-proactive.ts`**

Implementation notes (only where signature + tests leave a choice):
- `extractProactiveQuery`:
  - Merge `history` and `claimed ?? []`, skipping any `claimed` item whose non-empty `id` already appeared in `history`.
  - Keep messages where `role === 'tool'` OR (`role === 'user'` AND `source?.kind !== 'runtime-context'` AND `source?.form !== 'snapshot' && source?.form !== 'instructions' && source?.form !== 'catalog'`).
  - For each kept message, join `content.filter(b => b.type === 'text' && typeof b.text === 'string').map(b => b.text.trim()).filter(Boolean)` with `\n`; skip empty results; clip single message text to `PROACTIVE_MAX_MESSAGE_CHARS` (`slice(0, PROACTIVE_MAX_MESSAGE_CHARS)`).
  - Walk kept messages newest-to-oldest, taking up to `PROACTIVE_MAX_MESSAGES` items while accumulating total length `<= PROACTIVE_MAX_QUERY_CHARS` (if the very newest message exceeds remaining budget, slice to remaining budget; stop once remaining budget is 0), then reverse and join with `\n`.
- `selectProactiveTools`:
  - If `query.trim() === ''` return `[]`.
  - For each server in `servers`, filter `server.tools` with `filterMcpTools(server.tools, server.filter).visible`, then `applyAnnotationPolicy(byRules, policy).visible`.
  - Build `ProactiveToolMatch` entries deduplicated by `publicName = mcpToolPublicName(server.serverName, tool.name)`.
  - Return `matchTools(candidates, query).slice(0, policy.pageSize)`.
- `renderProactiveHints`:
  - Return `''` when `matches.length === 0`.
  - Format header:
    `Relevant cached MCP tools for the current conversation (load one with \`mcp_load({ server, tool })\` or search more with \`mcp_search\`):`
  - One bullet per match: ``- `${m.serverName}` · `${m.tool.name}`${desc ? ` — ${desc}` : ''}`` where `desc` collapses whitespace and clips at `PROACTIVE_HINT_DESC_CHARS` with `…`.

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `pnpm test tests/mcp-proactive.spec.ts && pnpm run typecheck`
Expected: PASS

---

### Task 3: Unified deferred/connected `LoadedView` and pre-warmed memory snapshot (`src/lazy-mcp.ts`)

**Files:**
- Modify: `src/lazy-mcp.ts:130-195,228-318,621-956,1090-1256,1547-1572`
- Test: `tests/mcp-proactive-runtime.spec.ts` (Part 1: deferred registration execution, pool claim lifecycle, coexistence with `mcp_load` / `mcp_unload`, same-scope name collisions)

**Interfaces:**
- Consumes:
  - `nativeDefinitions`, `swapNativeTools`, `type McpToolAdapter`, `type ToolRegistry` from `./mcp-carrier.ts`
  - `connectionFingerprint`, `type McpConnectionPool`, `type PooledConnection`, `type PoolKey` from `./mcp-pool.ts`
  - `diagnoseRowConfig`, `describeMcpConfigIssues` from `./mcp-diagnostics.ts`
  - `mcpEntryConfig`, `specFromEntryConfig`, `type McpEntryConfig` from `./mcp-config.ts`
  - `extractProactiveQuery`, `selectProactiveTools`, `PROACTIVE_MAX_MESSAGES`, `type ProactiveMessage`, `type ProactiveServerCandidate`, `type ProactiveToolMatch` from `./mcp-proactive.ts`
- Produces (internal to `registerMcpTools` in `src/lazy-mcp.ts`, consumed by Task 4):
  - `visibleRowsForScope(rows: readonly McpRow[], scope: object | undefined, external: ExternalMcpRegistry | undefined): McpRow[]`
  - `preparedRows: PreparedProactiveRow[]` (`{ readonly row: McpRow; readonly config: McpEntryConfig }`), populated in `refresh()` with runnable rows only
  - Pre-warmed `adapter: McpToolAdapter | undefined`, populated in `refresh()` when `onDemandMode === 'dynamic'`
  - Generalized `LoadedView` with `readonly agentId: string`, `readonly serverName: string`, `connection: PooledConnection | undefined`, `claimId: string | undefined`, `connecting?: Promise<PooledConnection>`
  - `ensureConnected(view: LoadedView): Promise<PooledConnection>` (preserving existing `callUpstream(view, name, args, signal)` and `invokerOf(view)` signatures)
  - `syncProactiveForAgent(agent: ProactiveAgent, extraClaimed: readonly ProactiveMessage[]): void` (with `auto` registration path + `agent/inbox/claimed` subscription installed for `dynamic`)

- [ ] **Step 1: Write the failing coexistence & deferred-execution tests in `tests/mcp-proactive-runtime.spec.ts`**

Build a test harness (mirroring `tests/mcp-load.spec.ts`'s SDK mocks, plus a strict same-scope `ToolRegistry` that throws `Error('tool "<name>" is already registered in this scope')` on duplicate registration, event bus `ctx.on`/`emit`, mock `Agent` with `id`, `ctx`, `session.deriveMessages()`, and mock `systemPrompt.context`) and add tests:
1. `connects via pool only on real tool invocation, claims once even under parallel calls, and releases on mcp_unload` (pins Review Focus #2):
   - Pre-populate `catalog` with server `alpha` (`tool_a`, `tool_b`), `await reg.refresh()`.
   - Trigger proactive registration via `agent/inbox/claimed` (`tool_a`). Assert `sdk.clients.length === 0` (no connection yet) and `mcp__alpha__tool_a` is registered in `agent.ctx`'s `tools` (not root `tools`).
   - Invoke `mcp__alpha__tool_a` twice in parallel (`Promise.all([call1, call2])`). Assert `sdk.clients.length === 1`, `connection.claims.size === 1`, both calls succeed via `pool.callTool`.
   - Call `mcp_unload({ server: 'alpha' })`: assert `{ released: true, stopped: true }` and `sdk.clients[0].closed === 1`.
2. `surfaces real connection errors and upstream tool errors without faking success or retrying`:
   - Make `sdk` connect throw `'ECONNREFUSED'`; calling proactively registered tool rejects with `/ECONNREFUSED/`, leaves no leaked claim (`connection` remains undefined).
   - Make `callTool` throw `'invalid params'`; calling rejects with `/invalid params/` and calls `callTool` exactly once (no retry).
3. `coexists with mcp_load and mcp_unload in the same scope without duplicate registration`:
   - Case A (proactive first → `mcp_load` later): proactive registers `mcp__alpha__tool_a` (0 connects) → `mcp_load({ server: 'alpha' })` connects once, keeps `tool_a` registration without throwing duplicate error, registers `tool_b`, single claim held → `mcp_unload` stops the process and unregisters both.
   - Case B (`mcp_load(query)` first → proactive later): `mcp_load({ server: 'alpha', tool: 'tool_a' })` connects and registers `tool_a` → proactive selects `tool_a` and `tool_b` → widens existing view synchronously, keeps `tool_a`, adds `tool_b`, still 1 connection and 1 claim.
   - Case C (proactive first without ever calling → `mcp_unload`): unregisters `mcp__alpha__tool_a`, returns `{ server: 'alpha', released: true, stopped: false }`, subsequent `mcp_load` succeeds cleanly.
   - Case D (same-scope external tool already registered under `mcp__alpha__tool_a`): proactive registration skips/contains the collision without throwing or breaking registration of `mcp__alpha__tool_b` (pins Review Focus #4).

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test tests/mcp-proactive-runtime.spec.ts`
Expected: FAIL (proactive event listeners and deferred view handling do not exist yet)

- [ ] **Step 3: Refactor `LoadedView`, `refresh()`, `ensureConnected`, `mcp_load`/`mcp_unload`, and add `registerProactiveMatchesSync` in `src/lazy-mcp.ts`**

Exact changes in `src/lazy-mcp.ts`:
- `McpRow`: add `readonly globalConfig?: unknown`, populated from `row.config` in `gate.globalRows()` and `entry.options.config` in `loader.entries()`.
- Extract `visibleRowsForScope(rows, scope, external)` and reuse it in `allowedRows` and `inventorySection`.
- In `refresh()`:
  - After `gate.reconcile()`, compute enabled `inventoryRows`.
  - Resolve each row's `McpEntryConfig` (`externalConfig` → sync `mcpEntryConfig(specFromEntryConfig(presetConfig ?? globalConfig), serverName)` → fallback `await describeRow(ctx, row)`), filter `diagnoseRowConfig(config).length === 0`, and store in `preparedRows` (only if `!disposed`).
  - When `onDemandMode === 'dynamic'` and `adapter === undefined`, pre-warm `await resolveAdapter()` (catch & `ctx.logger.warn` on old harness without adapter).
- Generalize `LoadedView`:
  - Add `readonly agentId: string`, `readonly serverName: string`
  - Change `connection: PooledConnection | undefined`, `claimId: string | undefined`, add `connecting?: Promise<PooledConnection>`
  - Add `ensureConnected(view: LoadedView): Promise<PooledConnection>`:
    - If `view.connection !== undefined`: `pool.acquire(view.poolKey, view.config)`, re-point any views holding the replaced connection (existing `callUpstream` logic), return `live`.
    - If `view.connecting !== undefined`: `return await view.connecting`.
    - Otherwise assign `view.connecting` to an IIFE cleared in `finally`: `pool.acquire` → generate `claimId` → `pool.claim(view.poolKey, live, claimId)` → check `!disposed && views.get(view.agentId)?.get(view.serverName) === view` (else `await pool.release(live, claimId)` and throw unloaded error) → assign `view.connection = live; view.claimId = claimId` → `remember(...)` into `catalog` → recompute `selection = admittedTools(live.tools, view.filter, view.admits, policyNow())` and update `view.tools`, `view.hidden`, `view.truncated` → return `live`.
- Update `callUpstream(view, name, args, signal)` (keeping signature and `invokerOf(view)` unchanged):
  - Call `const live = await ensureConnected(view)`.
  - Enforce `view.filter` / `applyAnnotationPolicy` (ensure tool is not hidden by rules) and call `return await pool.callTool(live, { name, arguments: args }, signal)`.
- Update `releaseView(agentId, serverName)`:
  - Unregister `view.definitions`; only call `await pool.release(view.connection, view.claimId)` when `view.connection !== undefined && view.claimId !== undefined`.
- Update `mcp_unload`:
  - Return `{ server: serverName, released: true, stopped: connection !== undefined && connection.claims.size === 0 }`.
- Update `mcp_load` `existing !== undefined` branch:
  - If `existing.connection === undefined`: validate `diagnoseRowConfig(existing.config)`, `await ensureConnected(existing)`, validate `wanted` against live tools when requested (throwing the exact same error messages if missing/hidden), then widen (`narrowing === undefined ? widenToWhole(existing) : widen(existing, narrowing)`) and `await reregister(agent.id, serverName, existing)`.
  - In `reregister`: use `view.connection.tools` (safe because `reregister` only runs after `ensureConnected`).
- Implement `registerProactiveMatchesSync(agent, matches, policy)` + `syncProactiveForAgent(agent, extraClaimed)` (`auto` branch) and subscribe `agent/inbox/claimed` when `onDemandMode === 'dynamic'` (disposer pushed to `registrations`):
  - Guard `if (onDemandMode !== 'dynamic' || adapter === undefined || matches.length === 0) return`.
  - Get `registry = agent.ctx.get('tools') as ToolRegistry | undefined`; if `undefined` return.
  - Group `matches` by `serverName` preserving match order.
  - For each server group:
    - Check `existing = viewsFor(agent.id).get(serverName)`.
    - If `existing !== undefined`:
      - If `existing.admits === undefined` (whole server already admitted), continue.
      - Collect matched raw tool names not yet admitted; if none, continue.
      - Source tool objects from `existing.connection !== undefined ? existing.tools : cachedVisibleTools` (so connected views never downgrade to cached schemas, and deferred views add newly matched cached tools without dropping already-registered ones).
      - Widen `existing.admits` to `tool => prev(tool) || addedNames.has(tool.name)`.
      - Filter out any `publicName` already present in `registry.schemas(scope)` that is NOT owned by `existing.definitions` (prevent external same-scope collision).
      - Call `existing.definitions = swapNativeTools(registry, existing.definitions, nativeDefinitions(agent.ctx, adapter, serverName, nextAdmitted, invokerOf(existing)))` inside `try/catch` (log warning on error, preserving existing view).
    - If `existing === undefined`:
      - Build deferred `LoadedView` (`agentId: agent.id`, `serverName`, `connection: undefined`, `claimId: undefined`, `carrier: 'native'`, `admits: tool => matchedNames.has(tool.name)`).
      - Filter out any `publicName` already registered externally in `registry.schemas(scope)`.
      - If remaining tools > 0: register via `swapNativeTools`, store `viewsFor(agent.id).set(serverName, view)`, `agents.set(agent.id, agent)`, `bindAgentScope(agent)` inside `try/catch` (warn on failure).

- [ ] **Step 4: Run existing `mcp-load` suite + Task 3 tests to verify pass**

Run: `pnpm test tests/mcp-load.spec.ts tests/mcp-proactive-runtime.spec.ts && pnpm run typecheck`
Expected: PASS (all existing `mcp-load` tests + all Task 3 deferred execution / coexistence tests green)

---

### Task 4: Synchronous `session/event` (`tool/result` dirty + `step/end`), `hint` mode (`systemPrompt.context`), hot-config, resume/compaction, and scope filtering (`src/lazy-mcp.ts`)

**Files:**
- Modify: `src/lazy-mcp.ts:519-530,640-900,1559-1572`
- Test: `tests/mcp-proactive-runtime.spec.ts` (Part 2: full timing, batching, hint mode, hot-config, resume/compaction, scope filtering)

**Interfaces:**
- Consumes:
  - `extractProactiveQuery`, `selectProactiveTools`, `renderProactiveHints`, `type ProactiveMessage`, `type ProactiveServerCandidate` from `./mcp-proactive.ts`
  - `preparedRows`, `visibleRowsForScope`, `syncProactiveForAgent` from Task 3 in `src/lazy-mcp.ts`
  - Host events:
    - `agent/inbox/claimed`: `(payload: { agent: ProactiveAgent; message: ProactiveMessage; turn: number }) => void`
    - `agent/created`: `(payload: { agent: ProactiveAgent; source: string }) => void`
    - `session/event`: `(session: ProactiveSession, event: { type: string; surfaceOp?: unknown }) => void`
  - Host service `SystemPromptRegistry.context?` (extend `SystemPromptRegistry` at `src/lazy-mcp.ts:519` with optional `context(entry: { readonly name: string; readonly order: number; readonly interpolate?: boolean; readonly text: string | ((context: { readonly scope?: unknown; readonly agent?: { readonly id: string } }) => string) }): () => void`)
- Produces:
  - Complete proactive lifecycle inside `registerMcpTools` (disposed cleanly on `registration.dispose()` and per-agent `releaseAgent(agentId)`).

- [ ] **Step 1: Write the failing runtime tests in `tests/mcp-proactive-runtime.spec.ts`**

Add tests covering every remaining spec requirement and Review Focus #3, #4, #5:
1. **Sync timing before `tools.resolve` and `systemPrompt.assemble`**:
   - Emit `agent/inbox/claimed` synchronously, immediately inspect `agent.ctx.get('tools').schemas(scope)` (no `await`, no microtask flush!) → matched tool is already registered (for `auto`) and `systemPrompt.context` provider already returns the hint text (for `hint`).
2. **Concurrent `tool/result` batching in `step/end` & no-op when not dirty**:
   - Emit two `session/event` `{ type: 'tool/result', surfaceOp: 'append' }` events for two concurrent tool outputs in step 1 → assert NO selection/registration runs yet during `tool/result`!
   - Emit `{ type: 'step/end' }` → assert ONE unified selection runs over `session.deriveMessages()`, registering newly matched tools synchronously (still zero `pool.acquire`, zero `sdk.clients`) and keeping tools from step 1 (add-only across topic switch, per-step cap `pageSize` not session cumulative cap).
   - Emit another `{ type: 'step/end' }` with no new `tool/result` → assert selection is NOT re-run (previous selection/hint reused).
3. **Compaction / pruning `replace` ignored & resume/compaction recovery** (pins Review Focus #3):
   - Emit `session/event` `{ type: 'tool/result', surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 } }` followed by `{ type: 'step/end' }` → assert dirty was NOT set, no extra selection ran.
   - Resume/compacted agent: create agent whose `session.deriveMessages()` already contains restored/compacted messages (with zero replayed past events), emit `agent/created` (`source: 'resume'`) then `agent/inbox/claimed` → reads `deriveMessages() + claimed` and registers matching tools synchronously.
   - Compaction between steps: after surface is replaced by a compacted summary, existing proactively registered tools remain registered (add-only), and the next `agent/inbox/claimed` reads the compacted `deriveMessages()`.
   - Pre-step rejection boundary: after `agent/inbox/claimed` synchronously registers a tool, even if no `step/start` occurs (step rejected), the registered tool stays (add-only) and `pendingClaimed` does not leak across turns.
4. **`hint` mode via `systemPrompt.context`**:
   - Set `proactive: 'hint'`. Emit `agent/inbox/claimed` → assert 0 tools registered in `agent.ctx.get('tools')`, 0 connections, and `systemPrompt.context` (`mcp-manager:proactive-hints`, `interpolate: false`) returns text containing `server`, `tool`, `description` (preserving literal `{{var}}`), and `mcp_load`.
   - Unchanged cue / same matches on next step → stored hint string is unchanged (reference/value identical).
   - Switching to `auto` or `off` → `systemPrompt.context` immediately returns `''` (live setting!).
   - Cross-session isolation: Agent A's hint does NOT leak to Agent B's `systemPrompt.context({ agent: agentB, scope: agentB })`; Agent A's auto-registered tools do NOT appear in Agent B's `tools`.
5. **Hot-config switching (`off` ↔ `hint` ↔ `auto`) without rebuilding registration**:
   - Start with `proactive: 'off'` → `agent/inbox/claimed` registers nothing and emits no hint.
   - Mutate live `readers.optimize()` to `'hint'` (without calling `dispose()` or re-running `registerMcpTools`) → next `agent/inbox/claimed` populates `systemPrompt.context` hint while keeping any existing `mcp_load` views/claims untouched.
   - Mutate live `readers.optimize()` to `'auto'` → next `agent/inbox/claimed` synchronously registers tools while `systemPrompt.context` immediately returns `''`.
   - Mutate live `readers.optimize()` back to `'off'` → already-registered tools remain (add-only), further steps neither register new tools nor emit hints.
6. **Scope filtering, tool filtering, uncached/expired/unconfigured rows, and non-`dynamic` modes** (pins Review Focus #5):
   - Preset A row vs Preset B row vs Global row vs External agent row: Agent in Preset A only sees Global + Preset A + matching External rows, NEVER Preset B's cached tools!
   - Row tool filter (`!secret_tool`) and `hideDestructive: true` exclude forbidden tools from both `auto` registration and `hint` output.
   - Uncached row, expired HTTP row (`serverTtlMs` exceeded), and unconfigured row (`${env:MISSING}`): skipped silently even when `searchIndex: true`, asserting `sdk.clients.length === 0`.
   - Under `mode: 'lazy'`: `proactive: 'auto'` and `proactive: 'hint'` do NOT register tools, do NOT emit hints, and do NOT subscribe proactive listeners.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test tests/mcp-proactive-runtime.spec.ts`
Expected: FAIL on `step/end`, `hint`, hot-config, resume/compaction, and scope-filtering assertions

- [ ] **Step 3: Wire `session/event`, `agent/created`, `systemPrompt.context`, and per-agent proactive state in `src/lazy-mcp.ts`**

Exact state & handlers inside `registerMcpTools` (only installed when `onDemandMode === 'dynamic'`):
- Per-agent/session bookkeeping (all cleaned up in `releaseAgent(agentId)` and `stopAll()`):
  - `sessionToAgent = new WeakMap<object, ProactiveAgent>()` (or `Map<object, ProactiveAgent>` cleaned on `releaseAgent`)
  - `dirtySessions = new WeakSet<object>()` (marked ONLY on `session/event` where `event.type === 'tool/result' && event.surfaceOp === 'append'`)
  - `pendingClaimed = new Map<string, ProactiveMessage[]>()` (per `agentId`, appended on `agent/inbox/claimed`, capped to `PROACTIVE_MAX_MESSAGES`, cleared on `step/start` / `step/end`)
  - `proactiveHints = new Map<string, string>()` (per `agentId`, latest rendered hint text)
- Shared synchronous evaluator `syncProactiveForAgent(agent: ProactiveAgent, extraClaimed: readonly ProactiveMessage[]): void`:
  - `if (disposed || onDemandMode !== 'dynamic') return`
  - Read live `policy = policyNow()`. If `policy.proactive === 'off'` return (leaving any already-registered tools intact).
  - Read `history = agent.session?.deriveMessages?.() ?? []`.
  - Compute `query = extractProactiveQuery(history, extraClaimed)`. If `query === ''` return.
  - Resolve agent scope: `const agentScope = external ? external.scopeOf(agent.ctx) : scopeOf(agent.ctx)`.
  - Filter `preparedRows` using `visibleRowsForScope` (on `preparedRows.map(p => p.row)` / keeping matching `{ row, config }`).
  - Build `ProactiveServerCandidate[]` using `catalog.peek(item.config)` (sync, no network, respects HTTP `serverTtlMs` expiry) and `readers.filterFor(item.row.key)`.
  - Run `matches = selectProactiveTools(query, candidates, policy)`.
  - If `policy.proactive === 'auto'`: call `registerProactiveMatchesSync(agent, matches, policy)`.
  - If `policy.proactive === 'hint'`:
    - `const nextHint = renderProactiveHints(matches)`
    - If `nextHint === ''` delete `proactiveHints.delete(agent.id)`; else if `proactiveHints.get(agent.id) !== nextHint` set `proactiveHints.set(agent.id, nextHint)` and `bindAgentScope(agent)`.
- Event subscriptions (pushed onto `registrations` so `dispose()` unsubscribes all of them):
  - `ctx.on('agent/created', payload => { if (payload?.agent?.session) { sessionToAgent.set(payload.agent.session, payload.agent); bindAgentScope(payload.agent) } })`
  - `ctx.on('agent/inbox/claimed', payload => { ... })`: record `sessionToAgent`, append `payload.message` to `pendingClaimed` for `payload.agent.id`, call `syncProactiveForAgent(payload.agent, pending)`.
  - `ctx.on('session/event', (session, event) => { ... })`:
    - `event.type === 'tool/result' && event.surfaceOp === 'append'` → `dirtySessions.add(session)`
    - `event.type === 'step/start'` → clear `pendingClaimed` for that session's agent
    - `event.type === 'step/end'` → clear `pendingClaimed`; if `!dirtySessions.has(session)` return; `dirtySessions.delete(session)`; resolve `agent = sessionToAgent.get(session) ?? (ctx.get('agents') as { get?(id: string): ProactiveAgent | undefined } | undefined)?.get?.(session.id)`; if `agent` found, call `syncProactiveForAgent(agent, [])`.
- `systemPrompt.context` registration (pushed onto `registrations` / disposed in `dispose()`):
  - `name: 'mcp-manager:proactive-hints'`, `order: 300`, `interpolate: false`, `text`: returns `''` unless `policyNow().proactive === 'hint'`, otherwise `proactiveHints.get(agentId) ?? ''`.

- [ ] **Step 4: Run full runtime & load tests + typecheck**

Run: `pnpm test tests/mcp-proactive-runtime.spec.ts tests/mcp-load.spec.ts tests/mcp-inventory.spec.ts && pnpm run typecheck`
Expected: PASS

---

### Task 5: Settings UI three-option control, locales, and CSS (`src/client/*`)

**Files:**
- Modify: `src/client/locales.ts:174-182,392-400`
- Modify: `src/client/McpOptimizeSection.tsx:20-35,140-230,348-375`
- Modify: `src/client/McpOptimizeSection.module.css:120-135`
- Test: `tests/mcp-catalog-controls.spec.tsx`, `tests/client-css.spec.ts`

**Interfaces:**
- Consumes:
  - `MCP_PROACTIVE_MODES`, `type McpProactiveMode`, `parseMcpOptimizeFlags` from `../mcp-optimize.ts` (NEVER import `mcp-search.ts` or `mcp-proactive.ts` in `src/client/`)
  - `SegmentedControl` from `@deepseek-ai/dsh-client-ui-primitives`
- Produces:
  - Locale keys in `zh` and `en` (`src/client/locales.ts`):
    - Keep existing uncommitted zh `'opt.search': '工具检索（mcp_search）'`; update en `'opt.search': 'Tool search (mcp_search)'`
    - `'opt.proactive'`: `'主动注册'` / `'Proactive registration'`
    - `'opt.proactive.desc'`: `'仅在「动态插入」模式下生效；每步按近期对话在本地从已缓存工具中挑选候选（最多「每次列出条数」个），不联网、不启动服务器。'` / `'Applies only in Dynamic insert mode; selects cached tools locally on each step from recent conversation cues (up to “Items per listing”), with no network requests or server startup.'`
    - `'opt.proactive.off'`: `'关闭'` / `'Off'`
    - `'opt.proactive.hint'`: `'只给线索'` / `'Hints only'`
    - `'opt.proactive.auto'`: `'直接注册'` / `'Auto-register'`
    - `'opt.proactive.off.desc'`, `'opt.proactive.hint.desc'`, `'opt.proactive.auto.desc'` (factual one-line explanation per option)
    - Update `'opt.pageSize.desc'` (zh + en) to note that it also caps proactive selections per step.
  - `McpOptimizeSection.tsx`: renders `data-optimize-field="proactive"` row with `SegmentedControl<McpProactiveMode>` and one `role="tabpanel"` per option (hidden when unselected) ONLY when `dynamic === true` (`(props.loading ?? state.loading) === 'dynamic'`).

- [ ] **Step 1: Update & write failing UI tests in `tests/mcp-catalog-controls.spec.tsx`**

Update `vi.mock('@deepseek-ai/dsh-client-ui-primitives', ...)` in `tests/mcp-catalog-controls.spec.tsx` to include `SegmentedControl` (same minimal radio-button stub as `tests/mcp-loading-mode.spec.tsx`), replace the shared `POLICY_ROWS = 6` assertion across `it.each(['dynamic', 'lazy'])` (lines 221–236) and line 263 (`eager` → `dynamic`) with mode-aware row counts, and add/update tests:
- Under `loading="dynamic"`: `container.querySelectorAll('[data-optimize-field]')` has length `7` (`proactive` + 6 existing rows); `proactive` defaults to `'auto'` (`aria-checked="true"` on `data-choice="auto"`); clicking `data-choice="hint"` calls `setOptimize('proactive', 'hint')` and shows saving state then clears to blank on resolve; each option's `role="tabpanel"` exists and only the selected one is not `hidden`.
- Under `loading="lazy"`: `container.querySelectorAll('[data-optimize-field]')` has length `6`, and `container.querySelector('[data-optimize-field="proactive"]')` is `null` (D42).
- Under `loading="eager"`: `container.querySelectorAll('[data-optimize-field]')` has length `0`.
- Switching `eager` → `dynamic` restores all `7` rows (including `proactive`) with their stored values intact.
- Assert `zh['opt.search'] === '工具检索（mcp_search）'` and `en['opt.search'] === 'Tool search (mcp_search)'`.

- [ ] **Step 2: Run UI & CSS tests to verify failure**

Run: `pnpm test tests/mcp-catalog-controls.spec.tsx tests/client-css.spec.ts`
Expected: FAIL (`proactive` row not rendered yet; `POLICY_ROWS` mismatch)

- [ ] **Step 3: Implement locales, `McpOptimizeSection.tsx`, and `McpOptimizeSection.module.css`**

- In `src/client/locales.ts`:
  - Preserve existing uncommitted zh `'opt.search': '工具检索（mcp_search）'`; align en `'opt.search': 'Tool search (mcp_search)'`.
  - Add `opt.proactive`, `opt.proactive.desc`, `opt.proactive.off`, `opt.proactive.hint`, `opt.proactive.auto`, `opt.proactive.off.desc`, `opt.proactive.hint.desc`, `opt.proactive.auto.desc` in both `zh` and `en`.
  - Update `opt.pageSize.desc` in both `zh` and `en` to mention proactive selection.
- In `src/client/McpOptimizeSection.tsx`:
  - Import `SegmentedControl` from `@deepseek-ai/dsh-client-ui-primitives` and `MCP_PROACTIVE_MODES`, `type McpProactiveMode` from `../mcp-optimize.ts`.
  - Compute `const mode = props.loading ?? state.loading`, `const eager = mode === 'eager'`, `const dynamic = mode === 'dynamic'`.
  - Add `ProactiveRow` rendering `<div className={`${css.row} ${css.rowStack}`} data-optimize-field="proactive">` with `.rowHead` (left `.rowText` with label/desc, right `.rowControl` with `.rowState` + `SegmentedControl<McpProactiveMode>`) and `.segmentPanel` (`role="tabpanel"`, `id={`${controlId}-${option.value}-panel`}`, `aria-labelledby={`${controlId}-${option.value}`}`, `hidden={option.value !== value}`) for each option in `MCP_PROACTIVE_MODES`.
  - Render `{dynamic ? <ProactiveRow ... /> : null}` at the top of the `opt.group.search` section.
- In `src/client/McpOptimizeSection.module.css`:
  - Add `.rowStack` (`flex-direction: column; align-items: stretch; gap: 8px;`), `.rowHead` (`display: flex; align-items: center; justify-content: space-between; gap: 16px;`), `.segmentPanel` (`margin: 0; font: var(--dsw-font-xxs-12); color: var(--dsw-alias-label-secondary);`), and `.segmentPanel[hidden] { display: none; }`.
  - Verify zero literal colors, paired `font:` token, and every defined class is referenced in TSX.

- [ ] **Step 4: Run UI, CSS, and loading-mode tests + typecheck**

Run: `pnpm test tests/mcp-catalog-controls.spec.tsx tests/client-css.spec.ts tests/mcp-loading-mode.spec.tsx && pnpm run typecheck`
Expected: PASS

---

### Task 6: Bilingual READMEs, decision & test records, full build & verification

**Files:**
- Modify: `README.md` (preserve uncommitted `### 系统提示里的服务器清单` section verbatim!)
- Modify: `README.en.md` (preserve uncommitted `### The server list in the system prompt` section verbatim!)
- Modify: `docs/design-decisions.md` (append D60)
- Modify: `docs/testing.md` (append verification snapshot & measurements)
- Build outputs: `lib/index.mjs`, `lib/client.js` (generated by `pnpm run build`)

**Interfaces:**
- Consumes: completed code and tests from Tasks 1–5
- Produces: up-to-date bilingual docs, D60 decision log, recorded test & benchmark evidence, and verified `lib/` artifacts.

- [ ] **Step 1: Update `README.md` and `README.en.md` while preserving uncommitted edits**

- Verify `git diff README.md README.en.md` before editing so the existing uncommitted `### 系统提示里的服务器清单` / `### The server list in the system prompt` sections remain completely intact.
- Add `### 主动注册` to `README.md` and `### Proactive registration` to `README.en.md` covering:
  - Scope: `dynamic` mode only; setting `主动注册` / `Proactive registration` with three options (`关闭` / `Off`, `只给线索` / `Hints only`, `直接注册` / `Auto-register` default).
  - Local BM25 selection over cached tool catalogues on user messages and tool results; zero network requests and zero MCP process startup during selection; count reuses `每次列出条数` / `Items per listing` (`pageSize`).
  - Add-only session registration (tools stay registered across turns); real connection happens lazily on invocation through the shared connection pool; coexists with `mcp_search`, `mcp_load`, and `mcp_unload`.

- [ ] **Step 2: Record D60 in `docs/design-decisions.md`**

Append `### D60 动态插入下的主动注册（2026-12-10）` documenting:
- Decision: `optimize.proactive` (`off` / `hint` / `auto`, default `auto`), `dynamic`-only, local cached BM25 reusing `matchTools` and `pageSize`, synchronous registration on `agent/inbox/claimed` and `step/end` (after append `tool/result`), lazy connect on real invocation, add-only within a session, shared `LoadedView` with `mcp_load`/`mcp_unload`, `hint` via `systemPrompt.context`.
- Rejected alternatives: connect-before-register (no async host hook before `tools.resolve`), pre-step registration (too late for current step's `tools.resolve`), score threshold / auto-degradation (`matchTools` does not expose scores), auto-unloading on topic change.

- [ ] **Step 3: Build and run the full verification suite + bundle & latency checks**

Run:
```sh
pnpm run typecheck && pnpm test && pnpm run test:metadata && pnpm run build
```
Expected:
- `typecheck`: exit code 0
- `pnpm test`: all spec files PASS (0 failures)
- `pnpm run test:metadata`: 2/2 PASS
- `pnpm run build`: succeeds, updating `lib/index.mjs` and `lib/client.js`

Also run two mechanical checks:
1. Verify browser bundle purity (no stemmer / proactive matcher leaked into `lib/client.js`):
   ```sh
   node -e "const s = require('fs').readFileSync('lib/client.js','utf8'); if (/wink-porter2-stemmer|extractProactiveQuery|STOP_WORDS/.test(s)) process.exit(1); console.log('client bundle clean')"
   ```
   Expected: prints `client bundle clean` and exits 0.
2. Re-measure local selection latency over 309 tools × 20 runs and record actual numbers + YApi URL positive hit + Chinese non-URL known false-positive observation in `docs/testing.md` (alongside exact test counts and `lib/` byte sizes/SHA-256 prefixes; do NOT claim harness lane or real host E2E passed if not run).

- [ ] **Step 4: Verify working tree integrity (no unauthorized commit / push / release)**

Run: `git status -s && git diff README.md README.en.md`
Expected:
- Existing uncommitted `### 系统提示里的服务器清单` / `### The server list in the system prompt` sections in `README.md` & `README.en.md` are intact alongside the new proactive sections.
- `src/client/locales.ts` retains `'opt.search': '工具检索（mcp_search）'`.
- **另行授权（本计划不自动执行）**：`git commit`、`git push`、更新版本号/打 tag 发版、以及安装到日常 `desktop` / `web` profile 均须在用户另行明确授权后再执行。
