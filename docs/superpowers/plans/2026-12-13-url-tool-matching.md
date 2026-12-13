# URL 工具匹配实施计划

> 执行时可用 `executing-plans` 在当前会话逐项完成，或用 `subagent-driven-development` 分任务执行。用复选框记录进度。

**目标**　带原型链接的消息能在首轮选出完整的 Penpot 工具，减少 URL 参数造成的误匹配。

**设计依据**　2026-12-13 用户提供的原句及离线对照，现有规则见 [设计记录 D62](../../design-decisions.md#d62-检索时让行描述带出关键词2026-12-12)。本计划仅覆盖 URL 处理。

**实现位置**　TypeScript、内置 `URL`、Vitest。在 `src/mcp-search.ts` 的 `matchServerTools` 内，仅对查询文本的副本做处理。`selectProactiveTools` 和 `mcp_search` 都走这个入口。`queryTokens` 还负责服务器描述和 `mcp_load(query)`，保持原样。

## 规则与取舍

保留正文。每个有效 HTTP(S) 链接仅取主机名去掉最后一个域名标签后的部分，以及路径。用空格隔开词。协议、凭据、端口、查询参数名和值、片段均不计分。单段主机名和 IP 保留原主机名。解析失败时保留原文本。只在匹配时处理，原消息和交给工具的链接保持完整。

同一份 15 台服务器、324 个工具的缓存中，完整链接让 2 个 Penpot 工具进入前 10。仅去掉协议和参数后，仍有 5 个其他工具入选，其中 `.net` 会匹配 `network`。再去掉最后一个域名标签后，只选中 4 个 Penpot 工具。代价是只出现在查询参数或片段里的业务词不再参与匹配。这里按最后一段处理，不引入公共后缀词典。

## 约束与复核重点

- 只使用用户给出的带链接原句、无链接原句「你看看这个原型」和此前的表结构原句做业务对照。完整内部链接仅用于本地回放，不写入仓库或报告。
- 保留域名中的 `penpot`，排除 `.net`、`screen`、`file-id`、`page-id` 等干扰。
- 路径仍可命中工具。沿用现有 YApi 测试验证原消息中的 URL 完整保留。
- 没有链接时，命中集合与排序保持一致。空白查询仍按现有约定处理。
- 服务器描述、工具索引、过滤规则、BM25 权重和默认 10 条上限不变。不引入两级 BM25、词表、模型调用或新增配置。

## 任务一　验证并实现 URL 匹配

- [x] 在 `tests/mcp-search.spec.ts` 的 `matchServerTools` 测试组中，从原链接提取结构做脱敏单测，使用保留域名标签 `penpot` 的测试地址，保留 `.net` 和参数名，去除真实标识符。仅用工具名构造一个相关工具和多个干扰工具。断言如下，`url` 为脱敏地址。

```ts
const tools = ['penpot_api_info', 'network_request', 'screen', 'file', 'page', 'board', 'index', 'interactions'].map(name => tool(name))
expect(matchServerTools([group(undefined, tools)], `你看看这个原型 ${url}`).map(t => t.name))
  .toEqual(['penpot_api_info'])
```

- [x] 在 `tests/mcp-proactive.spec.ts` 用同一脱敏输入覆盖 `selectProactiveTools`，断言 4 个含 Penpot 名称或描述的工具均入选，干扰工具均未入选。复用已有 `makeServer` 和 `MCP_OPTIMIZE_DEFAULTS`。在现有 YApi 用例增加只靠路径 `interface` 命中的工具，验证路径保留。保留消息提取阶段的 URL 原文断言。
- [x] 运行 `pnpm exec vitest run tests/mcp-search.spec.ts tests/mcp-proactive.spec.ts`，确认旧实现因额外命中干扰工具而失败。
- [x] 在 `src/mcp-search.ts` 添加私有函数 `normalizeQueryUrls(text: string): string`。使用内置 `URL` 解析，保留链接外的标点和相邻正文。仅在 `matchServerTools` 内将 `queryTokens(query)` 改为 `queryTokens(normalizeQueryUrls(query))`，空白判断继续使用原句。
- [x] 重跑上述测试，再运行 `pnpm exec vitest run tests/mcp-load.spec.ts tests/mcp-proactive-runtime.spec.ts`。确认测试通过，按需加载和描述扩展行为不变。

## 任务二　验证实际效果并同步文档

- [x] 用同一份只读缓存和默认策略，对照 v1.15.2 与改后实现。只给 `youmi-assetsmgr` 在内存里设置「生产、测试环境的数据库与表结构（mysql，clickhouse）」。将原句直接传入 `extractProactiveQuery`，再调用 `selectProactiveTools`。同时核对 `matchServerTools` 前 10 条，禁止在回放脚本中提前清洗链接。

| 用户输入 | 验收条件 |
| --- | --- |
| 你看看这个原型 + 用户提供的完整 viewer 链接 | 原快照中仅选出 `penpot_api_info`、`high_level_overview`、`execute_code`、`export_shape`，不要求顺序 |
| 你看看这个原型 | 与基线相同，原快照为 0 条 |
| 帮我看看现在测试环境的表结构里，opr的测试环境，关于qianchuan，有哪些表 | 与基线逐项一致，原快照为 7 条，`mysql_query` 第 3 |

- [ ] 在隔离 DSH 环境使用独立 `DSH_HOME` 和无历史的新会话，按原样发送带链接原句。核对首次模型请求实际携带的工具，按步骤记录首个工具、是否补搜或加载、是否先读 `high_level_overview`、是否成功读取目标画板。插件选中工具、宿主完成注入、agent 实际调用分开报告。没有可用的隔离模型或 Penpot 连接时，明确标出未验证的部分。不得修改日常实例或将内部链接发往第三方抓取服务。
- [x] 在 `README.md`、`README.en.md` 简述 URL 规则和取舍，在 `docs/design-decisions.md` 和 `docs/testing.md` 记录实际对照结果与未验证项。
- [x] 依次运行 `pnpm run typecheck`、`pnpm test`、`pnpm run build`、`git diff --check`，均须退出码为 0。检查源码、测试、文档和 `lib/` 构建差异。提交时包含构建产物。本计划不执行提交、打标签、推送或安装。
