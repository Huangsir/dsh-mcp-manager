---
paths:
  - "tests/**"
  - "vitest.config.ts"
  - "vitest.harness.config.ts"
  - "docs/testing.md"
---

> 覆盖：测试命令与覆盖矩阵、隔离实例的测量数据（启动零拉起 / 常驻复用 / `eager` 对照）与未覆盖项（自原「工程契约与历史台账」拆出）。何时读：跑 `pnpm test` / `pnpm run test:harness`、复现实测读数，或更新验证记录时。

# 测试与测量数据

## 测试

`pnpm test` 跑 `vitest run`,配置在仓根 `vitest.config.ts`。**必须带这份本地配置**:本仓是 harness checkout
的**兄弟目录**而不是它的 workspace,裸 `vitest run` 会继承 harness 根配置,一个 spec 都收不到
(`No test files found`)。配置把 `root` 钉在本仓，排除需要真实源码的 `*.harness.spec.ts`。

`pnpm run test:harness` 先重建分发产物，再跑真实 Loader/registry/scope 的兼容测试。
默认宿主位置为 `../../deepseek-harness`，可用 `DSH_HARNESS_ROOT` 指定其它 checkout。
覆盖导入/启动、pending Host injection、分组与表达式禁用、旧代/子代理、manager-only 重载和清单隔离。

`pnpm test` 现在是 **48 个 spec 文件 / 753 项**（各轮增量见下方快照）。早期合并进来的 UI 规范收敛一侧新增 `tests/client-css.spec.ts`
（TSX↔CSS 类名双向、token/圆角/焦点环/字号成对）与 `tests/config-issues.spec.ts`（诊断文案进字典）；本轮新增
`tests/mcp-pool.spec.ts`、`tests/fiber-publication.spec.ts`、
`tests/mcp-gate.spec.ts` 的 6 项**挂载前拦截**用例（`update` 直接返回、`init` 从未调用、`fiber` 保持 undefined；
非本插件的行与 `eager` 下立即还原；切回 `eager` 能撤销遮蔽并真正挂载）、全局平面的读取/拦截单测，以及
**`tests/mcp-row-state.spec.ts`（`rowAllowed`：明确 `false` 压过 `suppressed` 兜底）与全局写入目标/行级只读的单测**。
`pnpm run test:harness` 是 **8 个 harness spec / 29 项**（`zero-launch`（4 项）、`global-zero-launch`（**5 项**：
全局行在 `dynamic`/`lazy` 下不被 import、`eager` 下照常挂载、被 hold 的行能按需加载、组合已挂载的行由 late hold 接管、
切回 `eager` 后连用户文件一起完好）、`on-demand-pool`（4 项）、`plugin-startup`（3 项）、`preset-compat`（6 项）、
`global-authoring`（3 项）、`global-auto-enable`（2 项）、`resource-first`（2 项：真实 Loader 与作用域下主动注册的视图可先读规范））。
**2026-10-16 快照(合并 + 全局行开关修复后，最终产物)**：`pnpm test` **19/204 通过**、`pnpm run test:harness` **6/25 通过**、
`pnpm run typecheck` 与 `pnpm run build` 通过；产物 `lib/index.mjs` = `121B8C0A…`、`lib/client.js` = `E1B1051A…`。
**2026-10-16 合并快照（UI 规范收敛 + 「MCP 优化」设置页，当前工作树）**：`pnpm test` **21/219 通过**、
`pnpm run test:harness` **6/25 通过**、`pnpm run test:metadata` 通过、`pnpm run typecheck` 与 `pnpm run build` 通过、
`node _team/audit-ui-standard.mjs dsh-mcp-manager` **0 项**；产物 `lib/index.mjs` = `121B8C0A…`、
`lib/client.js` = `1D0FC432…`（合并后重建）。上一条与 `docs/testing.md` 里的 `E1B1051A…` client 产物是**合并前**
main 侧的历史读数。
**2026-10-16 名册与弹窗 UI 七轮改（D26–D32，当前产物）**：`pnpm test` **23/258 通过**（新增
`tests/mcp-spec.spec.ts` 5 项：服务器名推断；`tests/mcp-tokens.spec.ts` 5 项：工具 token 估算；删
`tests/claude-import.spec.ts` 11 项：导入功能已按需求移除）、`pnpm run test:harness` **6/25 通过**、
`pnpm run test:metadata` 通过、`pnpm run typecheck` / `pnpm run build` 通过；产物 `lib/index.mjs` = `2771BA61…`、
`lib/client.js` = `4FEC5E73…`。浏览器实测（名册行右侧对齐与上下居中、平面标记芯片、页签全宽、新增弹窗一个落点
下拉、全局不可写时的灰项与原因、必填 `*` 与自动命名、工具列表 token 与居中 loading、设置页无残留描述、名册无导入
按钮、JSON 校验落在字段标签行且失焦才判、工具页签无加载按钮且进页签即列举）见 [docs/testing.md](../../docs/testing.md)
第十一至十七节。
**2026-12-06 快照（五项修复 + stdio 自动关闭，D36–D40）**：`pnpm run typecheck` 退出码 0、`pnpm test` **38 文件 / 424 项通过**
（新增 `tests/mcp-identity.spec.ts` 4 项、`tests/row-keys.spec.tsx` 6 项（其中 3 项名字键回退用例于 2026-12-07 删除）、`tests/mcp-tool-count.spec.tsx` 3 项、
`tests/mcp-lifecycle.spec.ts` 11 项、`tests/mcp-lifecycle-override.spec.tsx` 7 项、`tests/mcp-loading-preview.spec.tsx` 10 项；
`tests/mcp-pool.spec.ts` 增「stdio auto-close」8 项、`tests/mcp-load.spec.ts` 增「stdio auto-close through the on-demand
tools」4 项）、`pnpm run build` 通过；产物 `lib/index.mjs` = `5592FE94…`（248139 字节）、`lib/client.js` = `F4B1A4FF…`
（242593 字节）。**harness 车道在本机跑不了**：没有源码 checkout（`../../deepseek-harness` 不存在）。用临时配置对已安装的
宿主包跑，结果与未改动的基线（`git archive HEAD` 导出到临时目录）逐文件一致 —— 6 个文件失败 / 1 个通过
（`on-demand-pool` 4/4），共 15 失败 / 12 通过；失败来自环境、不是改动引入，**不能当回归证据**；临时文件已删除。
**当时隔离实例未跑**；后续补测见下面 2026-12-07 快照。明细见
[docs/testing.md](../../docs/testing.md) 的「2026-12-06 五项修复与 stdio 自动关闭」一节。
**2026-12-07 web profile 真实宿主补测**：用户授权使用 web profile 临时安装工作区插件，并临时搬运 desktop 模型配置。
动态插入 + 单台空闲 10 秒：模型首次调用 PID 36648，10.004 秒后退出；不重新加载直接调用启动 PID 36986，10.003 秒后退出；
连续两次调用复用 PID 37341，距末次调用 10.007 秒退出。GUI 已验证预览/应用/刷新保持、默认与单台策略保存、61 项工具内部滚动与名册计数、Agent 说明。
真实浏览器发现 `.panel { display: flex }` 覆盖 `[hidden]`，已加显式隐藏规则并重建验证。
最终 `typecheck`、`pnpm test` **38/421**、`build` 均退出码 0；host 产物仍为 `5592FE94…`（248139 字节），浏览器实测所用 client 为
`D816A2B0…`（242628 字节），最终 client 为 `605C8FF6…`（241579 字节；删去基于错误前提的名字键回退后只跑了单元测试，另在真实浏览器确认三个页面能正常渲染，未重做交互实测）。web 配置已按备份逐字节恢复，插件链接与测试行移除、后台实例与浏览器关闭；
两条测试会话仅归档，仍在共享会话存储；pnpm 内部校验时间戳未恢复。不是完全独立的 DSH_HOME。
观察到一次重启后短暂拉起宿主原生客户端（约 432 ms），原因未定位，不宣称所有启动路径零拉起。
真实 lazy、即用即停、常驻、HTTP、全部加载对照及改名保存未实测，harness 车道问题仍在；详见 testing.md 新节。
**2026-12-07 设置页布局统一（D41）**：`pnpm run typecheck` 退出码 0、`pnpm test` **38 文件 / 423 项通过**（`tests/mcp-loading-preview.spec.tsx` 12 项：新增左右结构 1 项、「点选全部加载即隐藏、还原即恢复、两项设置都未写入」1 项），`pnpm run build` 通过；产物 `lib/index.mjs` 仍为 `5592FE94…`（248139 字节），`lib/client.js` = `CEAA160B…`（242500 字节）。真实浏览器（web profile 临时链接安装）验证点选「全部加载」后默认方式与秒数框隐藏、点「还原」恢复；未点击「应用」，测试实例的加载方式未变。一次构建失败曾让 `lib/client.js` 短暂缺失，使读产物的 `tests/preset-name.spec.ts` 失败 1 项；重建后连续 20 轮 423 项全过。明细见 testing.md 的 D41 一节。
**2026-12-07 全部加载下隐藏用不上的内容（D42）**：`pnpm run typecheck` 退出码 0、`pnpm test` **38 文件 / 435 项通过**（构建后连续 3 轮相同），`pnpm run build` 通过；产物 `lib/index.mjs` 仍为 `5592FE94…`（248139 字节），`lib/client.js` = `AEA83221…`（244388 字节）。真实浏览器（web profile 临时链接安装）验证：预览「全部加载」时设置页只剩加粗的「MCP 加载方式」与「工具目录缓存」，名册行无描述、搜索只按名称，编辑器无描述/自动关闭、工具列表无勾选框；点「还原」全部恢复；未点「应用」。明细见 testing.md 的 D42 一节。
**2026-12-07 选了即刻保存、读全清单、删「已保存」、关闭方式行（D43–D46）**：`pnpm run typecheck` 退出码 0、`pnpm test` **38 文件 / 442 项通过**（最终构建后又连续两轮相同），`pnpm run build` 通过；产物 `lib/index.mjs` = `BF6F53EC…`（247961 字节），`lib/client.js` = `95E58411…`（238381 字节）。`tests/mcp-loading-preview.spec.tsx` 改名为 `tests/mcp-loading-mode.spec.tsx`（19 项）。真实浏览器（web profile 临时链接安装，实例未重启，宿主半边的「读全」只由自动化测试验证）：点「全部加载」的瞬间分组隐藏、三段禁用并显示「正在保存加载方式……」，约 1.5 秒后恢复可用并弹出「加载方式已保存」，没有任何按钮；点回「动态插入」全部恢复；切换一个开关两次，行内只出现「保存中」后归于空白；「加载与列出」只剩一行；「关闭方式」行名称与说明在左、三段在右，秒数框与说明句依次在下，640/520 宽窗口无横向溢出。测试实例已恢复为动态插入。明细见 testing.md 的 D43–D46 一节。
**2026-12-07 新增默认全局、加载方式后台保存、行描述只读、同字号、目录只报总数（D47–D51）**：`pnpm run typecheck` 退出码 0、`pnpm test` **39 文件 / 455 项通过**（最终产物上又跑一轮相同），`pnpm run build` 通过；产物 `lib/index.mjs` 仍为 `BF6F53EC…`（247961 字节，宿主半边未改），`lib/client.js` = `E1D07011…`（229621 字节）。新增 `tests/settings-controller-loading.spec.ts`（4 项）；`tests/mcp-loading-mode.spec.tsx` 增至 23 项，`tests/mcp-connection-probe.spec.tsx` 增至 25 项，`tests/mcp-catalog-controls.spec.tsx` 改写为只断言两个总数（14 项）。保存耗时实测：切到「全部加载」的保存请求 1800 毫秒才返回而文件约 70 毫秒已写好，切回「动态插入」159 / 86 毫秒——慢在宿主等新方式生效，不在写文件。真实浏览器（web profile 临时链接安装，实例未重启、只刷新页面）：点加载方式后控件立刻显示所点的那一档、从不变灰、没有任何提示；连点「全部加载」「动态插入」最终存的是后者；「新增 MCP」落点为「全局」；点行上的描述打开编辑窗口；「关闭方式」与「空闲多久后关闭（秒）」同为 14px；目录缓存只报「已缓存 2 台服务器 / 94 个工具」。明细见 testing.md 的 D47–D51 一节。
**2026-12-07 跟随默认时秒数框只读（D52）**：`pnpm run typecheck` 退出码 0、`pnpm test` **39 文件 / 456 项通过**（构建后又跑一轮相同），`pnpm run build` 通过；产物 `lib/index.mjs` 仍为 `BF6F53EC…`（247961 字节），`lib/client.js` = `57170EC5…`（230543 字节）。`tests/mcp-lifecycle-override.spec.tsx` 增至 10 项（跟随默认时秒数框禁用、显示默认值并跟着变、点「空闲超时」恢复可改并可保存），`tests/mcp-loading-mode.spec.tsx` 的设置页用例断言秒数框不禁用。真实浏览器：跟随默认时数字灰显 rgb(129,133,140)、外层带原因提示；点「空闲超时」恢复黑字可改；点回再次禁用；点「取消」未保存，设置文件未动。明细见 testing.md 的 D52 一节。
**隔离实例实测通过（最终产物 `121B8C0A…`/`E1B1051A…`）**：`dynamic` 启动后四个 marker 全不存在、进程 0、
stderr 为空；`eager` 对照四台长期存活；多次 `mcp_load` 复用同一条子进程（同一 pid）、末位释放才停；全局行的
开关（形状 A：行写在自己的 Include 文件里）在设置页真正可用，被用户停用的行开关立即显示为关。
**两种全局行形状在这套 fixture 上都是"启动零拉起"**（1 秒间隔采样复测：marker 从未创建、进程 0）；
差别只在插件回调层面 —— 形状 B 的 `mcp-client` `apply` 会被调用一次（`applyCalls === 1`）但**没有留下子进程**，
形状 A 连回调都不发生。**推荐把全局行放在它自己的 file-backed Include 文件里**。**未覆盖**：真实 `npx -y` 冷启动路径、
GUI 里由模型决定的调用路径、`tools/list_changed` 跨会话 resync、活动实例内运行中切换加载模式、活动实例里的 `lazy` 池复用、
`mcp_search` 工具本身、新增/导入/删除行与编辑弹窗「保存」的浏览器实测、用户 Include 的注释保留
—— 明细见 [docs/testing.md](../../docs/testing.md)。旧产物 `9B5D8D19…` / `D498FEC7…` 的读数保留在 testing.md 里作为历史。

**行为验证记录在 [docs/testing.md](../../docs/testing.md)**：harness 回归的覆盖矩阵与结果、隔离实例实测（启动零拉起 /
常驻复用 / `eager` 对照）的读数、复现命令与未覆盖项。改加载、池或闸门行为后按它复跑，并把新结果写回去；
**没跑过的项不要写成已通过**。
**2026-12-07 代码验收后的六条修复（D53）**：`pnpm run typecheck` 退出码 0、`pnpm test` **39 文件 / 461 项通过**，`node --test tests/plugin-metadata.test.mjs` 2 项通过，`pnpm run build` 通过；产物 `lib/index.mjs` = `1535C26C…`（247941 字节，少了未使用的 `optimize` 构造参数），`lib/client.js` = `97EBDFC5…`（231066 字节）。新增 5 项测试（重复名只收一次、清空描述、A→B→A 连点、写入未返回时快照先到、重启用失败保留 claim）；其中 A→B→A 连点与「快照先到」两项先在未修复的代码上确认是红的，其余三项只在修复后跑过。本轮没有真实浏览器复跑：改动全在 jsdom 已覆盖的分支上，页面外观未变。明细见 testing.md 的 D53 一节。
**2026-12-07 刷新覆盖所有服务器、列表跟随、工具页签先读缓存（D55）**：`pnpm run typecheck` 退出码 0、`pnpm test` **39 文件 / 467 项通过**（连跑三轮相同），`node --test tests/plugin-metadata.test.mjs` 2 项通过，`pnpm run build` 通过；产物 `lib/index.mjs` = `15EE43CE…`（250495 字节），`lib/client.js` = `3D329FB7…`（236215 字节）。`tests/mcp-probe.spec.ts` 增至 16 项（本地声明也刷新、远程失败保留旧记录、编辑器读缓存两项），`tests/mcp-connection-probe.spec.tsx` 增至 29 项（打开页签只读缓存、点刷新才连、失败显示真实原因），`tests/mcp-catalog-controls.spec.tsx` 增至 15 项（目录变了通知设置页重读，清空也算）。刷新现在会临时启动本地服务器进程；桌面端 profile 还没换装这一版（待确认）。明细见 testing.md 的 D55 一节。
**2026-12-07 工具搜索改用 BM25（D56）**：`pnpm run typecheck` 退出码 0、`pnpm test` **39 文件 / 479 项通过**（连跑三轮相同），`pnpm run test:metadata` 2 项通过，`pnpm run build` 通过；产物 `lib/index.mjs` = `DFAFC97E…`（257319 字节），`lib/client.js` = `105EB17D…`（237020 字节，多了那份英文停用词表，约 1KB）。`tests/mcp-optimize.spec.ts` 增至 30 项（部分命中、英文按开头匹配且三个字母以下只匹配自身、中文相邻、停用词、全是虚词匹配不到、少见词更值钱），`tests/mcp-load.spec.ts` 增至 50 项（跨服务一起排、加载与搜索同一套匹配、全是虚词什么都不加载）。代码评审实测出并已改掉：英文双向按开头匹配会误命中、全是虚词等同于空查询会加载整台。没有在真实 Harness 实例里做端到端搜索；桌面端 profile 还没换装这一版。明细见 testing.md 的 D56 一节。
**2026-12-07 英文词形归并与搜索模块拆分（D57）**：`pnpm run typecheck` 退出码 0、`pnpm test` **40 文件 / 483 项通过**（连跑三轮相同），`pnpm run test:metadata` 2 项通过，`pnpm run build` 通过；产物 `lib/index.mjs` = `766C76BF…`（259885 字节，多出一行 `import stemmer from "wink-porter2-stemmer"`，库本身不内联），`lib/client.js` = `3D329FB7…`（236215 字节，与加入搜索之前相同：停用词表与词形库都不在浏览器包里）。`tests/mcp-search.spec.ts` 为新文件（搜索测试从 `tests/mcp-optimize.spec.ts` 搬出）19 项（新增按词干匹配、只共享开头的词仍分开、每种拼写都保留开头匹配），`tests/mcp-optimize.spec.ts` 余 14 项，`tests/mcp-load.spec.ts` 增至 51 项（`issues` 加载 `create_issue`）。代码评审实测出并已改掉：按词干归并查询里的不同写法会丢掉一半开头匹配（`log logs` 找不到 `login`），已改为每种拼写各算一个词，392 个查询和上一版产物对比无一丢失。没有在真实 Harness 实例里做端到端搜索；按用户选择本轮不发版，版本号仍是 1.10.0（稍后已发版 1.11.0，见下）。明细见 testing.md 的 D57 一节。
**2026-12-07 发版 1.11.0**：版本号 1.10.0 → 1.11.0，重新构建后产物与 D57 相同（`lib/index.mjs` = `766C76BF…`，`lib/client.js` = `3D329FB7…`）；发版状态上 `pnpm run typecheck` 退出码 0、`pnpm test` **40 文件 / 483 项通过**、`pnpm run test:metadata` 2 项通过。标签 `v1.11.0`。明细见 testing.md 的发版一节。
**2026-12-09 Neon 评审修复**：`pnpm run typecheck` 退出码 0、`pnpm test` **41 文件 / 490 项通过**、`pnpm run test:metadata` 2 项通过、`pnpm run build` 通过；产物 `lib/index.mjs` = `BC132EE2…`（261008 字节），`lib/client.js` = `259C9C74…`（237468 字节）。新增 `tests/remote-surface.spec.ts`（Remote 三处齐静态检查，4 项）；`tests/mcp-pool.spec.ts` 37 项（慢启动不挡别行、两会话同一份清单；删常量假断言）；`tests/mcp-gate.spec.ts` 25 项（同名行两份 hold 各自撤销；发布点与非本仓树两条用例补真）；`tests/mcp-probe.spec.ts` 16 项改读源码；两个落盘 spec 补 `afterAll` 并删掉遗留 3.9GB / 37MB 残留目录。池与闸门有行为改动，`pnpm run test:harness` **未跑**：默认宿主 checkout `../../deepseek-harness` 不存在。客户端四处修复无浏览器复跑。明细见 testing.md 的 Neon 评审一节。
**2026-12-09 发版 1.11.1**：版本号 1.11.0 → 1.11.1，重新构建后产物与前一次逐字节相同（`lib/index.mjs` = `BC132EE2…`，`lib/client.js` = `259C9C74…`，版本号不进产物）；发版状态上 `pnpm run typecheck` 退出码 0、`pnpm test` **41 文件 / 490 项通过**、`pnpm run test:metadata` 2 项通过。标签 `v1.11.1`。明细见 testing.md 的发版一节。
**2026-12-10 包名改回 `dsh-mcp-manager`（D59）**：`pnpm run typecheck` 退出码 0、`pnpm test` **41 文件 / 490 项通过**、`pnpm run test:metadata` 2 项通过、`pnpm run build` 通过；产物 `lib/index.mjs` = `A3AE67EB…`（260888 字节），`lib/client.js` = `407FB1CB…`（237318 字节，`HANDOFF_ID` 随包名更新）。49 个文件替换包名，设置命名空间 `mcp-manager-ui` 与 locale 标题不变。`pnpm run test:harness` 未跑（默认宿主 checkout 不存在）；未发版、未换装 profile。明细见 testing.md 的 D59 一节。
**2026-12-10 发版 1.12.0**：版本号 1.11.1 → 1.12.0（D59 改名），重新构建后产物与前一次逐字节相同（`lib/index.mjs` = `A3AE67EB…`，`lib/client.js` = `407FB1CB…`）；发版状态上 `pnpm run typecheck` 退出码 0、`pnpm test` **41 文件 / 490 项通过**、`pnpm run test:metadata` 2 项通过。标签 `v1.12.0`；desktop、web 两个 profile 换装到新包名（`#v1.12.0`）。明细见 testing.md 的发版一节。
**2026-12-10 动态插入下的主动注册（D60）**：`pnpm run typecheck` 退出码 0、`pnpm test` **43 文件 / 556 项通过**、`pnpm run test:metadata` 2 项通过、`pnpm run build` 通过；产物 `lib/index.mjs` = `45238E37…`（285287 字节），`lib/client.js` = `7285B868…`（243998 字节，浏览器包里没有词形库与挑选逻辑）。新增 `tests/mcp-proactive.spec.ts`（纯挑选，10 项）、`tests/mcp-proactive-runtime.spec.ts`（领取消息即注册、首次调用才连接、只给线索、与 `mcp_load`/`mcp_unload` 并存，43 项），`tests/fiber-publication.spec.ts` 增 1 项（用**真的 Cordis 库**钉下：插件自己在启动期间严格查找自己的服务为空、不带检查的查找可用——主动注册的启动刷新靠这一条），`tests/mcp-catalog-controls.spec.tsx` 增设置行的用例。整条分支经六轮独立审查（前四轮各修一轮，后两轮通过）：第一轮修掉启动时全局行被悄悄跳过、首次连接后没按服务器当前列表校对；第二轮修掉第一轮修法的副作用——宿主按对象身份核对每一步的工具清单，首次连接时全部撤掉重建会让同一步里后面的调用报「工具不存在」——改为只替换变了的；另有窄面板换行规则在构建后够不着容器，改成由声明容器的样式表设开关（`tests/client-css.spec.ts` 增 2 项，自动关闭控件里同样够不着的旧查询列为已知例外、未改）；第三轮撤掉「注册后为空就释放连接」（会挡住随后的 `mcp_load`），开关改设在容器里面的页面上（元素不能按自己的尺寸设样式），「只添加不撤掉」的注册另立 `addNativeTools`（`tests/lazy-carrier.spec.ts` 增 3 项）；第四轮修掉「重新注册被拒的工具仍被 `mcp_load` 报成已加载、且不再重试」——注册被拒后会话只认手里还有的注册（两处失败点共用一条规则，其中一处是分支之前就有的 `mcp_load` 加宽路径），并加强三处「实现坏了也过」的测试；第五轮通过后按它的次要项补了一处计数（注册被拒后「调不了的工具个数」跟着重算）和两处测试收紧；第六轮通过后按它的次要项再收紧两处测试。耗时读数（合成样本 13 台 / 309 个工具，Node v24.22.2）：只做挑选平均 **36.46 毫秒**（最小 35.12、最大 38.91），取线索文字 0.004 毫秒；不含宿主注册工具的开销。**没有做的**：`pnpm run test:harness` 未跑（默认宿主 checkout 不存在）；**没有在真实 Harness 实例里端到端跑过**（未装进任何实例）；新设置行没有在真实浏览器里目测。明细见 [docs/testing.md](../../docs/testing.md) 的 D60 一节。
**2026-12-10 发版 1.13.0**：版本号 1.12.0 → 1.13.0（D60 主动注册，新增功能、向后兼容），重新构建后产物与前一次逐字节相同（`lib/index.mjs` = `45238E37…`（285287 字节），`lib/client.js` = `7285B868…`（243998 字节））；改完版本号复跑 `pnpm run typecheck` 退出码 0、`pnpm test` **43 文件 / 556 项通过**、`pnpm run test:metadata` 2 项通过。带注释的标签 `v1.13.0` 指向发版提交。**没有换装**：日常 profile 未升级到 1.13.0。明细见 testing.md 的「发版 1.13.0」一节。
**2026-12-11 工具目录的两处自动刷新（D61）**：三步提交。第 1 步（`12b0642`，保存配置后页面在后台读一次工具列表）之后 `pnpm test` **43 文件 / 574 项通过**，产物 `lib/index.mjs` 仍为 `45238E37…`（285287 字节，宿主半边未改），`lib/client.js` = `B3FEE5D7…`（247971 字节）；第 2 步（`e813283`，池内原子认领与重启进行中的回收）之后 **43 文件 / 579 项通过**，`tests/mcp-pool.spec.ts` 增至 42 项，`lib/index.mjs` = `397042C9…`（287080 字节）；第 3 步（服务器启动或重启时刷新这一台的目录，并把各会话同步到新连接）在最终状态上：`pnpm run typecheck` 退出码 0、`pnpm test` **43 文件 / 608 项通过**、`pnpm run test:metadata` 2 项通过、`pnpm run build` 通过；产物 `lib/index.mjs` = `20F61FD7…`（291537 字节），`lib/client.js` 仍为 `B3FEE5D7…`（247971 字节）。`tests/mcp-connection-probe.spec.tsx` 增至 38 项、`tests/mcp-tool-count.spec.tsx` 增至 11 项、`tests/mcp-catalog-controls.spec.tsx` 增至 21 项、`tests/mcp-proactive-runtime.spec.ts` 增至 68 项（新增「a server that slept and was started again」25 项；先红后绿，无实现时 28 失败 / 95 通过）、`tests/mcp-load.spec.ts` 增至 55 项。池与加载行为有改动，`pnpm run test:harness` **未跑**（默认宿主 checkout `../../deepseek-harness` 不存在）。三步都**没有在真实 Harness 实例或真实浏览器里跑过**；重启那一组用的是假时钟。明细见 [docs/testing.md](../../docs/testing.md) 的 D61 一节。
**2026-12-11 Neon 代码审查后的修复（D61 补充）**：`mcp_load` 等待期（`pool.acquire` 与 `resolveAdapter`）被销毁时不再写目录、不再注册工具、认领释放恰好一次；自动刷新每台服务器十分钟内最多一次（三处自动写入共用一个 `remember` 辅助函数与 `McpCatalog.freshForAutoRefresh`，服务器声明过期优先，显式刷新 / 测试连接 / 清空不受限），页面保存后改为 `cached && recent` 才跳过（`ReadMcpToolsCacheResult` 加 `recent`）。先红后绿：销毁两项在无实现时 2 项失败（加载居然成功），实现后两个 spec 文件 125 项全过；窗口与 `recent` 相关的 6 项先失败（4 项缺方法、即用即停多写一次、页面不重读），实现后 4 个 spec 文件 153 项全过。最终 `pnpm run typecheck` 退出码 0、`pnpm test` **43 文件 / 616 项通过**、`pnpm run test:metadata` 2 项通过、`pnpm run build` 通过；产物 `lib/index.mjs` = `A3FCF559…`（293033 字节），`lib/client.js` = `F9BC82AA…`（248009 字节）。`pnpm run test:harness` 未跑（宿主 checkout 不存在），也没有在真实宿主实例或浏览器里跑过。明细见 [docs/testing.md](../../docs/testing.md) 的「Neon 代码审查后的修复」一节。
**2026-12-11 Neon 定向复核后的绑定修复（D61 补充二）**：十分钟窗口内跳过写入时仍用 `McpCatalog.bind(key, config)` 把 rowKey 绑到那条记录（保存后的列举与 `restore` 写记录都不带 rowKey，不补绑定则 `list_changed` / 断连时的 `invalidate` 清不掉旧目录）。先红后绿：`pnpm vitest run tests/mcp-load.spec.ts -t "no load has bound"` 无实现时 2 失败 / 56 跳过（都 `expected 1 to be +0`），实现后该文件 58 项全过。最终 `pnpm run typecheck` 退出码 0、`pnpm test` **43 文件 / 618 项通过**、`pnpm run test:metadata` 2 项通过、`pnpm run build` 通过；产物 `lib/index.mjs` = `115A9DE9…`（293790 字节），`lib/client.js` 仍为 `F9BC82AA…`（248009 字节）。`pnpm run test:harness` 未跑（宿主 checkout 不存在），也没有在真实宿主实例或浏览器里跑过。明细见 [docs/testing.md](../../docs/testing.md) 的「绑定修复」一节。
**2026-12-14 显式加载后查找和读取资源（D64 资源部分，工单 02）**：`pnpm run typecheck` 退出码 0、`pnpm test` **47 文件 / 681 项通过**（合并工单 01 之前的本分支读数）、`pnpm run test:metadata` 2 项通过、`pnpm run build` 通过（重跑逐字节一致）；产物 `lib/index.mjs` = `1923c6ca…`（310575 字节），`lib/client.js` = `580d085d…`（257177 字节；在工作树 `dsh-mcp-manager-wt-02` 里构建，类名哈希与 `\0dsh-css:` 区段路径随构建目录变化，不是主 checkout 的规范产物）。新增 `tests/mcp-resources.spec.ts` 17 项，`tests/mcp-pool.spec.ts` 增「resource requests」3 项。先红后绿：`src/` 回到基线时新测试 18 失败 / 56 通过。`pnpm run test:harness` 没进入测试（无宿主 checkout，配置加载即报错、退出码 1），真实宿主实例里对照 `eager` 的端到端未跑。合并工单 01（`ec49c53`）后复跑：`pnpm test` **48 文件 / 704 项通过**，`lib/index.mjs` = `827689d9…`（316023 字节），`lib/client.js` 仍为 `580d085d…`。明细见 [docs/testing.md](../../docs/testing.md) 的 D64 一节。
**2026-12-15 代码审查后的五条修复（D64 补充）**：`pnpm run typecheck` 退出码 0、`pnpm test` **48 文件 / 742 项通过**（在 `9173bc8` 的 736 项上新增 6 项：`tests/mcp-proactive-runtime.spec.ts` 增至 97 项——首连失败的资源读取不带走本行凭据、主动注册路径按行的 `maxInstructionBytes` 拒绝首连、指令段注册被拒时主动注册不留视图；`tests/mcp-resources.spec.ts` 增至 18 项——指令段注册被拒时 `mcp_load` 报错、无视图、无资源登记、claim 已释放；`tests/mcp-instructions.spec.ts` 增至 26 项——`mcp_search` 冷索引按行的上限拒绝；`tests/mcp-probe.spec.ts` 增至 19 项——设置页刷新按行的上限拒绝）、`pnpm run test:metadata` 2 项通过、`pnpm run build` 通过；产物 `lib/index.mjs` = `5ae2b9e5…`（324558 字节），`lib/client.js` 未改、仍为 `580d085d…`（在工作树里重建只得到类名哈希与 `\0dsh-css:` 区段路径的噪声，已恢复为集成分支提交的那一份）。六项新测试都先红后绿（在未修复的 `src/` 上各自失败）。`pnpm run test:harness` 未跑（无宿主 checkout）；没有在真实 Harness 实例或浏览器里跑过。
**2026-12-15 复审回归修复（D64 补充二）**：`e3231ad` 给主动注册加的回滚留了一条回归——同一步主动命中多台服务、会话此前没有视图时，第一台的指令段注册被拒，回滚把会话的视图 Map 从 `views` 里删掉，循环里后续的服务却仍写进循环外缓存的旧 Map：工具、段落、资源登记都注册了，却不在 `views` 里（业务调用与读资源报 no longer loaded、`mcp_unload` 为 `released: false`、会话结束不回收）。修法只有一处：`registerProactiveMatchesSync` 每台服务读一次 `viewsFor(agent.id)`。先红后绿：`tests/mcp-proactive-runtime.spec.ts` 新增 2 项（第一台被拒 / 第二台被拒；夹具 `refuseSections` 加按段落名拒绝的函数形式），无实现时 **1 失败 / 1 通过**（第二台被拒是对照），实现后通过。`pnpm run typecheck` 退出码 0、`pnpm test` **48 文件 / 744 项通过**、`pnpm run test:metadata` 2 项通过、`pnpm run build` 通过（重建两次逐字节一致）；产物 `lib/index.mjs` = `98c3048b…`（324559 字节），`lib/client.js` 未改、仍为 `580d085d…`（工作树里重建后已恢复为集成分支提交的那一份）。`pnpm run test:harness` 未跑（无宿主 checkout）；没有在真实 Harness 实例或浏览器里跑过。明细见 [docs/testing.md](../../docs/testing.md) 的「代码审查后的五条修复补记，与复审发现的回滚回归修复」一节。
**2026-12-17 名册工具数（D65）**：`pnpm run typecheck` 通过，`pnpm test` **48 文件 / 753 项通过**，`pnpm run test:metadata` 2 项通过。两次 `pnpm run build` 产物一致，`lib/index.mjs` = `51a98e6f…`（330561 字节），`lib/client.js` = `172d5283…`（257159 字节）。覆盖过期记录报数、重读写入并保留到卸载后、十分钟内更新变化、清空后复用等。`test:harness` 和真实设置页未验证。详见 `docs/testing.md`。
