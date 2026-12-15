---
paths:
  - "src/mcp-inventory.ts"
  - "src/mcp-optimize.ts"
  - "src/mcp-search.ts"
  - "src/mcp-catalog.ts"
  - "src/client/McpOptimizeSection.tsx"
  - "src/client/McpOptimizeSection.module.css"
---

> 覆盖：系统提示里的按需清单(快照语义、仅列服务器名与引导文案、模型可见原文)、`optimize` 的三层粒度(选择/列表/形态)、游标分页语义、目录缓存失效与 `mcp_search` 的连接纪律。何时读：改按需清单、`mcp_load`/`mcp_search` 的参数与返回，或改优化策略与目录缓存时。

# 上下文预算：按需清单与优化策略

## 按需清单(src/mcp-inventory.ts)

`dynamic`/`lazy` 下请求里没有任何 MCP 工具 schema,所以**服务器名单必须主动出版**:`registerMcpTools` 在
`systemPrompt.section` 上注册 `mcp-manager:on-demand`,位置用 harness 预留的 `MCP_SERVERS`(与 mcp-client 放
server instructions 同一个位置)。五条契约:

1. **渲染是纯函数。** `renderMcpInventory(rows, mode, search)` 只吃服务器名与两个开关，不碰 Loader/preset，所以 vitest 能直接跑。
2. **段文本是快照,装配时不能 await。** 系统提示装配是同步的,所以注册句柄持有 `inventory` 字符串,由返回的
   `refresh()` 重读 allowed rows 再渲染;`index.ts` 在 `gate.reconcile()` 之后、以及模式提交后各调一次。
   漏调的表现是模型看到上一版名单 —— 新增的行它永远加载不了。
3. **绝不写"是否已加载"。** 那会让每次 `mcp_load` 都重写系统提示 → 整个前缀(系统 + 工具 + 历史)失效,
   比工具列表变化贵得多。加载状态本来就在会话历史里。
4. **一律只列服务器名，不写入服务器描述（2026-12-13，参考 `mcpproxy-go`）。** 每台一行 `- <serverName>`，无字符截断常数；行描述仅用于 `mcp_search` 与主动注册的检索匹配（D62）。`interpolate: false` 保留，服务器名里的 `{{...}}` 原样输出。
5. **只提这次真的注册了的工具，并主动引导检索。** 导语按模式点名 `mcp_load` / `mcp_unload` / `mcp_call`，并在
   `searchEnabled` 为真时才提 `mcp_search`；同时明确上游工具未单独列出、回退 shell CLI 或手写 HTTP 前先查 MCP、优先直接传用户原始自然语言请求、首次未命中时换说法或用 `mcp_load` 查看目标服务器。`searchEnabled` 在注册时取一次(不是每次装配读活设置),
   否则设置刚提交、注册还没重建的那一瞬间,模型会被指向一个不存在的工具。

`registerMcpTools` 因此返回 `{ dispose, refresh, toolsChanged }`;第四参数是三个活闭包 `{ filterFor, descriptionFor, optimize? }`,第五个是宿主级常驻池 `pool`,第六个是 `external`、第七个是 `catalog`。

清单段的原文(`dynamic` + `search = true`；这段是模型可见文本,改动要同步 `tests/mcp-inventory.spec.ts`):

```
MCP servers available on demand (their tools are NOT listed individually until loaded):
Before assuming a capability is unavailable — or falling back to a shell CLI (`gh`, `aws`, `kubectl`, `curl`, ...) or raw HTTP for an external service — call `mcp_search` first with the user's original natural-language request (keep domain, system, and environment terms rather than reducing it to one vague keyword), and prefer the MCP tool it finds. If a first query returns nothing relevant, retry with different wording, or call `mcp_load` with a likely server name below to inspect its tools before concluding no tool exists.
Call `mcp_load` with a server name below to add its tools to this session — pass `tool` for one tool and its argument schema, or `query` to add only what matches — and `mcp_unload` with the same name to release it again.
- alibaba-devops-mcp
- playwright
```

`lazy` 下第三行改为列出工具并用 `mcp_call` 调用；`search = false` 时不提 `mcp_search`，引导直接用 `mcp_load`（传 `query` / `tool` 或省略两者查看全部工具）。

## 优化策略(src/mcp-optimize.ts、src/mcp-catalog.ts、src/client/McpOptimizeSection.tsx)

规范侧能用的只有两件:游标分页,以及 2026-07-28 的 `CacheableResult`(`ttlMs` / `cacheScope`)。`tools/list`
**没有** `query` 参数,也**没有**「只列名称」的线上形态(`inputSchema` 必填),所以检索、只带名称、目录缓存
都只能做在宿主侧 —— 官方《Client Best Practices》正是这么要求的(`search_tools` → `get_tool_details` → 执行)。
三条粒度互不替代,写在 `optimize` 字段里,由 `parseMcpOptimizeFlags` 收敛:

1. **选择**:`mcp_load` 的 `query`(BM25 词法匹配,离线、无 embedding:命中任一个词即算匹配、按相关度排序、中文按连续两字三字切,
   英文按词干或开头匹配——`issues` 找得到 `issue`,`git` 找得到 `github`;
   与 `mcp_search` 共用同一份 `matchTools`/`toolMatchesQuery`,在 `src/mcp-search.ts`,见 D56、D57)与 `tool`(按名取一个)收窄**能调用**的集合;
   **载体不变**(`dynamic` 一律 `native`,收窄只决定注册哪些定义,见「载体选择」)。已经加载过的服务器再给新
   `query` 只会**加宽**(`widen`),永不收窄。
   **不带 `query`/`tool` 的调用 = 整台**:它会把已收窄的会话视图**加宽回当前可见全集**,并在结果里如实报
   `widened: true`(render 里也有一行说明)——所以"只加宽、永不收窄"是自洽的,不是漏判。
2. **列表**:`cursor` / `limit` 只分页结果(默认 `pageSize`),`loaded` 仍是全部被选中的工具 —— 分页是上下文预算,
   不是能力开关。模型要知道"还有工具",靠 `nextCursor`,不靠少注册几个工具。
   **`cursor` 的空白串(`''` 或纯空白)等价于"从头开始"**(`mcp-optimize.ts` 的偏移解析),与"空串是合法游标"对称;
   `undefined` 才是"没给",只有 `nextCursor === undefined` 表示列完。
3. **形态**:`namesOnly` 默认让 `mcp_load` 只带名称与描述;`tool`(按名要一个)默认升到 `full`,因为那正是要参数的时机。

其余开关与实现约束:

- **`mcp_search` 只在 `search` 打开时注册**,所以 `index.ts` 用 `mcpRegistrationKey(policy)` 参与"是否重建注册"的
  判断(与加载模式同一条 `external.transition` 路径)。**其余策略字段一律在调用点读活值**,不要为它们重建注册。
- **`listAllTools(client)` 是唯一的发现入口,读的就是整台服务器**(2026-12-07 用户要求「tool/list 就是要拉全部的
  tools 下来…不能不全」,见 D44;`optimize.maxTools`、`MCP_TOOL_LISTING_MAX` 与 64 页封顶已删)。
  游标按规范当**不透明字符串**:空串是合法游标,只有 `nextCursor === undefined` 才是结束(写成 `if (!next)` 会静默丢掉第二页)。
  **没有任何工具数上限**:一页页读到末尾,页的大小由服务器定。只为「翻页不结束」提前停并带 `truncated: true`:游标绕回
  已经跟过的那个、非空的一页里没有没收过的工具名、或跟满 512 页(`MAX_TOOL_PAGES`,防「每页都有新东西」的坏服务器把遍历
  拖死;空页后面还有游标的照常继续跟)。同名的工具只收一次(D53):重名会让动态插入的注册直接抛错,编辑器的工具页签
  也会冒出两个同名勾选框。目录记录不再按 2000 个工具校验(存储的 32 MiB 字节上限保留)。
- **全部工具目录进 SQLite**：stdio 与 HTTP/SSE 统一以工具公开定义 + SHA-256配置摘要存入宿主 home/cache 下 profile 隔离的 catalog.sqlite（摘要只含该行声明的配置，**不含宿主 `process.env` / `process.cwd()`**，否则重启换环境就会长出同名重复记录）。不读旧JSON、不双写、不保留云端memory-only流程。探测成功须 await flush；配置声明单独保存，失败探测不挡保存。
- **新鲜度只有服务器声明**：删除catalogTtlMs设置、默认值、范围、控件和文案。本地stdio不按时间过期；HTTP有ttlMs时按该值过期、下一次检索限并发重新发现（即使searchIndex关闭）；HTTP无TTL长期保留。显式refreshCatalog 对**每一行**重新发现：本地 stdio 也刷，进程只为这一次列举而起、读完即关（D55；此前「刷新不启动本地进程」的承诺已取消）。通知list_changed依旧invalidate对应数据库记录；clear全部目录并await flush，epoch+DB generation防旧发现回写。
- **记录什么时候写（2026-12-11，D61）**：四个来源——① **保存配置后**，页面在后台先 `readMcpToolsCache`，同一配置已有记录、且在自动刷新窗口内（`recent`，含 0 个工具）就跳过，没有才 `listMcpTools` 连一次、读完断开（保存与关窗不等它，详见 `settings-ui-and-spec.md` 第 14 条）；② **插件启动或重启某台服务器时**（`callUpstream` / `ensureConnected` / `mcp_load` 三处经 `pool.acquire`），`followReplacedConnection` 复用 `connectLazy` 启动时已读的列表更新内存目录，不额外连接、不二次列举，SQLite 落盘仍由 `persist()` 异步完成；③ 检索的冷发现；④ 设置页的「刷新」与工具页签。**自动刷新每台服务器十分钟内最多写一次**：三处自动写入都走 `registerMcpTools` 里同一个 `remember` 辅助函数（检索的冷发现也走它；那条路径只在没有新鲜记录时才启动，窗口挡不到它），它先问 `catalog.freshForAutoRefresh(config)`（记录还在、距 `fetchedAt` 不足 `CATALOG_AUTO_REFRESH_MS` = 10 分钟、未按服务器声明的 TTL 过期），为真就不写；跳过时仍用 `catalog.bind(key, config)` 把 rowKey 绑到那条记录（保存后的列举与 `restore` 写记录都不带 rowKey，不补绑定则 `invalidate` 清不掉旧目录）；显式的「刷新」「测试连接」「清空缓存」不经过它。**指令是窗口的唯一例外（2026-12-14，D64）**：记录随工具发现多存一份归属后的 `instructions`（字符串 = 已有；`''` = 已确认没有；缺失 = 旧目录从未记录），`remember` 带上连接读到的指令时问的是 `freshForAutoRefresh(config, now, instructions)`，记录缺这一项或与连接读到的不同就立即写回，十分钟窗口不挡；设置页的 `readMcpToolsCache` 不带指令，仍只按时间与 TTL 判断。主动注册只读目录、不连接：会话没有该服务的视图时，记录有指令或已确认没有就在同一步注册工具、发布指令段并向宿主登记资源（D64，2026-12-15 起：读规范因此可以是首次服务操作，由资源请求首次连接），从未记录则不注册、只写加载提示，等下一次本来就会连接的时刻（`mcp_load`、检索冷发现、设置页刷新或测试连接）回填。**运行时的写入在 `await pool.acquire` 之前读 `epoch`**（`McpCatalog.remember` 对不上代次就丢弃），所以等待期间被 `clear()` 的目录不会让旧发现写回。连接或列举失败时内存与磁盘都保持原样；读到空列表时记录保留、工具清空；列表读到了但 SQLite 写失败时内存已更新、`flush` 才报错，磁盘留着旧文件（本次不加事务）。
- **`searchIndex` 只控制尚无目录的冷发现**（3并发、8秒预算）；关闭时仍允许刷新已知过期HTTP，未知服务器以pending返回。缓存必须先按当前允许行与连接摘要检索，不能从数据库恢复凭据或调用授权。
- **收窄到空的加载不建立 mount。** `query` 没命中时返回空结果并关掉连接;`tool` 给的名字不存在时直接报错。
  否则会话会挂着一个空 mount,之后连"加载整台"都只能看到空列表(要 `mcp_unload` 才能恢复)。
- **注解是策略输入,不是承诺。** `hideDestructive` 只认显式 `destructiveHint: true`(规范里缺省值是 true,
  按缺省处理会把没有注解的服务器整台藏掉);`annotations` 只把服务器**真的声明过**的提示带进列表。
- **策略是同一个设置页的「上下文」页签**(2026-10-16 起,不再是独立的 `settings.section`),复用同一个 controller
  与 inject face。它按字段 merge 写 `optimize` 开映射,每个字段有自己的保存状态(按字段存,不用单个
  `savingField`,否则两个字段同时写会互相清掉状态;只有「保存中」与「保存失败」,写成功后归于空白、不显示「已保存」—— 2026-12-07 用户要求,见 D45)。目录状态位于**工具目录缓存标题下同组**,只报两个总数(「已缓存 N 台服务器 / M 个工具」),**不逐台列出**
   (2026-12-07 用户要求,见 D51;逐台的 key、工具数、时间、缓存方式、「已过期」「目录不完整」标记随之删去),没有TTL偏好行；纯状态读取 `catalogState`、显式服务器刷新 `refreshCatalog`、全量清空 `clearCatalog` 三个 Remote（刷新与清空成功后经 `onCatalogChanged` 让设置页重读名册，名册那一行的工具数取目录里最新一次发现）(注意:新增 Remote 要三处齐,
  见「Typert Remote」)。策略解析复用 `src/mcp-optimize.ts`,**不要在浏览器侧再写一份默认值**,否则两侧会漂移。
- **行描述能带出本行的工具（2026-12-12，D62）**：`mcp_search` 与主动注册走 `src/mcp-search.ts` 的 `matchServerTools`，按行分组。原句命中某行的描述即选中该行；从描述里取「含英文字母、原句词匹配不到、按现有规则能匹配本行至少一个可见工具名称」的英文词，得分乘 0.5 只加给该行的工具。提词只看**过滤后**的可见工具名，被规则藏起来的工具名不能带出关键词。`mcp_load({ server, query })` 不走这条：服务器已指定，加了会让加载范围变大，所以搜索搜得到的工具，按句子加载不一定加载得到，要按工具名加载。没填描述、提不出词时结果与原先逐项相同。
