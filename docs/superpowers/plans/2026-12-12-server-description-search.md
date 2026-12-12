# 行描述带出关键词：实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `mcp_search` 与主动注册按行分组检索时用上行描述：选中服务器、从描述里提英文关键词、给该行的工具加分。

**Architecture:** 新增纯函数 `matchServerTools`（`src/mcp-search.ts`），内部与 `matchTools` 共用切词、匹配和 BM25 评分；只建一次索引。`mcp_search` 与 `selectProactiveTools` 两处改为调用它。`mcp_load({ query })` 不动。

**Tech Stack:** TypeScript、vitest；不加依赖。

**Spec:** `docs/superpowers/specs/2026-12-12-server-description-search-design.md`

## Global Constraints

- 直接在 `master` 上做，不开新分支。
- 沿用仓库现有切词规则（README「检索模式 · 索引」），不另写一套。
- 扩展得分权重 0.5；原句得分与扩展得分共用全体候选的 IDF 和平均长度。
- 只取描述里的英文词；原句词已匹配的、本行可见工具名匹配不到的，都不取。
- `mcp_load({ server, query })` 的筛选逻辑不改。
- 没填行描述、或提不出关键词时，结果与现在完全一致。
- 改完源码 `pnpm run build`，`lib/` 与源码一起提交。
- 没跑过的验证不写成通过。
- 版本 1.13.0 → 1.14.0。

## Review Focus

1. 提词只读过滤后的可见工具名，被规则藏起来的工具名不能带出关键词。
2. 同名行（全局行与预设行）各自用自己的行描述和工具，互不串加分。
3. `mcp_search` 带 `server` 参数时照常生效，与不带时对同一台服务器的排序一致。
4. 空白查询、纯停用词查询沿用入口原行为，不进扩展。
5. 主动注册每一步多出的耗时可接受，且不出现 `await`。

---

### Task 1: `matchServerTools`

**Files:**
- Modify: `src/mcp-search.ts`
- Test: `tests/mcp-search.spec.ts`

**Interfaces:**
- Produces: `export interface ServerToolGroup<T> { readonly description?: string; readonly tools: readonly T[] }`；`export function matchServerTools<T extends PolicyTool>(groups: readonly ServerToolGroup<T>[], query: string): readonly T[]`

- [ ] **Step 1: 写失败的测试**

在 `tests/mcp-search.spec.ts` 末尾新增 `describe('matchServerTools')`，用例与断言：

```ts
const group = (description: string | undefined, tools: PolicyTool[]): ServerToolGroup<PolicyTool> =>
  ({ ...(description === undefined ? {} : { description }), tools })

it('lifts the tool whose name a description word matches, when the query only hits the description', () => {
  const groups = [
    group('访问生产和测试环境中的 MySQL、ClickHouse 数据库及数据表。', [
      tool('mysql_query', { description: '查询指定 MySQL 实例的信息，支持执行只读 SQL 查询语句' }),
      tool('clickhouse_query', { description: '查询指定 ClickHouse 实例的信息，确认列结构' }),
      tool('mysql_kill', { description: '终止指定 MySQL 实例上正在运行的查询' }),
    ]),
    group(undefined, [tool('yapi_get_project', { description: '查看 YApi 项目详情：环境域名表' })]),
  ]
  const query = '帮我看看现在测试环境的表结构里，opr的测试环境，关于qianchuan，有哪些表'
  expect(matchServerTools(groups, query).map(entry => entry.name)).toContain('mysql_query')
  expect(matchTools(groups.flatMap(entry => entry.tools), query).map(entry => entry.name)).not.toContain('mysql_query')
})

it('keeps the result identical to matchTools when no description lifts a tool', () => {
  const tools = [tool('get_issue', { description: 'Fetch one' }), tool('put_issue', { description: 'Store one' })]
  for (const groups of [[group(undefined, tools)], [group('全是中文，没有英文词', tools)], [group('获取 issue', tools)]]) {
    expect(matchServerTools(groups, 'issue').map(entry => entry.name)).toEqual(matchTools(tools, 'issue').map(entry => entry.name))
  }
})

it('gives the expansion only to the row whose description was hit, never across rows', () => {
  const groups = [
    group('测试环境的 MySQL 数据库', [tool('mysql_query', { description: 'Run read-only SQL' })]),
    group(undefined, [tool('mysql_kill', { description: '终止查询' })]),
  ]
  const names = matchServerTools(groups, '测试环境有哪些表').map(entry => entry.name)
  expect(names).toEqual(['mysql_query'])
})

it('reads the words a tool name is cut into either way, so MySQL and mysql_query meet', () => {
  const groups = [group('使用 MySQL', [tool('mysql_query', { description: 'Run read-only SQL' })])]
  expect(matchServerTools(groups, '看看测试环境的表').map(entry => entry.name)).toEqual(['mysql_query'])
})

it('keeps blank and stop-word-only queries as matchTools reads them', () => {
  const groups = [group('MySQL', [tool('mysql_query', { description: 'Run SQL' }), tool('other')])]
  expect(matchServerTools(groups, '   ').map(entry => entry.name)).toEqual(['mysql_query', 'other'])
  expect(matchServerTools(groups, 'the')).toEqual([])
})

it('skips a row whose visible tools are all filtered out', () => {
  const groups = [group('测试环境的 MySQL', []), group(undefined, [tool('mysql_query', { description: 'Run SQL' })])]
  expect(matchServerTools(groups, '看看测试环境的表')).toEqual([])
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run tests/mcp-search.spec.ts`
Expected: FAIL，`matchServerTools is not a function` 或导入不存在的导出。

- [ ] **Step 3: 实现**

在 `src/mcp-search.ts` 里：

- 新增导出 `ServerToolGroup<T>` 与 `matchServerTools`，签名见上。
- 入口：`isBlank(query)` 时按原序返回展平的全部工具；`queryTokens` 为空或工具总数为 0 时返回 `[]`。
- 把 `indexTool` 扩成可接收额外文本的内部函数（现有三字段调用保持不变），或新增内部函数 `indexText(text)`；两者必须与现有切词、字段权重、`BM25_K1`/`BM25_B` 一致。
- 原句得分：与 `matchTools` 相同的计算，在全部候选工具上只建一次索引，得到 `averageLength` 与每个词的 `weight`。
- 选行：`group.description` 经 `queryTokens` 后，任一词能在原句词上按 `tokenMatches` 命中即选中；服务器名不参与；`tools` 为空的行跳过。
- 提词：描述词里含英文字母、原句词匹配不到它、且它能按 `tokenMatches` 命中本行可见工具名切出的词（工具名用 `tokenize`，并补上不拆驼峰的整词切法）。按拼写去重。
- 加分：对每个选中行的扩展词，在全量索引上算 BM25（与原句共用 `averageLength`，IDF 也按全量算），乘 0.5 后只加给该行的工具。
- 排序：总分降序，同分保持原序（按组顺序、组内工具顺序）。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm vitest run tests/mcp-search.spec.ts`
Expected: PASS，原有用例不变。

- [ ] **Step 5: 提交**

```sh
git add src/mcp-search.ts tests/mcp-search.spec.ts
git commit -m "feat(search): let a row description lift its tools"
```

---

### Task 2: 两处入口接入

**Files:**
- Modify: `src/lazy-mcp.ts`（`mcp_search` 的 execute、`syncProactiveForAgent`、系统提示清单读行描述处、两处模型可见说明）
- Modify: `src/mcp-proactive.ts`（`ProactiveServerCandidate` 加 `description`，`selectProactiveTools` 改调 `matchServerTools`）
- Test: `tests/mcp-proactive.spec.ts`、`tests/mcp-load.spec.ts`

**Interfaces:**
- Consumes: Task 1 的 `matchServerTools`、`ServerToolGroup`。
- Produces: `ProactiveServerCandidate` 新增 `readonly description?: string`；`selectProactiveTools` 签名不变。

- [ ] **Step 1: 写失败的测试**

`tests/mcp-proactive.spec.ts` 的 `makeServer` 加可选第五个参数 `description?: string`，新增用例：

```ts
it('lifts a tool by its row description when the cue only hits the description', () => {
  const assets = makeServer('global:assets', 'assets', [
    { name: 'mysql_query', description: '查询指定 MySQL 实例的信息，支持执行只读 SQL 查询语句' },
    { name: 'mysql_kill', description: '终止指定 MySQL 实例上正在运行的查询' },
  ], NO_TOOL_FILTER, '访问生产和测试环境中的 MySQL 数据库。')
  const matches = selectProactiveTools('帮我看看测试环境的表结构', [assets], MCP_OPTIMIZE_DEFAULTS)
  expect(matches.map(m => m.tool.name)).toContain('mysql_query')
})
```

`tests/mcp-load.spec.ts` 在 `mcp_search` 那组里新增一条：给某行配上行描述后，同一句原句搜得到 `mysql_query`；再调 `mcp_load({ server, query })` 用同一句，结果与改前一致（不含 `mysql_query`）。行描述通过夹具里的 `descriptionFor` 注入。

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run tests/mcp-proactive.spec.ts tests/mcp-load.spec.ts`
Expected: FAIL，新用例里搜不到 `mysql_query`。

- [ ] **Step 3: 实现**

- `src/mcp-proactive.ts`：`ProactiveServerCandidate` 加 `description?: string`；`selectProactiveTools` 展平候选时记下每行各自的候选数组，组成 `ServerToolGroup[]` 调 `matchServerTools`，再 `slice(0, policy.pageSize)`。去重规则（`publicName`）不变。
- `src/lazy-mcp.ts`：
  - 新增内部小函数 `descriptionOf(row)`，返回 `row.externalDescription ?? readers.descriptionFor(row.key)`；系统提示清单、主动注册、`mcp_search` 三处都用它。
  - `syncProactiveForAgent` 组装候选时带上 `description: descriptionOf(row)`。
  - `mcp_search` 的 `admitted` 改成按行收集 `tools`，再调 `matchServerTools`；`server` 参数只过滤行，不影响是否启用。
  - `mcp_load` 的 `query` 参数说明去掉「by the same matching `mcp_search` uses」，改为只匹配工具自身的名称、标题、描述。
  - `mcp_search` 的说明改为建议用 `mcp_load({ server, tool })` 按工具名加载。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm vitest run tests/mcp-proactive.spec.ts tests/mcp-load.spec.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```sh
git add src/lazy-mcp.ts src/mcp-proactive.ts tests/mcp-proactive.spec.ts tests/mcp-load.spec.ts
git commit -m "feat(search): search by row description in mcp_search and proactive registration"
```

---

### Task 3: 全量验证、文档、发版

**Files:**
- Modify: `README.md`、`README.en.md`（「检索模式」补一段行描述的作用）
- Modify: `docs/design-decisions.md`（新增 D62）
- Modify: `docs/testing.md`（新增一节，只记覆盖、结果、没做的）
- Modify: `.claude/rules/context-budget.md`、`.claude/rules/pitfalls-and-decisions.md`、`AGENTS.md`（索引 D1–D61 → D1–D62）
- Modify: `package.json`（`version` → `1.14.0`）

- [ ] **Step 1: 改版本号并跑全量验证**

```sh
pnpm run typecheck && pnpm test && pnpm run test:metadata && pnpm run build
```

Expected: 全部退出码 0；记下测试文件数、用例数和两个产物的 SHA-256 与字节数。

- [ ] **Step 2: 写文档**

按上面各文件的既有格式补齐；`docs/testing.md` 只写三样：哪些测试覆盖、最终状态的结果、没做的（`test:harness` 未跑、真实实例未测、只用一条 bad case 验证过、多轮对话下的误选未测）。

- [ ] **Step 3: 再跑一遍验证并提交**

改完文档后重跑 Step 1 的四条命令，结果应相同（文档不进产物）。然后：

```sh
git add -A
git commit -m "feat(release): 1.14.0 —— 检索时行描述带出关键词"
```

- [ ] **Step 4: 打 tag 并推送**

```sh
git tag -a v1.14.0 -m "dsh-mcp-manager 1.14.0"
git push origin master --follow-tags
```
