# 工具缓存的自动刷新：保存后拉一次，服务器启动时刷新这一台（设计稿）

- 状态：2026-12-11，用户已确认五项取舍及仅提示最近一次保存失败的策略。经 Neon 五轮设计/计划审查及最后一处测试等待顺序的定向确认，全部阻塞项已关闭，结论为**可开始实现**，并已在分支 `feat/catalog-refresh` 实现；Neon 定向复核提出的问题（自动刷新跳过写入时漏了 rowKey 绑定）已按审查意见修复，随后对那次修复的定向复核结论为**可交付**。实现包含保存后后台读取、服务器启动/重启时刷新这一台、自动刷新每台服务器十分钟内最多一次，以及 `mcp_load` 等待期被销毁时的守卫；测试结果见 [docs/testing.md](../../docs/testing.md) 的 D61 一节。**未在真实宿主实例或浏览器里实测。**
- 规模：小改动，简短设计稿。
- 相关决策：D39/D53（自动关闭与休眠重启）、D55（设置页刷新与缓存优先）、D60（动态插入下的主动注册）、`mcp-catalog.ts` 的「新鲜度只有服务器声明」。

## 意图与原因

主动注册与 `mcp_search` 只认本地工具缓存（目录库，SQLite）。现状有两处让缓存跟不上：

1. 保存不拉工具列表。新增或改了连接配置的服务器要等到模型第一次调用、搜索，或用户在编辑窗口里打开「工具列表」页签，才有缓存；在那之前主动注册挑不到它，名册上显示「工具数未读取」。
2. 本地服务器（stdio）的缓存永不过期，插件只在**第一次**为会话启动它时写入缓存；服务器自动休眠后再次被启动时虽然 `connectLazy` 已重新拉了列表，缓存和各会话手里的工具都没更新（且只有触发者走了 `callUpstream` 换指针，其他唤醒路径还会让旧会话视图停在已休眠连接上）。服务器升级、工具变了，缓存会一直旧着。

权威用户需求：

- 新增保存后，以及编辑改连接配置保存后，自动触发一次异步拉取并更新显示。
- 哪台 MCP 服务器被启动/重启，就刷新哪台的工具列表（原话：「自动刷新在 mcpserver 启动的时候，异步更新，如果更新失败，就继续用老的。比如本次使用 serverA 的 toolB，就更新 serverA 的 tools」）。
- 失败时缓存不动、调用照常报错；无宿主启动扫描、无定时器。

## 目标、不做、反目标

目标：

- 新增保存后，以及编辑保存且连接配置实际变了之后：若缓存里还没有同一配置的记录，后台连一次这台服务器，拉工具列表、写入缓存、断开。保存与关窗不等待。
- 拉完后：名册这一行的工具数与「设置」页签中的工具目录汇总同步更新；主动注册下一步即可挑到它。
- 插件为会话启动或重启一台服务器时（含自动休眠后经任意 `pool.acquire` 路径再次启动）：复用连接启动阶段已读取的列表，同步更新内存目录并按「首次连接」的同一规则校对所有持有该连接替代链的会话视图，SQLite 落盘异步完成。
- 连接或列举失败：缓存（内存与磁盘）保持原样；触发的那次调用照常报错。

不做：

- DSH 宿主启动时把所有服务器刷一遍；定时刷新。
- 「全部加载」模式下由宿主自己启动的服务器（插件不持有那条连接，不纳入运行时刷新）。
- 在已加载但已休眠的会话视图上再次调用 `mcp_load`（翻页或加宽）时唤醒服务器（避免 `per-call` 翻页反复重启子进程）。
- 服务器运行中通知 `tools/list_changed` 时的现有失效与同步行为（现状不改）。
- 新增设置项、新增 Remote 接口，或引入数据库事务/内存回滚机制。

反目标：

- 保存变慢——必须后台异步拉取。
- 连接或列举失败时清空或改写缓存。
- 为刷新去启动没被用到的服务器。

## 现状（已在源码核实）

- 保存链路：`McpEditor.submit` → `onSubmit`（`addMcp` / `editMcp`）→ 写描述、工具勾选规则、自动关闭策略 → `onSaved()` → `McpSection.finishEditor` 关窗、提示、`refreshMcps()` 重读名册。全程不拉工具列表。
- 编辑器比较与解析：`McpEditor` 已有 `listingKey`（但只做原始 `JSON.stringify(spec)`，会把省略默认字段、键序或 `http`/`sse`/`streamable-http` 等价写法判成不同）；`parseSpecText` 对空 `command`/`url` 会抛错。
- 错因展示：`unwrapRemote` 把宿主 `RemoteError.details.reason` 挂在错误对象的 `.reason` 上；`McpEditor` 的 `failureReason` 优先读 `.reason`，而 `McpSection` 的 `failureText` 只读 `Error.message`。
- 页面结构：`McpSection` 的「设置」页签（含 `McpOptimizeSection` 的目录汇总）始终挂载、仅用 `hidden` 隐藏，`McpOptimizeSection` 只在挂载时读一次 `catalogState`。
- 名册工具数：`recordedListing` 只读缓存（`catalog.peek`）或池里活连接的列表，不为此连接。
- 缓存写入与持久化：`catalog.remember` 同步更新内存并触发异步 `persist()`；`listMcpTools` 会在 `remember` 后 `await catalog.flush()`，而运行时写入不等待落盘。
- 启动与休眠重启：`connectLazy` 在 `client.connect` 之后本来就已 `await listAllTools(client)`。连接池 `pool.acquire` 在 `lazy-mcp.ts` 有三处调用点：`callUpstream`、`ensureConnected` 和 `mcp_load`（新建视图）。休眠连接（`closed && !lost`）重启时，池会把同一个 `claims` Set 继承给新连接（崩溃丢失、配置变更、新行、末位释放后重建都会新建 `Set`）。但 `mcp-pool.ts` 的 `release` 当前只读 `entries.get(slot)?.connection`，未处理槽位正处于 `{ opening }` 的情况：若在重启 `acquire` 期间最后一条 claim 被 `mcp_unload`/`dispose` 释放，新连接建完时 `claims` 已空且 `unclaimed: false`，在 `keep-alive`（或空闲超时到期前）会泄漏进程。
- 首次连接校对与调用入口：`ensureConnected` 在 `await pool.acquire` 之后读取了 `catalog.epoch`（应提前到 `acquire` 之前）；`followLiveListing` 在 `view.definitions.size === 0` 时提前返回；`callUpstream` 在入口与 `await pool.acquire` 之后均未检查 `disposed` 与视图是否仍存活（卸载后才调用旧工具句柄仍会先拉起服务器）。
- 插件里没有任何定时器。

## 做法

### 第 1 件：保存后自动拉一次

- **A（采用）由页面在保存完成后发起**，复用两个现成接口：先 `readMcpToolsCache`，这台服务器（按名称与规范化后的连接配置）已有有效缓存就不拉；没有（或读缓存失败）再 `listMcpTools`（连一次、写缓存、断开），完成后刷新名册与目录汇总。改动最小，不新增 Remote，完成时机天然可知。
- B（不采用）宿主在保存里自己发起，再通知页面：需要新增一条宿主到页面的通知通道，改动大。
- C（不采用）保存时等列表拉完再关窗：保存变慢，违背「异步」。

### 第 2 件：服务器被启动时刷新这一台

- **A（采用）在插件自己经 `pool.acquire` 启动/重启服务器的全部路径补齐**：复用 `connectLazy` 打开连接时已读到的工具列表，同步更新内存目录并校对所有受影响的会话视图，SQLite 持久化继续异步执行。不产生额外连接或二次 `tools/list`，不加定时器，不启动没被用到的服务器。
- B（不采用）DSH 启动时扫全部：用户不要。
- C（不采用）定时刷新：用户不要。

## 行为细节

### 保存后

- 触发条件：新增保存成功后必走缓存检查；编辑保存成功后，仅当「名称 + 规范化连接配置」与打开编辑窗口时不同才走。规范化复用 `mcpEntryConfig(spec, serverName)`，并按嵌套数组结构序列化比较（不拍平，保留 `args` / `cwd` / `env` 等字段边界，与 `mcp-catalog.ts` 的 `catalogIdentity` 同构）：
  - stdio：`['stdio', serverName, command, args, cwd, sortedEnvEntries]`
  - HTTP：`['streamable-http', serverName, url, sortedHeaderEntries]`
  其中 `sortedEnvEntries` / `sortedHeaderEntries` 为 `Object.entries(...).sort(([a], [b]) => a.localeCompare(b))`；这样既避免省略默认空字段（`args: []` / `env: {}` / `cwd: ''` / `headers: {}`）、键序不同或 `http` / `sse` / `streamable-http` 别名被误判为配置变化，也避免拍平导致 `args` 与 `cwd`/`env` 互相混淆。`cwd` 在浏览器侧按原字符串规范化（无 `node:path.resolve`），即使写法不同也只是多走一次宿主 `readMcpToolsCache`（宿主侧会做路径归一并命中跳过），不会漏刷。
- 打开时原配置不可用：编辑窗口打开时若 `describeMcp` 失败，或读回的是未配置行（如空 `command`/`url`，`parseSpecText` / `mcpEntryConfig` 抛错），需捕获异常并正常结束加载态，不卡在「正在读取……」，原配置基线记为 `null`，保存时视为有变更并按上述规则读取。
- 仅在全部写入成功后触发：只有 `onSubmit` 以及随后的 `onUpdateDescription` / `onUpdateTools` / `onUpdateLifecycle` 全部成功，编辑器才调用 `onSaved(listing?)`；任一步失败则留在弹窗内，不触发后台拉取。
- 已有有效缓存就跳过：先调 `readMcpToolsCache`，命中有效记录（包含 0 个工具的合法空列表，如新增前点过「探测连接」）时不再调 `listMcpTools`；若 `readMcpToolsCache` 自身抛错，沿用工具页签做法回退为调一次 `listMcpTools`。
- 成功时的刷新与并发保存：成功时不额外弹提示。组件仍挂载时，**每一次**后台拉取成功都会刷新名册（更新该行工具数）并递增目录版本号让隐藏但已挂载的 `McpOptimizeSection` 重读 `catalogState`（刷新「已缓存 N 台服务器 / M 个工具」汇总）；连续保存两行时，前一行的成功结果不得被后一次保存丢弃，也不覆盖后一次保存的提示。
- 失败提示与过期隔离：拉不到（连不上、列举失败、超时或写盘失败）时，通过抽出的共用 `failureReason` 优先读取 Remote 错误的 `.reason`，弹「已保存，但工具列表没拉到：{reason}」（保存本身不回滚）。仅当组件仍挂载且该请求仍对应最近一次保存时才显示失败 Toast；页面已卸载或之后又保存了别行时，过期的失败提示丢弃（无定时重试，但后续打开工具页签、手动刷新或服务器启动时会重新拉取；该取舍已于第 2 轮复审后由用户确认保留）。页面卸载后成功与失败均不做任何状态更新。
- 现有存储限制：连接或列举失败时缓存（内存与磁盘）保持原样，无记录行显示「工具数未读取」。若列表已成功读到但 SQLite 写入失败，沿用现有 `remember` 先更新内存、`flush` 等待落盘的实现——`listMcpTools` 仍报告失败（`catalogue database write failed`），内存记录可能已更新，磁盘保留旧文件；本次不增加数据库事务或内存回滚。
- 「全部加载」模式下也执行上述保存后规则（与设置页「刷新」一致）。

### 服务器启动 / 重启后（全部 `pool.acquire` 路径）

- 复用启动列举，不额外联网：`connectLazy` 在打开连接时已经 `await listAllTools(client)`。重启刷新直接复用新连接上的 `tools` / `truncated` / `ttlMs` 同步更新内存目录与会话视图，SQLite 落盘由 `McpCatalog.persist()` 异步完成、不阻塞调用。因此不产生额外连接或二次 `tools/list`；同时也明确**不承诺**触发启动的调用不等待启动列举（等待连接与列举是既有行为，也是发送调用前校验工具是否仍被提供的前提）。
- 覆盖全部唤醒路径：不仅 `callUpstream`，`ensureConnected`（主动注册视图首次连接）和 `mcp_load`（新建视图）调用 `pool.acquire` 时也可能唤醒一台休眠服务器。每次 `pool.acquire` 返回后，若未 `disposed`，通过连接池继承的共享 `claims` Set 找出所有仍指向被替代旧连接的存活视图（`holder.connection !== undefined && holder.connection !== live && holder.connection.claims === live.claims`）：
  - 写目录缓存一次（共享同一 `claims` Set 的视图必然属于同一 `rowKey` 与配置指纹），使用 `acquire` **之前**捕获的 `epoch`；
  - 将每个旧视图的 `connection` 先切到新连接，再执行校对（先换指针确保注册被拒走 `admitWhatHeld` 时按新连接计算 `hidden`，也确保后续 `tools/list_changed` 与 `onConnectionLost` 不漏任何会话）。
- 视图校对规则（与首次连接完全相同）：提取共用 `reconcileLiveListing(view, live)`，更新 `tools` / `hidden` / `truncated` 后调用 `followLiveListing`：
  - `native` 视图：未变工具保留原注册对象身份；服务器已不提供或被规则/注解隐藏的撤掉；定义变化的按最新定义替换（重新登记被拒时保持撤掉、告警并调用 `admitWhatHeld`）；整台加载（`admits === undefined`）新增的工具补登记——**去掉 `followLiveListing` 里 `view.definitions.size === 0` 的早退守卫**（改为仅在 `proxy`、`adapter === undefined` 或旧注册与新允许集均为空时返回），使初始为 0 工具或上次重启清空后的全量视图在重新获得工具时能正常登记（空全量视图自身无已注册工具可触发调用，且已加载休眠视图重调 `mcp_load` 不唤醒服务器，因此实际由另一会话经 `mcp_load` / `ensureConnected` / `callUpstream` 唤醒共享连接后经 `followReplacedConnection` 恢复工具）；窄加载视图不扩大范围。
  - `proxy` 视图（`lazy`）：只更新 `tools` / `hidden` / `truncated`。
- 并发、清空与卸载保护：
  - **清空竞态**：`ensureConnected`、`mcp_load` 与 `callUpstream` 均在 `await pool.acquire` **之前**捕获 `catalog.epoch`；若等待期间目录被清空，旧发现不会写回目录（活连接与会话视图仍正常切换到新连接）。
  - **卸载与 `dispose`（含池 `opening` 期间释放回收）**：
    - `callUpstream` 在**入口**（`ensureConnected` / `pool.acquire` 之前）先检查 `disposed` 与当前视图仍在 `views` 中，防止旧工具句柄在 `mcp_unload` / 会话结束 / 断线撤回 / `dispose` 之后才被调用时仍把服务器拉起；随后按 `held === undefined` 与 `held !== undefined` 走**互斥分支**——仅 `held === undefined` 时 `await ensureConnected(view)`，而 `held !== undefined` 时从入口检查到 `pool.acquire(view.poolKey, view.config)` 入队 `serial` 之间**零 `await`**（去掉多余的 `await ensureConnected(view)` 微任务跳数），保证同 tick 并发的 `mcp_unload` 必排在 `acquire` 之后并标记 `entry.reclaim = true`，不会先删掉休眠条目导致 2 参 `acquire` 新开无主连接泄漏。
    - `callUpstream` 在 `await pool.acquire` **返回后**：先调用 `followReplacedConnection(live, epoch)`（其入口检查 `if (disposed || live.closed) return false`，确保已销毁、已关闭连接或已被 `releaseView` 移出 `views` 的当前视图都不会被触碰，同时在多会话场景下仍同步其它存活会话到新连接），再**复检** `disposed` 与当前视图仍在 `views` 中（与 `ensureConnected` 一致），等待期间视图被撤回的直接报错「不再为该会话加载」且不发 `pool.callTool`；随后仍按 `live !== held` 决定 `callable`。
    - **连接池原子认领与 `opening` 回收（`src/mcp-pool.ts` + `src/lazy-mcp.ts`）**：`McpConnectionPool` 为插件内部接口（`src/index.ts` 与 `package.json` 均未对外导出）。给内部 `pool.acquire(key, config, claimId?: string)` 增加可选第三参 `claimId`（现有 2 参 `acquire` 与 `claim` 保持兼容）：
      - `ensureConnected` 与 `mcp_load` 先生成 `claimId` 再调用 `pool.acquire(..., claimId)`，避免 `acquire` 与 `claim` 之间的微任务窗口；`callUpstream` 继续沿用 2 参 `acquire`（已持有旧 claim）。
      - 在 `enqueue` 串行段内：命中 `ready` 且带 `claimId` 时直接加入 `claims` 并置 `unclaimed = false`；命中或新建 `opening` 且带 `claimId` 时写入 `Pending.pendingClaims`（**不**提前写入 `carried`，防止 `open` 失败污染旧 `claims` Set）。
      - `release` 删空 `claims` 且命中同 `carried` 的 `opening` 时，仅标记 `entry.reclaim = true` 并**立即返回**（绝不等待 `opening`，避免死锁）；命中 `ready` 时同样校验 `entry.connection.claims === connection.claims`，隔离崩溃丢失（`lost`）连接。
      - `opener.open(config)` 返回后的同步段（绝不在 `opening` 内 `await enqueue`，防止与持锁等待 `opening` 的 `retire` 死锁）：**先**检查 `stale = entries.get(id)?.opening !== opening`；仅当 `!stale` 时才复用存活 `carried`（`size > 0`）或新建 `Set` 并合并 `pendingClaims`，而 `stale` 时使用独立空 `Set`（**不碰** `entry.carried`，避免 `retire` 后 `close` 等待期间旧 `claims` 被污染或让旧会话 `mcp_unload` 误报 `stopped: false`）；随后若 `stale || (entry.reclaim && claims.size === 0)`，则先同步删除当前 `entry`（仅 `!stale` 时）、关闭客户端并返回已关闭连接；否则同步安装 `watch`、登记 `activity`、发布 `ready` 并调 `settle`。
      - 带 `claimId` 的 `acquire` 若拿到已关闭连接，先释放该 `claimId` 再按原 `claim` 语义抛「already closed」错；`ensureConnected` 与 `mcp_load` 返回后亦检查 `live.closed`（释放并抛错），覆盖外层异步代理返程期间掉线的边界。这套原子方案不依赖任何微任务跳数或固定刷新次数，对任意层 `async` 包装均确定成立。
  - **并发重启调用判定**：`callUpstream` 在进入时捕获 `held = view.connection` 与 `asked = view.admits`。连接返回后按各调用自身的 `live !== held`（自然统一首次连接 `held === undefined` 与重启 `held !== live`）决定是否用调用前 `asked` 过滤更新后的 `view.tools`——即使多笔调用并发触发重启、先恢复者已把 `view.connection` 切到新连接且可能因重注册被拒收窄了 `view.admits`，同批调用仍按重启前 `asked` 判定：服务器已不提供的工具直接报「不再提供」且不发往服务器；定义变化（含重新登记被拒）的工具本次仍按这一步看到的旧定义发出，同一步里再解析不到，下一步按新定义恢复；未发生重启的常规调用继续按 `admittedOf(view)` 判定。
- 启动或列举失败：`connectLazy` 在 `connect` 或 `listAllTools` 失败时均会关闭已建客户端并抛错，`pool.acquire` 保留休眠条目与 claim 并抛错，调用照常报错，缓存（内存与磁盘）与现有注册不动。

## 文案与文档

- 新增一条中英文提示文案 `mcp.notice.toolsFailed`：保存成功但工具列表没拉到，带 `{reason}`。
- 同步工具缓存相关的既有中英文文案（`src/client/locales.ts`）：`mcp.row.tools.hint`、`opt.catalog.empty`、`opt.group.catalog.hint`、`mcp.form.probeSuccessLocal`、`mcp.form.probeSuccessRemote`（加入保存配置后自动读取与启动/重启刷新说明，保留既有测试断言依赖的关键词与占位符；其中渲染在 `McpOptimizeSection` 内的 `opt.catalog.empty` 与 `opt.group.catalog.hint` 中文**不得出现「已保存」**，避免触发既有设置页测试禁用断言，统一用「保存配置后」措辞）。
- 同步文档与规则：README 中英文、`docs/design-decisions.md`（新增 D61）、`docs/testing.md` 验证记录，以及 `.claude/rules/connection-pool.md`（修正「重开后不强制刷新各会话的工具集」旧规则，补充三处唤醒路径及内部 `acquire(..., claimId?)` 原子认领与 `opening` 期间末位释放同步回收契约）、`.claude/rules/context-budget.md`、`.claude/rules/settings-ui-and-spec.md`、`.claude/rules/pitfalls-and-decisions.md`、`.claude/rules/testing-and-measurements.md`。

## 已确认取舍（2026-12-11 用户逐条确认）

1. 「全部加载」模式下保存后也执行上述规则。
2. 保存后，同一配置已有有效缓存时跳过，没有才异步拉一次。
3. 拉取成功不额外提示，只更新工具数与目录汇总；失败才提示。
4. 编辑时读不到原配置（含未配置行解析失败）→ 视为变化，按上述规则读取。
5. 服务器重启后与首次连接按同一规则校对工具。
6. 连续保存两行时，仅提示最近一次保存的拉取失败（旧请求晚到失败丢弃；无定时重试，后续打开工具页签、手动刷新或服务器启动时会重新拉取；第 2 轮复审后用户明确确认「继续」保留）。

## 留给实现者

- 测试落点与夹具：编辑窗口的 `onSaved` 传参（直接渲染 `McpEditor`，参照 `tests/mcp-connection-probe.spec.tsx`，并补齐 `tests/mcp-lifecycle-override.spec.tsx` 的 `onSaved` 夹具）；`McpSection` 的后台拉取与 `McpOptimizeSection` 目录汇总刷新（分别在 `tests/mcp-tool-count.spec.tsx` 与 `tests/mcp-catalog-controls.spec.tsx`）；连接池可选 `claimId` 原子认领与 `opening` 期间末位释放回收（`tests/mcp-pool.spec.ts`，fake timers 下用 `await vi.advanceTimersByTimeAsync(0)` 排空 `serial` 确认目标已入 `opening` 再放 `openGate`，确定性覆盖任意层如 5 层 `async` 包装、先/后 `release` 及刚 `ready` 时 `release`、无新 claim 立即关闭、`open` 失败不污染旧 `claims`、`lost` 隔离、`retire` 无死锁及 `close` 阻塞期间旧 `claims` 不被新 `pendingClaims` 污染，不使用固定微任务轮询）；服务器重启运行时（`tests/mcp-proactive-runtime.spec.ts` 扩展其真实连接池夹具，增加可选 `lifecycle`、`connectionLost`、`waitForAcquire` 及 SDK `onclose`/`fallbackNotificationHandler`/`listError`/`connectGate` 并在 `beforeEach` 重置新增字段，配合 fake timers 触发真实休眠与重启、fake timers 下用 `vi.advanceTimersByTimeAsync(0)` 推进 `resyncView`、放行 `connectGate` 前经 `waitForAcquire` 确认并发 `mcp_load` 已进入 `acquire`、空全量视图由另一会话唤醒、旧句柄入口拦截、同 tick 并发 `callUpstream` + `mcp_unload` 与等待期释放 `closed === 1`；`tests/mcp-load.spec.ts` 扩展同池多会话 `runAs(agentId, ...)` 覆盖代理模式与跨会话 `mcp_load` 唤醒休眠连接）。
- 文案与文档的具体措辞在实现时与仓库中英文风格保持一致；不改动凭据脱敏纪律（不将 spec、`env`、`headers` 写入日志或错误消息）。
