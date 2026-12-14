---
paths:
  - "src/mcp-pool.ts"
  - "src/mcp-lifecycle.ts"
  - "src/index.ts"
  - "src/mcp-carrier.ts"
---

> 覆盖：宿主级常驻池的去重键、claim 引用计数、`mcp_unload` 三分支返回值、存活语义、**stdio 连接的自动关闭（空闲超时 / 即用即停 / 常驻）**、**传输层掉线的感知与恢复**、**服务器重启后把会话与工具目录同步到新连接（D61）**、**资源请求与业务调用记同一本账（D64）**与凭据纪律，以及「按需工具注册不要放 preset 作用域」的实测坑。何时读：改池、常驻/释放语义、自动关闭策略、掉线恢复、重启后的工具同步、模式切换时的连接回收，或排查「重复起子进程 / 连接不释放 / 进程到期不退 / 崩溃后工具永久失效」时。

# 按需连接池(src/mcp-pool.ts)

**连接属于宿主,不属于加载它的会话。** 池条目按「行身份 + 连接配置指纹」去重(`rowKey` + 连接相关字段
transport / serverName / command / args / env / cwd / url / headers 的 SHA-256 前 16 位十六进制),宿主级持有;
同一台服务器的后续加载——同一会话、别的会话、子代理——都复用同一条连接(stdio 就是同一个子进程)。
每个**加载**对条目持有一个 **claim 令牌**(按次唯一,`<agentId>\u0000<序号>`,视图持有并随视图释放):

- `mcp_load` 命中已有条目直接复用(不重连):`native` 载体在这个 agent 的 tools 上重建**这一代**注册,
  `proxy` 载体按会话保留 `tools` / `hidden` 视图。
- **认领在 `acquire` 里原子完成**(2026-12-11,D61):`ensureConnected` 与 `mcp_load` 先生成 `claimId`,再调
  `pool.acquire(key, config, claimId)`(内部接口,`src/index.ts` 与 `package.json` 都不导出)。池在自己的串行段里把它加进
  `claims`(命中的是进行中的打开,就记进 `pendingClaims`,打开返回后的同步段再合并),所以既没有"零 claim 窗口",也没有
  `acquire` 与 `claim` 之间的空窗。两参 `acquire` 与 `claim` 仍可用:`callUpstream` 就用两参(它已经持有 claim)。
  所有错误路径释放同一令牌;`release` 只结算
  它真正拿过的令牌——释放一个从未 claim 的令牌什么都不关,不会砍掉别人正在装载的连接;`claim` 拒绝已关闭
  的连接,死连接不得登记回池;带 `claimId` 的 `acquire` 拿到已关闭的连接时先释放这个令牌再抛 `already closed`,
  两处调用点在它返回后各留一道同样的 `closed` 检查(挡住"返回途中才关掉"的那一条)。
- 同一会话对同一台服务器的并行 `mcp_load` 收敛为一个视图:先完成者保留,后完成者撤销自己的注册与令牌、
  对先到视图做 widen,不会互相覆盖。
- `mcp_unload` 只释放**调用方那个视图**的 claim 令牌,结果是三个字段:`released=false`(本会话没加载过)/
  `released=true, stopped=true`(最后一个引用,进程已停)/`released=true, stopped=false`(别的会话仍在用,
  进程与连接都保留)。
- 会话销毁(`bindAgentScope` 用 `agent.ctx.effect` 注册一次清理,每个会话只注册一次)同样只释放该会话的令牌;
  **最后一个 claim 释放时才关闭连接**。
- **存活语义**:连接在宿主进程内保持,直到最后一个会话释放引用、**按行的自动关闭策略被停掉**(见下「自动关闭」)、
  或**提交了不同的加载模式**(工具面重建、该模式的引用释放,无人再持有时停止)、或插件卸载。常驻 =
  **宿主进程生命周期内**,**不是**跨宿主重启持久化——宿主重启后需要重新 `mcp_load`;而"启动与声明重建永不 spawn"是无条件的
  (见「预加载闸门」)。
- **掉线感知与恢复(2026-10-16)**:连接有**两种结束**——我们自己 `dispose()` 的,和传输层自己断的——必须分开。
  `LazyClient.onclose` 是 SDK 的传输结束回调,它**对我们自己的 `close()` 同样触发**,所以它本身分不清两者;
  池在 `watch` 里把它接到这条连接自己的 `end(lost)` 闸门上,已结束过的连接直接返回,**主动关闭不会被记成丢失**。
  判定为丢失时:连接**立刻移出池**(下一次 `acquire` 因此新开一条,而不是接着发死连接)、warn 一次(带服务器名,
  不含凭据)、调 `ConnectionOpener.onConnectionLost`;注册侧(`McpToolRegistration.connectionLost`)收到后
  **撤回每个会话对这条连接的视图**(释放注册与 claim),行仍留在按需清单里,所以下次 `mcp_load` 会把服务器拉起来
  并注册新的一代工具。据此四条硬约束:
  1. **`closed`(能否再用)与 `disposed`(是否已释放传输)是两个标志。** 丢失的连接 `closed` 为真、`disposed` 为假,
     所以末位释放仍会走一次 `dispose()` 释放 transport;用 `closed` 挡掉 `dispose()` 会漏掉句柄。
  2. **不要复用 `closed` 代替 `disposed` 做幂等判据**,否则第二次 `release` 或丢失后的 `release` 行为会漂。
  3. **`claim` 拒绝丢失的连接**(它 `closed`),死连接不得登记回池。
  4. **不要给池加自动重连监督器**:池是按需语义,没有"保持在线"的义务;崩溃后最便宜的恢复是下次调用或
     `mcp_load` 重开。理由与否决方案见 [docs/design-decisions.md](../../docs/design-decisions.md) D23。
     (**空闲回收不再是禁区**:2026-12-06 起按下面的「自动关闭」执行,它是用户可选的策略,不是监督器。)
  **未覆盖**:stdio 子进程被强杀后传输层是否**必然**回调,本轮没有实测;**挂死**(进程还在、既不结束也不响应)
  既没有 `onclose` 也没有超时,池不会做任何事。
- 池的操作串行化,两个会话同时加载同一台不会开出两条连接;连接配置变化会开出**新条目**,旧连接继续服务仍在
  用它的会话。指纹只进键与日志,**`env`/`headers` 的值不落日志、不进错误消息**(易崩清单第 12 条)。
- `eager` 不走池:preset 是 standing mount,全局共享一个实例。

**自动关闭(2026-12-06,D39):规则在 `src/mcp-lifecycle.ts`,执行在池。**

- **三种方式**:`idle`(空闲超时,默认 300 秒)、`per-call`(即用即停)、`keep-alive`(常驻,即原行为)。设置字段
  `lifecycle = { stdio: {…}, overrides: { <rowKey>: {…} } }`:统一默认 + 单台覆盖,读取时收敛坏的值(`parseMcpLifecycle`)。
  **只有 stdio 行会被停**:HTTP 没有进程可停,`connectionLifecycle` 对它恒答常驻;`eager` 不走池,设置页显示这一档时不显示自动关闭分组(D42)。
- **决定点只有一个:`settle(connection)`**,在三种时刻被调——连接打开后、一次调用结束后(`callTool` 与 `requestResource` 共用的 `onConnection` 里的 `finally`)、
  以及 `reconcilePolicies()`。它:有调用在进行(`inFlight > 0`)或连接已结束 → 什么都不做(这次调用的结束会再决定一次);
  已无人持有(`unclaimed`)→ 直接关;策略是常驻 → 不排定时器;否则按「空闲秒数 − 距上次调用结束已过去的时间」排一个
  定时器(`per-call` 就是静默期 0)。**计时从上一次调用结束(或打开)起算。**
- **调用必须走 `pool.callTool(connection, request, signal)`**,不要自己拿 `connection.client.callTool`:前者维护
  `inFlight`、清掉并重排定时器、把取消信号传下去,并在串行队列**之外**执行(同一连接上的调用可以并发)。
  调用前后连接可能已经被停掉并在池里换了一条,所以 `lazy-mcp.ts` 的 `callUpstream` 对**已经持有连接的视图**每次调用
  都先用两参 `pool.acquire` 拿当前那条(从入口的视图存活检查到请求入队之间零 `await`,同一轮的 `mcp_unload` 排在它后面),
  再经 `followReplacedConnection` 把仍指向旧连接的**所有会话视图**改指向新的(见下面「重启后的同步」);
  `nativeDefinitions(...)` 因此收的是调用回调
  (`invoke`),不是连接。
- **资源请求同理走 `pool.requestResource(connection, request, signal)`**(2026-12-14,D64),不要自己拿
  `connection.client.listResources` / `readResource`:它与 `callTool` 共用私有的 `onConnection`,维护同一份 `inFlight`、清掉并重排
  同一个定时器、把取消信号传下去,所以「请求进行中不关闭」与「结束后重排定时器」对资源请求同样成立,休眠连接由读取唤醒也走
  同一套;资源请求同样算一次活动,空闲计时从它结束起算。服务器未声明 `resources` 能力时 `resources/list` 与
  `resources/templates/list` 直接回空页、不联网(发过去只会得到 `-32601 Method not found`;宿主自己的 mcp-client 也是回空),
  `resources/read` 照发。
- **主动关闭不夺走 claim**:定时器到点时若 `claims.size === 0` 就 `close`(移出池);否则只 `connection.dispose()`,
  **条目留着**,连接呈休眠(`closed` 为真、`lost` 为假)。下一次 `acquire` 发现条目里的连接已结束且不是丢失,就把它的
  **同一个 `claims` Set** 交给新连接——末位释放才停的语义因此不变,对休眠连接 `release` 会去关"现在正在跑的那条"
  (`Activity.slot`),也不会把服务器再拉起来。这次重启**失败**时条目回退成那条休眠连接,claim 仍留在表里(D53):
  否则下次成功启用的连接拿不到这些 claim,那些会话的 `release` 永远关不掉它。这是**主动关闭**,不算 D23 的丢失:
  不警告、不撤回视图、不重试。
- **重启进行中最后一条 claim 被释放**(会话在服务器启动期间卸载,2026-12-11,D61):`release` 只给这次打开标上
  `reclaim` 并**立即返回**,不等打开(等就死锁);打开返回后若没有新的 `claimId` 认领,当场关闭并返回一条已关闭的连接,
  所以常驻策略下也不会留下一个没人用的进程。并发的新 claim 无论先后都不会被误关;打开失败不污染旧的 `claims`。
- **重启后的同步(2026-12-11,D61)**:插件经 `pool.acquire` 启动服务器的三处(`callUpstream`、`ensureConnected`、
  `mcp_load` 新建视图)拿到连接后都调 `lazy-mcp.ts` 的 `followReplacedConnection(live, epoch)`。它按新连接继承的
  **同一个 `claims` Set** 找出仍指向被替代旧连接的会话视图,用 `acquire` **之前**读到的 `catalog.epoch` 把启动时读到的
  列表写进目录一次,再逐个视图**先换连接指针、后**按「首次连接」的规则校对(说法没变的保留注册、变了的替换、服务器
  已不提供的撤掉;整台加载的补登记新增的工具,窄加载的不扩大)。不多连一次,不二次 `tools/list`;目录的 SQLite 落盘
  仍是异步的。`followReplacedConnection` 在 `disposed` 或 `live.closed` 时直接返回,不碰任何视图或目录。连接被替换过的
  调用(`live !== held`)按**调用前**的 `asked` 判定,不会被先返回的那笔并发调用收窄后的结果误拒。
  已加载但休眠的视图上再 `mcp_load`(翻页、加宽)不唤醒服务器,所以不触发这次同步。这次写目录受**自动刷新上限**约束:
  同一台服务器十分钟内已经写过就跳过(见 `context-budget.md` 的「记录什么时候写」与 D61),跳过时仍把 rowKey 绑到那条记录,会话照常同步到新连接。
- **策略是活的**:`ConnectionOpener.lifecycle?(key, config)` 在 `settle` 里被调,`index.ts` 把它接到
  `readSettings().lifecycle`,所以提交设置不需要重建注册;`commit()` 末尾调 `pool.reconcilePolicies()`,已打开的连接
  立刻按新策略重算(常驻 → 空闲超时,老连接也开始计时)。
- **已定取舍**:`per-call` 下 `mcp_load` 一返回进程就停;重开沿用视图加载时的配置,不追溯;重开后按「首次连接」的同一规则
  刷新目录,并把所有还指着休眠连接的会话同步到新连接(2026-12-11 起,D61;此前是「不强制刷新各会话的工具集」)。
- **定时器要清**:`close` 与 `dispose` 都清 `idleTimer`(`tests/mcp-pool.spec.ts` 的「leaves no timer behind」守着);
  `callTool` 与 `requestResource` 开始时清、结束时重排。新增结束连接的路径时照样清,否则池销毁后还会残留一个回调。

**坑(实测):不要把注册放在 preset 作用域。** 曾把按需工具做成 preset 行(`inject: ['tools']`,在 preset 的
standing 作用域里 `ctx.tools.register`),结果 **preset 每 ~5 秒被重挂一次**(MCP 子进程反复重启)。
撤掉该行即恢复。所以注册落在 **host 平面**(插件 `apply` 时的 root ctx):`ctx.effect` 收口。

模式是**活的用户设置**:`readMcpSettings(config)` 读 Config 的 volatile 字段,`index.ts` 在
`loader/volatile-update` 上先 `dispose()` 掉旧注册(工具面重建、该模式的会话 claim 一并释放,无人再持有的连接
随之停止)再按新模式注册 —— 交换对**所有会话的下一次请求**生效。池对象本身跨这次重建存活,只在插件卸载时
整体 `dispose()`(见「按需连接池」)。`parseMcpLoadingMode` 把无法识别的存量值收敛回 `dynamic`(设置文档是用户可编辑的,
不能因为一个拼错的值让提交失败)。UI 侧是 `McpSection.tsx` 的 `McpLoadingPicker`(一个 `SegmentedControl` 三选一):
**点分段就是保存**(2026-12-07 用户要求,见 D43;「取消」「应用」两颗按钮已删),选择器里只有三段控件;
自动关闭的默认方式(行名「关闭方式」)在同页的 `McpLifecycleSection.tsx`,单台的覆盖在编辑器里,两者共用 `McpLifecycleControl.tsx`。
