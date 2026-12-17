---
paths:
  - "src/lazy-mcp.ts"
  - "src/mcp-carrier.ts"
  - "src/external-mcp.ts"
  - "src/mcp-modules.ts"
  - "src/mcp-tool-name.ts"
  - "src/mcp-server-context.ts"
---

> 覆盖：`loading` 三种模式（eager/dynamic/lazy）的语义与「允不允许用 / 什么时候进上下文」两个开关的分工、`carrierFor` 载体选择与 `native` 载体的注册契约、作用域语义（preset 行 vs `mcp_load`）、按需工具面、模式切换的生效语义。何时读：改加载模式、载体、按需工具注册或作用域语义时。

# 加载模式、载体选择与生效语义

## 延迟加载(src/lazy-mcp.ts)

资源仓库 MCP 由 `src/external-mcp.ts` 的内存注册表接收：`mcpManager.replaceExternalMcps(owner, ownerCtx, rows)` / `removeExternalMcps(owner)`。它们不写组合文件；`eager` 下由管理器在提供方作用域挂载，`dynamic` / `lazy` 下进入按需清单和 `mcp_load`。Agent 行必须有真实 scope key，缺失时拒绝托管，不能降级成全局行。资源管理器仍拥有仓库同步、凭据和原始配置。

**两件事分两个开关:** composition 行上的 `disabled` = 用户**允不允许用**(禁用 = 完全不用:不进系统提示里的清单,
`mcp_load` 拒绝);`loading` 模式 = 允许的服务器**什么时候进上下文**。后者是
`mcp-manager-ui` 用户设置(默认值取自 host 插件的 `Config`)**+ UI 三选一**。三种取值:

- `eager`:允许的行照常挂载;不注册按需工具。
- `dynamic`(默认):允许的行**默认不挂载**(见「预加载闸门」);`mcp_load` 用 MCP SDK 直连一条**共享连接**
  (宿主级常驻池,见 [rules/connection-pool.md](connection-pool.md) 的「按需连接池」),再用 harness 的适配器把**可见工具**原生注册进
  **调用方 agent 的作用域**。
- `lazy`:允许的行**默认不挂载**;**用 MCP SDK 直连、不注册业务工具**;`mcp_load` 把工具 schema 作为结果
  返回,模型用固定的 `mcp_call` 代理调用 → **业务工具不进工具列表**;工具列表只在会话首次获得、最后失去宿主的三个
  共享资源工具时各变一次(见下面「资源登记」与 D64),加载本身不影响请求缓存前缀。

三种取值对**两个平面**都生效:preset 行与全局行(见「预加载闸门」)。`eager` 下全局行由组合挂载;`dynamic`/`lazy` 下
启动不拉起,可由 `mcp_load` 按需加载并与其他会话共用同一条连接;工具过滤对全局行仍不生效(见「工具过滤」第 3 条)。
三种模式的取舍、否决过的替代方案,以及 Claude Code / Messages API 的延迟加载先例对照,见
[docs/design-decisions.md](../../docs/design-decisions.md);本节只讲实现契约。

## 载体选择(src/mcp-carrier.ts)

**载体由模式决定,规则与「本次加载要哪些工具」只决定可见集合**(决策 D8、D16)。`carrierFor(mode, _filter, _narrowed)`:

| 模式 | 载体 | 说明 |
|---|---|---|
| `lazy` | `proxy` | 代理通道,不注册业务工具 |
| `dynamic` | `native` | 插件只注册可见工具(规则与 `query`/`tool` 只决定可见集合) |
| `eager` | `undefined` | 整台由 harness 的 mcp-client 挂载,不注册按需工具;规则不生效并 warn |

**`mount` 载体已删除。** 它把整台服务器交给 harness 的 `mcp-client` 挂进调用方 agent 作用域,而那个插件
**按挂载作用域连接**:per-session 挂载必然得到 per-session 子进程,与「一台服务器在宿主内只起一次、跨会话复用」
(见 [rules/connection-pool.md](connection-pool.md) 的「按需连接池」)不可兼得。`native` 与原生挂载共用同一个适配器,绑定质量不变。

`narrowed` 参数保留只是为了调用点兼容,**它不能改变载体**:`dynamic` 一律 `native`,所以"收窄的加载"和
"整台加载"走同一条注册路径,只差注册哪些定义。

**`native` 载体怎么工作:** SDK 直连 → `listTools` → `filterMcpTools` 只留可见的 → `nativeDefinitions` 用
harness 自己的 `createMcpToolDefinition`(`@deepseek-ai/dsh-mcp-client` 的公开根导出,经 loader 取同一实例)造定义 →
`swapNativeTools` 注册进 **`agent.ctx.get('tools')`**。四条必须记住的事:

1. **注册必须落在调用方 agent 作用域。** 用 `agent.ctx.get('tools')`,不要用插件 root ctx 上那份 —— Cordis 的
   `ctx.get` 返回 scope 绑定的可追踪代理(`reflect.get` → `getTraceable`),`this.ctx` 因此是该 agent 的 ctx,
   `register` 才落进那个层。用 root 那份会变成全局注册,工具漏给所有会话。
2. **注册代次按名字 diff 替换**(`swapNativeTools`):新增的先注册、消失的最后撤销、存活的名字保持原注册 ——
   工具列表只在服务器真的改动处变化,前缀不会因为无关工具重建而失效。任一注册失败要把本次新增的全部撤销再抛,
   与 mcp-client 的「整代或零代」一致。
3. **`tools/list_changed` 要重新同步**:SDK 没有该通知的专用 handler,它走 `client.fallbackNotificationHandler`
   (现在由池装在连接上)。重读成功后更新目录（D65），并对**每个持有该连接的会话视图**按**加载时那套规则**重算可见集合,再换一代注册
   (`resyncView`):工具目录是连接级的,可见集合是会话级的。
4. **定义不持有连接,持有的是调用回调。** `nativeDefinitions(ctx, adapter, serverName, visible, invoke)` 收
   `McpToolInvoker`,每个定义的 `call` 都转发给它(`invoke(tool.name, args, { signal })`)。连接会被按行的自动关闭策略
   停掉并在池里换一条(见 [rules/connection-pool.md](connection-pool.md) 的「自动关闭」),所以 `lazy-mcp.ts` 的
   `callUpstream` **每次调用先 `pool.acquire`** 拿当前那条(换了就把所有还指着旧连接的视图改指新的),再走
   `pool.callTool(live, …, signal)`。**不要**在定义里闭包住某个连接直接调 `connection.client.callTool`:
   那会打在一条已停掉的连接上,还绕开 `inFlight` 计数与空闲定时器 ——「调用进行中不关闭」靠的就是这份计数。

**`mcp_call` 只服务 `proxy`**:其余载体的行调用它会直接报错让模型按名字调。因为 `dynamic` 下的工具是原生注册的,
它**只在 `lazy` 下注册** —— 那个模式不注册业务工具,代理是唯一的业务调用通道。

**工具定义用 harness 的适配器,不要自己写。** `createMcpToolDefinition` 负责上游 schema、canonical 结果校验、
`isError`、图片落盘与 PTC 投影;自己拼一个只会得到一个更弱的定义。它在老版本 harness 上不存在时,`native` 载体
**fail loud**(提示改用 `lazy`),不要静默降级。工具名必须用 `mcpToolPublicName` 复刻 mcp-client 的命名契约
(`mcp__<serverName>__<rawName>`,超长/非法字符时截断并接 12 位 SHA-256):同一个工具在不同载体下必须是同一个名字,
否则按 `mcp__<serverName>__` 前缀挂的 toolview 与命名空间都会失准。

**作用域语义(preset 行 vs `mcp_load`):** preset 平面的行是 standing mount,服务的是**该 preset 的所有会话,
以及它们的子代理** —— 子代理加入的是父的 **preset** 而不是父 agent(`applyChildComposition` 调
`agentPresets.composeFrom(childCtx, parent.ctx)`,后者落成 `bindScopeParent(agentKey, standing.key)`),
所以 preset 行的工具会顺着 preset 继承下去。反过来,`mcp_load` 挂进的是**调用方那一个 agent 的 ctx**,
父会话加载的服务器不会漏给子代理(父的 `restrict()` 同理到不了子代理 —— AllenLogo 的 README 记过同一条实测)。
要"绑到 agent 且它的子代理也能用",用 preset 行;要"只给这一个会话",用 `mcp_load`。

`mcp_load` / `mcp_unload`(+ `lazy` 下的 `mcp_call`、优化页开启时的 `mcp_search`)让一个会话**按需启动**某台 MCP,
省掉工具 schema 的 token。**服务器清单不做成工具,而是进系统提示**(见 [rules/context-budget.md](context-budget.md) 的「按需清单」),所以插件自己注册的工具面最多四个(宿主的三个共享资源工具由宿主注册,见下面「资源登记」):

- `mcp_load` / `mcp_unload`:两种按需模式下都注册;`mcp_load` 还收 `query` / `tool` / `detail` / `cursor` / `limit`(见「优化策略」);
- `mcp_call`:**只在 `lazy` 下注册** —— 那个模式不注册业务工具,它是唯一的业务调用通道;`dynamic` 下加载进来的工具
  按 `mcp__<server>__<tool>` 名字直接调;
- `mcp_search`:**只在优化设置的 `search` 打开时注册**。它是否注册会改变请求前缀,所以 `index.ts` 用
  `mcpRegistrationKey(policy)` 判断,值变了才重建整个注册(和加载模式同一条路径);
- `eager`:一个按需工具都不注册,也没有清单段(那时工具本来就在请求里)。

**资源登记(D64):三个共享资源工具由宿主注册,插件只登记服务器。** `dynamic` / `lazy` 下 `mcp_load` 成功后(新建视图在认领
检查之后、发布视图之前;已有视图含主动注册建出来的),以及 `dynamic` 下主动注册为会话新建视图时(工具定义注册之后、
视图发布之前,与指令段同一步;2026-12-15 起让读规范成为首次服务操作),`lazy-mcp.ts` 的 `registerResources(agent, view)` 经
`agent.ctx.get('mcpResources')` 调宿主服务的 `register(serverName, provider)`:宿主在**该 agent 作用域**首次登记时注册
`list_mcp_resources` / `list_mcp_resource_templates` / `read_mcp_resource`、末次撤销时移除,多台服务器共用一套;没有资源能力的
服务器也登记。四条要记住的事:

1. **作用域取自调用方 ctx**:必须用 `agent.ctx`,不要用插件 root ctx(理由同上面 `native` 载体第 1 条),否则变成全局登记。
2. **一个视图只登记一次**(`view.resources` 存着撤销函数):并行加载、主动注册的视图再被显式加载都不重复;资源登记在视图存入之前、
   指令段(`publishInstructions`)在存入之后,两者都在「失败即整体回滚」的保护之内——`mcp_load` 撤掉视图、工具定义与资源登记、
   释放认领、重抛;主动注册撤掉刚注册的工具定义与资源登记、不发布视图(各一条 warn);两条路都不留半成品。视图的清理只有
   `disposeDefinitions` 与 `forgetView` 两个辅助函数,不要在调用点手写 `reverse + dispose + clear`。
3. **撤销跟着 `releaseView` 走**:`mcp_unload`、Agent 销毁、连接丢失、切换加载方式都经它,先撤工具定义再撤资源登记。
4. **请求走 `requestResource(view, request, signal)`**:与 `callUpstream` 共用 `liveConnectionFor`(首次连接、休眠唤醒同一套),
   再 `pool.requestResource`(见 [rules/connection-pool.md](connection-pool.md) 的「自动关闭」)。服务器未声明 `resources` 能力时
   列举直接回空页、不联网,读取照发。失败——**包括读取触发的首连与休眠唤醒失败**(`liveConnectionFor` 也在脱敏的 try 之内)——
   抛 `MCP <method> on "<server>" failed: <原因>`,原因里与本行 `env`(stdio)或 `headers`(HTTP)的值相同的片段替换为
   `[redacted]`,不附 cause;已取消时抛 abort(取消按取消报告)。宿主没有 `mcpResources` 服务时跳过登记,按需加载照常可用,
   不注册替代工具。

**行的指令字节上限随每条连接走(D64):** `maxInstructionBytes` 是行配置的字段,不在 spec 里,所以从 spec 重建的连接配置必须由
`withInstructionLimit`(规则只在 `src/mcp-server-context.ts` 一份)补回——`mcp_load`、主动注册的 `refresh`、`mcp_search` 建索引
(`lazy-mcp.ts` 的 `resolveRowConfig`)与设置页 `refreshCatalog`(`mcp-remote.ts` 的 `rowDeclaration`)四处都经它,否则这些路径
会回退宿主默认的 32 768 字节;不要在调用点手写 `{ ...config, maxInstructionBytes }`。

- 被**禁用**的 composition 行完全不参与:工具不进目录,也不能 `mcp_load`。
- `mcp_load` 走 **SDK 直连 + 调用方 agent 注册**:连接来自宿主级常驻池([rules/connection-pool.md](connection-pool.md)),工具注册落进 `agent.ctx.get('tools')`,
  所以一个会话加载的服务器不会把工具漏进别的会话的层;`proxy` 载体只把 schema 作为结果返回,不注册任何工具。
- 工具定义用 `@deepseek-ai/dsh-tools` 的 `defineTool` + `ctx.tools.register(def)`;`register` 返回 disposer,
  注册必须包在 `ctx.effect` 里。`exec.agent` 是拿到当前 agent 的唯一途径(无 agent 时要拒绝执行)。
- harness 的适配器 `createMcpToolDefinition` **经 loader 内部解析**取得
  (`ctx.loader.internal.import(MCP_CLIENT_MODULE)`),与组合用的是同一个模块实例;老 harness 不导出它时
  **fail loud**(提示改用 `lazy`),不静默降级。包名常量在 `src/mcp-modules.ts`。

## 生效语义

- **host 半边是进程内模块**:插件代码在 host 启动时被 import,重建 `lib/` 不会替换运行中的代码 —— 必须重启宿主。
- **client 半边按内容 revision 提供**:Host 用 `lib/client.js` 的内容 revision 更新 bundle URL,改了 client 刷新页面
  即可;`HANDOFF_ID` 必须等于 `package.json` 的包名,改它会让 Web 启动图找不到该插件。
- **模式与规则是活设置**:加载模式、行描述、工具过滤提交后对所有会话的**下一次请求**生效,不需要重启。
  提交不同的加载模式会重建工具面并释放该模式的会话引用,无人再持有的按需连接随之停止(池对象本身只在插件卸载时关闭,
  **设置页里点分段就是提交,选了即刻生效**(2026-12-07 用户要求,见 D43;推翻 D40 的「先预览、点应用」):点选立刻写
  `loading` 字段,下方换成那个模式的六条说明(`McpSection.tsx` 的 `MODE_FACTS`:加载时机 / 工具怎么交给模型 / 模型怎么调用 /
  对请求缓存的影响 / 按行设置的工具规则 / 自动关闭;**写原理,不写比喻**);选择器里没有按钮。**写入在后台,页面不等它、也不提示**(见 D48):控件从点击起显示点的那一档且
  从不变灰,没有进行中、成功、失败的任何提示。宿主的 `settings/mutate` 要等新方式完全生效才回话
  (「全部加载」要把服务器都启动连上,约 1.8 秒),所以不要让页面等这次保存。
- **按需连接在宿主进程内常驻,或按 stdio 自动关闭策略停止**:首次 `mcp_load` 起,活到最后一个会话释放引用、模式切换、
  插件卸载,**或被这一行的自动关闭策略停掉**(空闲超时 / 即用即停 / 常驻;只作用于 `dynamic`/`lazy` 下的 stdio 行,
  HTTP 行与 `eager` 不停,规则与决定点见 [rules/connection-pool.md](connection-pool.md) 的「自动关闭」);
  **不跨宿主重启**(重启后需要重新 `mcp_load`);而"启动与声明重建永不 spawn"是无条件的,与之前是否加载过无关。
  被策略停掉**不算丢失**:会话的视图与工具注册都保留,下一次调用自动重启服务器,不警告、不重试。
