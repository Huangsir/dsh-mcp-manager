---
description: "dsh-mcp-manager 的行为验证记录：harness 真实组合回归的运行方式、覆盖矩阵与结果，以及隔离实例实测的读数、复现命令与未覆盖项。"
kind: "package-reference"
---

# 行为验证记录

本页回答一个问题：**「启动零拉起、按需拉起、宿主级常驻复用」这些结论各自被什么证据支持、怎么复现。**
设计取舍见 [design-decisions.md](design-decisions.md)（D5、D16），实现契约见 [AGENTS.md](../AGENTS.md)。
**没跑过的结论不写成本页的结论**；失败、未覆盖与受阻项如实保留。

本页结果的日期与环境：**2026-10-15**，Windows，Node ≥22.18，插件为本仓工作树构建的 `lib/`。
隔离实例用 npm 发布版 **`@deepseek-ai/dsh@0.2.0-rc.2`**（`npm view @deepseek-ai/dsh dist-tags` 当时
`latest` = `next` = `0.2.0-rc.2`）。

## 一、Harness 真实组合回归（已通过，5 文件 / 22 项）

`npm run test:harness` 先重建 `lib/`，再用仓库根的 `vitest.harness.config.ts` 跑
`tests/**/*.harness.spec.ts`。它需要一份与当前插件匹配的 Harness **源码**检出（该检出本身没有
`node_modules`，所有 `@deepseek-ai/*` 都经其 `tsconfig.base.json` 的 `paths` 别名解析到 `src`）：

```powershell
cd dsh-mcp-manager
$env:DSH_HARNESS_ROOT='C:\02-codespace\DeepSeek\deepseekharness'
npm run test:harness
```

等价写法（配置读 `process.env.DSH_HARNESS_ROOT`）：`DSH_HARNESS_ROOT=<path> npm run test:harness`。
未指定时默认宿主位置为 `../../deepseek-harness`。

**当前结果：5 个文件 / 22 项全部通过。** 同批检查：`npm test` 13 文件 / **121** 项通过，
`npm run typecheck` 通过。

> **合并说明（2026-10-16）**：本文出现的产物哈希（`E1B1051A…` 等）都是**合并 UI 规范收敛与「MCP 优化」设置页之前**
> 在 main 侧测得的历史读数，保留作为当时的依据。合并后的当前工作树产物是 `lib/index.mjs` = `121B8C0A…`、
> `lib/client.js` = `1D0FC432…`；同批结果为 `npm test` **21 文件 / 219 项**、`npm run test:harness` **6/25**、
> `npm run test:metadata` 通过、`npm run typecheck` 与 `npm run build` 通过、
> `_team/audit-ui-standard.mjs dsh-mcp-manager` **0 项**。下面的协议与复现命令不变。
>
> **再合并说明（2026-10-16 晚些）**：同一天又把两条 `settings.section` 注册合并成**一页两页签**，名册页重排；
> 当前产物是 `lib/client.js` = `B7A9BEEA…`，`npm test` **21 文件 / 228 项**。这一轮的环境、读数、缺口与截图
> 见**第六节**；上面文字里提到的 `mcp.plane.global.eager`、`needsPreset`、独立「MCP 优化」页都是**该轮之前**的形态。

### 测试夹具

`tests/fixtures/mcp-client-fixture.ts` 是 `@deepseek-ai/dsh-mcp-client` 的可控替身：
`apply` 计数对应真实插件里 spawn 子进程的那一步；`createMcpToolDefinition` 记录每个定义是用哪个 ctx 造的。
`on-demand-pool.harness.spec.ts` 里的连接计数来自池的 `open`。
`zero-launch.harness.spec.ts` 挂的是**构建产物** `lib/index.mjs`（与 `plugin-startup.harness.spec.ts` 相同），
经 Loader `Entry` 装载。

### 覆盖矩阵

| 验收目标 | spec / 用例 | 断言 |
|---|---|---|
| 行在本插件 `apply` 之前就已建好时也不 import 插件（挂载前拦截的直接证据） | `tests/mcp-gate.spec.ts` > `pre-mount hold (rows built before the plugin applied)` | 标记后 Loader 的 `update` 直接返回、`init` 从未调用、`fiber` 为 undefined；非本插件的行与 `eager` 下立即还原遮蔽 |
| `dynamic` 挂载 preset 时 `mcp-client` 的 `apply` **从未执行**（启动零拉起的直接证据） | `zero-launch` > `never runs the mcp-client callback for a preset row held under dynamic` | 等 `gateState().suppressed` 含 `preset:standard:test-server` 后 `applyCalls === 0` |
| 同一份声明在 `eager` 下正常挂载（证明计数器确实能观测挂载） | `zero-launch` > `mounts the same declaration exactly once under eager` | `applyCalls === 1` 且 `suppressed` 不含该行 |
| 声明重建（一次设置写入 = 一次 preset 重挂）也不 spawn | `zero-launch` > `re-mounts a rebuilt declaration without activating the held row` | 重建前后 `applyCalls` 均为 0 |
| **全局行**同样不被 import（`dynamic`/`lazy`），`eager` 下照常挂载，切回 `eager` 撤销拦截；**组合已挂载的行由 late hold 接管** | `global-zero-launch.harness.spec.ts`（5 项） | 全局 Include 子树里的 `mcp-client` 行在非 `eager` 模式下回调 0 次且 `disabled` 仍读声明；`eager` 下挂载；`mcp_load` 能按需拉起被 hold 的行；「本插件 import 之前就被组合挂载」的行被 late hold（先遮蔽再 `fiber.dispose()`），切回 `eager` 后连同文件一起完好 |
| 会话 `mcp_load` 恰好连接 1 次 | `on-demand-pool` > `opens one connection for the first session and reuses it for a second` | `opened === 1`、`applyCalls === 0`、返回工具名 `mcp__test-server__echo`、`hidden === 0` |
| 第二个会话再 load 同一台仍为 1 次（常驻复用直接证据） | 同上 | 第二个会话 load 后 `opened` 仍为 1；两个会话各得一代注册，且定义是用各自会话的 ctx 造的 |
| 第一个会话销毁后连接仍存活；最后一个引用释放才关闭 | `on-demand-pool` > `keeps the connection after the loading session ends and closes it on the last release` | 销毁 A 后 `closed === 0`、A 的注册被撤销而 B 的保留；B `mcp_unload` 得 `{released:true, stopped:true}` 且 `closed === 1` |
| `mcp_unload` 只释放调用方那个会话的引用 | `on-demand-pool` > `releases only the calling session's claim and reports the server as still in use` | A 释放得 `{released:true, stopped:false}`、`closed === 0`，B 仍能经共享连接调通工具 |
| 切回 `eager` 后行能正常挂载（恢复路径，不是闩锁） | `on-demand-pool` > `mounts the row under eager and mounts it again after suppression` | `dynamic` 下 `rowEntry().disabled === true`、`applyCalls === 0`、`stateFor = {allowed:true, suppressed:true}`；切 `eager` + reconcile 后 `disabled === false`、`applyCalls === 1`、`stateFor = {allowed:true, suppressed:false}` |

**边界条件**：`zero-launch` 的
`holds a row that was declared before the plugin activated, after one activation` 覆盖唯一会留下一次真实启动的
顺序 —— 行的 entry 在本插件被 Loader 导入**之前**就已创建（挂载前拦截路径，见 design-decisions.md D5）。
真实 profile 里 `mcp-manager` 行声明在 preset 之前（bundle 层补丁即如此），所以正常启动与声明重建都满足零拉起。

**它证明了什么、没证明什么**：这些用例跑在真实 Loader / registry / scope 上，且 `zero-launch` 挂的是构建产物，
足以证明「抑制让 `mcp-client` 的 `apply` 不被执行」「同一台服务器的跨会话复用只开一次连接」「引用计数在最后一个
引用时才关闭」在**框架层**成立；它**不**覆盖真实宿主的进程表、真实 `npx` 冷启动与 GUI 会话路径 —— 那一层由下面的
隔离实例实测覆盖。

### 运行环境修复（不是被测行为）

Harness 源码检出没有自己的 `node_modules`，Vite 无法从它解析裸 `semver`，CJS 入口以伪造的无扩展名 id 加载并报
`Cannot find module './internal/re'`，收集阶段整体失败。`tests/fixtures/semver-esm.ts` 用 `createRequire`
从**本包**加载真实包，`vitest.harness.config.ts` 用 `resolve.alias` 把裸 `semver` 指过去。
这是测试环境适配，不是产物代码。

### 本轮未覆盖

1. **真实插件层的运行中模式切换**（设置从 `dynamic` 改到 `eager` 的端到端流程）：harness 拿不到被 Cordis 解析后的
   volatile settings；恢复路径由 `on-demand-pool` 在真实 gate + Loader 上覆盖，真实实例侧归下面的隔离实测一节。
2. **`lazy` 模式的池复用**（`proxy` 载体按会话保留 `tools`/`hidden`）与 `tools/list_changed` 的跨会话 resync：
   单元层已覆盖（`tests/mcp-pool.spec.ts`、`tests/lazy-carrier.spec.ts`），harness 层本轮没有。

## 二、隔离实例实测（已通过，2026-10-15）

> ⚠️ **本节所有读数都来自合并前的产物**：第一轮（preset 平面）绑 `7A37D75C…`；第二轮全局平面分 2a `140B228B…`、
> 2b `9572ADC1…`、2c `611F4678…`、**2d `9B5D8D19…`**。两条线合并后的产物是 `D498FEC7…`，
> 它的全量复测在**第四节**；本节保留原样作为历史记录，**不要把这里的结论平移到新产物上**。

这一节是**真实宿主上的端到端观察**：真实 `npx` 启动的 Web 实例、真实 Cordis Loader、真实子进程、真实
`mcp_load` / `mcp_unload` 返回值。它补上第一节之外的那一层 —— 进程表、`npx` 启动、以及插件在完整组合里的行为。

隔离规则（与仓库 `AGENTS.md`「Harness Web 测试实例隔离」一致）：独立 `DSH_HOME`、显式随机高位端口、
`--no-open`；**不动日常实例**（端口 59495、`~/.dsh`）。测试结束只停止本次创建的进程：停止前先用监听端口反查
PID，核对命令行确实是本场景启动的 `dsh ... web --port <port>` 才终止。

```powershell
# 1) 装本仓（link 安装，重建 lib/ 后重启即生效，无需重装）
$env:DSH_HOME='C:\02-codespace\DeepSeek\.scratch\harness-tests\mcp-lazy-20261015-222208-05869b\dsh-home'
npx --yes @deepseek-ai/dsh@0.2.0-rc.2 plugin --profile web add C:\02-codespace\DeepSeek\dsh-mcp-manager

# 2) 场景（端口每次随机取一个未被监听的高位端口；脚本只停自己启动的进程）
.\scripts\run-scenario.ps1 -Scenario D6-final2 -Port <p> -PatchFile .\scenarios\patch-L1-ondemand.yml `
  -StartupObserveSeconds 45 -StartupSampleIntervalSeconds 9 -ResetMarkers
.\scripts\run-scenario.ps1 -Scenario E4-final2 -Port <p> -PatchFile .\scenarios\patch-E2-eager.yml `
  -StartupObserveSeconds 30 -StartupSampleIntervalSeconds 10 -ResetMarkers
.\scripts\run-scenario.ps1 -Scenario L8-final2 -Port <p> -PatchFile .\scenarios\patch-L1-ondemand.yml `
  -PlanFile .\scenarios\plan-L4.json -StartupObserveSeconds 8 -StartupSampleIntervalSeconds 4 -ResetMarkers
```

### 环境与产物绑定

| 项 | 值 |
|---|---|
| 宿主 | npm 发布版 `@deepseek-ai/dsh@0.2.0-rc.2`（当时 `dist-tags` 的 `latest` = `next` = `0.2.0-rc.2`） |
| `DSH_HOME` | `.scratch/harness-tests/mcp-lazy-20261015-222208-05869b/dsh-home`（profile 名 `web`，模板 `dsh-web-app`） |
| Node | v24.12.0 |
| 第一轮产物（preset 平面） | `lib/index.mjs` = `7A37D75CC85C5A125494A0A62EE5898DF3E374BCCDF780669FCF49CC629D4BB0`（145670 字节，mtime 22:48:22）；`lib/client.js` = `79129457B67B5218BF5DEF248AE84E75641007554FA4D5C21033C6DC779E0A0C` |
| 第二轮产物（全局平面，2a） | `lib/index.mjs` = `140B228B8F464846B0F13933A65CD5CDBDEEA19B466FAE7AC8E542DF6BECF701`（150661 字节，mtime 23:33:06）；`lib/client.js` = `E3B9086BAFB2358B029329544EB8F556E849A121B286445356745FFEB33D3530` |
| 第二轮产物（全局平面，2b） | `lib/index.mjs` = `9572ADC193D9EDD8D23A372AE49420AF29F241B1B17968AA06E9F938A622C61C`（152883 字节，mtime 23:49:45）；`lib/client.js` 仍是上一个哈希（未重建） |
| 第二轮产物（全局平面，2c） | `lib/index.mjs` = `611F4678916D56AF06D263F82B73F14314790FD4DC9460378A72E6B5FF4AD6BD`（154516 字节，mtime 23:58:07）；`lib/client.js` = `CF47E7B1315AABC18ED918C224D00869772EB39B5D0C039FA0785D13626E3689` |
| 第二轮产物（全局平面，2d 最终） | `lib/index.mjs` = `9B5D8D19D22401F52AAC69E2A5646FE65FB1D72EC57B808EF05800D2A6092548`（157102 字节，mtime 00:10:11）；`lib/client.js` = `CF47E7B1315AABC18ED918C224D00869772EB39B5D0C039FA0785D13626E3689` |
| 本节主要读数 | 第一轮（preset 平面）：`D6-final2`、`E4-final2`、`L8-final2`；第二轮 2a：`D7-global-zero-launch`、`E5-global-eager`、`L9-global-reuse`、`L10-contrast`；第二轮 2b：`D8-global-zero-launch`、`L11-global-reuse`、`L12-globalpatch-reuse`、`E6-global-eager`；第二轮 2c：`D9-global-zero-launch`、`L13-global-reuse`、`L14-globalpatch-reuse`、`E7-global-eager`；第二轮 2d（最终）：`D10-global-zero-launch`、`L15-global-reuse`、`L16-globalpatch-reuse`、`E8-global-eager` |
| 收敛过程中的产物 | `22AADE6ADF836EB6…`（与最终产物仅注释差异、行为相同；`D5`/`E3`/`L7` 跑在它上面）、`33845FBEF53A46CE…`、`CEC6CA8036CEF874…`、`72C70F983A0A39C1…`、`B0C0246531A2B934…`、未改动基线 `39662C0C…`（v1.3.0 发布版） |

`lib/` 在本轮收敛过程中重建过多次，所以**每次运行的产物哈希都写进 `evidence/run-<scenario>.meta.json` 的
`libIndexSha256`**；本文所有读数都绑定到具体哈希，没有哈希的读数不作为结论。上表最后一行是复现时的对照锚点。

### 观察方法

fixture 是 `fixtures/fixture-mcp.mjs`（纯 Node stdlib，无依赖）：被 spawn 时**立刻**把一行 JSON 追加到自己
`--marker <path>` 指定的文件（`event: "spawn"` + pid + 时间 + argv），随后实现最小 MCP stdio 协议
（`initialize` / `initialized` / `tools/list` 返回 2 个工具 / `tools/call` / `ping`），并在 `stdin` 结束与进程退出时
各追加一行。因此 **marker 文件是子进程真实启动与停止的原始记录**，不依赖插件的任何自述。

子进程计数用命令行匹配，而不是按端口或进程名：

```powershell
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*fixture-mcp.mjs*' }
```

场景组合固定为：`mcp-manager` 行给 `loading`，一个 `@deepseek-ai/dsh-agent-preset` 声明的 preset 里放 2 台
fixture MCP（`fixture-a` / `fixture-b`，preset 平面），另有一个只在测试 profile 里挂的最小自动化入口
`driver/t5-driver.mjs`，它用 harness 自己的服务驱动真实工具调用。**第二轮另加了全局平面**：一条用户拥有的
`cordis:include` 文件里放 2 台全局 fixture（`gfixture-a` / `gfixture-b`，marker `marker-global-{a,b}.jsonl`），
详见下面「全局平面」小节。

- `agents.create({ sessionId, meta: { agentPreset }, setup: (agentCtx) => agentPresets.mount(agentCtx, id) })`
  开**真实会话**（与会话控制器同款入组方式）；
- `tools.execute({ name: 'mcp_load' | 'mcp_unload', arguments, agent })` 走**真实工具执行路径**；
- 每一步之间用 ack 文件停住，让 Windows 侧在两个会话操作之间采样 marker 与进程数。

**这条触发路径没有模型参与**（隔离 `DSH_HOME` 里没有凭据，也不应复制日常凭据）：它绕开"模型决定调用"
这一层，直接驱动 `mcp_load`/`mcp_unload` 的处理器。未覆盖项见本节末尾。

### 启动零拉起

最终产物（`7A37D75C…`）上，`loading: dynamic` + 2 台 fixture，启动后观察 **45 秒**：

| 场景 | 端口 / hostPid | 采样 | marker-a / marker-b | 存活 fixture 进程 |
|---|---|---|---|---|
| `D6-final2`（**最终产物**） | 44648 / 43032 | 5 点，T+3s…T+41s | **均 `exists=false`**（文件从未创建） | 全程 `0` |
| `D5-final`（`22AADE6A…`） | 43620 / 17884 | 5 点，T+4s…T+41s | **均 `exists=false`** | 全程 `0` |
| `D4-zero-launch`（`33845FBE…`） | 40524 / 45344 | 9 点，T+3s…T+46s | **均 `exists=false`** | 全程 `0` |

实例 stderr 里**没有任何 `mcp-manager:` 行**（三个场景均如此）；除了一条与本插件无关的宿主告警
`directory-picker-auto: failed to load @deepseek-ai/dsh-host-directory-picker-native` 之外没有其它输出。
认证后的页面为 200 且标题 `DeepSeek Harness`（基线场景实测，端口 42265）。

**对照：未改动基线（v1.3.0 发布版 `39662C0C…`）在同一组合下启动即拉起。** 两台 fixture 各产生 2 条 spawn /
8 行，随后被事后摘行杀掉、无存活进程；`T+30s` 与 `T+90s` 两次读数一致，说明这是启动期的固定行为而非抖动。
**这正是本次改动要消除的行为，也是"零拉起"这条结论的反证基线。**

### 按需拉起与宿主级常驻复用

最终产物（`7A37D75C…`）上，`L8-final2`（端口 39607 / hostPid 43072）按 17 步计划驱动两个真实会话：

| gate | marker-a spawn 行数 | 存活 fixture 进程数 | 该步动作 |
|---|---|---|---|
| `boot-settled` | 0 | 0 | 启动后静置 —— 零拉起 |
| `after-load-a-1` | **1** | **1** | 会话 A 首次 `mcp_load(fixture-a)` |
| `after-load-a-2` | 1 | 1 | **同会话**再次 `mcp_load` |
| `after-load-b-1` | 1 | 1 | **新会话 B** `mcp_load` 同一台 ★ |
| `after-unload-a` | 1 | 1 | A 释放，B 仍持有 |
| `after-unload-b` | 1 | **0** | B 释放（最后一个引用） |
| `after-dispose` / `final` | 1 | 0 | 两个会话销毁 |

- 三次 load 的返回里，服务端自述工具 `mcp__fixture-a__fixture_info` **三次都报同一个 pid `33644`**
  （`driver-L8-final2.jsonl`），即跨会话拿到的是**同一个子进程**、同一条连接。
- marker 全文只有 **1 条 spawn**（`33644`，ppid = 本实例 hostPid），共 6 行：
  `spawn → initialize → initialized → tools/list → stdin-end → exit`；`stdin-end` 出现在 `unload-b` 之后，
  证明进程活到最后一个引用释放才停。
- **marker-b 文件从未创建** —— 只 load 了 `fixture-a`，另一台没有被顺带拉起。
- 同一个读数在另外两轮上重复出现：`L7-final`（`22AADE6A…`，端口 34651 / hostPid 47716，pid `38052`）与
  `L6-reuse`（`33845FBE…`，端口 42442 / hostPid 34280，pid `31624`），逐点读数见各自的 `samples-*.jsonl`，
  `mcp_load` 返回值全文见各自的 `driver-*.jsonl`。
- driver 的 `probe` 步同时确认了作用域链路：驱动会话的 `composedPreset = t5-fixture`，插件名册里两行都是
  `enabled = true` / `fiberPhase = held`（即"被抑制但仍允许加载"），说明抑制没有把行从按需可用集合里去掉。

**`mcp_unload` 的三分支逐条命中**（返回 `value` 字段，直接取自 `driver-*.jsonl`）：

| 情形 | 返回 | 同批的进程数 |
|---|---|---|
| 还有别的会话在用 | `{"released":true,"stopped":false}`，文案 `…it stays running for the sessions still using it.` | 仍为 1 |
| 本会话释放且无人再用 | `{"released":true,"stopped":true}`，文案 `…no session is using it any more, so it stopped.` | 变 0 |
| 本会话根本没加载过 | `{"released":false,"stopped":false}`，文案 `MCP server "…" was not loaded for this session.` | 不变 |

### 对照组：观察方法本身能看见 spawn

| 场景（`eager`） | 产物 | 结果 |
|---|---|---|
| `E4-final2`（**最终产物**） | `7A37D75C…` | 两台各 2 条 spawn / 6 行，**2 个进程存活**（pid 24724=a、34280=b），30 秒内 3 个采样点稳定 |
| `E3-final` | `22AADE6A…` | 同上：2 条 spawn / 6 行，2 个进程（pid 728=a、46708=b）稳定 |
| `E2-eager` | `33845FBEF53A46CE` | 同上：2 条 spawn / 6 行，2 个进程（pid 47172=a、21500=b）稳定 |
| `E0-eager`（未改动基线） | `39662C0C…` | 两台各 2 条 spawn / 6 行，**2 个进程存活且 T+150s 稳定** |

`eager` 组**不因抑制改动而回归**：行照常挂载并长期存活。同时它证明观测链路有效 —— 同一条 marker/进程计数
路径在 `eager` 下看得见 spawn，在 `dynamic` 下（最终产物）看不到，两组差异是行为差异而不是观测失灵。

### 两个校准常数（避免后人误判"spawn 行数"）

1. **插件自己的按需连接 = 1 次连接 / 1 次 spawn / 4 行握手前段**
   （`spawn → initialize → initialized → tools/list`）。`mcp_load` 走的是插件内 `connectLazy`（MCP SDK 直连），
   抓包可见它**不做** `server/discover` 探测。
2. **harness `mcp-client` 挂载的行 = 1 次连接 / 2 次 spawn**。`@modelcontextprotocol/client` v2.0.0 连接时先用
   `server/discover` 探测（新 wire 2026-07-28），fixture 按旧协议回 `-32601` 后，SDK **丢弃该进程**再 spawn 一个
   走 legacy `initialize`。所以 `eager` 组的"每台 2 条 spawn"是这条路径的特征，不是普适常数。

结论：**"启动零拉起"的判据是"marker 文件不存在"，不是"spawn 行数 = 0"**。反过来，使用 harness 挂载路径时
"1 次连接 = 2 条 spawn 行 + 1 个存活进程"。

### 边界与注意事项

- **常驻是宿主进程生命周期内的**：连接活到最后一个会话释放引用、提交了不同的加载模式、或插件卸载为止。
  **不跨宿主重启** —— 宿主重启后没有任何连接存在，直到下一次 `mcp_load`；而"启动与声明重建永不 spawn"是
  **无条件**的，与之前是否加载过无关。
- **`mcp_load` 按 entry id（叶子 id）识别行，不是配置里的 `serverName`。** 两者必须一致，否则会得到
  `unknown or disabled MCP server "<名字>"`，即使设置页名册里那一行显示为已启用。实测踩过：把 entry id 写成
  `t5-fixture-a` 而 `serverName` 写 `fixture-a` 时三次 load 全部失败；改成二者一致后立刻通过。
  这与设置页、名册的键口径一致（全局行更是由 id 决定名字），属**使用注意事项**而非缺陷。
- 观测到的一条宿主告警（`directory-picker-auto` 缺 native 模块）与加载行为无关，已如实记录在
  `instance-*.err.log`，不要把它读成插件问题。

### 本轮未覆盖 / 受阻

1. **真实 GUI 里的模型路径**：从"在 Web 会话里让模型调用 `mcp_load`"这条端到端链路**没有跑**。隔离
   `DSH_HOME` 没有凭据（也不应复制日常凭据），而本机 harness 检出没有 `node_modules`，源码宿主线不可用；
   因此按需触发改用测试 profile 内的最小自动化入口，经 harness 的工具执行路径调用真实 `mcp_load`/`mcp_unload`。
   处理器、池、注册与引用计数都在真实宿主里跑过，**未覆盖的是"模型如何决定调用"这一层**。
2. **真实实例上的运行中模式切换**（设置里把 `dynamic` 改成 `eager` 而不重启）：本轮只做了两次独立启动的
   对照（`dynamic` / `eager` 各一次）。恢复路径由第一节的 `on-demand-pool` harness 用例覆盖，实例侧未做。
3. **`lazy` 模式在真实实例里的池复用**与 `tools/list_changed` 的跨会话 resync：单元层已覆盖，
   实例侧本轮未跑。
4. **`npx -y` 冷启动耗时**：fixture 用直接 `node` 调用（刻意如此，避免把 `npx -y` 的 7.5–23 秒算进观察），
   所以本页不含冷启动时长对比。**同一原因还留下一条形状 B 的未测项**：真实 `npx -y` 服务器下 late hold 是否会有
   可观测的瞬时子进程没有实测（`node` 直调的 fixture 上两种形状都是零拉起，见 2d）。
5. **形状 A 的 GUI 写入路径**：设置页把全局行写进"它自己的 file-backed Include 文件"这条通道（`globalWritable=false`
   时按钮禁用、`true` 时 root anchor 会被宿主自己重写）本轮只在名册读取侧观察过，没有在 GUI 里走完整写入。

### 全局平面（第二轮：全局行纳入零拉起与按需加载）

本节按产物分两段：**2a**（`140B228B…`）记录一次失败与它的根因，**2b**（`9572ADC1…`）是修复后的复跑结果。
两段的 fixture 都是 preset 2 台（`fixture-a` / `fixture-b`）+ 全局 2 台（`gfixture-a` / `gfixture-b`，
marker 为 `marker-global-{a,b}.jsonl`），所以每个场景同时观察**两个平面、四个 marker**。

**先记一条宿主事实（第一轮之后踩到的）**：`$DSH_HOME/profiles/<name>/cordis.yml` **不是**用户可编辑的全局行文件 ——
`dsh` 每次启动都会把它重写回空模板（`prepareProfile` 的注释写明 "the root is always rewritten"，因为它只是 Loader 用来
锚定 `baseUrl` 的 include 根）。第一次尝试把全局行写进这个文件，跑完一次 `--dump-config` 就被还原成 223 字节的模板。
**全局行只能来自别处**，本节因此测了两种形状（见 2b 的表）。

#### 2a（`140B228B…`）：零拉起通过，按需加载失败

`lib/client.js` = `E3B9086BAFB2358B029329544EB8F556E849A121B286445356745FFEB33D3530`（与 2b 相同，见下）。
形状：profile 补丁里插入一条 `cordis:include` 行指向用户文件 `profiles/web/global-entries.yml`，全局 fixture 写在那里。

| 项 | 场景（端口 / hostPid） | 结果 |
|---|---|---|
| G1 全局零拉起 | `D7-global-zero-launch`（39176 / 32956，`dynamic`，45 秒 / 5 个采样点） | **通过**：`a`/`b`/`ga`/`gb` 四个 marker 全部 `exists=false`，存活 fixture 进程全程 0，stderr 无 `mcp-manager:` 行 |
| G2 全局按需加载 | `L10-contrast`（44997 / 49180，`dynamic`，**同一实例内**对照） | **未通过**：preset 行 `mcp_load(fixture-a)` 成功（2 个工具、1 条 spawn、1 个进程）；全局行 `mcp_load(gfixture-a)` 报 `unknown or disabled MCP server "gfixture-a"`，marker 不增、进程不增 |
| G3 `eager` 对照 | `E5-global-eager`（43867 / 32116，`eager`，24 秒） | **通过**：四台全部 spawn 并长期存活（4 个进程、各 2 条 spawn），证明该 Include 确实被组合加载、观测方法能看见全局行的 spawn |
| G4 不写回声明 | 上面四个场景全部跑完之后 | **通过**：`global-entries.yml` **逐字节一致**（1247 字节，sha256 `383DB967D6DC88F60128CDD6AD0991873A92A85955B946790B43067B845384E2`） |

**G2 的根因（当时读数）**：`dynamic` 下名册把全局行报成 `{"entryId":"gfixture-a","enabled":false,"fiberPhase":null}`，
`eager` 下报 `enabled: true` / `active`。即**抑制为让全局行不预加载而打的 `disabled`，被按需加载与名册读成了"用户禁用"**
（preset 行不受影响：它们的 `enabled` 取声明、live 只提供相位）。这条已由实现侧按"读声明 `entry.options.disabled !== true`"
修掉，2b 复跑确认修复生效。

#### 2b（`9572ADC1…`）：`enabled` 读取已修；两种全局行形状各只对一半

产物：`lib/index.mjs` = `9572ADC193D9EDD8D23A372AE49420AF29F241B1B17968AA06E9F938A622C61C`（152883 字节，mtime 23:49:45）。

| 形状 | 全局行的家 | file-backed Include 数 | 全局零拉起 | `mcp_load` + 跨会话复用 | 不写回声明 |
|---|---|---|---|---|---|
| **A** | 用户 Include 文件（补丁插 `cordis:include` 行） | 2 | ✅ `D8`（40249 / 33900，45 秒 / 5 点）：四个 marker 全不存在、进程 0、**stderr 为空** | ❌ `L11`（33746 / 37572）：三次 load 全报 `global MCP authoring requires exactly one file-backed Include` | ✅ `global-entries.yml` 仍逐字节一致（`383DB967…`） |
| **B** | profile 补丁顶层 `insert` 行 | 1 | ❌ `L12`（43946 / 24852）：`ga`/`gb` **启动即挂载**，各 2 条 spawn、2 个进程全程存活 | ✅ 三次 load 都成功、同一个 pid `11816`；`unload` 得 `{released:true,stopped:false}` → `{released:true,stopped:true}` | ✅ `cordis.patch.yml` 与场景文件逐字节一致，root anchor 仍 223 字节模板 |

- **修复确认（2a 的 G2）**：形状 A 下名册现在报 `{"entryId":"gfixture-a","enabled":true,"fiberPhase":"held"}` ——
  `enabled` 取声明、`held` 标记正确（2a 是 `enabled:false`）；preset 行仍是 `True/held`。
- **形状 B 的额外读数**：`mcp_load` 成功时开出的是**第二条连接**（池里的 pid `11816`），与组合已挂载的 `43140` 并存 ——
  同一台服务器在「组合挂载 + 按需加载」同时成立时有**两个进程**，`unload` 只停池那一条（进程 3 → 2）。
- **形状 B 未通过的项**：`dynamic` 下 profile 补丁里的全局行**没有被 hold**（名册报 `fiberPhase:"active"`），
  说明挂载前拦截只命中了 Include 子树里的行，补丁顶层插入的行不在其内。
- **结论**：目前**没有任何一种形状同时满足「启动零拉起」与「可按需加载」** —— 形状 A 零拉起但加载被单 Include 契约拒绝，
  形状 B 能加载但启动就挂载。需要实现侧先定哪种形状是产品目标（尤其：补丁声明的全局行该不该也 hold、
  以及为什么 `mcp_load` 需要"恰好一个 Include"才能描述一行已经拿到的 entry），再挑一种复跑。
- **重复行仍在**：形状 A 每台 4 条（3 条裸 id + 1 条限定 id，共 8 条），形状 B 每台 2 条（1 裸 + 1 限定，共 4 条）。
  与 2a 的"3 裸 + 1 限定"相比裸 id 从 3 降到 1，但**每台仍有重复**，设置页若直接渲染会看到重复行。
- **`lib/client.js` 未重建**：2b 给的哈希与 2a 完全相同（`E3B9086B…`），过期注释
  `* loading, while global rows are always mounted and ignore the loading mode` **仍在产物里**（`grep "always mounted"` = 1 处）；
  用户可见文案（`mcp.plane.global.eager`）在 2a 时就已就位。
- **`eager` 回归**：`E6`（36208 / 24280，24 秒）四台全部 spawn 并长期存活（4 个进程）✅ —— 抑制改动没有回归 `eager` 挂载。

**2b 的未覆盖**：全局平面的真实 GUI 渲染（名册 → 设置页）、GUI 里由模型触发的 `mcp_load`、以及设置页**写回**全局行的
写入路径（形状 A 的 `globalWritable=false`；形状 B 为 `true`，但 root anchor 会被宿主自己重写，写入路径本轮未测）。

#### 2c（`611F4678…`）：两个"顺带"到位了，两个主症状换了形态

产物：`lib/index.mjs` = `611F4678916D56AF06D263F82B73F14314790FD4DC9460378A72E6B5FF4AD6BD`（154516 字节，mtime 23:58:07）
＋ `lib/client.js` = `CF47E7B1315AABC18ED918C224D00869772EB39B5D0C039FA0785D13626E3689`（**这次真的重建了**：
`always mounted` 与「全局行全部加载」在产物里各 **0** 处）。

| 项 | 场景（端口 / hostPid） | 结果 |
|---|---|---|
| 形状 A 零拉起 | `D9`（32303 / 33076，45 秒 / 5 点） | ✅ 四个 marker 全不存在、进程 0、stderr 空 |
| 形状 A 按需加载 | `L13`（42388 / 37076） | ❌ 三次 load 全报 **`the row id occurs more than once`**（新错误，取代 2b 的单 Include 契约错误） |
| 形状 A `globalWritable` | `L13` 名册 | `false` ✅ 与实现侧预期一致（两个 file-backed Include 定不出唯一写入目标） |
| 形状 B 零拉起 | `L14`（42747 / 42484，12 秒 / 3 点） | ❌ **仍然启动即挂载**：`ga`/`gb` 各 2 条 spawn、2 个进程全程存活；名册两条都报 `active`（不是 `held`） |
| 形状 B 加载 | `L14` | ✅ 三次 load 同一 pid `49436`；`unload` `{true,false}` → `{true,true}` |
| 形状 B 两进程并存 | `L14` | ❌ 仍在：组合挂载的 `41252` 与池里的 `49436` 同时活着，`unload` 只停池那条 |
| `eager` 对照 | `E7`（33850 / 31188，24 秒） | ✅ 四台全部 spawn 并长期存活（4 个进程） |
| 不写回声明 | 全部场景之后 | ✅ `global-entries.yml` 逐字节一致（1247 B，`383DB967…`）；`cordis.patch.yml` 与场景文件一致；root anchor 仍 223 B 模板 |

**关键读数：每台全局行在 `loader.entries()` 里出现两次，而且两份的读数不一致。**

- 形状 A：`gfixture-a:True/held | gfixture-b:True/held | include:t5-global-include:gfixture-a:False/ | include:t5-global-include:gfixture-b:False/`
  —— 裸 id 那份走"读声明"（`True/held`），限定 id 那份仍读到被遮蔽的实例 getter（`False`）。**两次枚举都指向同一行**，
  于是新的 `liveGlobalEntry` 逐子树查找时命中两条 → `the row id occurs more than once`。
- 形状 B：`gfixture-a:True/active | gfixture-b:True/active | include:gfixture-a:True/active | include:gfixture-b:True/active`
  —— 两份都 `active`，说明**补丁声明的全局行一份都没被 hold**，所以启动仍会挂载。
- 去重进展：形状 A 从 2b 的 8 条降到 4 条（每台 3 裸 → 1 裸），但**限定 id 那份仍在**；形状 B 仍是 4 条。

**2c 的下一步（实现侧）**：`liveGlobalEntry` 需要与名册同样的 `leafId` 去重（并且两份读数要统一走"读声明"）；
补丁声明/根层的全局行仍未被 hold，需要确认 `globalRows()` 的新根层扫描是否真的覆盖了这类 entry 的 `update` 拦截。

#### 2d（`9B5D8D19…`，最终产物）：两种形状全部通过

产物：`lib/index.mjs` = `9B5D8D19D22401F52AAC69E2A5646FE65FB1D72EC57B808EF05800D2A6092548`（157102 字节，mtime 00:10:11）；
`lib/client.js` = `CF47E7B1315AABC18ED918C224D00869772EB39B5D0C039FA0785D13626E3689`
（产物里 `always mounted` 与「全局行全部加载」各 0 处）。

| 项 | 场景（端口 / hostPid） | 结果 |
|---|---|---|
| 形状 A 零拉起 | `D10`（39233 / 45556，45 秒 / 5 点） | ✅ 四个 marker 全不存在、进程 0、**stderr 为空** |
| 形状 A 名册 | `L15`（37422 / 50524） | ✅ **每台 1 条**：`gfixture-a:True/held | gfixture-b:True/held`（2c 是 4 条）；`globalWritable=false` |
| 形状 A 按需加载 | `L15` | ✅ 三次 load 全部成功、**同一个 pid `48380`**（`the row id occurs more than once` 已消失）；时间线 `boot 0/0 → load-a-1 1/1 → load-a-2 1/1 → load-b-1(新会话) 1/1 → unload-a 1/1 → unload-b 1/0`；marker-ga 恰 1 条 spawn，marker-gb 从未创建 |
| 形状 A `unload` | `L15` | ✅ `{released:true,stopped:false}`（B 还持有）→ `{released:true,stopped:true}`（末位释放） |
| 形状 B 启动 | `L16`（42327 / 12956，14 秒 / 4 点）+ 1 秒扫描 `B1`（33869 / 37336，10 秒 / 8 点） | ✅ 四个 marker 在 T+4s（扫描里是 T+5s）起就**不存在**、进程 0 —— **两种形状都是"启动零拉起"**（见下） |
| 形状 B 名册 | `L16` | ✅ 每台 1 条 `True/held`（2c 是两份都 `active`）；`globalWritable=true` |
| 形状 B 按需加载 | `L16` | ✅ 三次 load 同一个 pid `37712`、走池；`unload` 三分支同上；**"组合挂载 + 池连接两个进程并存"消失**（全程只有池那一个进程） |
| `eager` 对照 | `E8`（39194 / 38940，24 秒） | ✅ 四台全部 spawn 并长期存活（4 个进程、各 2 条 spawn） |
| 不写回声明 | 全部场景之后 | ✅ 三个文件都不变：用户 Include `global-entries.yml` 逐字节一致（1247 B、`383DB967…`）、`cordis.patch.yml` 与场景文件逐字节一致、root anchor 仍 223 B 模板且不含任何 MCP 行 |

**关于形状 B 的"启动拉起一次"——已定论**：实现侧预期它是 `late hold` 的固有代价(`apply` 会执行一次),但**这套实例
观测不到子进程** —— fixture 在 `spawn` 那一刻就写 marker,而形状 B 的四个 marker 文件在 T+4s 起就不存在、进程数 0。
补做的 **1 秒间隔扫描**(`B1-globalpatch-scan`,33869 / 37336,10 秒 / 8 个采样点;对照 `A1-global-scan`,43831 / 22480)
在两种形状下从 T+5s 起每个采样点都是"marker 不存在 + 进程 0",说明 `mcp-client` 的子进程**从未真正起来**(marker 由
子进程自己写,运行期间不会被删)。这与 harness 侧测到的 `applyCalls === 1` 不矛盾(`apply` 被调用 ≠ 子进程已 spawn)。
**正确口径:两种形状在这套 fixture 上都是"启动零拉起";差别只在插件回调层面 —— 形状 B 的 `apply` 被调用一次但不留
子进程,形状 A 连回调都不发生。"形状 B 会多起一个子进程"在真实实例上不成立,不要写进结论。**
**仍未覆盖**:真实 `npx -y` 服务器的冷启动路径(fixture 是直接 `node` 调用,刻意避开 npx 的 7.5–23 秒),
所以"形状 B 在 `npx -y` 下是否会有可观测的瞬时进程"**没有实测**。

**产品口径（本轮结论）**：**两种形状都实测"启动零拉起"**（1 秒采样），功能也都通过；差别只在**插件回调层面**
与"是否存在一个本插件管不到的挂载窗口"。**推荐形状 A** —— 全局行放在**独立的** file-backed Include 文件里,该 Include
作为组合行在本插件之后激活,行在 `apply` 前就被挂载前拦截挡住,**连 `mcp-client` 回调都不发生**。形状 B（行写在组合内:
anchor Include 或 patch 顶层 `insert`)靠 `late hold` 补救:不在本插件 `apply` 之前建好的行没有可拦截的窗口,只能
"挂载后再抑制"(先遮蔽再 `fiber.dispose()`,不写文件)。两种形状在 2d 上**功能都通过**(零拉起读数、名册 1 条、
按需加载与池复用、`unload` 三分支、不写回)。

### 原始证据索引

`evidence/` 下按场景保留（`<scenario>` = `D0-dynamic-baseline`、`E0-eager-control`、`D1-dynamic-fixed`、
`E1-eager-control`、`D2-dynamic-fixed2`、`L1-ondemand-fixed`、`L2-ondemand-presetjoin`、
`P1-probe`、`D3-dynamic-fixed3`、`L3-reuse`、`D4-zero-launch`、`E2-eager`、`L5-global`、`L6-reuse`、
`D5-final`、`E3-final`、`L7-final`、`D6-final2`、`E4-final2`、`L8-final2`、
`D7-global-zero-launch`、`L9-global-reuse`、`E5-global-eager`、`L10-contrast`、
`D8-global-zero-launch`、`L11-global-reuse`、`L12-globalpatch-reuse`、`E6-global-eager`、
`D9-global-zero-launch`、`L13-global-reuse`、`L14-globalpatch-reuse`、`E7-global-eager`、
`D10-global-zero-launch`、`L15-global-reuse`、`L16-globalpatch-reuse`、`E8-global-eager`、
`B1-globalpatch-scan`、`A1-global-scan`）：

| 文件 | 内容 |
|---|---|
| `run-<scenario>.meta.json` | 产物哈希、端口、`DSH_HOME`、patch、是否启用 driver、hostPid |
| `startup-<scenario>.jsonl` | 启动期逐采样点：每个 marker 的行数/spawn 数与存活 fixture 进程 |
| `samples-<scenario>.jsonl` | driver 场景每个 gate 的同样读数 |
| `driver-<scenario>.jsonl` | 每个 `mcp_load`/`mcp_unload`/`probe` 的完整返回（含工具列表、`fixture_info` 的 pid 与名册） |
| `instance-<scenario>.log` / `.err.log` | 实例 stdout / stderr |
| `marker-ondemand-a.jsonl` = `archive/marker-L8-a.jsonl` | 最后一次运行（`L8-final2`）那一刻的 marker 原文：1 条 spawn + 握手 + stdin-end/exit |
| `marker-dynamic-{a,b}.jsonl`、`marker-eager-{a,b}.jsonl` | 未改动基线的 `dynamic` 与 `eager` 两组 marker 原文 |
| `archive/marker-E4-{a,b}.jsonl`、`archive/marker-L8-a.jsonl` | 第一轮最终产物上对照组与复用组的 marker 原文；`D6` **没有** marker 文件，这正是"零拉起"的证据本身 |
| `marker-global-{a,b}.jsonl` | 第二轮全局 fixture 的 marker：`D7`（零拉起）后**不存在**，`E5`（对照组）后存在（各 2 条 spawn / 6 行）。这两个文件按场景复用同一路径、每次运行前删除，所以持久记录以 `startup-D7-global-zero-launch.jsonl`（`exists=false`）与 `startup-E5-global-eager.jsonl`（2 条 spawn / 6 行、4 个存活进程）为准 |
| `include-baseline/` | 全局平面用的 `global-entries.yml` 在写入后（`as-written`）与全部场景跑完后（`after-runs`）的副本 + 哈希清单，用于"不写回"的逐字节断言；形状 B 的补丁文件同样与场景文件逐字节比对（`cordis.patch.yml`、root anchor 223 字节模板） |
| `patch-*.yml`、`scenarios/plan-*.json` | 每个场景实际使用的 profile 补丁与 driver 计划 |

两点如实说明：① 早期基线用后台任务运行（`pwsh-144`/`pwsh-166`），后来的场景改由 `run-scenario.ps1` 前台运行，
所以"后台任务 id"只有前两组有，其余以 `run-*.meta.json` 里的 `hostPid` 为准；② marker 文件按场景复用同一路径，
每次运行前会删除，因此**只有最后一次运行的 marker 原文**留在顶层路径上，更早的场景以 `startup-*.jsonl` /
`samples-*.jsonl` / `driver-*.jsonl` 里的逐点读数与 pid 为准（它们是同一批观察的原始记录，不是事后复述）。

## 三、设置页单列表布局（去平面 tab，2026-10-16）

本节验证**只改客户端**的那次布局改动：删掉「全局 / Agent」两个平面 tab，整页一个列表，全局分组恒定在最前，
Agent 预设改为工具栏下拉。环境与产物：

| 项 | 值 |
|---|---|
| 宿主 | npm 发布版 `@deepseek-ai/dsh@0.2.0-rc.2`，隔离 `DSH_HOME`（`.scratch/harness-tests/mcp-lazy-20261015-222208-05869b/dsh-home`），端口 39513 / 33110 / 37352，`--no-open` |
| 插件产物（首轮） | `lib/client.js` = `0BC9CF451292A68E68EA7B206BBDE4B2BC9AE80BA4F2BDF180F0B29B08073581` |
| 插件产物（复测） | `lib/client.js` = `97F6456A6DD0094356D167DE02844963AD1BF659E5FE0E8426DAAFF570496A3B`（114242 B，mtime 00:36:41）；`lib/index.mjs` = `9B5D8D19D22401F5…`（两次都未变） |
| 浏览器 | Microsoft Edge **155.0.4283.45**（`--headless=new`），经 **CDP** 驱动：`Runtime.evaluate` / `Page.captureScreenshot` / `Emulation.setDeviceMetricsOverride` / `setEmulatedMedia` / `Input.dispatchMouseEvent`（真实指针点击）；本机无 Playwright/Puppeteer |
| 组合 | 形状 B（全局行写在 profile 补丁顶层）→ `globalWritable = true`，所以全局行可编辑；另用一份「声明 `disabled: true` 的行」的组合验证停用态 |
| fixture | 全局 2 台（`gfixture-a` / `gfixture-b`）+ preset `t5-fixture` 2 台（`fixture-a` / `fixture-b`），另有 4 个 0 行的内置预设（`standard` / `ptc` / `minimal` / `cordis`） |
| 原始材料 | `evidence/ui/`（首轮 12 张 + 复测 `v3-*.png` 6 张）、`browser-profile/audit.js`（布局审计）、`scripts/cdp.mjs`（CDP 驱动，支持 `eval`/`shot`/`viewport`/`theme`/`click`/`requests`） |

### 逐项结果（复测产物 `97F6456A…`）

| 验收项 | 结果 |
|---|---|
| 一个列表、无平面 tab | ✅ 设置页内 `[role="tab"]` **恒为 0**（1440/900/760/700/640/601/600/520 各档一致） |
| 全局分组在最前、切预设后仍在 | ✅ 任一档都是 `全局（2）` 在前、`全部 Agent 预设（2）`／`Agent 预设 · <预设名>（n）` 在后 |
| 分组标题与行卡片对齐 | ✅ 每一档 `group.x == row.x`、`group.right == row.right`（内容列宽 476/416/356/336/312/311/291 时都相同），`dx = 0` |
| 元素不重叠 | ✅ 组标题、行卡片两两无重叠（0 处；已排除父子包含关系） |
| **全局分组右侧小字** | ✅ 已按建议改：组标题高度**恒为 18px**（单行），不再随容器增高；`≤760px` 起**隐藏**（`display: none`），`761px` 以上显示。⚠️ 但宽容器下变成 `white-space: nowrap` + `text-overflow: ellipsis`：1440 实测 `clientWidth 497 / scrollWidth 1078`，**约 51/95 个字被省略号截掉**（旧版是换行 3 行、整句可读）——见「观察 2'」 |
| 下拉列出所有已声明预设 | ✅ `全部 Agent 预设（2） │ standard（0） │ ptc（0） │ minimal（0） │ cordis（0） │ T5 Fixture Preset（2）` |
| **选中 0 行预设** | ✅ **已修**（首轮 ❌）：`standard`/`ptc`/`minimal`/`cordis` 四个 0 行预设**逐个选中都稳定不回落**（同步读回 `select.value` 即所选项），组标题随之变 `Agent 预设 · standard（0）` 等，列表显示 2 台全局行 + 空态「还没有 Agent 预设里的 MCP 行」，**新增/导入恢复可用**（`disabled=false`、`title` 清空）；切回「全部 Agent 预设」后两者重新禁用并带回原因 `title` |
| 选中持有行的预设后过滤 | ✅ 选 `t5-fixture` 后组标题变 `Agent 预设 · t5-fixture（2）`、全局分组仍在最前；该预设 agent 行 2 行 |
| 「全部 Agent 预设」下新增/导入禁用 | ✅ 两者 `disabled=true`，`title` = 「先在右侧选一个 Agent 预设，新增的行才知道写到哪里。」 |
| 编辑全局行 → 写入平面 | ✅ 弹窗「配置范围」显示 **`全局`**，无预设下拉，服务器名 `gfixture-a` |
| 编辑 agent 行 → 只读显示预设 | ✅ 弹窗「配置范围」显示 **`预设 · t5-fixture`**，无预设下拉（`select` 数量 0），服务器名 `fixture-a` |
| 全局行不再显示「已禁用」 | ✅ 未被用户停用的行不出现「已禁用」（0 次）、「未配置」0 次（每一档相同）；**用户声明 `disabled: true` 的行仍然照实显示**「已禁用」 |
| 没有重复行 | ✅ 4 行 / 每台 1 行，重名 0 处 |

### 缺陷 1（首轮报，复测已修）：0 行预设列得出来、选不中

首轮根因：下拉的**选项**（`McpSection.tsx:317` 的 `presetChoices`，合并所有已声明预设）与**受控值**的校验
（`McpSection.tsx:300-301` 的 `activePreset`，当时仍走 `mcpAgentFilterOptions()`，而它只返回持有行的预设）来自两个集合，
`<select value={activePreset}>` 受控，于是选了 0 行预设立刻回落。实现侧已把 `activePreset` 的校验改用同一份
`presetChoices`；复测四个 0 行预设全部选得住、空态与按钮状态都正确（见上表）。

### 缺陷 2（已定位：**不是**开关问题，是全局行的写入路径）

> **更正**：本节早先写的"开关点不动、怀疑 React 事件委托"是**错误结论**。开关与 RPC 完全正常；
> 真正的失败发生在 host 侧的全局行写入。下面是定位后的读数与根因。
>
> **后续状态（2026-10-16，产物 `6C7FC6C1…`）**：实现侧据此修了"找哪个 Include"（排除 root anchor + 按行给出
> `writable`/`readOnly` 原因）与全局写入的"行必须在该 Include 文件里"校验 —— **形状 A 的停用方向已实测通过**；
> 但**启用方向暴露出新缺陷**（运行中被停用的行，开关仍显示"已启用"，无法点回去），详见**第五节**。

**现象（更正后的完整版）**：点全局行（`gfixture-a`）的开关 → 客户端**照常发出**
`POST /api/mcpManager/disableMcp`，payload 为
`{"args":{"request":{"target":{"scope":"global"},"entryId":"gfixture-a","disabled":true}}}`（`target.scope` 正确），
host 返回 `mcp/not-found`：**`MCP preset row "gfixture-a" was not found`**；客户端据此弹出 `[role=alert]`
并 `listMcps` 刷新，于是该行看起来"没反应"（行仍是启用、`aria-checked` 仍为 `true`）。

**决定性读数（同一实例、同一次会话，逐条原始值）**：

| 读数 | 全局行 `gfixture-a` | 对照：agent 行 `fixture-a` |
|---|---|---|
| React props key | `__reactProps$bu3qcgcgg8i`（**两个按钮同一个 key → 同一个 React 实例**） | 同左 |
| 开关的 `onClick` 源码 | `()=>{n(!e)}`（即原语的 `onChange(!checked)`，已压缩） | 同左 |
| 「编辑」的 `onClick` 源码 | `() => { setWritePlane("global"); openEdit(server); }`（插件代码未压缩） | `setWritePlane(...)` + `openEdit(server)` |
| 开关上还有哪些 `on*` props | **只有 `onClick`**（无 `onPointerDown`/`onMouseDown`/`onChange`） | 同左 |
| 行 fiber 的 `server` | `{"entryId":"gfixture-a","serverName":"gfixture-a","scope":"global","enabled":true,"fiberPhase":"held"}` | `{"entryId":"fixture-a",…,"scope":"preset","presetId":"t5-fixture",…}` |
| `McpRow` 的 `onToggleDisabled` / `actionsDisabled` | `function` / `false` | `function` / `false` |
| 真实指针点击（composedPath） | `pointerdown` + `click[SPAN>BUTTON#SW>SPAN>DIV>…]` —— **事件到达且冒泡** | 同左 |
| 点击后的网络（带 `--network`） | `POST /api/mcpManager/disableMcp` → `gateState` → `listMcps` | 同左 |
| 结果 | ❌ alert：`MCP preset row "gfixture-a" was not found`，行未变 | ✅ alert：**`已禁用 MCP 服务器`**，并且 profile patch 里 `fixture-a` 真的写上了 `disabled: true` |

**根因**（源码定位，`src/mcp-remote.ts`）：全局目标走
`disable()` 的 global 分支 —— `globalInclude()` → `globalMcpEntry()`（这一步**成功**，行确实活在组合树里）
→ 接着 `writeGlobalOne(include, …, (fileRows) => this.presetMcpRow(fileRows, rowId, target))`
（`mcp-remote.ts:609-613`）。**最后的回调只在 Include 自己的文件行里找这一行**；而本形状（形状 B）的全局行是
**补丁层 insert 出来的**，anchor 文件仍是 223 字节的 `[]` → 找不到 → 由 `presetMcpRow`（`mcp-remote.ts:826`）
抛出 `MCP preset row "…" was not found`（消息里写"preset"也是误导性的：这是全局写入路径）。

**两种形状下全局开关的实际可用性**：形状 A（行在用户 Include 文件里）→ `globalWritable=false`，开关与「编辑」
**在 UI 上就是禁用的**（原因 title：「这个组合没有唯一的文件型 Include…」）；形状 B → 开关可用但写入必然失败。
**也就是说目前没有一种形状能让用户从设置页切换全局行**，而且两种形状给出的反馈形式不同（一个禁用、一个报错）。
agent 行（preset 平面）**完全正常**，写入与回读都对。

**修法（不改 src，供实现侧选）**：
- **A（推荐，最小）**：`disable`/`enable`/`save`/`remove` 的 global 分支在写之前先校验这一行**是否存在于 Include 的文件行里**；
  不在就抛一个 plane 准确的错误（例如 `mcp/read-only`：「该全局行由组合补丁声明，不在 Include 文件里，无法在此切换」），
  并把 `presetMcpRow` 那条消息改成能区分平面的措辞（现在写的是 "preset row"）。
- **B（产品向）**：名册给每行加一个"可写入"标记（行 id 是否出现在该 Include 的文件行里），客户端据此把开关/编辑置灰
  并给出原因 —— 与 `globalWritable` 同源，避免"点得动但必然失败"。
- **C（只改文案）**：最小，但 UI 仍会提供一个永远失败的动作。

### 观察 2（已修，两态实测）

`title` 现在跟随**下一个动作**：启用态（`aria-checked=true`）label 与 title 都是**「禁用」**；用一份声明
`disabled: true` 的组合启动后，该行开关 label 与 title 都是**「启用」**（`aria-checked=false`，行上照实显示「已禁用」）。✅

### 观察 2'（已修，读数）

`≤760px` 隐藏、`≥761px` 显示；组标题高度**恒为 18px**（首轮是 54/72/90/126px）：

| viewport | 2000 | 1440 | 1200 | 900 | 761 | 760 | 700 | 640 | 601 | 600 | 520 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 小字可见 | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| 组标题高 | 18 | 18 | 18 | 18 | 18 | 18 | 18 | 18 | 18 | 18 | 18 |
| 是否截断 | ⚠️ | ⚠️ | ⚠️ | ⚠️ | ⚠️ | — | — | — | — | — | — |

**遗留**：宽容器下 `nowrap + ellipsis` 使整句读不全（1440 实测 497px 容器 / 1078px 文本，约一半字符被省略）。
若希望宽容器也能读完，建议宽容器恢复换行（`white-space: normal`）或缩短该文案。

### 未覆盖

1. **缺陷 2 的修复验证**：根因已定位（全局行写入路径只认 Include 的文件行），但**修法未落地、也未复测**；
   另外没有回归更早的产物确认这条是何时引入的。
2. **保存/写入路径**：只验证"读"的布局与弹窗写入平面的显示，**没有点保存**；agent 行的开关写入是**唯一**验证过的写入
   （它真的把 `disabled: true` 写进了 profile patch，复测后我已从场景文件还原）。
3. **`prefers-reduced-motion` 与真实手机**（软键盘、安全区）：未覆盖。
4. **深色主题**只截了 1440 与 600 两档；其余档位以审计脚本的颜色读数（弹窗 `rgb(44,44,46)`、行 `rgb(35,35,36)`）代替截图。
5. 形状 A（全局行放在独立 Include 文件）下 `globalWritable = false`，全局行的「编辑/禁用」为禁用态
   （`title` = 「这个组合没有唯一的文件型 Include，全局平面没有可写入的文件。」）—— 既有契约、非本次改动。

### 复测截图（`evidence/ui/`）

`v3-mcp-1440x900-light-default.png`、`v3-mcp-1440x900-dark-default.png`、`v3-mcp-1440-zero-row-preset.png`（选中 0 行预设
`cordis` 后的列表与空态）、`v3-mcp-601x900-light.png`、`v3-mcp-520x900-light.png`、`v3-mcp-1440-declared-disabled.png`
（声明停用的行：开关 label/title =「启用」，行显示「已禁用」）。

## 四、合并后产物全量实测（`D498FEC7…`，2026-10-16）

两条线（加载/闸门/池 + 优化）合并后的**独立复跑**。第二节的 2a–2d 绑的是旧 host 产物 `9B5D8D19…`，
本节绑新产物，结论互不替代。

| 项 | 值 |
|---|---|
| 产物 | `lib/index.mjs` = `D498FEC7A9C7A0CA47D44281FCBB0F50E2D1B9B4B02056E4B2CD6A3088B1EE0C`（195411 B）；`lib/client.js` = `AC4714B66F05EBE36CEBB22685AF2D28FB609986C344F35DA2EBDB227A1DD049` |
| 宿主 | npm 发布版 `@deepseek-ai/dsh@0.2.0-rc.2`，隔离 `DSH_HOME`（`.scratch/harness-tests/mcp-lazy-20261015-222208-05869b/dsh-home`），每次显式随机高位端口、`--no-open` |
| 驱动方式 | `scripts/run-scenario.ps1`（起实例 → 采样 marker/进程 → 跑 step-gated driver → 只停自己起的进程）+ `driver/t5-driver.mjs`（真实 `agents.create` + `tools.execute`）；浏览器部分用 Edge 155 headless + CDP |
| fixture 扩展 | `fixtures/fixture-mcp.mjs` 新增 `--tools <n>` 与 `--page-size <n>`；分页**第一页发 `nextCursor: ''`**（空串是合法游标），第二页发索引游标 —— 正是易崩清单第 27 条的形态。默认（不带参数）仍是 2 工具 / 单页，早前场景逐字节可比 |

### 逐项读数

| 验收项 | 场景（端口 / hostPid） | 结果 |
|---|---|---|
| 启动零拉起（形状 A，独立 Include） | `M1-zero-A`（38546 / 548，45 s / 5 点） | ✅ `a/b/ga/gb/opt` **五个 marker 全不存在**、fixture 进程 0、**stderr 为空** |
| 启动零拉起（形状 A，1 秒采样） | `M2-scan-A`（41503 / 33140，12 s / 11 点，T+4…T+16 s） | ✅ 每点都是 marker 不存在 + 进程 0 |
| 启动零拉起（形状 B，写在组合里，1 秒采样） | `M4-scan-B`（31689 / 35568，12 s / 10 点） | ✅ 每点都是 marker 不存在 + 进程 0 —— 形状 B 也没有瞬时 spawn |
| `eager` 对照 | `M5-eager`（33686 / 46904，24 s） | ✅ 四台（a/b/ga/gb）各 2 条 spawn，**4 个进程长期存活**；`opt` 不在该组合里，marker 不存在 |
| 常驻复用（全局行，形状 B） | `M4-scan-B` | ✅ 同会话 2 次 + 新会话 1 次 `mcp_load(gfixture-a)` → **同一个 pid `47628`**；`unload` 得 `{released:true,stopped:false}`（B 仍持有）→ `{released:true,stopped:true}`（末位） |
| 常驻复用（preset 行，形状 A） | `M3-opt`（36079 / 45292） | ✅ 整轮只 **1 条 spawn（pid 16140）**；`load-full`、`load-full-again`、另一会话的 `load-b-pooled` 都是 pid `16140` |
| `mcp_unload` 三分支 | `M3-opt` | ✅ `{released:false,stopped:false}`（该会话没加载过）/ `{released:true,stopped:false}`（别的会话在用）/ `{released:true,stopped:true}`（最后引用，进程随之消失：`processes 1 → 0`） |
| 不写回声明 | 全部场景之后 | ✅ `global-entries.yml`（1247 B，`383DB967…`）与 root anchor `cordis.yml`（223 B，`C300DCF2…`）**逐字节不变**；`cordis.patch.yml` 与最后一次场景的补丁逐字节一致；用户文件里 `disabled:` 出现 0 次 |

### 优化功能（这一轮新增的回归面）

| 验收项 | 读数 |
|---|---|
| 上游空串游标不被丢（易崩 27） | ✅ 分页序列在 `marker-optimize2.jsonl`（已归档 `archive/marker-optimize2.M6M7.jsonl`）里**独立复现 3 次**，每次都是：第 1 页 `cursor=- returned=2 nextCursor=''` → 客户端**确实带着 `cursor=''` 取了第 2 页**（`returned=2 nextCursor='4'`）→ 第 3 页 `cursor='4' returned=1 nextCursor=none`。整台加载拿回**全部 5 个工具**（只有三页都取到才可能） |
| 带 query 与不带 query 走同一条池化连接 | ✅ `M3-opt`：`load-full`(5 工具) 与 `load-query-alpha`(2 工具) 与 `load-tool-one`(1 工具) 全在同一进程 `16140` 上；`M6-narrow` 整轮也只有 1 条 spawn（pid `33732`） |
| `query` 收窄 | ✅ `M6-narrow`（38670 / 24116）**首次**加载即带 `query:'alpha'` → `tools=2 [alpha_one,alpha_two]`、**`loaded=2`**（真收窄，不是分页） |
| 同会话再 `mcp_load` 不带 query | ⚠️ `M6`：仍是 `tools=2 / loaded=2` —— **不会**把已收窄的视图加宽回整台。文档口径是"再给**新 query** 只加宽、永不收窄"，未定义"不带 query 的重载"；实测它保持收窄 |
| 收窄后恢复整台 | ✅ `M7-recover`（42128 / 5736）：`unload`（`{true,true}`）后再 `load` → 回到 `tools=5 / loaded=5`。所以恢复路径是 `mcp_unload` + `mcp_load` |
| `tool` 按名取一个 | ✅ `load-tool-one` → `tools=1 [beta_one]` |
| `limit` 分页 + `nextCursor` | ✅ `load-limit-1` → `tools=1 [echo]`、`nextCursor='o1'`、`loaded=5`（`loaded` 是选中集合，不是页大小） |
| 收窄到空不留视图 | ✅ `load-query-empty`（`query:'zzz-no-match'`）→ `tools=0` 且**不报错**；随后 `load-full-again` 仍拿到 5 个工具，说明没有留下空视图 |
| `namesOnly` | ✅ 默认与显式 `namesOnly:true` 都只返回名称/描述（`schema` 为空），与 `mcp_load` 的默认形态一致 |
| ⚠️ `mcp_load` 自己的 `cursor` 不接受空串 | `load-limit-1-cursor-empty`（`{limit:1, cursor:''}`）→ `isError=true`：`invalid cursor — pass nextCursor from the previous result, or omit it`。它自己发出的游标是非空串（`'o1'`），所以不破坏文档流程；但与易崩 27 所引用的"空串是合法游标"不对称 —— **待定**（要么接受空串，要么在文档里写明插件游标非空） |

### 设置页（合并后 client）

| 项 | 读数 |
|---|---|
| 单列表布局 | ✅ `[role="tab"]` **0** 个；全局分组在最前；4 行 / 每台 1 行（**无重复**）；`group.x == row.x`、`dx=0`、0 处重叠 |
| 噪声标记 | ✅ 「已禁用」0 次、「未配置」0 次（未被用户停用的行） |
| 预设下拉 | ✅ 列出全部已声明预设（含 4 个 0 行的） |
| 新增弹窗预选 | ✅ **已修**：工具栏选 `cordis` → 「新增 MCP」→ 弹窗「Agent 预设」= **`cordis`**（上一轮是 `standard`） |
| 独立「MCP 优化」设置页 | ✅ 导航项 `MCP 优化` 正常渲染：5 个开关（启用工具检索 / 检索时索引未缓存的服务器 / 默认只列工具名与描述 / 列出时带工具注解 / 隐藏声明为破坏性的工具）＋ 3 个数字（每次列出条数 10、单台服务器最多拉取 200、缓存有效期 5 分钟）＋ `刷新` / `清空缓存`（**该入口已于 2026-10-16 合并为「MCP 管理 → 上下文」页签，见第六节**） |
| 行开关（启用/禁用） | ❌（**根因见第三节更正后的「缺陷 2」**）全局行点击后 host 报 `MCP preset row "…" was not found`：开关与 RPC 都正常，失败在全局行的写入路径（只认 Include 的文件行）；**agent 行的开关完全正常**（alert「已禁用 MCP 服务器」，profile patch 里真的写上了 `disabled: true`） |

### 本节未覆盖

1. **真实 `npx -y` 服务器**：所有 fixture 都是直接 `node` 调用，刻意避开 `npx` 的 7.5–23 秒冷启动。
2. **GUI 里由模型决定的调用路径**：`mcp_load`/`mcp_search` 都由 driver 经 `tools.execute` 触发，没有模型参与。
3. **`tools/list_changed` 的跨会话 resync**：fixture 不发该通知，池的 fallback 扇出未实测。
4. **活动实例内运行中切换加载模式**、**`lazy` 模式的池复用**：仍未做（运行中切换会重建注册并释放 claim，值得单独一轮）。
5. **`mcp_search`**：本轮只验证了优化页渲染与 `mcp_load` 的 query/分页；`mcp_search` 工具本身的调用面未跑。
6. **写盘（新增/导入/开关）**：只验证"读"，没有点保存；行开关本身也不可用（上一行）。
7. **`mcp_load` 的空串 cursor**：只记录现象，未判定是缺陷还是待补文档。

## 五、全局行开关修复实测（最终产物 `121B8C0A…` / `E1B1051A…`）—— **已修复，实测通过**

> **本节分两段。** 前半段是**上一产物 `6C7FC6C1…` / `D5E8D7D1…`** 的状态快照（停用方向已修、启用方向不成立），
> **作为这次修复的依据保留**；后半段是**最终产物 `121B8C0A261FF54F2D5F83E3AA961F5F77B2111376BBEDD87F7724F3FD47F9B5` /
> `E1B1051A837A344FB015F164C46FDB67D6EBB79B03497691E1A94D8F72ECA7BB`** 上的复测，四个方向全部通过。

### 第一段（历史）：`6C7FC6C1…` 上的状态快照 —— 停用 ✅ / 启用 ❌

> 产物 `lib/index.mjs` = `6C7FC6C1B7B6D5E8F987C136C7576F4D0B43ED38CE89A71072111D025C2E5DFB`、
> `lib/client.js` = `D5E8D7D1EFC7BADF8F9945AA4CF8C0EAED66EF409E26F461797209EC8D837B2D` 上，
> **停用方向已修好、启用方向不成立**；下面的读数是当时的原始观测。

| 项 | 值 |
|---|---|
| 场景 | 形状 A（用户 Include `global-entries.yml`）＋ 形状 B（行写在 profile 补丁里）各一轮 |
| 实例 | 隔离 `DSH_HOME`、显式随机高位端口（38166 / 36739 / 42478）、`--no-open` |
| 浏览器 | Edge 155 headless + CDP（`--network` 抓包、真实 `Input.dispatchMouseEvent` 指针点击） |
| 驱动片段 | `browser-profile/row-detail.js`（行 fiber 的 `server` + 开关属性）、`row-suppressed.js`（`suppressed`/`pending`）、`switch-locate.js`（rect + `elementFromPoint`）、`read-probe.js`（alert/网络/命中路径） |

#### A. 形状 A：停用方向 ✅ 全绿

| 读数 | 值 |
|---|---|
| 行数据 | `{"entryId":"gfixture-a","scope":"global","enabled":true,"writable":true,"fiberPhase":"held"}` —— **`writable:true`**（本轮修复 A 让形状 A 变可写） |
| 开关 / 编辑 | 都 `disabled=false`，可点（上一产物上它们因 `globalWritable=false` 被禁用） |
| 真实指针点击后的网络 | `POST /api/mcpManager/disableMcp`，payload `{"args":{"request":{"target":{"scope":"global"},"entryId":"gfixture-a","disabled":true}}}` → `gateState` → `listMcps` |
| alert | **「已禁用 MCP 服务器」**（成功的 notice）—— 上一产物的 `MCP preset row "…" was not found` **完全消失** |
| 行渲染 | `gfixture-a 全局 已禁用 编辑`，`server.enabled=false` |
| **用户 Include 文件** | `global-entries.yml` `383DB967D6DC88F6` → **`B3ECD301F0D9B63E`**，内容里 `- id: gfixture-a` 下真的多了 `disabled: true`（副本存 `evidence/final-baseline/global-entries.yml.after-toggle-roundtrip`） |
| **anchor / 补丁层** | root anchor `cordis.yml` 仍 `C300DCF2EBC5F020`（223 B 模板）、`cordis.patch.yml` 未变 —— **逐字节不变** |

#### B. 形状 A：启用方向 ❌ 不成立（当时发现的缺陷 3）

停用成功后，**同一行**出现自相矛盾的读数：

```
row    = 'gfixture-a 全局 已禁用 编辑'                      <- 列表如实显示已禁用
switch = <button role="switch" aria-checked="true"
                aria-label="禁用" title="禁用" disabled=false>   <- 开关仍读作"已启用"
```

- **再点一次**（真实指针）→ 又是 `disabled: true`（幂等 no-op）：文件不变、alert 仍是「已禁用 MCP 服务器」。
  也就是**这一行在界面上再也回不到"启用"**。
- **整页 reload 后依旧**（客户端与名册都重读）：`aria-checked=true`、`label/title=禁用`、`suppressed=true`。
- **判别实验（关键）**：拿**同一个文件**（已含 `disabled: true`）**重启实例**，让该行从启动起就是停用状态 →
  渲染**正确**：`suppressed=false`、`aria-checked=false`、`label/title=「启用」`。
  → **只有"运行中被停用"这条路径坏**；"启动时就停用"是好的。

**根因（定位到行）**

1. 客户端 `src/client/McpSection.tsx:238`：`const allowed = server.enabled !== false || suppressed`，
   开关的 `checked` 取 `allowed`（239 行）。该行此时 `server.enabled === false`，但 `suppressed === true`
   （来自 host `gateState().suppressed`）→ `allowed = false || true = true` → 开关继续显示"已启用"。
   源码注释写明这个标志的本意是"页面跑着比 Host 旧的 bundle 时的兜底"，但现在的写法**无条件压过明确的用户停用**。
2. host 侧状态陈旧：写入 + `Include.refresh()` 之后，`gate.suppressedKeys()`（`src/mcp-gate.ts` 的
   `allowed && !wantMounted`，654/720 行）**仍含这一行**；而 `suppressedEntryIds()`（推 `fiberPhase:'held'` 的那个）
   在两种情形下都含它 —— 所以 `held` 不是判据，**陈旧的 `suppressed` 状态才是**。
3. 名字误导：host 抛的 `MCP preset row "…" was not found` 出现在**全局**写入路径上（`presetMcpRow` 作为
   `writeGlobalOne` 的文件行回调），文案应能区分平面。

**修法方向（两条都做）**

- 客户端一行：`const allowed = server.enabled === false ? false : (server.enabled === true || suppressed)`
  —— 让明确的 `enabled:false` 优先于兜底标志。
- host：声明变化 / `Include.refresh()` 之后清掉该行在 gate `states` 里的 `suppressed`。

**形状 B（预读，正式一轮待下一轮补齐）**：全局行 `{"writable":false,"readOnly":"no-writable-include"}`，
开关与「编辑」**都 `disabled=true`**，tooltip =「这个组合没有你自己可写的文件型 Include，全局行无法从设置页开关或编辑。
请在自己的组合文件里用一个 Include 行声明这些全局行。」——即修法 B1/B2 生效；`mcp/read-only` 的"强行 `el.click()`
绕过"尚未实测（按钮已 `disabled`，点击不会派发）。

#### C. 当时未跑 / 未覆盖

1. **形状 B 的完整验证**：置灰读数已有（见上），但"强行 `el.click()` → host `mcp/read-only` 拒绝"、以及该轮的文件不变断言未跑。
2. **名册每台全局行的实际条数**：本轮只顺带看到 `rows=4 / dupes=0`（2 台全局 + 2 台 agent），
   harness-tests 报的"同一行被列两次"未单独复现或证伪。
3. **回归抽验**（零拉起 1 秒采样、池复用同一 pid、单列表与优化页渲染）本轮未跑。
4. **启用方向的修复验证**：等新产物。

### 第二段（最终产物 `121B8C0A…` / `E1B1051A…`）：四项一轮跑齐，全部通过

| 项 | 值 |
|---|---|
| 产物 | `lib/index.mjs` = `121B8C0A261FF54F2D5F83E3AA961F5F77B2111376BBEDD87F7724F3FD47F9B5`；`lib/client.js` = `E1B1051A837A344FB015F164C46FDB67D6EBB79B03497691E1A94D8F72ECA7BB` |
| 宿主 | npm 发布版 `@deepseek-ai/dsh@0.2.0-rc.2`，隔离 `DSH_HOME`，端口 36652 / 40870 / 36896 / 41156 / 38963 / 38514、`--no-open` |
| 浏览器 | Edge 155 headless + CDP（`--network`、真实指针点击；`scripts/cdp.mjs` 本轮加了"按 URL 选页面目标"，避免扩展标签页抢到首位） |

#### 1. 形状 A 往返 ✅（本轮重点）

| 步骤 | 读数 |
|---|---|
| 起点 | `server={"entryId":"gfixture-a","scope":"global","enabled":true,"writable":true,"fiberPhase":"held"}`；开关 `aria-checked=true`/label「禁用」`disabled=false`；「编辑」可点 |
| 点停用 | `POST /api/mcpManager/disableMcp`，payload `{"args":{"request":{"target":{"scope":"global"},"entryId":"gfixture-a","disabled":true}}}` → `gateState` → `listMcps`；alert **「已禁用 MCP 服务器」** |
| 停用后 | 行 `gfixture-a 全局 已禁用 编辑`；**开关 `aria-checked=false` / label「启用」/ title「启用」**（上一产物坏掉的那条，现在正确了）；用户 Include `383DB967D6DC88F6` → **`B3ECD301F0D9B63E`**，`- id: gfixture-a` 下真的写了 `disabled: true` |
| 点启用 | 同一个 RPC，payload 变成 `"disabled":false`；alert **「已启用 MCP 服务器」** |
| 启用后 | 行回到 `gfixture-a 全局 编辑`；开关 `aria-checked=true`/label「禁用」；用户文件里 `disabled: true` **0 行**（文件 → `FAE9D4DE9A5F324A`） |
| anchor | `cordis.yml` 在**启动前 / 启动后 / 打开设置页后 / 停用后 / 启用后 / 实例停止后**六个时点全部是 `223B`/`C300DCF2EBC5F020` —— **全程逐字节不变** |
| `cordis.patch.yml` | 与被复制进去的场景补丁逐字节一致（此前看到的差异是宿主自己的 `ui-settings-general` 开局提示行，不是本插件） |

**⚠️ 一个需要你知道的副作用（不是本次修复引入）**：全局写入是把 Include 的**行列表序列化回文件**，所以用户文件会被重写 ——
注释被丢掉、引号风格被规范化（`'C:\...'` → `>-` 折叠标量）、启用后两行都留下显式的 `disabled: false`。
`disabled: true` 确实被移除（功能正确），但**文件不会回到逐字节原样**（1247 B → 942 B）。
用户手写在那个文件里的注释会消失；若要保留注释，需要"只改该行的 `disabled` 键"而不是整表序列化。

#### 2. 形状 B：置灰 + host 拒绝 ✅

| 读数 | 值 |
|---|---|
| 行数据 | `{"entryId":"gfixture-a","scope":"global","enabled":true,"writable":false,"readOnly":"no-writable-include","fiberPhase":"held"}` |
| 开关 | **`disabled=true`**，tooltip =「这个组合没有你自己可写的文件型 Include，全局行无法从设置页开关或编辑。请在自己的组合文件里用一个 Include 行声明这些全局行。」 |
| 「编辑」 | 同样 `disabled=true`，同一句原因 |
| 真实指针点击 | 0 个请求（按钮 `disabled`） |
| `el.click()` | 0 个请求 —— **合成点击在 `disabled` 按钮上不派发** |
| `dispatchEvent(new MouseEvent('click'))` | 0 个请求 |
| 去掉 `disabled` 属性后再 `.click()` | 0 个请求（React 按 props 判定禁用，仍不派发） |
| **直接重放 RPC**（`fetch('/api/mcpManager/disableMcp', …)`，仅用于触达 host 守卫） | HTTP 200 + `{"ok":false,"error":{"code":"mcp/read-only","message":"global MCP rows are written through a file-backed Include of your own","details":{"target":{"scope":"global"},"reason":"the composition mounts only the host profile Include, whose file the host regenerates"}}}` ✅ |

即：UI 侧根本发不出这个请求（三重绕过都 0 请求），host 侧也确实以 `mcp/read-only` 拒绝 —— 两侧都成立。
"强行 `el.click()` 会被 host 拒绝"这句要修正为"**合成点击到不了 host；直接重放 RPC 才会看到 `mcp/read-only`**"。

#### 3. 名册每台全局行的条数 ✅ 每台 1 条

- 驱动侧 `listMcps`：`entries(count=2)` = `gfixture-a:True/held | gfixture-b:True/held` —— **每台恰好 1 条**。
- 设置页审计：`rows=4`（2 全局 + 2 agent）、`duplicates=0`。
- harness-tests 报的"同一行被列两次"**在本产物上未复现**；本轮读数与它一致（每台 1 条）。

#### 4. 回归抽验 ✅

- **启动零拉起（形状 A，1 秒采样）**：`R2-zero` 共 11 个采样点（T+4…T+15 s），`a/b/ga/gb/opt` 五个 marker 全部不存在、
  fixture 进程 0、**stderr 为空**。
- **池复用**：`R1-regress` 三次 `mcp_load(gfixture-a)`（同会话两次 + 新会话一次）**同一个 pid `28812`**；
  两次 `mcp_unload` 得 `{released:true,stopped:false}` → `{released:true,stopped:true}`。
- **单列表布局 + 优化页**：设置页 `[role=tab]` 0 个、全局分组在最前、4 行无重复、`dx=0`、无「已禁用」/「未配置」噪声；
  独立「MCP 优化」页渲染正常（5 个开关 + 3 个数字 + `刷新`/`清空缓存`）。截图：
  `evidence/ui/final-B-mcp-1440-light.png`、`evidence/ui/final-B-optimize-1440-light.png`。
  **这两条读数绑的是当时的产物**：后来的合并（2026-10-16，第六节）把优化面收进页内页签、并让渲染了开关的行
  不再重复标「已禁用」，所以 `[role=tab]` 现在是 5 个（页面 2 个 + 加载方式 3 个），"无「已禁用」噪声"仍然成立。

#### 5. 一个未能复现的一次性异常（如实记录）

在**第一段那轮的 R1/R2 之间**，root anchor `cordis.yml` 曾被写成 **46973 B 的完整组合树**（mtime 09:52:49）——
正是"Loader 树写回把带补丁的组合烘进 anchor"的形态。之后我做了四次对照，**都没能复现**：

1. 纯运行（形状 A、dynamic、8 s + 停实例）→ anchor 始终 223 B；
2. 完整往返（启动前 / 启动后 / 开设置页 / 停用 / 启用 / 停实例 六个时点）→ 223 B；
3. 两个实例**并发**共用同一 `DSH_HOME`（起、查、停）→ 223 B；
4. 又一次纯运行 → 223 B。

判断：这是**宿主级的已知形态**（`app-boot` 的注释就写明"Loader 的树写回会把组合烘进这个文件，所以每次启动都把它重写成空模板"），
且该文件**每次启动都会被宿主重写回 223 B 模板**，所以它自愈、不影响用户数据；用户自己的 Include 全程只被"有意点击"改过。
**但它确实违反了"anchor 逐字节不变"这条断言**，因此留在这里等实现侧判断是否需要追。

### 仍未覆盖

1. **真实 `npx -y` 服务器**：fixture 都是直接 `node` 调用，刻意避开 `npx` 的 7.5–23 秒冷启动。
2. **GUI 里由模型决定的调用路径**：`mcp_load`/`mcp_unload` 都由 driver 经 `tools.execute` 触发，没有模型参与。
3. **`tools/list_changed` 跨会话 resync**：fixture 不发该通知。
4. **活动实例内运行中切换加载模式**、**`lazy` 模式的池复用**、**`mcp_search` 工具本身**。
5. **写盘的其他路径**：新增/导入/删除行、以及编辑弹窗的「保存」都没有点过；本轮只验证了行开关（停用/启用）。
6. **用户 Include 的注释保留**：见第 1 项的副作用，未做任何规避。

## 六、两页合并为页内页签（2026-10-16，产物 `B7A9BEEA…`）

> 本节读数绑定产物 `B7A9BEEA…`：当时标题下两个页签叫 `服务器` / `上下文`，加载方式块在名册页签里。
> 2026-10-16 稍后改为 `服务器` / `设置` 并把加载方式移进第二个页签（D24，见第九节），下面这行的字面读数**按当时产物**保留。

上一轮把「MCP 优化」做成独立的第二条 `settings.section`（order 15）。本轮把它并回**一个**设置页的第二个页签，
并把名册页按「先取证再改」重排（页头、两行工具栏、行内描述、状态徽标、筛选、计数口径）。触发是用户反馈：
"MCP 管理插件的页面布局很混乱，且出现两个页面"。环境与产物：

| 项 | 值 |
|---|---|
| 宿主 | npm 发布版 `@deepseek-ai/dsh@0.2.0-rc.2`（= npm `latest`/`next`），隔离 `DSH_HOME` `.scratch/harness-tests/mcp-ui-0.2.0-rc.2-20261016-113243`，端口 53145，`--no-open`，实例 pid 47496（node 41788） |
| 插件产物 | `lib/client.js` = `B7A9BEEA208244B1…`（176271 B）、`lib/index.mjs` = `121B8C0A261FF54F…`（202504 B，本轮未改 host 侧） |
| 组合 | 插件以 `link:` 装进该 profile（`dsh plugin --profile web add <工作树>`），改完源码 `npm run build` 即对页面生效，不需要重装 |
| fixture | 7 行 Agent 预设行（`fixture-alpha/beta/final/final2` + `playwright-mcp` + `yunxiao` + `skillsmp`），**全部由本轮的新增弹窗创建**，用来验证"平面选择进弹窗"这条路径本身；全局平面 0 行、无用户 Include（`globalWritable = false`），正好覆盖"全局那一档不可选" |
| 驱动 | Playwright 1.61.1（`chromium_headless_shell-1228`），`ignoreDefaultArgs: ['--hide-scrollbars']`；脚本与 `report.json` 在 `.scratch/mcp-ui-verify/` |

### 逐项读数

| 验收项 | 结果 |
|---|---|
| 侧栏只有一个 MCP 入口 | ✅ `nav button` 文本里以 `MCP` 开头的**只有 `MCP 管理`**（此前是 `MCP 管理` + `MCP 优化`） |
| 页头与页签 | ✅ `H2 MCP` + 一行 14/22 说明 + `SegmentedTabs`（`服务器` / `上下文`，`aria-selected` 正确切换）；两个 tabpanel 一个渲染、另一个 `hidden` |
| 「新增 MCP」首屏可用 | ✅ 默认视图（全部 Agent 预设）下按钮**不再禁用**；旧实现下 `needsPreset` 让它和「导入」在首屏就是灰的（原因只在 `title` 里，且文案还写着已经不在"右侧"的下拉） |
| 写入平面在弹窗里可选 | ✅ 新增弹窗有「配置范围」下拉：`全局[d]`（该组合没有可写的 fileInclude）+ `Agent 预设*`，原因就地写明；保存按钮**可用** |
| 端到端写入 | ✅ 7 行全部经该弹窗写入 `profiles/web/cordis.patch.yml` 的 `standard` 预设声明（`serverName` / `transport` / `command` / `args` / `env` / `cwd` 落盘正确），名册随即刷新出该行 |
| 描述是内容不是空字段 | ✅ 空描述渲染成「添加描述」；点开变 28px 输入框；输入 90 字时出现「模型只看到前 80 个字符」（常量取自 `src/mcp-inventory.ts`，未复制）；回车保存后行内显示新描述，落盘见 `descriptions: preset:standard:<name>` |
| 状态徽标不再逐行刷 | ✅ 把一行关掉后，行文本里**没有**「已禁用」（开关自己就是状态）；`rowAfterDisable` 与 `rowAfterEnable` 只差开关位置 |
| 计数口径 | ✅ 不筛选时 `7 行 · 已启用 6`；输入 `fixture` 后 `匹配 4 / 共 7 行`（分组标题同步只报本组渲染行数）；输入不存在的名字时两组都显示「没有匹配的服务器」且**不出现**新增按钮 |
| 「上下文」页签 | ✅ 4 组 6 个标题、5 个开关、3 个数字、目录状态独立成块；页签切换后名册内容不在 `innerText` 里（`hidden` 生效，未被自己的 `display: flex` 盖掉） |
| 按字段保存态 | ✅ 独立探针（`probe-savenote.cjs`）：`idle → 保存中`（点击当帧）`→ 已保存`（t+300ms / t+1000ms）`→ idle`（t+2600ms，2.5 秒后自动消失）；无 `role="alert"`，开关值与写入一致 |
| 盒子几何（11 档） | ✅ 320/360/390/430/600/601/760/761/1024/1280/1440：页标题、tabpanel、首行的**左右边界差同时为 0**（见下表）；`documentElement.scrollWidth === clientWidth`，面板 scrollWidth 也未溢出 |
| 浅色 + 深色 | ✅ `colorScheme: dark` 下 `body` 背景 `rgb(21,21,23)`、面板文字 `rgb(249,250,251)`；两套截图见下 |
| 控制台 | ✅ 0 条 `error`/`warning`、0 条 `pageerror` |
| 静态约束 | ✅ `npm run typecheck` 通过；`npm test` **21 文件 / 228 项通过**（含扩到两份样式表的 `tests/client-css.spec.ts`，18 项） |

两次运行（`7073A435…` 与最终 `B7A9BEEA…`）的逐项读数一致；上表与下表是**最终产物**那一轮的读数。

边界读数（内容列，`L/R` 为该元素 border-box 左右缘）：

| 窗口宽 | 设置面板 | 内容列宽 | 页标题 / tabpanel / 首行 | dL | dR |
|---|---|---|---|---|---|
| 320 | 272 | 31 | `(236,267)` 三者相同 | 0 | 0 |
| 390 | 342 | 101 | `(236,337)` | 0 | 0 |
| 601 | 553 | 312 | `(236,548)` | 0 | 0 |
| 760 | 712 | 471 | `(236,707)` | 0 | 0 |
| 1024 | 800 | 559 | `(324,883)` | 0 | 0 |
| 1440 | 800 | 559 | `(532,1091)` | 0 | 0 |

（1024 起内容列 559px 而不是 564px：名册长到出现滚动条后 shell 的 `.options` 让出了 rail。320–761 五档下内容列只有
31–471px，是**宿主设置面板本身**在窄窗口仍保留 188px 左侧导航所致，与本插件无关，本轮未改宿主。）

### 已知缺口（如实保留）

1. **删除行仍不可用**：整个插件只有 新增/编辑/停用/导入，`deleteMcp` 在 `src/`、字典与 Remote 接口里都没有。
   54 行全停用后清不掉，只能一行行关。要做得先加 Host 侧 Remote（全局走 Include 文件重写，preset 走 `configEditor.edit`）。
2. **没有批量启用/停用**：`disableMcp` 是单行接口，批量要新增 `disableMcps`（D12 已经证明逐行循环 = 每个 preset
   全量重启一轮，所以不能在前端循环）。
3. **名册里的描述保存没有反馈**：`updateMcpDescription` 仍是 fire-and-forget（`settings-controller.ts`），
   失败只写控制台。优化页那一面已有按字段的保存态，名册这一面还没有。
4. **窄窗口（≤761px）下设置面板内容列只有 31–471px**：宿主的问题（面板不切单列、导航不收起），本插件只保证
   不横向溢出、按容器断点堆叠；真机软键盘与 `pointer: coarse` 未测。
5. **只测了 6 行**：54 行那种规模下的滚动性能与更长列表未测；`report.json` 里的 `saveNote*` 字段是脚本按行文本
   截 60 字取样，**不能**当保存态证据（有效读数是独立的 `probe-savenote.cjs`）。

### 截图（`.scratch/mcp-ui-verify/`）

`10-mcp-empty-light-1440.png`（空名册 + 两个页签）、`11-add-dialog.png`（配置范围：全局禁用 + 原因）、
`12-after-add.png`（写入后的行）、`13-description-over-budget.png`（80 字预算提示）、`14-filter-empty.png`、
`14b-row-disabled.png`（关掉的行无「已禁用」）、`15-context-tab.png`、`16-save-note.png`、
`20-roster-{1440,760,601,390,320}.png`、`30-roster-dark-1440.png`、`31-context-dark-1440.png`。
README 用的三张图（`docs/images/mcp-settings.png`、`mcp-context.png`、`mcp-editor-import.png`）已用这一轮的产物重拍。

## 七、审查修复轮复跑（2026-10-16，产物 `53FD00C5…` / `9777E8E9…`）—— **两套测试全绿，隔离实例未复跑**

代码审查（1.3.0 之后的 7 个提交）定级的问题在本轮修完要紧项，每组修复后都重跑了两套测试：

1. **catalog 漏传**：`index.ts` 把共享目录交给 `registerMcpTools`（参数改必传），新增回归
   「one catalogue serves every registration generation」（mcp-load.spec）。
2. **超时泄漏子进程**：`connectLazyWithin` 在超时后关闭迟到的 client（search 索引 8s 预算、编辑器列表 30s）；
   新增「closes the client a lost race still produces」与「hands the client over untouched」。
3. **池 claim 竞态**：claim 记号按次计数、`release` 只结算真实 claim、`claim` 拒绝已关闭连接、claim 提前到
   acquire 之后；新增池单测两条与「two parallel loads of one server settle on one view」。
4. **发布点反序**：file-backed 行改走「先遮蔽后处置」（late-hold 同序），新增两条 gate 单测（顺序断言 +
   未识别 entry 不动）。
5. **保存三态**：描述行/工具规则/优化行的保存中-成功-失败三态、失败保留草稿与原因、IME 守卫、
   `setOptimize` 串行化合并写（防丢更新）。
6. **文案口径**：截断提示不再承诺 `query` 能找回截掉的工具（它做不到）；零工具服务器不再误报
   「换个词再搜」；`opt.maxTools.desc` 同步改为如实描述。
7. **UI 规范小项**：禁用态 `opacity:.5;cursor:default` 补齐 select/textarea/checkbox；`.mcpFilterSelect`
   并入 600px 16px 规则。
8. **`tools/list_changed` 重列翻页**：池的重列走 opener 的 `relist`（宿主传 `listAllTools` 游标遍历），
   不再把分页服务器静默缩成第一页，`truncated`/`ttlMs` 随之更新；新增「re-walks every page through the
   opener relist」。

**读数**：`npm run typecheck` 通过；`npm test` **21 文件 / 237 项**全绿（修复前 21/219）；`npm run test:harness`
**6 文件 / 25 项**全绿（真实 Loader）。产物 SHA-256 前 8 位：`lib/index.mjs` `53FD00C5`、`lib/client.js` `9777E8E9`。

**未覆盖（如实）**：隔离实例协议**没有**对新产物复跑——第五节的实测读数仍属于 `121B8C0A…` / `E1B1051A…`
那份产物，README 已按此改写；`settings-controller` 写队列无单测（`@deepseek-ai/dsh-client-store` 的 zustand
依赖在 Node 下解析不到，controller 不能进 Node 测试）；逐行保存三态只做了代码与类型验证，未走浏览器实测；
并发 `mcp_load` 的收敛用单测固定，多会话真并发的进程计数未在隔离实例复测；`mcp_search` 索引仍在 TTL 过期后
为活着的池连接另起一个短命连接（去重已加，走池复用是后续设计项），search 侧命中数被 `maxTools` 截断时
也仍不回报 truncated。

## 名册布局改版：一个平面、按行标注、按卡片编辑（2026-10-16，D22）

本节验证本轮**可见界面**改动：删掉「全局 · N 行」「Agent 预设 · N 行」两个分组标题与预设下拉里的
「全部 Agent 预设」项；列表恒为平铺列表，全局行在前带「全局」标签、预设行以一行小字报预设名；点卡片
本身打开编辑器；有 `env`/`headers` 的行按钮是「密钥」并直接落在编辑器新增的「密钥」页。取舍见
[design-decisions.md](design-decisions.md) 的 D22。

**环境**：npm 发布版宿主 `@deepseek-ai/dsh@0.2.0-rc.2`（当时的 `latest`/`next`），随机高位端口、独立
`DSH_HOME`（`.scratch/harness-tests/mcp-layout-0.2.0-rc.2-a7f3`），插件以 `plugin add <本地目录>`
（pnpm 记为 `link:`，改 `lib/` 后重启实例即生效）装进该 profile；浏览器用 Playwright 驱动的
`chrome-headless-shell` 149.0.7827.55，1440×900 起测，脚本与截图在
`.scratch/mcp-layout-verify/`（`verify.mjs`、`verify-result.json`、`shots/v-*.png`）。夹具在该 profile 的
`cordis.patch.yml`：全局行 `gv-headers`（headers）/`gv-plain`（空 headers）/`gv-stdio-env`（env），
预设 `mcp-verify` 下 `pv-env`（env）/`pv-plain`（空 headers）。验收产物：
`lib/index.mjs` SHA-256 `DAA6878D…`、`lib/client.js` SHA-256 `39F02038…`（**该 client.js 里还含同分支并发提交的
Toast 浮层改动**；本轮浏览器读数的截图即取自这一版，见下表）。

**重要说明（并发提交）**：本轮验收跑在一个**同时有另一个会话在写本仓**的工作树上。15:09 起该会话提交了
`b94cfb5`（目录清理提示）与 `aba3002`（行写入提示，含 `lib/client.js` 重建），期间 `src/client/McpSection.tsx`
于 15:11 被外部重写一次、`lib/` 重建两次；本节读数因此**绑定到上面那对产物指纹**，而不是任何更早的构建。
两次核对：`npm test` 22 文件 / 253 项、`npm run typecheck`、`npm run build` 在提交前全部通过，且 `npm run build`
对当前源码是**幂等**的（重建后 `lib/` 无 diff）。

| 项 | 结果 | 证据 |
| --- | --- | --- |
| 无分组标题 | ✅ | `01` 断言：以「全局/Agent 预设 · N 行」正则扫全对话框段落/标题，命中 **0** 个 |
| 下拉无冗余项 | ✅ | `02a`：`options=["standard","ptc","minimal","cordis","mcp-verify"]`，无「全部 Agent 预设」 |
| 选预设后全局行仍在且被标注 | ✅ | `02b`/`02c`：选 `mcp-verify` 后 5 行 = 3 全局 + 2 预设；3 个全局行含「全局」、2 个预设行不含 |
| 有密钥的行显示「密钥」 | ✅ | `03a`：`{gv-headers:密钥, gv-plain:编辑, gv-stdio-env:密钥, pv-env:密钥, pv-plain:编辑}` |
| 点「密钥」直接落在密钥页 | ✅ | `03c`：页签 `[配置, 密钥, 工具列表]`、可见页为「请求头」、字段 `Authorization=Bearer gv-token`、`X-Verify=layout`；`03c2`：stdio 行可见「环境变量」且 `GV_TOKEN=abc` |
| 点「编辑」落在配置页 | ✅ | `03d`：可见页含「JSON 配置」与 JSON 正文 |
| 点卡片空白处打开编辑器 | ✅ | `04a`：在行内空白坐标真实点击后 `[role=dialog]` 数 > 1（截图 `v-01…`） |
| 点描述文字不打开编辑器 | ✅ | `04b`：点描述按钮后对话框数不变（就地编辑） |
| 点开关不打开编辑器 | ✅ | `04c`：点开关后对话框数不变（该行开关状态随后复位） |
| 无横向溢出 | ✅ | `05-*`：320/360/430/601/760/1024/1440 七档 `documentElement.scrollWidth == clientWidth`，且对话框 `scrollWidth == clientWidth` |
| 深色可读 | ✅ | `05-dark`（1280×900，`colorScheme: dark`）：行卡片底色 `rgb(44,44,46)`、文字 `rgb(249,250,251)`，无溢出 |
| 控制台干净 | ✅ | `06`：无 `console.error` / `pageerror` / `requestfailed` |

**本轮修掉的两个真 bug（都由上面的实测抓到，不是源码推断）**：

1. **全局行的配置没有过到名册**：`McpGlobalRow` 不带 `config`、名册为组合行构造 options 时也只写
   `{id,name}`，于是有 `env`/`headers` 的**全局行**按钮仍是「编辑」（`secretKeys` 恒空），组合全局行的
   「未配置」标记也一起失效。修法：`mcp-gate.ts` 的 `readGlobalRows()` 在行里带上 `entry.options.config`
   （只读、不写不落盘），`mcp-roster.ts` 透传给 `rosterRow`。回归测试：`tests/mcp-roster.spec.ts` 的
   「reports a composed global row's credential field names…」（含「序列化结果不含密钥值」断言）。
2. **「密钥」打开后停在「配置」页**：编辑器常驻挂载（关闭时 `open=false`），`useState(openTab)` 只在首次
   挂载求值，之后点「密钥」不会改页签。修法：在 `open` 的 effect 里 `setTab(openTab)`，并把 `openTab`
   列入依赖。`03c` 复测通过（修复前该断言 FAIL，可见页是「配置」）。

**已知限制（如实）**：窗口 **≤601px** 时宿主设置壳仍保留左侧 188px 导航，面板内只剩约 224px，本插件的
section 被压到约 36px 宽、行卡片被裁切（截图 `shots/v-03-width-360.png`，360×900）。实测
`documentElement.scrollWidth == clientWidth`（无文档级横向溢出），且该压扁来自宿主设置壳自身的窄窗布局
（导航栏不收起）——**本插件未改动宿主设置壳，也未修复该行为**；≤601px 下的可用性属宿主设置壳的已知
缺口，修它需要动宿主而不是本插件。

**未覆盖（如实）**：
- 真机/粗指针（`pointer: coarse`）触摸目标、iOS 软键盘与安全区未测——本轮只跑无头 Chromium 的鼠标事件。
- `prefers-reduced-motion: reduce` 只做代码层保证（`@media` 块关闭 `.mcpRow` 过渡），未在浏览器里录到差值。
- 「密钥」页的**保存**未走通端到端：本轮只验证了字段读取与页签落点，没有点「保存」写回 composition 文件
  （`EditMcpRequest` 的写入路径仍只有单测与类型验证）。
- 空态未取到实测：该 profile 的每个已声明预设都至少有一行，`extra-empty-state` 因此返回 `null`（未验证，
  不是通过）；文案改动只做了单测与类型检查。
- `npm run test:harness` **未在本轮复跑**（本次改动只碰名册/闸门读取与浏览器半边，harness 回归仍以
  D17 的 6 文件 / 25 项读数为准）。
- 滚动条外观未做像素剖面复核（无头截图默认 `--hide-scrollbars`；本轮判定的是盒子测量而非滚动条形状）。

**读数（本轮）**：`npm run typecheck` 通过；`npm test` **22 文件 / 253 项**全绿；`npm run build` 通过，
`lib/index.mjs`、`lib/client.js` 与源码同批提交。

### 追加修复与**定向**复测（2026-10-16 15:17，非全量复跑）

独立验收人在本轮产物上复核出两条交互缺陷，两者都已修复，并用**只针对这两条**的脚本 `verify-keyboard.mjs`
（同一隔离实例、1280×900、无头 Chromium）复测，**没有**重跑上面的全量 22 项：

| 缺陷 | 修法 | 定向读数 |
| --- | --- | --- |
| 卡片是 `div`，Tab 焦点落不到它（验收项 4 的键盘子句曾判未通过） | 卡片加 `tabIndex={0}` 与 Enter/Space 处理；命中判定抽成 `fromRowControl()`，行内控件自己处理按键 | `card-focusable`：`focus()` 后 `activeElement` 就是卡片、`tabindex="0"`；`card-enter-opens`、`card-space-opens` 均 true；`control-enter-does-not-open-card` 为 false（行内控件按 Enter 不会连带打开编辑器） |
| 描述就地编辑时按 Esc 会连带关闭整个设置弹窗 | 描述输入框的 Escape 分支 `stopPropagation()`，只取消草稿 | `escape-cancels-draft-only`：按键前后对话框数都是 1，仍是「设置 / MCP 管理」 |

追加修复后的产物：`lib/index.mjs` SHA-256 `CB726D57…`、`lib/client.js` SHA-256 `E3067B1F…`（MD5 `C7E8637A…`）。
**注意**：上面那张 22 项总表读的是**追加修复前**的产物 `lib/client.js` `39F02038…`；追加修复只碰卡片的键盘
处理、描述框的 Escape 与卡片焦点环，未改动列表结构、筛选、按钮文案或密钥页，但**全量 22 项没有在新产物上
重跑**——按当轮指示只做定向验证。

## 八、连接掉线的感知与恢复（2026-10-16，合并后产物 `444E9B1E…`）—— **单测新增 6 项，两套测试全绿；隔离实例未复跑**

**改动**：池新增「丢失」状态（`PooledConnection.lost`，与「我们自己关掉的」分开）。`LazyClient.onclose`（SDK 的传输结束回调，对我们自己的 `close()` 同样触发）在 `watch` 里接到这条连接自己的 `end(lost)` 闸门；判定为丢失时连接**立刻移出池**、warn 一次、调 `ConnectionOpener.onConnectionLost`，注册侧 `McpToolRegistration.connectionLost` **撤回每个会话对它的视图**，行仍留在按需清单里，所以下次 `mcp_load` 会拉起新进程并注册新的一代工具。设计与被否决方案见 [design-decisions.md](design-decisions.md) D23。

**读数**：

- `npm run typecheck` 通过；
- `npm test` **21 文件 / 243 项**全绿（改动前 21/237，本轮新增 6 项：`tests/mcp-pool.spec.ts` 5 项 + `tests/mcp-load.spec.ts` 1 项）；
- `npm run build` 通过；
- `npm run test:harness` **6 文件 / 25 项全绿**（`zero-launch` 4、`global-zero-launch` 5、`on-demand-pool` 4、`global-authoring` 3、`plugin-startup` 3、`preset-compat` 6）。本轮只给两个 harness spec 的 opener 补了新的必填成员，未改它们的断言。
- **合回 `main` 后在同一棵树上复跑**（该树同时含 D22 名册布局那批改动，上面 21/243 是合并前单独跑在 `b94cfb5` 基线上的读数）：`npm run typecheck` 通过；`npm test` **22 文件 / 259 项**全绿；`npm run test:harness` **6 文件 / 25 项全绿**；`npm run build` **幂等**（重建后 `lib/index.mjs` 无 diff）。本节的产物指纹 `444E9B1E…` 取合并后的这次构建。

**关于 `lib/client.js`（操作坑，本轮踩到）**：**它不在本次提交里**。构建产物里的 CSS module 类名哈希是**由文件路径派生**的（本轮在 `.scratch/worktrees/…` 下构建得到 `_3uWxFG_`，主仓路径下是 `y1VbRq_`），所以**在 worktree 里 `npm run build` 必然得到一份与主仓不同的客户端产物**。本改动不涉及 `src/client/`，故把它还原为 HEAD 版本；`lib/index.mjs` 不含绝对路径，是路径无关的，正常提交。**在 worktree 里改客户端代码时要注意这一点**：产物必须在主仓路径下重建，否则会带进整份类名 churn。

**用例确实能抓到缺陷（不是空转）**：

- 把 `connection.client.onclose = () => { end(true) }` 临时摘掉后重跑 `tests/mcp-pool.spec.ts`，新增 5 项里 **4 项变红**；第 5 项「自己的关闭不算丢失」是防误报守卫，旧行为下本就通过（它挡的是「把任何 `onclose` 都当丢失」那种写法）。
- 把 `lazy-mcp.ts` 里 `connectionLost` 的接线临时摘掉后重跑注册层用例，报 `expected [ 'mcp_load', 'mcp_search', …(2) ] to not include 'mcp__alpha__a'` —— **死工具仍留在会话里**，正是本次要修的缺陷。
- 两处临时改动均已还原并重跑全绿（typecheck + 243 项）。

**未覆盖（如实）**：

- **stdio 子进程被强杀后传输层是否必然触发 `onclose`，本轮没有实测**：单测直接调用 `client.onclose()` 模拟，没有真杀进程；隔离实例的 marker / 进程计数协议未对本产物复跑。
- **挂死**（进程还在、既不结束也不响应）既没有 `onclose` 也没有超时，池不会做任何事 —— 本轮明确不解决的边界（与 D17 的「挂死仍无超时」一致）。
- 视图撤回后模型侧的观感（工具消失、行仍在清单里可重新加载）未走浏览器实测。

## 九、页签改名「设置」并把加载方式移入（2026-10-16，D24，client 产物 `E6F79864…`）

改的是可见布局（D24）：第二个页签从「上下文」改名「设置」、加载方式块移进它、名册页签删掉 `mcp.list.hint`
那句说明、标题计数不再带 `· 筛选：{name}` 后缀。因此**必须回到隔离实例复跑**，不能只看单测。本轮**只读页面**
（打开、切页签、量盒子、截图），不加行、不改开关、不切加载方式。

### 环境与产物绑定

| 项 | 值 |
|---|---|
| 宿主 | npm 发布版 `@deepseek-ai/dsh@0.2.0-rc.2`（沿第六节那台隔离实例的版本） |
| `DSH_HOME` | `.scratch/harness-tests/mcp-ui-0.2.0-rc.2-20261016-113243`（profile `web` 只挂本插件，`link:` 指向本仓） |
| 端口 / 进程 | 53145，`npx dsh web --port 53145 --no-open`，跑完按 PID 与端口监听两个条件都核对后停止（`port released: True`） |
| Node / 浏览器 | v24.12.0；Playwright 1.61.1（`chromium_headless_shell-1228`），`ignoreDefaultArgs: ['--hide-scrollbars']` |
| 本轮 client 产物 | `lib/client.js` = `E6F79864B397D9DEC919063CDEDF3147C03EE9EFB2FB7687CD0D634921A0AA06` |
| 本轮 host 产物 | `lib/index.mjs` = `444E9B1E5F6CD35E86055B743DB2FB6C962F8F7E9C851CF5136987FF3CF5ECE5`（与第八节同一份，本轮 host 源码未改，重建后内容一致） |
| 数据 | 隔离命名空间里第七节留下的 7 行 fixture（1 个预设 `standard`），全部只读渲染 |
| 脚本与读数 | `.scratch/mcp-ui-verify/verify-tabs.cjs` + `verify-tabs.ps1`，结果 `report-tabs.json` |

### 逐项读数

| 验收项 | 结果 |
|---|---|
| 页签名称 | ✅ `[role="tab"]` 里页面级两枚是 `服务器` / `设置`，`aria-selected` 随点击正确切换（另有三枚是加载方式的 `SegmentedControl` 分段） |
| 加载方式移入「设置」 | ✅ 名册页签的 `[role="tabpanel"]:not([hidden])` 里 **`h3` 只有 `服务器列表` 一个**；「设置」页签的 `h3` 依次为 `MCP 加载方式` / `工具检索` / `加载与列出` / `工具目录缓存` / `工具注解与安全`，加载方式在最前 |
| 名册说明段已删 | ✅ 面板 `innerText` 不含 `开关决定`（改前它在列表工具栏下方常驻一行） |
| 计数不再复述预设名 | ✅ 标题旁读数 `7 行 · 已启用 6`，面板文本不含 `筛选：`（改前是 `7 行 · 已启用 6 · 筛选：standard`） |
| 加载方式三档仍在页内 | ✅ 切换后「设置」页签文本里依次出现 `全部加载` / `动态插入` / `延迟加载`，并带当前档位的说明（`动态插入*` 选中态正确） |
| 盒子几何（11 档） | ✅ 320/360/390/430/600/601/760/761/1024/1280/1440：页标题、tabpanel、首行三者**左右边界差同时为 0**（1440 同为 `(532,1091)`，1024 同为 `(324,883)`）；`documentElement.scrollWidth === clientWidth` 全档成立 |
| 浅色 + 深色 | ✅ `colorScheme: dark` 下 `body` 背景 `rgb(21,21,23)`、面板文字 `rgb(249,250,251)`；两个页签各截一张 |
| 控制台 | ✅ 0 条 `error`/`warning`、0 条 `pageerror` |
| 静态约束 | ✅ `npm run typecheck` 通过；`npm test` **22 文件 / 259 项**通过（含 `tests/client-css.spec.ts`：删 `.listHint` 必须同步删引用，否则「有类没人引」变红） |

### 截图（`.scratch/mcp-ui-verify/`）

`40-servers-tab.png`（名册页签，无加载方式块与说明段）、`41-settings-tab.png`（设置页签，加载方式在最前）、
`44-servers-dark.png` / `45-settings-dark.png`（深色两页签）、`43-servers-<width>.png`（1440/760/601/390/320）。

### 本节未覆盖（如实）

1. **没点加载方式换档**：本轮只读，切档会重建工具面并改动隔离命名空间的 profile，未在本产物上复跑；接线本身未改（同一个 `McpLoadingPicker` 与 `pickMode`），但没有本轮实测读数。
2. **没跑真实点击录入、导入、行开关**：那些路径在第六节与名册布局轮已验，本轮不重复；`/mcp-ui-verify/verify.cjs` 仍是它们的全量脚本。
3. **软键盘、`pointer: coarse`、`prefers-reduced-motion`、真机安全区未测**：与第六节的缺口相同，本轮只覆盖 320–1440 的窗口宽度。
4. **`verify-tabs.cjs` 的 `mode` 字段只取按钮文本**，不是「点了会怎样」的证据；本文没有把它写成行为结论。

## 十、密钥页去掉三句说明（2026-10-16，client 产物 `7DCAD8FE…`）

用户看着密钥页的截图提了两件事：删掉「乱七八糟的描述」，以及问这些密钥是怎么被认出来的。本轮只做前者（后者是
解释，不做行为改动）：删除 `mcp.credential.envHint` / `mcp.credential.headerHint`（`环境变量`/`请求头` 标签下那句）
与 `mcp.credential.hint`（面板底部那句），**保留** `mcp.credential.empty`（空态一句）、`unreadable` 与 `busy`
两个状态句 —— 它们说的是状态，不是对控件的复述。

### 环境与产物绑定

| 项 | 值 |
|---|---|
| 宿主 / `DSH_HOME` / 端口 | 与第九节同一台：`@deepseek-ai/dsh@0.2.0-rc.2`；`.scratch/harness-tests/mcp-ui-0.2.0-rc.2-20261016-113243`；53145（跑完 `port released: True`） |
| 浏览器 | Playwright 1.61.1（`chromium_headless_shell-1228`），`ignoreDefaultArgs: ['--hide-scrollbars']` |
| 本轮 client 产物 | `lib/client.js` = `7DCAD8FEC1DAA64BC0D8A998F2A6AC81E161ED3785451886171A6D4556EE0FC9` |
| host 产物 | `lib/index.mjs` = `444E9B1E…`（未改 host） |
| 脚本与读数 | `.scratch/mcp-ui-verify/verify-credentials.cjs` + `verify-credentials.ps1`，结果 `report-credentials.json` |

### 逐项读数

| 验收项 | 结果 |
|---|---|
| 空态（新增弹窗 → 密钥） | ✅ 面板文本只剩 `环境变量 这行配置里还没有密钥。`；截图 `50-credentials-empty.png` |
| 有值时（JSON 框里手写两个 `env` 值，未保存） | ✅ 面板文本为 `环境变量 LIGHTRAG_BASE_URL LIGHTRAG_API_KEY`，字段逐个渲染，无任何说明句；截图 `51-credentials-declared.png` |
| 三句已消失 | ✅ `值只保存在本机配置里` / `连接时附加的 HTTP 请求头` / `改完直接点「保存」即可` 三者均不在面板文本里 |
| 控制台 | ✅ 0 条 `error`/`warning`、0 条 `pageerror` |
| 静态约束 | ✅ `npm run typecheck` 通过；`npm test` **22 文件 / 259 项**通过（删字典键不影响用例） |

### 本轮如实记下的两件事（**未改**，留给决策）

1. **`!!js` 表达式的值会以 `{"__jsExpr":"…"}` 原样显示**：`specFromEntryConfig`（`src/mcp-config.ts`）把 Loader
   条目里的 `env` 原样放进编辑器的 JSON 框，而密钥面板对非字符串值做 `JSON.stringify`（`src/client/credential-fields.ts`），
   所以 `env: { LIGHTRAG_API_KEY: !!js process.env.LIGHTRAG_API_KEY || "" }` 显示成
   `{"__jsExpr":"process.env.LIGHTRAG_API_KEY || \"\""}`（截图 `51-credentials-declared.png` 复现）。
2. **改动这种字段会把表达式写坏**：`credentialText` 把面板看到的那串文本原样写回，一旦用户在该输入框里改动并保存，
   `!!js` 表达式就变成一个普通字符串，服务器会拿到字面量。**只读不改动则安全**（`mergeCredentialEdits` 只写改动过的键）。
   面板目前不区分「字符串值」与「表达式值」，也没有只读提示 —— 这是已知缺口，本页只记录、未修。

### 本节未覆盖

- 没有在真实行上保存（避免改动隔离命名空间的 profile），所以「保存后表达式是否真的退化」是从代码推的，**不是实测**。
- 名册侧的「密钥 / 编辑」按钮判据未复跑：`storedCredentialKeys`（`src/mcp-config.ts`）**只数字符串值**的键，
  所以一个 `env` 值全是 `!!js` 表达式的行在名册上显示「编辑」而不是「密钥」，而打开编辑器后密钥页仍会列出这些键 —— 这个
  不一致本轮只做了源码阅读，未在浏览器里实测。

## 十一、行内按钮去掉、状态换位、页签占满整列（2026-10-16，D26，client 产物 `A8EAD3FE…`）

用户看着名册截图一次提了三条：去掉行内的「密钥 / 编辑」按钮；把状态与平面标记（预设名 / 全局标签）调换位置，
因为状态有时候没有、导致不对齐；「服务器 / 设置」两个页签占满整行。取舍与被否决方案见
[design-decisions.md](design-decisions.md) D26。

### 环境与产物绑定

| 项 | 值 |
|---|---|
| 宿主 / `DSH_HOME` / 端口 | `@deepseek-ai/dsh@0.2.0-rc.2`（npx 缓存 `_npx/7eff65a5cfe9d1d1`）；`.scratch/harness-tests/mcp-layout-0.2.0-rc.2-a7f3`（沿用名册布局轮那台）；44917（跑完端口已释放，只停本轮启动的进程） |
| 插件装载 | 该 profile 的 `node_modules/@guowenzhang/dsh-mcp-manager` 是指向本仓的符号链接，重建 `lib/client.js` 后重启实例即生效 |
| 浏览器 | Playwright（npx 缓存 `_npx/381cec31605a419a`）+ `chromium_headless_shell-1228`，无头 Chromium，1440×900 起测 |
| 本轮 client 产物 | `lib/client.js` = `A8EAD3FE4B67AC1A12D333817F65270873127CD5802A82D6F76B04C21D3D1E15`（195,773 字节）；同一张表在下一轮的产物 `97C389FC…` 上**复跑一次读数完全相同**（见第十二节），两轮的差别只在编辑器与导入弹窗，未碰名册 |
| host 产物 | `lib/index.mjs` = `444E9B1E5F6CD35E86055B743DB2FB6C962F8F7E9C851CF5136987FF3CF5ECE5`（未改 host，与第八/十节同一份） |
| 夹具 | 该 profile 原有的 `global-entries.yml`（`gv-headers` / `gv-plain` / `gv-stdio-env`）与预设 `mcp-verify`（`pv-env` / `pv-plain`），本轮**追加**一行 `gv-nourl`（HTTP 行不带 `url` → 「未配置」徽标），备份 `global-entries.yml.bak-d26`。追加原因：追加前 5 行**全都没有状态**，混排"有状态/无状态"才是这次要验的场景 |
| 脚本与读数 | `.scratch/mcp-layout-verify/verify-d26.mjs`，结果 `results-d26.json`，截图 `shots/d26-<宽>-<主题>.png` |

### 逐项读数（真实盒子测量，非 CSS 字符串断言）

| 验收项 | 结果 |
|---|---|
| 页签占满整行 | ✅ 1440px：`.tabs` 盒 532→1096（564px），与 `.section` 532→1096（564px）**逐位相同**，两个页签各 282px。其余档 `tabs == section`：760px 476=476、601px 317=317、360px 76=76（section 随宿主设置壳收窄，见下方缺口） |
| 行内没有「编辑 / 密钥」按钮 | ✅ 6 行的 `row.querySelectorAll('button')` 文本集合是 `["添加描述", ""]`——「添加描述」是描述就地编辑按钮，空文本那个是 `role="switch"` 的开关；浅色与深色一致 |
| 状态排在平面标记之前 | ✅ `gv-nourl` 的子元素顺序为 `[status「未配置」939→991, plane「全局」999→1037, switch 1045→1081]`；其余 5 行是 `[plane, switch]` |
| 有状态与无状态的行仍然对齐 | ✅ 1440px 六行：开关左缘**唯一值** `[1045]`、平面标记右缘**唯一值** `[1037]`（各 8px 间距）。`gv-nourl` 的「未配置」只占掉它左边的 52px，右侧两列不动——这正是换序要的结果（换序前状态夹在标记与动作组之间，它一出现就把标记与按钮推左 60px） |
| 深色同样成立 | ✅ `colorScheme: dark` 的 1440px 读数与浅色逐位相同（tabs 564、switchX `[1045]`、planeRight `[1037]`）；截图 `shots/d26-1440-dark.png` |
| 窄列仍可读 | ✅ 601/760px 触发既有的堆叠规则（容器 ≤480px：行改上下、`.mcpRight` 用 `space-between` 把元素推向两端），状态 / 平面标记 / 开关各在其位；截图 `shots/d26-601-light.png` |
| 控制台干净 | ✅ 五档（1440 浅 / 1440 深 / 760 / 601 / 360）`console.error` / `pageerror` / `requestfailed` 均为 **0** |
| 静态约束 | ✅ `npm run typecheck` 通过；`npm test` **22 文件 / 259 项**全绿（与改动前同数；`tests/client-css.spec.ts` 的"CSS 类必须被 TSX 引用"正是逼着删 `.mcpActions` 时同步删引用的那条）；`npm run test:metadata` 1 项通过 |
| host 侧 harness 回归 | ✅ `npm run test:harness`（`DSH_HARNESS_ROOT` 指向本机 `deepseekharness` checkout）**6 文件 / 25 项**全绿，与 D17 读数一致；重建后 `lib/index.mjs` / `lib/client.js` 两个哈希与上表逐位相同（构建幂等） |

### 本节未覆盖（如实）

- **真实点击未复跑**：本轮只做盒子测量与截图比对，没有点行卡片、开关或保存；那几条交互读数是名册布局轮的，属**旧产物**。
- **紧凑布局下平面标记仍会随状态移动**（601px 读数 `planeRight = [289, 421.5, 307.4]`，760px `[289, 501, 307.4]`）：`space-between` 把状态、标记、开关三个元素均匀推开，所以 `gv-nourl` 的标记比别的行靠右。这是容器查询里的既有设计（元素推到两端），本轮**只按要求换序，没有改紧凑布局**；要消除它得把状态与标记包进同一个子容器，属另一件事。
- **`npm run test:harness` 本轮复跑且通过**（6 文件 / 25 项），但它是**改动后**在同一份 host 产物（`444E9B1E…`，与第八/十节同一份，未变）上跑的：本次只碰浏览器半边，host 行为没有可回归的差异，harness 项数也与 D17 相同，不能据此宣称覆盖了 UI 行为。
- **`prefers-reduced-motion`、`pointer: coarse`、真机软键盘与安全区未测**：与前几节同样的缺口。
- **360px 下 section 只有 76px**：宿主设置壳在窄窗口仍保留左侧 188px 导航造成的既知缺口（第七节已记）；本轮未改宿主，"页签占满整行"只保证与 section 同宽。
- **第十节记的 `!!js` 表达式显示/回写缺口**未受本次改动影响，也未修复。

## 十二、写入落点两级下拉合成一个（2026-10-16，D27，client 产物 `97C389FC…`）

> **历史提示（2026-10-16 第五轮，D29）**：导入 Claude 配置的整条链路（含本节验过的「导入到」下拉）已按用户要求
> 删除，本节关于导入弹窗的读数只作为当轮记录保留；新增弹窗那部分在后续产物 `F92245F7…` 上复跑仍逐项成立（见
> 第十三/十五节）。

用户看着新增弹窗的截图问：这两个下拉（「配置范围」+「Agent 预设」）不能合并成一个吗 —— 全局肯定不是某个 agent，
agent 也肯定不是全局。本轮把新增弹窗与导入弹窗的这两级都合成一个「落点」下拉，两个弹窗共用
`src/client/McpTargetSelect.tsx`；取舍与被否决方案见 [design-decisions.md](design-decisions.md) D27。

### 环境与产物绑定

| 项 | 值 |
|---|---|
| 宿主 / `DSH_HOME` / 端口 | `@deepseek-ai/dsh@0.2.0-rc.2`；`.scratch/harness-tests/mcp-layout-0.2.0-rc.2-a7f3`（与第十一节同一台）；44917（跑完端口已释放，只停本轮启动的进程） |
| 插件装载 | 该 profile 的 `node_modules/@guowenzhang/dsh-mcp-manager` 是指向本仓的符号链接；**改完 `lib/client.js` 必须重启实例**（宿主按启动时的内容 revision 供包），本轮两组读数各自跑在重启后的实例上 |
| 浏览器 | Playwright + `chromium_headless_shell-1228`，无头 Chromium，1440×900，浅色 |
| 本轮 client 产物 | `lib/client.js` = `97C389FCB6B4FAD5DC0F46F5B07060E40567080FDA2DD311E0BD5E8806AC9A40`（193,367 字节）；同一批读数在第十三节的产物 `37F19C55…` 上**复跑逐项相同**（两轮差别只在编辑器表单与行的芯片/居中，未碰下拉合并） |
| host 产物 | `lib/index.mjs` = `444E9B1E5F6CD35E86055B743DB2FB6C962F8F7E9C851CF5136987FF3CF5ECE5`（未改 host） |
| 夹具 A | 第十一节的 6 行名册夹具（`mcp-verify` 预设 + 可写的全局 Include）→ **全局档可选** |
| 夹具 B | 在该 profile 的 `cordis.patch.yml` 末尾临时追加 `- id: mcp-verify-global-include` + `disabled: true`（备份后已还原）→ **全局档不可写**，正是用户日常组合的形状 |
| 脚本与读数 | `.scratch/mcp-layout-verify/verify-d27.mjs`（夹具 A）、`verify-d27b.mjs`（夹具 B），结果 `results-d27.json` / `results-d27b.json`，截图 `shots/d27-*.png` |

### 逐项读数

| 验收项 | 结果 |
|---|---|
| 新增弹窗只剩一个落点下拉 | ✅ 夹具 A：对话框内 `select` 数量 **1**，`aria-label = 配置范围`，页面文本里不再出现「Agent 预设」这个标签（旧实现是 2 个 select + 2 个标签） |
| 选项 = 全局 + 全部已声明预设 | ✅ `[全局(值 "")、预设 · standard、预设 · ptc、预设 · minimal、预设 · cordis、预设 · mcp-verify]`（与名册筛选下拉列出的已声明预设集合一致） |
| 一个控件承载两种落点 | ✅ 打开时选中 `mcp-verify`（名册筛到的那个预设）→ 选「全局」后 `select.value` 变 `""` → 再选回预设仍是 `mcp-verify`，全程只有这一个 select |
| 导入弹窗同样合并 | ✅ `select` 数量 **1**，`aria-label = 导入到`，选项集合与新增弹窗逐项相同；切到「全局」后 `value` 变 `""` |
| 全局不可写时不卡住保存 | ✅ 夹具 B：新增弹窗落点下拉的**初值直接是第一个预设 `standard`**，`全局` 档 `disabled=true`，控件下方给出原因「这个组合没有唯一的文件型 Include，全局平面没有可写入的文件。」，「保存」**可用**（`disabled=false`） |
| 导入弹窗的不可写全局 | ✅ 夹具 B：同样 1 个下拉、初值 `standard`、`全局` 灰掉、同一条原因句；「导入所选」的禁用来自"没有可导入的条目"（该 DSH_HOME 里 Claude 配置没有可导入项），**不是** `noTarget` |
| 控制台 | ✅ 两组读数都是 0 条 `error` / `pageerror` / `requestfailed` |
| 名册读数未受影响 | ✅ 第十一节那张表在 `97C389FC…` 上复跑：tabs 564=564、六行 `switchX=[1045]`、`planeRight=[1037]`、行内按钮只有「添加描述」与开关，读数与 `A8EAD3FE…` 逐位相同 |
| 静态约束 | ✅ `npm run typecheck` 通过；`npm test` **22 文件 / 259 项**全绿（`tests/client-css.spec.ts` 已把新组件纳入类名检查名单） |

### 本节未覆盖（如实）

- **没有真实保存/导入**：两组读数都只到"表单状态正确、按钮可用"为止，没有点「保存」写回 composition 文件，也没有跑一次真实导入（写入路径的回归当时只有单测 `tests/mcp-authoring.spec.ts` / `tests/claude-import.spec.ts`；**后者与导入功能本身已于第十四节删除**）。
- **没有测「已不在名册里的预设 id」兜底项**：那段逻辑（`unlisted`）只做了类型与代码层保证，浏览器里没有构造出这种值。
- **`npm run test:harness` 未在 `97C389FC…` 上复跑**：本轮改动只在浏览器半边（两个弹窗 + 字典），host 产物哈希未变；harness 读数仍以第十一节的 6 文件 / 25 项为准。
- **`prefers-reduced-motion`、`pointer: coarse`、真机软键盘与安全区未测**：与前几节同样的缺口。
- **README 里的截图（`docs/images/mcp-editor-import.png` 等）未重拍**：图上是旧的两级下拉与行内按钮，本轮只改了正文文字。

## 十三、必填标记与自动命名、平面标记改芯片并居中（2026-10-16，D28，client 产物 `37F19C55…`）

用户提了两条：新增弹窗的必填字段要打 `*`、"能给默认值或者自动设置就设置"；名册里「未配置 / standard / 开关」
这一组要**上下居中**，并且 agent 范围的样式"类似 tab"。取舍与被否决方案见 [design-decisions.md](design-decisions.md) D28。

### 环境与产物绑定

| 项 | 值 |
|---|---|
| 宿主 / `DSH_HOME` / 端口 | `@deepseek-ai/dsh@0.2.0-rc.2`；`.scratch/harness-tests/mcp-layout-0.2.0-rc.2-a7f3`（第十一/十二节同一台）；44917（跑完端口已释放，只停本轮启动的进程） |
| 浏览器 | Playwright + `chromium_headless_shell-1228`，无头 Chromium，1440×900，浅色 |
| 本轮 client 产物 | `lib/client.js` = `37F19C55534DAF5A50F3338D339B4B87B4F7690B90FA0D4099CBDD840EE030C2`（197,973 字节） |
| host 产物 | `lib/index.mjs` = `444E9B1E…`（未改 host） |
| 夹具 | 第十一节那 6 行（3 全局 + 1 未配置 + 2 预设行），全局 Include 可写 |
| 脚本与读数 | `.scratch/mcp-layout-verify/verify-d28.mjs`，结果 `results-d28.json`，截图 `shots/d28-rows.png`、`shots/d28-add-required.png` |

### 逐项读数（真实盒子测量）

| 验收项 | 结果 |
|---|---|
| 行右侧那组上下居中 | ✅ 六行的 `rowCenterY` 与 `.mcpRight` 盒子中心**逐行相等**：351=351、431=431、511=511、591=591、671=671、751=751 |
| 平面标记是 tab 样式芯片 | ✅ 六行的芯片 `border-radius: 12px`（= `--dsw-radius-md`，与宿主页签选中态同款），`全局` 与 `mcp-verify` 用同一个类；芯片盒高 24px |
| 芯片与开关仍成一列 | ✅ 六行 `switchX=[1045]`、芯片右缘 `[1037]`（唯一值），与第十一节同列 |
| 必填标记 | ✅ 表单字段名依次为 `["配置范围","服务器名*","描述（写进系统提示，帮模型选要加载哪台）","JSON 配置*"]`；两个 `*` 的颜色 `rgb(236,19,19)`；`aria-required`：服务器名 `true`、JSON `true` |
| 名称自动填 | ✅ 空表单 → 粘贴 `{"type":"stdio","command":"npx","args":["-y","@upstash/context7-mcp"]}` 后输入框自动变成 **`context7`** |
| 手填的名字不被覆盖 | ✅ 把名字改成 `my-own-name` 后再粘贴另一份 JSON（`server-filesystem`），输入框仍是 `my-own-name`；清空后也不再自动填（用户碰过这个字段就不再自动写） |
| 控制台 | ✅ 0 条 `error` / `pageerror` / `requestfailed` |
| 前两节读数复跑 | ✅ 第十一节（页签全宽、对齐、无行内按钮）与第十二节（两个弹窗各一个落点下拉）在同一产物上复跑：1440px `tabs=564=section`、`switchX=[1045]`、芯片右缘 `[1037]`、`selectCount=1`、选项集合逐项相同 |
| 静态约束 | ✅ `npm run typecheck` 通过；`npm test` **23 文件 / 264 项**全绿（新增 `tests/mcp-spec.spec.ts` 5 项） |

### 本节未覆盖（如实）

- **没有真实保存**：自动填出来的名字与必填标记只验到"表单状态正确"，没有点「保存」把这一行写进 composition。
- **URL 主机推断只在单测里覆盖**：浏览器里只粘贴了 stdio 的 JSON；`https://mcp.yunxiao.com/mcp` → `yunxiao` 这条是 `tests/mcp-spec.spec.ts` 的读数，不是浏览器读数。
- **真实粘贴（`Ctrl+V`）未测**：脚本用 Playwright 的 `fill` 设值并触发 `input`，走的是同一条 `onChange`，但没有覆盖 IME、拖拽或从剪贴板粘贴的多事件序列。
- **深色只看了第十一节那批截图的同款布局**，本轮 D28 的截图只拍了浅色；芯片用的都是语义 token，未逐像素比对深色。
- **`pointer: coarse` / 真机软键盘 / `prefers-reduced-motion` 未测**：与前几节同样的缺口。
- **`npm run test:harness` 未在本轮复跑**（改的是浏览器半边与纯函数推断，host 产物哈希未变）；harness 读数仍以第十一节的 6 文件 / 25 项为准。
- **README 截图（`docs/images/mcp-editor-import.png`）未重拍**：图上仍是旧的两级下拉、行内按钮与灰字预设名。

## 十四、删除「导入 Claude 配置」整条链路（2026-10-16，D29，client `F92245F7…` / host `2771BA61…`）

用户原话：「删除导入Claude配置的功能」。删掉的文件与符号见 [design-decisions.md](design-decisions.md) D29。
本节记录**验证**：删干净了、没留死引用、名册工具栏不再有入口。

### 环境与产物绑定

| 项 | 值 |
|---|---|
| 宿主 / `DSH_HOME` / 端口 | `@deepseek-ai/dsh@0.2.0-rc.2`；`.scratch/harness-tests/mcp-layout-0.2.0-rc.2-a7f3`（第十一/十二/十三节同一台）；44917（跑完端口已释放） |
| 本轮产物 | `lib/client.js` = `F92245F7…`（175,154 字节，删导入后变小）；`lib/index.mjs` = `2771BA61…`（196,091 字节，host 侧删了扫描与批次写入） |
| 浏览器 | Playwright + `chromium_headless_shell-1228`，1440×900，浅色 |
| 脚本与读数 | `.scratch/mcp-layout-verify/verify-d29.mjs`，结果 `results-d29.json` |

### 逐项读数

| 验收项 | 结果 |
|---|---|
| 名册工具栏不再有导入入口 | ✅ 工具栏按钮集合 = `["新增 MCP"]`（旧实现是「导入 Claude 配置」+「新增 MCP」） |
| 死引用为零 | ✅ `npm run typecheck` 通过（tsc 会报未用的导入、缺失的导出与类型）；`npm test` 无 TSX/字典残缺；`tests/client-css.spec.ts` 的"类必须被引用"因此挡住了留 `.mcpActionError` 这类孤儿样式的写法（删导入时正好命中） |
| host 侧 RPC 已撤 | ✅ `src/remote.ts` 的 descriptor 列表不再有 `addMcps` / `scanClaudeMcp`；`mcp-remote.ts` 不再有对应方法（§见以下"未覆盖"：没有在隔离实例上验证客户端调用旧方法会拿到 404） |
| 字典无残留 | ✅ `mcp.import.*` 的中英各 33 条全部删除；`McpSectionKey` 由 `zh` 推导，`en` 是 `Record<McpSectionKey, string>`，所以少一条都会编译失败 |
| 测试数变化符合预期 | ✅ `npm test` **22 文件 / 253 项**（删除前 23 / 264；`tests/claude-import.spec.ts` 的 11 项随文件一起删） |

### 本节未覆盖（如实）

- **没有在浏览器里点过已删除的入口**：按钮不存在是读 DOM 得到的（按钮集合断言），不是"点了没反应"的读数。
- **旧客户端调用已撤 RPC 的失败形态未测**：`addMcps` / `scanClaudeMcp` 的 descriptor 已从贡献里移除，理论上调用方会拿到"未注册的方法"；本轮没有构造旧 bundle 去触发它。
- **`docs/images/mcp-editor-import.png` 未处理**：那张图右半是已删除的导入弹窗；README 里的引用已撤，图片文件本身仍留在 `docs/images/`（其余几张截图也早于本轮的多处 UI 改动，一并待重拍）。

## 十五、工具列表 token、加载态居中、设置页整理（2026-10-16，D30，client `F92245F7…`）

用户提了三条：工具列表的说明改成"取消勾选则不加载进入上下文，当前加载 xx token，取消 xx token"、每行后面显示
token 量；「连接中……」应该是个 loading、放到中间、不要把描述挤下来；删掉「立即生效…」与策略区总述两句描述，
加载方式的 tab 占满整行。取舍见 [design-decisions.md](design-decisions.md) D30。

### 环境与产物绑定

| 项 | 值 |
|---|---|
| 宿主 / `DSH_HOME` / 端口 | 同第十四节（同一台隔离实例、同一端口） |
| 本体产物 | `lib/client.js` = `F92245F7…`、`lib/index.mjs` = `2771BA61…`（同第十四节，两轮改动同一份产物） |
| 夹具 | 该 profile 的预设 `mcp-verify` 下**新增两行**：`pv-tools`（`node <script>`，跑一个用本仓 `@modelcontextprotocol/sdk` 写的三工具 fixture 服务器）、`pv-slow`（同一 SDK，`tools/list` 延迟 60s）；脚本 `.scratch/mcp-layout-verify/fixture-mcp-server.mjs` / `fixture-mcp-slow.mjs`，patch 备份 `cordis.patch.yml.bak-d29`。**保留在该隔离命名空间里**，重跑直接可用 |
| 浏览器 | Playwright + `chromium_headless_shell-1228`，1440×900，浅色 |
| 脚本与读数 | `.scratch/mcp-layout-verify/verify-d29.mjs`，结果 `results-d29.json`，截图 `shots/d29-*.png` |

### 逐项读数（真实盒子 + 真实 MCP 列举）

| 验收项 | 结果 |
|---|---|
| 每行显示 token | ✅ 真实列举（`pv-tools`，fixture 服务器）：`ping` `≈26`、`echo` `≈46`、`big_tool` `≈778`（长 schema + 中文描述）；计数 `3/3` |
| 提示句就是两份合计 | ✅ `取消勾选则不加载进上下文：当前加载 ≈850 token，取消 ≈0 token。`——26+46+778 = **850**，与逐行数字自洽 |
| 取消勾选后两个数反号 | ✅ 取消 `big_tool` 后计数 `2/3`，提示句变 `当前加载 ≈72 token，取消 ≈778 token。`（26+46=72） |
| 加载态居中 | ✅ `pv-slow`（60s 才答复）上：`role="status"` 的盒子中心与面板中心**差 0px**；文字 `连接中……`；转圈元素 `animation-name = mcp-tool-spin` |
| 描述不被挤动 | ✅ 提示句的 `getBoundingClientRect().y` 在点击「加载工具列表」前后**都是 373**（等待期间新增的是下方居中的那一块，上方文字不动） |
| 按钮不再换字 | ✅ 忙碌时「加载工具列表」仍是该文案（只是 disabled），`mcp.form.toolsLoading` 只出现在居中的状态块里 |
| 设置页两句已删 | ✅ `innerText` 里 `立即生效` = **false**、`控制一次调用把多少工具内容交给模型` = **false** |
| 加载方式占满整行 | ✅ `[role="tablist"]`（全部加载 / 动态插入 / 延迟加载）盒子 532→1096 = **564px**，与其所在块、与设置列**逐位相同** |
| 控制台 | ✅ 0 条 `error` / `pageerror` / `requestfailed` |
| 静态约束 | ✅ `npm run typecheck` 通过；`npm test` **23 文件 / 258 项**（新增 `tests/mcp-tokens.spec.ts` 5 项） |
| 第十三节读数复跑 | ✅ 在**同一产物** `F92245F7…` 上复跑 `verify-d28.mjs`：八行（本轮夹具多了 `pv-tools`/`pv-slow`）的 `rowCenterY == rightCenterY == chipCenterY`、芯片 R12、`switchX=[1045]`、芯片右缘 `[1037]`、必填 `*` 与 `aria-required`、粘贴后自动填 `context7`、手填名不被覆盖——与第十三节逐项相同。第十一/十二节的读数取自较早产物（改动只碰工具列表与设置页，未动名册与新增弹窗结构），**未在最终产物上复跑** |

### 本节未覆盖（如实）

- **深色未拍**：本轮截图只有浅色；新增的 `.toolTokens` / `.toolsLoading` / `.spinner` 都用语义 token，未逐像素比对深色。
- **`prefers-reduced-motion: reduce` 只做了代码层保证**：`@media (prefers-reduced-motion: reduce)` 关掉转圈动画，没有在浏览器里录到差值（媒体查询本身在前几节也没实测）。
- **没有跨多行验证数字**：只在一个三工具服务器上验了合计；分页（`pageSize`/`maxTools` 截断）时"当前加载"只算**这一页列出的**工具，未构造真实的多页读数。
- **token 数是估算**：本节只证明"逐行数字与提示句自洽、取消后反向"，**不证明**它与任何 provider 的实际计费一致（`src/mcp-tokens.ts` 的注释与 D30 都写明这一点）。
- **`pointer: coarse` / 真机软键盘 / 安全区未测**：同前几节。

## 十六、JSON 校验移到字段标签行、失焦才判（2026-10-16，D31，client `116D3AA7…`）

用户看着新增弹窗的两张截图（配置页与工具列表页各一张，红框画在 `JSON 配置 *` 标签右侧）要求：这个校验显示在配置
JSON 旁边，鼠标失焦时才显示。取舍见 [design-decisions.md](design-decisions.md) D31。

### 环境与产物绑定

| 项 | 值 |
|---|---|
| 宿主 / `DSH_HOME` / 端口 | 同第十四/十五节那台隔离实例；44917（跑完端口已释放） |
| 本轮 client 产物 | `lib/client.js` = `116D3AA7…`（177,222 字节） |
| 浏览器 | Playwright + `chromium_headless_shell-1228`，1440×900，浅色 |
| 脚本与读数 | `.scratch/mcp-layout-verify/verify-d31.mjs`，结果 `results-d31.json`，截图 `shots/d31-*.png` |

### 逐项读数（真实盒子测量）

| 验收项 | 结果 |
|---|---|
| 初始状态不报 | ✅ 打开弹窗（骨架 JSON 合法）：`[role="alert"]` 数量 0，`aria-invalid=false` |
| 输入时不报 | ✅ 把框填成 `{ "type": "stdio", "command": `（半截文档）后**焦点仍在框内**：alert 数量仍是 0 |
| 失焦即报 | ✅ 点服务器名输入框后：alert 文本 `JSON 格式或字段不合法`，`aria-invalid=true` |
| 就在标签行上 | ✅ 该 alert 与 `JSON 配置 *` 标签的**垂直中心差 0px**（`labelDelta = 0`），在文本框**上方** 7px |
| 没有被弹窗裁掉 | ✅ `visible = true`（第一版把消息放在文本框下方时被弹窗内容区下边缘裁掉，截图 `d31-json-error-from-tools.png` 可复现旧写法的问题） |
| 改对后消失 | ✅ 换成合法 spec 并失焦：alert 数量 0、`aria-invalid=false` |
| 从工具列表页触发也落到这里 | ✅ 在半截文档状态下切到「工具列表」并点「加载工具列表」：页签**切回 `["配置"]`**，消息出现在标签行上（旧行为是在工具列表页显示一条连接错误 `toolsError`） |
| 控制台 | ✅ 0 条 `error` / `pageerror` / `requestfailed` |
| 静态约束 | ✅ `npm run typecheck` 通过；`npm test` **23 文件 / 258 项**全绿（DSL：`tests/client-css.spec.ts` 的"类必须被引用"覆盖新增的 `.fieldError`） |

### 本节未覆盖（如实）

- **只有中文文案的读数**：英文 `mcp.form.jsonInvalid` 未在浏览器里切换语言验证（字典两语言同步改的是同一个键）。
- **`role="alert"` 的读屏播报未实测**：只验证了节点与属性存在。
- **深色未拍**：新增的 `.fieldError` 用 `--dsw-alias-state-error-primary`，未逐像素比对深色。
- **`${env:…}` 这类只有 Host 能判的引用**不在这个字段的判定范围内（D15/D31），本节的输入也没有覆盖到它。

## 十七、工具列表页去掉加载按钮（2026-10-16，D32，client `4FEC5E73…`）

用户看着加载中的工具列表页提的：那个按钮也去掉，其他按钮都隐藏会让下面的说明句掉一行。取舍见
[design-decisions.md](design-decisions.md) D32。

### 环境与产物绑定

| 项 | 值 |
|---|---|
| 宿主 / `DSH_HOME` / 端口 | 同第十四至十六节那台隔离实例；44917（跑完端口已释放） |
| 本轮 client 产物 | `lib/client.js` = `4FEC5E73…` |
| 夹具 | 该 profile 的预设 `mcp-verify` 下的 `pv-tools`（本仓 `@modelcontextprotocol/sdk` 写的三工具服务器）与 `pv-slow`（`tools/list` 延迟 60s），脚本在 `.scratch/mcp-layout-verify/fixture-mcp-*.mjs` |
| 浏览器 | Playwright + `chromium_headless_shell-1228`，1440×900，浅色 |
| 脚本与读数 | `.scratch/mcp-layout-verify/verify-d32.mjs`，结果 `results-d32.json`，截图 `shots/d32-*.png` |

### 逐项读数（真实盒子 + 真实列举）

| 验收项 | 结果 |
|---|---|
| 没有加载按钮 | ✅ 弹窗按钮集合 = `["配置","密钥","工具列表","取消","保存"]`；工具页签里只剩「全选 / 全不选」（有列表时） |
| 进页签即列举（编辑） | ✅ 点 `pv-tools` 卡片 → 点「工具列表」→ 250ms 后已在 `connecting`（`role="status"` 存在、计数为空），随后 `3/3` / 3 行 |
| 提示行不跳 | ✅ 四种状态（首次列举中 / 列举完成 / 表单改过后重列 / 新增弹窗列举完成）提示行都在 **y=373**；`.toolsHead` 高度恒为 **28px** |
| 表单变了才重列 | ✅ 改 JSON 指向慢服务器后再进页签：立刻进 `connecting`（`busy=true`），且因为已有上次列表，「全选/全不选」仍在 |
| 新增弹窗也能列举 | ✅ 「新增 MCP」里填好名字与 JSON → 点「工具列表」→ `3/3`、3 行（旧实现只在编辑模式自动列举） |
| 控制台 | ✅ 0 条 `error` / `pageerror` / `requestfailed` |
| 静态约束 | ✅ `npm run typecheck` 通过；`npm test` **23 文件 / 258 项**全绿（删字典键由 `en: Record<McpSectionKey, string>` 守住） |

### 本节未覆盖（如实）

- **没有验证"同一表单再进页签不重连"**：读数覆盖了"变了要重列"，但没有反向断言未变时不重列（需要统计子进程或 RPC 次数）。
- **慢夹具只用于触发 connecting**：60s 的那次列举在脚本里没有等它结束（页面后续被关闭）。
- **深色、`pointer: coarse`、`prefers-reduced-motion` 未测**：同前几节。
- **`mcp.form.toolsNeedsName` 的新文案只在中文界面读过**：英文文案未在浏览器里切换验证。

## 十八、全局平面自动创建（2026-10-27，D33，产物 `F6365849…` / `02FBA051…`）

用户反馈「刚安装完选不了全局、也看不到全局 MCP」。取舍见 [design-decisions.md](design-decisions.md) D33。

### 环境与产物绑定

| 项 | 值 |
|---|---|
| 日期 | 2026-10-27 |
| 插件 | @guowenzhang/dsh-mcp-manager@1.5.0（HEAD 05234cd，工作树有本轮未提交改动） |
| 宿主 | `@deepseek-ai/dsh@0.2.1-rc.2`（隔离实例；取得当天 `npm view dist-tags` 的 `latest`，用 `--version` 固定） |
| DSH_HOME / 端口 | `…\harness-tests\mcp-global-e2e-0.2.1-rc.2-m6z9lt` / 56271（主流程）；`…\mcp-global-enable-0.2.1-rc.2-h4szpe` / 24681（弹窗路径）；两个实例跑完都已停止、端口已释放 |
| Node / 浏览器 | Node v24.12.0；Playwright + `chromium_headless_shell-1228`（显式 `executablePath`，未下载新浏览器） |
| lib/index.mjs | `f6365849…47d`（207,615 字节，2026-10-27 17:21:51） |
| lib/client.js | `02fba051…8a2`（187,167 字节，2026-10-27 17:21:51） |
| 脚本与截图 | `.scratch/mcp-global-enable/e2e.mjs`、`e2e-dialog.mjs`；截图 `01-fresh-profile.png` … `10-dialog-row-added.png` |

### 车道结果（本轮实跑）

| 车道 | 命令 | 结果 |
|---|---|---|
| typecheck | `npm run typecheck` | 通过 |
| build | `npm run build` | 通过（host 207.62 kB；client handoff 写出） |
| unit | `npm test` | **24 文件 / 268 项**全绿（新增 `tests/mcp-global-include.spec.ts` 10 项） |
| harness | `DSH_HARNESS_ROOT=…\deepseekharness npm run test:harness` | **6 文件 / 25 项**全绿（新增两条断言：shape A 再启用是 no-op；无 `profileContext` 时以 `mcp/unavailable` 拒绝） |
| 门禁 | `node tools/testing/gate.mjs` | dsh-mcp-manager 无 error / warning；全仓 3 个 error 都在其他仓，与本轮无关 |

### 逐项读数（真实点击）

| 验收项 | 读数 |
|---|---|
| 全新 profile 的说明 | 名册上方显示「当前组合里没有你自己的可写 Include…」，并有「启用全局（自动创建）」按钮 |
| 创建前磁盘 | profile 目录没有 `mcp.cordis.yml` |
| 弹窗里的「全局」 | `<option value="">` 没有 `disabled` 属性：可选中，选中即触发创建 |
| 一键创建 | 3s 内出现「已启用全局平面」提示、说明块消失；同一会话内 Include 已挂载（无需重启） |
| 写入内容 | `mcp.cordis.yml` = `[]`；`cordis.patch.yml` 末尾追加 `- insert:\n    - id: mcp-manager-global\n      name: cordis:include\n      config:\n        path: ./mcp.cordis.yml\n        initial: []`，原有 `ui-settings-general` 行原样保留 |
| 新增全局行 | 「配置范围」= 全局，保存后列表出现 `probe-global` 并带「全局」芯片；`mcp.cordis.yml` 出现该行（`transport: streamable-http`） |
| 行内开关往返 | 关：文件出现 `disabled: true`；开：该键被移除；两次都只改这一个文件 |
| 弹窗路径 | 第二个全新 profile 里，把新增弹窗的「配置范围」切到「全局」→ 自动创建（8 项断言全过），随后保存 `probe-dialog` 直接进 `mcp.cordis.yml` |
| 布局 | 1280×900 与 390×844、浅色与深色：`document.scrollWidth - clientWidth = 0`；深色背景 `rgb(21, 21, 23)` |
| 控制台 | 两轮均 0 条 `error` / `pageerror` |

### 环境备注（工具链，未改脚本）

- `tools/testing/isolate.mjs start` 在本机没取到认证 URL：web 进程确实起来了（401 可探），但 `dsh web: http://…/?token=…` 没有落进 `boot.out`，`status` 的 `url` 为 null。本轮做法是：先用 isolate 建命名空间并安装插件（保留实例记录），停掉它启动的进程，再用同一个 `DSH_HOME` 以受管后台任务启动，从任务输出取 URL；结束时按端口与命令行核对后停止。
- `isolate.mjs --plugin` 按调用时的工作目录解析相对路径：在工作区里写 `../dsh-mcp-manager` 会指到 `C:\02-codespace\dsh-mcp-manager`（不存在，Node 报 `spawn cmd.exe ENOENT`）；传绝对路径即正常。

### 本节未覆盖（如实）

- 预设平面的新增 / 删除 / 导入行与编辑弹窗逐行保存状态仍未在浏览器里实测。
- 未验证两个「启用全局」请求并发（Remote 已走 mutation 队列，但没有专门断言）。
- 没在「宿主没有 `profileContext`」的真实部署里点过这个按钮（harness 里断言了拒绝，但那是合成组合）。
- 未验证启用后用户把 `cordis.patch.yml` 手工改坏时 UI 的具体提示：代码走「写入成功但未挂载 → 提示重启」分支，仅由阅读确认。
- 只在 0.2.1-rc.2 上实测；alpha 线与更老宿主未复跑。
- 未验证 URL 之外的认证路径（token 只在 URL 里）。

## 十九、空态只留一句「还没有」（2026-10-27，D34，client `283A797D…` / host 不变）

用户要求去掉名册空态里那句解释与「新增到 Agent 预设」按钮。取舍见 [design-decisions.md](design-decisions.md) D34。

### 环境与产物绑定

| 项 | 值 |
|---|---|
| 日期 | 2026-10-27 |
| 插件 | @guowenzhang/dsh-mcp-manager@1.5.0（HEAD 05234cd，工作树有本轮未提交改动） |
| 宿主 | `@deepseek-ai/dsh@0.2.1-rc.2`（隔离实例，全新 profile） |
| DSH_HOME / 端口 | `…\harness-tests\mcp-empty-state-0.2.1-rc.2-e7lqmd` / 25578（跑完已停止，端口已释放） |
| Node / 浏览器 | v24.12.0；Playwright + `chromium_headless_shell-1228`，1280×900 与 390×844 |
| lib/index.mjs | `f6365849…47d`（207,615 字节；本轮未改 host） |
| lib/client.js | `283a797d…884`（186,144 字节） |
| 脚本与截图 | `.scratch/mcp-global-enable/e2e-empty.mjs`；`11-empty-state-1280.png`、`12-no-match-1280.png`、`13-empty-state-390-light.png`、`14-empty-state-1280-dark.png` |

### 逐项读数（真实点击，10 项断言全过）

| 验收项 | 读数 |
|---|---|
| 空态文本 | `emptyBlock` 的 textContent 只有「这个筛选下还没有 MCP 服务器」 |
| 解释句 | 页面不再包含「当前筛选显示」「全局行已在上面列出」 |
| 空态按钮 | 没有「新增到 Agent 预设」；列表右上的「新增 MCP」仍在（1 个） |
| 全局平面说明与动作 | 「启用全局（自动创建）」仍在（本次未动） |
| 搜索无命中分支 | 无命中搜索仍显示「换个关键词，或清空筛选框。」 |
| 布局 | 390px 无横向溢出（`scrollWidth - clientWidth = 0`）；深色主题正常 |
| 控制台 | 0 条 `error` / `pageerror` |
| 静态 | `npm run typecheck` 通过；`npm test` 24 文件 / 268 项全绿 |

### 本节未覆盖

- 只测了全新 profile（0 行）的空态；预设非 `standard`、或全局平面已启用的组合未另测（空态渲染条件与全局平面无关）。
- 英文界面未在浏览器里切换验证（键集合由 `en: Record<McpSectionKey, string>` 守住）。
- 空态块的高度变化没有做像素级测量，只做了截图与文本断言。

## 二十、首次读取自动创建全局 Include（2026-10-27，D33 修订，产物 `2A4A2AF8…` / `9BB47956…`）

用户：「这个还要我手动启用，不能插件自己自动启用一次吗」。D33 据此把创建时机改为**每个宿主进程第一次读取名册时自动创建一次**，不再需要点按钮。

### 环境与产物绑定

| 项 | 值 |
|---|---|
| 日期 | 2026-10-27 |
| 插件 | @guowenzhang/dsh-mcp-manager@1.5.0（HEAD 05234cd，工作树有本轮未提交改动） |
| 宿主 | `@deepseek-ai/dsh@0.2.1-rc.2`（隔离实例，全新 profile） |
| DSH_HOME / 端口 | `…\harness-tests\mcp-auto-global-0.2.1-rc.2-r8qbw2` / 30085（跑完已停止，端口已释放） |
| Node / 浏览器 | v24.12.0；Playwright + `chromium_headless_shell-1228`，1280×900 |
| lib/index.mjs | `2a4a2af8…d1ad`（209,423 字节，2026-10-27 18:02:41） |
| lib/client.js | `9bb47956…5bfb`（186,194 字节，2026-10-27 18:02:41） |
| 脚本与截图 | `.scratch/mcp-global-enable/e2e-auto.mjs`；`15-auto-enabled-1280.png`、`16-auto-global-row.png` |

### 逐项读数（真实点击 + 文件读数，11 项断言全过）

| 验收项 | 读数 |
|---|---|
| 打开页面前 | profile 目录没有 `mcp.cordis.yml` |
| 首次读取 | 打开「MCP 管理」后（未点任何按钮）文件已出现，patch 里 `mcp-manager-global` 恰好 1 处 |
| 界面 | 不再显示「启用全局（自动创建）」按钮与只读说明 |
| 落点 | 新增弹窗里「全局」可直接选中（不再需要先启用） |
| 新增行 | 直接保存 `auto-global` → 列表出现并带「全局」芯片，写入 `mcp.cordis.yml` |
| 刷新幂等 | 整页 reload、重开设置后：patch 仍只有 1 行、Include 里的行仍在、列表仍显示该行 |
| 控制台 | 0 条 `error` / `pageerror` |
| 静态 | `npm run typecheck` 通过；`npm test` **24 文件 / 268 项**；`npm run test:harness` **7 文件 / 27 项**（新增 `tests/global-auto-enable.harness.spec.ts` 2 项：首次读创建一次、无 `profileContext` 时读仍返回只读原因） |

### 本节未覆盖（如实）

- 自动创建**失败**后的降级（名册仍返回 `no-writable-include`、按钮可重试）只在 harness 的「无 profileContext」用例与代码路径上验证，没有在真实实例里故意写坏 patch 文件复现。
- 只在 0.2.1-rc.2 上实测；更老宿主没有 `enableGlobalPlane`，自动创建不会发生（页面回退到按钮，但按钮会报方法不存在——跨版本混装的预期状态，未专门测）。
- 空态精简（第十九节）的读数绑定当时 client `283A797D…`；当前 client `9BB47956…` 只多改了回退提示文案 `mcp.global.autoHint`，空态断言未在当前构建重跑。

## 维护

改加载、池或闸门行为后：先跑 `npm test` 与 `npm run test:harness`，再按上面的隔离实例协议复跑，并把**新结果与
日期**写回本页；失败、未覆盖与受阻项如实保留，不要用「应该没问题」替代观察。
## 二十一、本地 MCP 工具目录持久化与新增连接探测（2026-10-28，产物 `6C9E5236` / `0C4414B5`）

### 环境与产物绑定

| 项 | 值 |
|---|---|
| 日期 | 2026-10-28T10:18:29+08:00 |
| 插件 | @guowenzhang/dsh-mcp-manager@1.5.0（HEAD 05234cd，工作树 36 项未提交） |
| 宿主 | @deepseek-ai/dsh@0.2.1-rc.2（隔离实例） |
| DSH_HOME | `C:\02-codespace\DeepSeek\.scratch\harness-tests\mcp-local-cache-0.2.1-rc.2-av8lh9` |
| 端口 / URL | 58857 / `http://127.0.0.1:58857/`（无认证 URL，实际访问 401；实例已停止） |
| Node | v24.12.0 |
| lib/index.mjs | `6c9e52361d6aefb6b8f8a069874c2671f8eba180525ca9d4b0cda5f77da4fe63`（222692 字节，2026-10-28T02:17:44.428Z） |
| lib/client.js | `0c4414b5157d992cf06b17830fda59faeba552553b06efc746636435dfc476df`（190875 字节，2026-10-28T02:17:44.536Z） |
| 证据文件 | `.scratch/test-system/runs/2026-10-28-101749-dsh-mcp-manager.json` |

### 车道结果

| 车道 | 状态 | 退出码 | 耗时 |
|---|---|---|---|
| typecheck | passed | 0 | 1.5s |
| harness（包含 build） | passed | 0 | 4.1s |
| unit | passed | 0 | 2.1s |
| metadata | passed | 0 | 0.5s |
| static gate | passed（0 error / 0 warning） | 0 | — |

补充证据：`.scratch/test-system/runs/2026-10-28-101743-dsh-mcp-manager.json`（类型）、`2026-10-28-101747-dsh-mcp-manager.json`（构建与组合）、`2026-10-28-101528-dsh-mcp-manager.json`（元数据）、`.scratch/test-system/gate.json`（门禁）。元数据检查后仅源码改动与重建，包元数据未再改。

### 逐项读数

- 单元/组件回归 **27 文件 / 310 项**，真实 Loader/registry/scope 组合回归 **7 文件 / 27 项**。新增持久化测试 21 项、产物 Remote 探测测试 6 项、jsdom 新建探测组件测试 13 项；mcp-load 增补 2 项。
- 本地 stdio 探测 RPC 返回前磁盘已存在完整目录；保存声明清行内存后、新建 catalog restore 能取回 schema，保留原 fetchedAt。HTTP/SSE/Streamable HTTP（包含 localhost URL）探测只读回内存，测试路径不存在目录文件。
- TTL=0、服务器短 TTL、过期、命令/参数/cwd/env/namespace/transport 改变 miss；读取损坏/坏版本/未来时间/坏类型工具字段不会进入检索。坏 JSON 未被探测写回覆盖。原配置与凭据不进入持久化文本，工具定义仅投影公开字段。
- 独立 writer 合并保留双方目录；另一 writer 清空后旧代写入拒绝。手动清空、旧请求 epoch、6 台服务器的排队索引、关闭后晚到发现、clearMemory 后 live invalidation 均覆盖；500 容量与慢盘合并快照覆盖。探测写盘失败不报成功，失败与成功连接均关闭 client。
- 新建探测组件覆盖本地/三种远端、探测中/成功/失败重试、防重复点击、名称/配置/凭据编辑后的旧响应隔离、关闭重开隔离、直接保存与不自动保存声明/规则。此处是 jsdom 组件证据，不是宿主浏览器证据。
- 隔离实例安装成功，监听 PID 51008、端口 58857；启动器等待 120 秒但 `boot.out`/`boot.err` 均为空、没有认证 URL。浏览器直接访问实际返回 **401 Unauthorized**，未绕过认证。仅经 isolate stop 核对 DSH_HOME/命令行/端口后停止本轮实例，端口已释放。日常 57370 实例未改动。
- 首轮类型检查发现新增 RemoteError 缺 reason 字段，补齐后通过；早期排队索引回归用 40ms delay + 50ms waitFor 采样使第二批先启动而失败，改成显式连接 promise gate 后全量通过。门禁不识别 spec.{ts,tsx} 的窄 include，增加显式排除 node:test 文件后通过。以上失败不作为通过证据。

### 本节未覆盖

- **宿主真实浏览器验收受阻**：隔离实例无认证 URL，401。因此新增按钮的真实点击、全部 11 档宽度/深浅色/reduced-motion/真实手机软键盘与安全区均未验证；没有宣称 UI 已达标。
- 单测使用 SDK doubles，没有实际本地 stdio 子进程或真实云端服务的端到端连通性/重启恢复测量；本轮未使用真实凭据。
- 不承诺断电 fsync 持久性或 Windows owner-only ACL。跨主机共享 home 的 PID 文件锁不受支持；另一宿主清空后旧宿主写入安全拒绝，需要重新加载插件/宿主再写。
- 安装开发测试依赖时 npm audit 汇总报告 15 项依赖漏洞（5 moderate / 8 high / 2 critical），本轮未自动执行 audit fix/升级无关依赖，未进行漏洞归因分析。

---
## 二十三、服务器列表独立滚动与顶部固定（2026-10-28，产物 `6C9E5236` / `7CBDE037`）

### 环境与产物绑定

| 项 | 值 |
|---|---|
| 日期 | 2026-10-28T20:45:23+08:00 |
| 插件 | @guowenzhang/dsh-mcp-manager@1.5.0（HEAD 4ffdf2a，工作树 26 项未提交） |
| 宿主 | @deepseek-ai/dsh@0.2.1-rc.2（隔离实例） |
| DSH_HOME | `C:\02-codespace\DeepSeek\.scratch\harness-tests\mcp-roster-scroll-0.2.1-rc.2-3zpa5t` |
| 端口 / URL | 40236（未取得认证 URL；该隔离实例已停止，端口已释放） |
| Node | v24.12.0 |
| lib/index.mjs | `6c9e52361d6aefb6b8f8a069874c2671f8eba180525ca9d4b0cda5f77da4fe63`（222692 字节，2026-10-28T12:43:35.682Z） |
| lib/client.js | `7cbde037f40f793297208ad6e5bc69619688b31e788a2ed5784e2f36ae252e05`（192048 字节，2026-10-28T12:53:25Z） |
| 证据文件 | `.scratch/test-system/runs/2026-10-28-204338-dsh-mcp-manager.json` |

### 车道结果

| 车道 | 状态 | 退出码 | 耗时 |
|---|---|---|---|
| typecheck | passed | 0 | 1.5s |
| build | passed | 0 | 0.7s |
| unit | passed | 0 | 2.2s |

### 逐项读数

- 类型检查、build、单元/组件 **27 文件 / 310 项**通过；static gate 0 error / 0 warning。修改只涉及 MCP 插件内部：height:100% 获取宿主已限定的内容高度，活动 tabpanel/rosterBlock 以 min-height:0 收缩，列表状态放在固定挂载的 rosterBody 中；页头、页签、服务器标题/新增、全局提示与筛选不在滚动区中。设置页签保留自己的内部滚动。
- 隔离测试宿主选择 npm latest 的精确版本 `0.2.1-rc.2`（当时 next 是 `0.2.1-rc.4`，未混用）；安装成功，监听 PID 50684、端口 40236。但 boot.out/boot.err 为空，120 秒内没有认证 URL，完整宿主浏览器验收未进入。没有绕过认证。isolate stop 校验命名空间、端口归属与命令行后停止；status 复核 portOwner=null。日常实例未改动。
- 最终构建证据 `.scratch/test-system/runs/2026-10-28-205325-dsh-mcp-manager.json`；标准 `browser:roster-scroll` 车道通过，最终加强版 76.2 秒，证据 `.scratch/test-system/runs/2026-10-28-210209-dsh-mcp-manager.json`（先前轮次 63.4 秒也通过）。浏览器为已安装 Chrome **156.0.8078.73**，fixture 使用实际 McpSection TSX/CSS、真实宿主 ui-primitives、完整主题表与 SettingsRoot 的 panel/content/header/options 样式，数据每个预设 **80 行**（standard/other）。宿主样式/控件来源为工作区源码包 `0.2.1-alpha.2`，与上面的 npm 隔离宿主不是同一版本。常规窄宽矩阵仅复现 content 列、不渲染188px导航；另有1440px真实导航场景，不把此矩阵宣称为完整宿主手机适配。构建 manifest 对全部输入逐项 SHA256 防过期，fixture artifact `c8a0068e1046ab3a87f3d0902b7a131671c8ae7b4beb9e56d00a289dd5da7110`；这不是完整 Harness 集成测试。
- 真实 Chromium **49 场景全通过**：320/360/390/430/600/601/760/761/1024/1280/1440px × 浅/深 × motion/reduced（44），另宽窗口 420px 窄面板、真实188px宿主导航、390×560、1440×420、761×560。所有场景标题/说明/页签/服务器标题/新增/搜索/预设选择器在滚轮及键盘滚动前后的 x/y/width/height 变化 **0px**；宿主 options、外祖先和 document scrollTop 都为 **0**；卡片左右缘与页签左右缘差都为 **0px**，无横向溢出，控制台/页面错误 **0**。
- 1440×900：列表视窗 **518px**、行高 **70px**、末端 scrollTop **5880px**；390×900：视窗 **430px**、堆叠行高 **110px**、末端 scrollTop **9168px**；1440×420 短窗口仍有 **90px** 可滚动视窗。滚轮、PageDown/End、末行可达、到底不链式滚动父级、筛选/预设切换、短列表/空态、切到设置单独滚动/切回保留位置、刷新保留位置均通过。短高下测试短列表为自然能放下的1行（不是强制把两行挤下）。
- 完整读数：`.scratch/test-system/mcp-roster-scroll/readings-2026-10-28T13-02-09-201Z.json`。截图 `.scratch/test-system/mcp-roster-scroll/1440x900-dark-motion.png`、`390x900-light-motion.png`，浏览器启动明确移除 `--hide-scrollbars`；本轮检查实际滚动与几何，不宣称已做滚动条像素剖面。
- 浏览器测试已登记到工作区 `tools/testing/registry.mjs` 的 `browser:roster-scroll` 车道，fixture 构建只输出工作区 `.scratch/test-system`，不启动替代应用服务器、不访问日常实例。

### 本节未覆盖

- 完整 npm 宿主内实际设置页未验证：隔离实例未输出认证 URL。fixture 只能证明真实组件与宿主 CSS 的几何/滚动行为，不替代完整 slot/插件装配验收。
- 真实手机软键盘、安全区、触摸滚动与安装版 GUI 的直接运行未验证；不宣称当前日常界面已自动更新。

---
## 二十四、Agent 预设名称复用宿主当前语言显示名（2026-10-28，产物 `C757C120` / `CBB6FA6E`）

### 环境与产物绑定

| 项 | 值 |
|---|---|
| 日期 | 2026-10-28T22:20:06+08:00 |
| 插件 | @guowenzhang/dsh-mcp-manager@1.5.0（HEAD 4ffdf2a，工作树 35 项未提交） |
| 宿主 | 工作区 Harness 源码 `0.2.1-alpha.2` 组合/字典/控件验证；静态 helper 来自已装 registry `0.1.7-rc.2`，非日常 GUI 实测 |
| DSH_HOME | （未绑定） |
| 端口 / URL | （未绑定） |
| Node | v24.12.0 |
| lib/index.mjs | `c757c12094241c406936cfdfdd7db3cfd1c44bcd7195e3c86ef0ef9784425360`（222655 字节，2026-10-28T14:19:04.697Z） |
| lib/client.js | `cbb6fa6e3d8fe3f603d9fb6f31cfbad10c31effdcf0ea2e9b80530b4c384de05`（195837 字节，2026-10-28T14:25:03Z） |
| 证据文件 | `.scratch/test-system/runs/2026-10-28-222505-dsh-mcp-manager.json`（最终类型/构建/单测）；`2026-10-28-221806-dsh-mcp-manager.json` 为前一轮 |

### 车道结果

| 车道 | 状态 | 退出码 | 耗时 |
|---|---|---|---|
| typecheck | passed | 0 | 1.8s |
| build | passed | 0 | 0.7s |
| unit | passed | 0 | 2.3s |

### 逐项读数

- 最终类型、构建、单元/组件 **29 文件 / 319 项**通过（`2026-10-28-222505-dsh-mcp-manager.json`；前一轮318项通过后补充切语言不重置编辑草稿的回归）。真实 Harness 组合 **7 文件 / 27 项**通过，证据 `.scratch/test-system/runs/2026-10-28-221908-dsh-mcp-manager.json`；静态门禁 0 error / 0 warning。
- 根因是 client/index.ts 在读取时把 optional name 改成 name??id，抹掉宿主内置预设判据且把字符串缓存。修复保留 `{id,name?}`，向页面注入稳定的 presetName callback，render时用宿主公共 `presetDisplayText` 与活的 `settings.agentPreset` 翻译函数；不新增 activation audit RPC，不复制内置中文映射。
- 滤镜菜单、选中显示、卡片预设芯片、新增目标选项和编辑范围共用 resolver，筛选/保存仍用原始 id；自定义名称（含空字符串）保留。旧宿主缺字典时退回 id、不展示 locale key。shared `/display` 无 import 纯 helper 精确内联进产物，产物测试确认没有运行时 require 该宿主子路径。
- 新增5项 resolver/产物测试、2项组件交互测试及1项名册原始元数据测试：四种内置名称、同一数据切语言、自定义同id覆盖、未知id/缺字典回退、空名称、菜单/卡片一致、新增select value不变，全部通过。另补1项切换 translator 后不重置编辑草稿/目标、不重读预设的回归，移除编辑初始化 effect 的 t 依赖；名称依旧在 render 更新。首次类型检查发现 agent-filter helper要求name必填，改为传render-local本地化投影后通过，没有将其误记为通过。
- 浏览器首次新增编辑断言在 effect 填充服务器名之前取值，空值断言失败；改为等待输入框完成加载后验证（同时修正卡片点击落在 padding，避免误点描述编辑按钮）。产品名称解析未因此改变；失败记录 `2026-10-28-222709-dsh-mcp-manager.json`、`2026-10-28-223002-dsh-mcp-manager.json` 不计作通过，随后 quick 开发子集已通过，完整最终结果另列。

- 最终真实 Chrome **156.0.8078.73** 浏览器车道 **51/51 场景通过**（保留滚动49场景，增加1440px浅色/390px深色本地化2场景），耗时76.4秒，console/page error **0**。名称精确对照宿主实际字典：中文 `标准模式 / PTC 模式 / 极简模式 / 创造模式`，英文 `Standard mode / PTC mode / Minimal mode / Creator mode`；Research Agent 原样。打开菜单/选中项/卡片芯片/新增目标/编辑范围活切zh↔en，selected id仍ptc/research，新增select values始终原始id，语言切换期间roster reads **1→1**。
- 最终车道证据 `.scratch/test-system/runs/2026-10-28-224236-dsh-mcp-manager.json`；完整读数 `.scratch/test-system/mcp-roster-scroll/readings-2026-10-28T14-42-36-034Z.json`，输入manifest逐项hash含产品helper、宿主字典/控件/样式。截图 `.scratch/test-system/mcp-roster-scroll/preset-names-390-dark-zh-menu.png`、`preset-names-1440-light-zh-menu.png` 以及对应 en-menu/zh-add-target/en-edit-scope 均已生成。fixture无网络/认证/日常数据，不等同完整宿主集成。

### 本节未覆盖

- 未向日常安装实例安装/重载本次产物，完整认证 GUI 流程没有重新验收；上一节隔离实例不输出认证 URL 的限制仍存在。
- 真实手机软键盘/安全区、全部旧版宿主的兼容性未验证；只核对已装 helper 与工作区源码契约。

---
## 二十五、全部 MCP 目录 SQLite 持久化与服务器专属刷新（2026-10-28，产物 `79D5D56D` / `C05B2F61`）

### 环境与产物绑定

| 项 | 值 |
|---|---|
| 日期 | 2026-10-28T23:46:44+08:00 |
| 插件 | @guowenzhang/dsh-mcp-manager@1.5.0（HEAD 4ffdf2a，工作树 53 项未提交） |
| 宿主 | 工作区源码组合测试；浏览器fixture使用宿主0.2.1-alpha.2控件/主题/字典，无新的运行宿主实例 |
| DSH_HOME | （未绑定） |
| 端口 / URL | （未绑定） |
| Node | v24.12.0 |
| lib/index.mjs | `79d5d56d18ab8b99501182382a7fbbea5d2a3bd67e06bc3a0a161abf53de1d6b`（228670 字节，2026-10-28T15:52:03Z） |
| lib/client.js | `c05b2f61377bf85fb1479b6297c28bc6cfd01d3ba2d61d61981204a353fe54d6`（202011 字节，2026-10-28T15:45:23.204Z） |
| 证据文件 | `.scratch/test-system/runs/2026-10-28-235056-dsh-mcp-manager.json`（最终类型/构建/单测）与 `2026-10-28-235207-dsh-mcp-manager.json`（最终Harness）；234525为前轮 |

### 车道结果

| 车道 | 状态 | 退出码 | 耗时 |
|---|---|---|---|
| typecheck | passed | 0 | 1.6s |
| build | passed | 0 | 0.7s |
| unit | passed | 0 | 2.4s |

### 逐项读数

- 用户取消“本地JSON/云端仅内存/自定义TTL”旧模型；运行入口统一 databaseCatalogStorage，所有 stdio/HTTP/SSE 工具目录均写真实SQLite，路径 profile home/cache/dsh-mcp-manager/<profile hash>/catalog.sqlite。没有JSON读取/迁移/回退或手动TTL。旧JSON文件源码已清成无导出能力的空模块，唯一运行入口不再引用；删除操作被file-guard拒绝，未绕过。旧测试已替换成SQLite选型防回归，不再保留HTTP不落盘断言。
- 类型、构建、单元/组件 **31文件/330项**通过；Harness **7文件/27项**通过（最终`.scratch/test-system/runs/2026-10-28-235207-dsh-mcp-manager.json`；233737为前轮）。数据库套件19项是真实SQLite文件：头部SQLite format 3、两transport重开、共享generation、独立writer merge、空读不创建、公开字段投影、坏库/未知schema拒绝、事务回滚、500行/32MiB UTF8逻辑payload限制。内存目录9项涵盖本地长期、HTTP仅server TTL/无TTL手动、0 TTL、跨重开schema、clear/close晚到拒绝。
- 产物Remote探测与刷新7项：本地/http/sse/streamable-http全部探测后返回前已写库，刷新只连接HTTP、不启动本地，失败保留已存目录。mcp_load/search套件41项含searchIndex=false下已知过期HTTP自动刷新、无TTL不按时间刷新、clear后排队发现不复活。分页发现取所有有效TTL最短值，本轮补1项断言。
- 控件8项覆盖TTL控件移除、目录状态cache组内、首屏仅纯状态读取、真正refreshCatalog RPC、防连点/pending/success/partial/失败保持旧内容、clear原RPC、迟到read不覆盖新状态、local/manual/expired显示。
- 最终真实Chrome156.0.8078.73 **53/53场景通过**（原滚动49+名称2+缓存控制2），76.3秒，console/page错误0。缓存控制在1440px浅色/390px深色实测：状态直接嵌cache组、TTL控件0、页面渲染刷新调用0、按钮后refresh调用1、local/server记录保留、clear后两类均移除。证据 `.scratch/test-system/runs/2026-10-28-234000-dsh-mcp-manager.json`，读数 `.scratch/test-system/mcp-roster-scroll/readings-2026-10-28T15-40-00-023Z.json`，截图对应catalog-controls-1440-light.png/catalog-controls-390-dark.png。数据callbacks为fixture，非真实云端。
- 首轮类型错误为store工具字段索引断言，换Reflect.get后通过；独立writer测试偶发b先于a提交导致顺序断言失败，改按label比较独立记录集合后全量通过。未把失败记作通过。node:sqlite ExperimentalWarning为Node24内置模块预期提示。

### 本节未覆盖

- 未更新、重启或安装日常实例；完整认证宿主GUI没有重跑，早先隔离实例不输出认证URL的限制仍存在。fixture只验证真实组件/宿主CSS，不替代安装组合验收。
- 实际云端服务/真实本地子进程连通性未使用真实凭据测试；Remote用SDK double，数据库是真实文件。
- 未在最低Node22.19或Electron宿主逐版本跑SQLite。只在Node24.12.0验证；POSIX0600不代表Windows ACL。数据库32MiB为逻辑payload不是SQLite页/索引文件大小。
- 跨进程clear通过数据库generation拒绝旧writer写回；其他已经运行的宿主实例的旧内存快照不会主动实时同步，本轮未宣称多宿主实时共享目录。
- 本轮没有提交、推送、升版或发布npm，已有其它未提交改动继续保留。

---
## 二十六、发版 1.6.0：目录 SQLite 持久化、全局 Include 自动创建与 maxTools 采集（2026-11-03，产物 `881112F5` / `C05B2F61`）

### 环境与产物绑定

| 项 | 值 |
|---|---|
| 日期 | 2026-11-03T22:22:31+08:00 |
| 插件 | @guowenzhang/dsh-mcp-manager@1.6.0（HEAD 84aa92a，工作树 4 项未提交） |
| 宿主 | （未绑定隔离实例；如为源码内验证请写明） |
| DSH_HOME | （未绑定） |
| 端口 / URL | （未绑定） |
| Node | v24.12.0 |
| lib/index.mjs | `881112f5b7f42245dd4270271feb2709f6353e93e1a80c1e7dfb4758e171a922`（228970 字节，2026-11-03T14:22:08.998Z） |
| lib/client.js | `c05b2f61377bf85fb1479b6297c28bc6cfd01d3ba2d61d61981204a353fe54d6`（202011 字节，2026-11-03T14:22:09.104Z） |
| 证据文件 | `.scratch/test-system/runs/2026-11-03-222211-dsh-mcp-manager.json` |

### 车道结果

| 车道 | 状态 | 退出码 | 耗时 |
|---|---|---|---|
| typecheck | passed | 0 | 1.7s |
| build | passed | 0 | 0.9s |
| metadata | passed | 0 | 0.4s |
| unit | passed | 0 | 2.7s |
| harness | passed | 0 | 4.0s |
| artifact | passed | 0 | 2.8s |

### 逐项读数

- `npm run typecheck`：`tsc --noEmit -p tsconfig.json`，退出码 0（1.7s）。
- `npm run build`：tsdown（host）+ `build-client.mjs`（rolldown handoff），退出码 0；产物 `lib/index.mjs` 228970 字节、`lib/client.js` 202011 字节，SHA256 见上表。重建后 `git status` 无 `lib/` 改动，仓库里已提交的产物与当前工具链重建结果一致。
- `npm test`（unit 与 artifact 两条车道各跑一次，结果一致）：**31 个文件 / 332 项通过、0 失败**（README 的双语验证状态数字已同步为 31/332）。新增覆盖包括 `mcp-catalog-store.spec.ts` 19 项（SQLite 目录持久化、快照字节上限与逐行淘汰）、`mcp-global-include.spec.ts`、`mcp-catalog-controls.spec.tsx`、`mcp-connection-probe.spec.tsx`、`mcp-preset-name.spec.tsx`、`mcp-probe.spec.ts`。
- `npm run test:harness`（harness 车道；`DSH_HARNESS_ROOT=C:\02-codespace\DeepSeek\deepseekharness`）：**7 个文件 / 27 项通过、0 失败**，耗时 4.0s。分布：`zero-launch` 4、`plugin-startup` 3、`preset-compat` 6、`global-zero-launch` 5、`global-auto-enable` 2、`on-demand-pool` 4、`global-authoring` 3。
- `browser:roster-scroll`（真实 Chromium + fixture，第二个证据文件 `.scratch/test-system/runs/2026-11-03-222356-dsh-mcp-manager.json`）：passed，77.1s。读数：1440x420-light 列表 90px / 行 70px / 滚动 6308px；761x560-dark 列表 208px / 滚动 6190px；预设名称在 zh/en 下的菜单、chip、新增/编辑与 raw id 读数一致，名册读取各 1 次；目录控件在 1440-light 与 390-dark 下状态位于缓存标题下、无手动 TTL、只显式刷新。
- `npm pack --dry-run`：`@guowenzhang/dsh-mcp-manager@1.6.0`，包含 `cordis.patch.yml`（含安装顺序守卫）、`lib/`、`locale/`、双语 README、`docs/` 与 LICENSE，无可疑文件、无 `env`/`headers` 值。

### 本节未覆盖

- 未在本轮重新做隔离实例实测（npm 发布版宿主 + 独立 `DSH_HOME`）；README 里记录的隔离实例读数属于更早产物，本次只复跑了单元、harness 与浏览器 fixture 车道。
- 未覆盖：真实 `npx -y` 冷启动耗时、GUI 里由模型决定的调用路径、`tools/list_changed` 跨会话重同步、活动实例内运行中切换加载模式、活动实例里的 `lazy` 池复用、`mcp_search` 工具本身、预设平面新增/删除行与导入的浏览器实测、编辑弹窗逐行保存状态、设置写队列单测、用户 Include 的注释保留。

---

## 2026-12-05 全局平面在 Include 1.2 上消失的修复

### 环境与产物绑定

| 项 | 值 |
|---|---|
| 日期 | 2026-12-05T10:18:00+08:00 |
| 插件 | @guowenzhang/dsh-mcp-manager@1.7.4（HEAD 992aaee 之上） |
| 宿主（问题现场） | 桌面发行版内置 @deepseek-ai/dsh@0.2.3-alpha.3（`ArcuchiHarness/resources/app.asar`，2026-12-05T09:25 升级） |
| 宿主（本仓 harness 车道） | 源码 checkout `C:\02-codespace\deepseek-harness`（0.2.3-alpha.3），`DSH_HARNESS_ROOT` 指向它 |
| Node | v24.12.0 |
| lib/index.mjs | `0d7c084f810713be8445581841e9298057c8e9aae3258d19d45b520a4af3116b`（234682 字节） |
| lib/client.js | `fc7b9ff65b7245957650700f81e00c81d8e1f694e85c20570417b9f10973177c`（202019 字节） |

### 现场读数（用户桌面实例，只读观察）

- 新会话（宿主升级后）的系统提示里**没有** MCP 按需清单；`mcp_load(server)` 对每个全局行都返回 `unknown or disabled MCP server "…" — load one of the MCP servers listed in your system prompt`。
- 同一会话稍后收到一条系统更新，内容正是 6 台全局服务器的清单；此后 `mcp_load` 对同一批服务器成功（playwright-mcp 24 个工具、cua-driver 59 个工具）。
- 说明闸门把行「按住」时用实例 getter 表达了禁用，而清单读的就是这个 getter：先空、后（接管被释放后）恢复。

### 根因（源码证据）

- `@deepseek-ai/cordis-plugin-loader` 1.0.0-rc.8 / `@deepseek-ai/cordis-plugin-include` 1.2：`EntryTree` 已无 `write()`，改为 `commit(change)` + `flush()`（升级指南 v0.2.2-alpha.2 `cordis-loader-entry-trees`）。
- 插件 `isGlobalPlaneTree()` 要求 `filename` + `write()` → 对新宿主恒为 false → `gate.globalRows()` 空、晚接管判据失效。
- `listMcpRows()` 的 Loader 兜底分支读实例 getter `entry.disabled`（被闸门影藏） → 被按住的行报 `enabled: false` → 清单渲染为空段。

### 车道结果

| 车道 | 状态 | 读数 |
|---|---|---|
| typecheck | passed | `tsc --noEmit`，退出码 0 |
| build | passed | tsdown + build-client，产物 SHA 见上表 |
| unit | passed | `pnpm test`：**32 文件 / 337 项通过**（新增 `tests/mcp-rows.spec.ts` 4 项；`tests/mcp-gate.spec.ts` 的 include fixture 改为 Include 1.2 形状） |
| harness | **blocked（spec 与 0.2.3 漂移）** | 26/27 失败，失败点全在 spec 自己调的 `ctx.get('agentPresets').mount` / `compositionInventory`（`agentPresets` 上已无 `mount`，`ctx.get('agentPresets')` 为 undefined），以及 `ctx.get('mcpUiManager')` 尚未注册；不是本次改动引入，也不是本插件在真实宿主的失败（桌面实例功能可用）。未修 spec 前这一车道不能作为回归证据 |
| 隔离实例 | **未跑** | 需要 `npx @deepseek-ai/dsh@0.2.3-alpha.3` + 独立 `DSH_HOME` 与端口；本轮未启动，不宣称已通过 |

### 本节未覆盖

- 未在隔离实例上复跑「系统提示首轮就带清单」，只做了单元级（`listMcpRows` / `isGlobalPlaneTree` / 闸门影藏）验证。
- harness 车道的 7 个 spec 需按 0.2.3 的 agent-preset-registry / typert 契约重写后才可信。
- 桌面实例的修复效果需要安装新产物并重启宿主后才能看到，本轮未改动用户实例。


## 2026-12-05 隔离实例 A/B（源码宿主）

> 用户口径：验证插件一律用源码仓 `C:\02-codespace\deepseek-harness` 启动 web 端。

### 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-05T10:39:00+08:00 |
| 宿主 | 源码 checkout `C:\02-codespace\deepseek-harness`，`pnpm run start:web`（apps/cli `web`，tsx 直跑） |
| 插件 A（修复后） | `@guowenzhang/dsh-mcp-manager@1.7.4`，`link:` 到工作区仓（lib/index.mjs `0d7c084f…8116b`） |
| 插件 B（对照） | 同仓 `HEAD~1` 的 1.7.3 产物（`lib/index.mjs` 233914 字节），独立目录 `.scratch/mcp-manager-173` |
| 隔离方式 | `DSH_HOME` 分别为 `.scratch/harness-tests/mcp-fix-src-01`、`…/mcp-fix-src-173-01`；端口 28334 / 28335；轮次结束后两个进程都已停止 |
| 模型 | 本地 stub（`127.0.0.1:28351` / `:28352`，OpenAI completions + SSE），抓请求体看系统提示；不用真模型与日常凭据 |
| Node | v24.12.0（宿主声明 ^24.22.3，仅告警） |

### 场景

两个实例的 profile 相同：`mcp-manager-ui` 配 `loading: dynamic`，`mcp.cordis.yml` 声明一台 `@deepseek-ai/dsh-mcp-client` 行 `fixture-a`（fixture 启动时写标记文件），插件以 `link:` 装进 profile，然后在 web 界面发一条消息，读取 stub 收到的第一次请求。

### 读数

| 读数 | A：1.7.4（修复后） | B：1.7.3（对照） |
|---|---|---|
| 系统提示含 `MCP servers available on demand:` | **是** | **否** |
| 系统提示含 `- fixture-a — 测试用的 MCP` | **是** | **否** |
| 请求里存在 `mcp_load` 工具定义 | 是 | 是（说明插件本身加载了，只是清单空） |
| fixture 启动标记文件 | 不存在（dynamic 按住，未起进程） | 不存在（同样按住，说明按住逻辑不依赖本次修复） |

A 实例捕获到的原文片段：

```
MCP servers available on demand: Use `mcp_search` to find tools by what they do without loading a server, and
call `mcp_load` with one of these names to add that server's tools to this session — pass `query` to add only
what matches, or `tool` for one tool and its argument schema — and `mcp_unload` with the same name to release it again.
- fixture-a — 测试用的 MCP
```

### 结论

同一源码宿主、同一 profile、同一台 fixture 行，只换 `lib/`：旧产物清单为空，新产物清单有行。症状与用户报告一致，修复在同一环境下复现并消失。

### 本节未覆盖

- 未在 GUI 里让模型真的调用 `mcp_load`（stub 恒回 `OK`）；工具面只验证了定义存在。
- 未验证 `mcp_search` 的实际检索结果与多行清单的截断预算。
- 源码宿主与桌面发行版同为 0.2.3-alpha.3，但桌面里的 `@arcuchi/arcuchi-plugins` 组合未参与本轮。

---

## 2026-12-06 五项修复与 stdio 自动关闭（D36–D40）

### 改了什么

| 用户报告 | 对应改动 | 决策 |
|---|---|---|
| 改「服务器名」保存不生效 | 名册、按需清单与加载改认 config 里的 `serverName`；entry id 只当地址与设置键（1.7.4 本来就按 entry id 存，旧值不用迁移） | D36 |
| 编辑器「工具列表」看不全；主列表不显示工具数量 | 清单在自己的盒子里滚动；管理页清单上限独立为 2000（2026-12-07 被 D44 取代：清单不再有上限）；全局行只读可看；名册行显示工具数（只读已有记录，不为计数连服务器） | D37、D38 |
| dynamic/lazy 下 stdio MCP 没有到期自动关闭 | 三种方式：空闲超时（默认 300 秒）/ 即用即停 / 常驻；统一默认 + 单台覆盖；「全部加载」不动，设置页显示这一档时不显示该分组（D41/D42） | D39 |
| 三种加载模式说明不足，点击即生效 | 点选只预览，点「应用」才提交（2026-12-07 被 D43 取代：选了即刻保存）；每个模式六条要点，写原理、不用比喻 | D40 |
| 「标准模式 / 极简模式 / …」在本插件里作用不清晰 | 筛选选项改叫 `Agent：{名}`，选中后多一行说明；编辑器「使用范围」加说明 | D40 |

### 环境与产物绑定

| 项 | 值 |
|---|---|
| 日期 | 2026-12-06T23:32:57+08:00 |
| 插件 | @guowenzhang/dsh-mcp-manager@1.7.4（`master`，HEAD `218015c` 之上的未提交工作树） |
| 宿主包 | `@deepseek-ai/dsh@0.2.2-rc.5`（`node_modules`；本机没有 harness 源码 checkout） |
| Node | v24.22.2 |
| lib/index.mjs | `5592fe94cdf26ce91323b0f736a817a353b46c8fc546722c272495528657cd47`（248139 字节） |
| lib/client.js | `f4b1a4fff98764e4899bfd3d8f7e6c1810c894740a6f42e43fb9b1914d86ac04`（242593 字节） |

### 车道结果

| 车道 | 状态 | 读数 |
|---|---|---|
| typecheck | passed | `tsc --noEmit`，退出码 0 |
| unit | passed | `pnpm test`：**38 文件 / 424 项通过**（上一条快照 32 / 337；其中 3 项「名字键回退」用例已于 2026-12-07 删除，现为 421 项） |
| build | passed | tsdown + build-client，退出码 0；源码未变时两次构建产物 SHA 相同 |
| harness | **blocked（本机没有源码 checkout）** | `pnpm run test:harness` 依赖 `../../deepseek-harness`，本机不存在。用临时配置对已安装的宿主包跑：当前工作树与未改动基线（`git archive HEAD` 导出到临时目录）结果逐文件一致 —— 6 个文件失败 / 1 个通过（`on-demand-pool` 4/4），共 15 失败 / 12 通过。失败来自环境，不是改动引入，不能作为回归证据。临时配置与目录已删除 |
| 隔离实例 | **未跑** | 需要独立 `DSH_HOME` 与端口；本轮未启动，不宣称已通过 |

### 逐项读数（单元级：jsdom 组件测试 + 假连接池，没有真实进程）

| 报告项 | 用例 | 断言要点 |
|---|---|---|
| 改名后设置仍在原处 | `tests/mcp-identity.spec.ts` 4 项、`tests/row-keys.spec.tsx` 6 项（当天） | 键由 entry id 拼出，与服务器名无关；两份拼写（host / 浏览器）一致。「先读 entry id 键、再读名字键」的 3 项基于错误前提，已于 2026-12-07 删除 |
| 工具列表 | `tests/mcp-connection-probe.spec.tsx` 20 项（含清单上限提示）、`tests/client-css.spec.ts` 27 项 | 读满 2000 时显示「只列出了前 N 个」；`.toolsList` 有自己的 `max-height`；新 CSS 模块类名双向齐全 |
| 名册工具数 | `tests/mcp-tool-count.spec.tsx` 3 项、`tests/mcp-roster.spec.ts` | 显示宿主已有的数、读满显示 `N+`、没有记录时显示「工具数未读取」、读名册不连接 |
| 自动关闭（池） | `tests/mcp-pool.spec.ts`「stdio auto-close」8 项 | 空闲到点关闭且下次重开；即用即停下加载完即停、之后每次调用后停；并发调用只起一个进程、结束后关一次；常驻不关；调用中最后一个 claim 释放 → 调用结束才关；对旧连接 release 关的是现在在跑的连接；池销毁后不留定时器 |
| 自动关闭（工具面） | `tests/mcp-load.spec.ts`「stdio auto-close through the on-demand tools」4 项 | `lazy` / `dynamic` 两种载体的下一次调用都会重启已停的服务器；即用即停下每次调用重启；释放已停的服务器不会再拉起 |
| 自动关闭（设置） | `tests/mcp-lifecycle.spec.ts` 11 项、`tests/mcp-lifecycle-override.spec.tsx` 7 项、`tests/mcp-loading-preview.spec.tsx`「默认方式」4 项 | 默认 5 分钟；坏值收敛不抛错；HTTP 恒常驻；单台覆盖随「保存」写入、没改不写、「跟随默认」即清除；「全部加载」下提示不生效但仍可编辑；HTTP 行不显示这一项 |
| 预览 / 应用 | `tests/mcp-loading-preview.spec.tsx` 6 项 | 点选不写、点「应用」才写、还原不写；每个模式六条要点中英齐全，各模式说明互不相同（`dynamic` 与 `lazy` 的「加载时机」「自动关闭」两条文字相同，属预期） |
| Agent 筛选 | `tests/mcp-preset-name.spec.tsx` 2 项、`tests/mcp-loading-preview.spec.tsx`、`tests/mcp-lifecycle-override.spec.tsx`「使用范围」1 项 | 选项显示 `Agent：{名}`；选中后出现一行说明；编辑器新增与编辑两处都有「使用范围」说明 |

### 本节未覆盖（如实）

- 隔离实例未跑：**真实 stdio 进程到期退出、下一次调用重启的真实耗时**只在假连接池上验证过。
- GUI 外观（预览/应用按钮、自动关闭分组、工具列表滚动、名册工具数）没有在真实宿主里看过，只有 jsdom 断言与 CSS 字符串断言；CSS 字符串断言不能替代浏览器里的盒子测量。
- harness 车道 7 个 spec 仍需按当前宿主契约重写后才可信（见 2026-12-05 两节）。

## 2026-12-07 web profile 浏览器与真实 stdio 实测

补充上一节的真实宿主验证。用户授权临时使用现有 `web` profile、安装工作区 `link:` 插件、启动后台实例、添加测试服务器并用模型调用，测完还原。另行授权临时搬运 desktop 的模型配置；desktop 实例与配置均未修改。

### 环境与最终产物

- 宿主：本机 `dsh@0.2.2-rc.5`，`127.0.0.1:28731`；profile 为 `web`。它与 desktop 共用 `DSH_HOME` 和会话存储，**不属于完全独立的数据环境**。
- 浏览器：agent-browser 的独立 headless 会话 `mcptest`，1440 × 900；未改变用户 Chrome 设置。
- 模型：从 desktop 临时复制 `llm-pi-ai` 与 `agent-default-model` 两行后使用 AskMatt / High。web 原来的 magpie 地址拒绝连接，首条测试消息重试后失败；没有发生 MCP 调用。随后新建的会话成功完成 3 轮、4 次 `ping` 调用，界面显示总用量约 156K token（含各轮输入，缓存命中约 74%）。
- fixture：本地 Node stdio 服务器，提供 `ping` 与 60 个填充工具；`ping` 返回自身 PID 与 UTC 时间，事件日志记录启动、列举、调用、stdin 关闭和正常退出。单台策略设为「空闲超时 10 秒」，默认仍为 300 秒，加载方式为「动态插入」。
- `lib/index.mjs`：`5592fe94cdf26ce91323b0f736a817a353b46c8fc546722c272495528657cd47`（248139 字节）。
- `lib/client.js`（浏览器实测所用）：`d816a2b06f55af2a4013b953a4e4e854a1a484e3a22b3f1c2c683f831eb482cf`（242628 字节）。
- `lib/client.js`（最终产物）：`605c8ff6cac8050783ad968c85482a5f9dc26b3f32086ad94a2dfd4d53e5b149`（241579 字节）。与实测所用只差一处：删除「读不到 entry id 键就按服务器名再读一次」的回退函数及其两处调用。它基于一个错误前提（见 D36 的更正），对照 1.7.4 代码确认不需要后删除。
- 最终复跑（2026-12-07 09:08，Asia/Shanghai）：`pnpm run typecheck`、`pnpm test`（38 文件 / 421 项）、`pnpm run build` 全部退出码 0。

### 浏览器观察

| 项目 | 观察结果 |
|---|---|
| 加载方式预览 / 应用 | 三档说明可见；点选显示「正在预览」与当前生效模式，配置文件不变；点应用写入模式，刷新后保持；还原预览不写文件 |
| 默认自动关闭 | 空闲超时 / 即用即停 / 常驻可切换并保存；仅空闲超时显示秒数输入；配置写入 `lifecycle.stdio` |
| 单台覆盖 | 新增 stdio 行后出现四档控件（含跟随默认）；保存后 `lifecycle.overrides.preset:standard:autoclose-fixture` 为 idle / 10 秒 |
| 工具列表 | 61/61 个工具，列表内部滚动（scrollHeight 1655 > clientHeight 414）；token 提示可见，底部工具可通过内部滚动查看 |
| 主列表计数 | 保存后显示 `autoclose-fixture` 和「61 个工具」 |
| Agent 说明 | 筛选显示「Agent：标准模式」，旁边说明全局行与所选 Agent 行的作用；编辑器显示使用范围说明 |

真实浏览器发现并修复一处 CSS 问题：自动关闭控件的 `.panel { display: flex }` 覆盖浏览器默认 `[hidden]` 样式，导致四段说明同时显示。已添加 `.panel[hidden] { display: none }`；重建、刷新后确认隐藏段计算样式为 `display: none`。此前 jsdom 与 CSS 字符串断言未发现这一问题。

### 真实进程读数

以下为 fixture 的 UTC 时间；服务器即时返回，因此「调用 → 退出」近似代表调用结束后的空闲间隔。

| 场景 | PID | 调用时间 | 正常退出时间 | 间隔 |
|---|---:|---|---|---:|
| 首次 `mcp_load` 后调用 `ping` | 36648 | 00:37:59.802 | 00:38:09.806 | 10.004 秒 |
| 已自动关闭后直接再次调用，未重新 `mcp_load` | 36986 | 00:39:01.899 | 00:39:11.902 | 10.003 秒 |
| 连续两次调用复用同一进程 | 37341 | 00:40:11.629、00:40:11.636 | 00:40:21.643 | 距最后一次 10.007 秒 |

三组均在退出后用 `ps` 确认 PID 已消失，无 fixture 进程存活。第二组新进程从启动到 `ping` 约 4 ms，第三组约 4 ms；这些只代表该本地 fixture 的耗时，不代表真实 MCP 或 `npx` 冷启动性能。新增弹窗列举工具也已验证列举后立即关闭临时进程。

另观察到一次宿主重启后、模型调用前的短暂进程：一个在 12 ms 后关闭，另一个由宿主 `dsh-mcp-client` 初始化、列举后在约 432 ms 内关闭。原因未定位；后续页面刷新未新增事件，第二次重启后监听 20 秒未新增事件。**本轮不能据此宣称所有启动路径都零拉起**。

### 还原与残留

- 后台测试实例全部停止，28731 无监听；headless 浏览器已关闭。日常 desktop 的 PID 88489 与启动时间保持不变。
- web 的所有非 `node_modules` 文件与测试前备份逐字节一致，无额外文件；依赖声明、模型配置、加载方式和生命周期设置均还原。测试 MCP 行、自动创建的 include 文件、插件符号链接及本次安装日志已删除；`node_modules/.pnpm/lock.yaml` 恢复为基线锁文件。
- web 专用工具目录缓存经核对创建于本次测试期间（07:45:29），且只含 `autoclose-fixture` 一条记录，已删除该 profile 专用缓存目录；其他 profile 的缓存未操作。
- `node_modules` 顶层与 `.pnpm` 条目恢复原集合。pnpm 内部的校验时间戳因安装发生变化，基线未保存其原值，不宣称整个目录字节级还原。
- 两条测试会话已归档。当前界面没有删除入口，**会话内容仍留在共享存储中**；未直接操作共享会话文件。模型用量也无法撤销。
- 测试前已有的 `dsh-session-sqlite` 链接目标不存在，启动及插件 reconcile 会报错；原样保留。
- 截图和 fixture 日志暂存 `/tmp/dsh-mcp-autoclose-test/`，profile 基线备份暂存 `/tmp/dsh-web-profile-baseline-20261207-072752/`，便于复核。

### 仍未覆盖

- 最终界面产物（删除名字键回退后）没有重做交互实测，上面的界面观察属于删除前的产物。补充（2026-12-07 09:34）：最终 client 已在真实浏览器打开确认「服务器」页、「设置」页与「新增 MCP」弹窗正常渲染，没有重做点选、保存等交互。
- 真实宿主的「延迟加载」关闭 / 重启、即用即停、常驻、HTTP 与「全部加载」对照：有单元级覆盖，本次模型调用只测「动态插入 + 单台 idle 10 秒」。
- 长调用跨过超时点、多个会话共享连接：有池单元测试，本次 fixture 未作真实进程验证。
- 复核发现一处不影响结果的竞态：调用进行中最后一个会话释放了某台服务器，而调用结束前另一个会话又加载了它，这台服务器仍会在调用结束时关闭一次（新持有者下次调用时自动重开，多付一次启动，调用不失败）。已报告，未改。
- `tools/list_changed` 触发的重新列举不计入「活动」：空闲定时器可能在重列途中关连接，失败会被捕获并记警告，下次调用重开。影响小，未改。
- 修改已有服务器名的浏览器保存往返：有身份与设置键单测，本次界面只新增测试行。
- 2000 项上限、`npx` 冷启动和跨会话 `tools/list_changed`：本次未实测。
- harness 车道的本机环境问题仍未解决；本次真实宿主观察不能替代完整兼容车道。


## 2026-12-07 设置整页布局统一及自动关闭联动（D41）

- 类型检查、38 文件 / 422 项单元测试、build 均成功。静态设计检查返回空列表。
- 全部加载：默认策略控件和单台覆盖隐藏；切回适用模式恢复的回归测试通过。首版联动绑在已生效的加载方式上，用户指出点选「全部加载」后「默认方式」不变；已改为跟随正在显示的那一档（含预览），并补一项「点选即隐藏、还原即恢复、两项设置都未写入」的测试。真实浏览器没有点击应用修改加载方式，此项以组件测试验证。
- web profile 已链接的实际页面：检查设置上半部、下半部，以及 600×900 窗口；加载方式说明无外框，默认方式与秒数控件靠右，目录状态无额外卡片。正常宽度设置滚动区无横向溢出。
- 截图：/tmp/dsh-mcp-autoclose-test/shots/d41/30-unified.png、31-unified-bottom.png、32-unified-narrow.png。
- 联动改为跟随正在显示的那一档后，在真实浏览器复测：已生效「动态插入」时默认方式有 3 档、选中「空闲超时」、有秒数框；点「全部加载」（预览）后两处控件隐藏、显示原因句与预览提示；点「还原」后恢复为「空闲超时」。两次读取之间没有点「应用」，加载方式未被改写。截图：同目录 40-preview-eager.png。
- 期间一次构建因语法错误失败，`lib/client.js` 缺失约半分钟，同一轮里读产物的 `tests/preset-name.spec.ts` 有 1 项失败；修正后重建，之后连续 20 轮均为 38 文件 / 423 项通过。
- `lib/index.mjs`：SHA-256 `5592fe94cdf26ce91323b0f736a817a353b46c8fc546722c272495528657cd47`，248139 字节。
- `lib/client.js`（当轮最终产物，已被 D42 一节的产物取代）：SHA-256 `ceaa160b8d220052134f298418e3eebda2e9a35a42098cf593e8cf735690db2f`，242500 字节。
- 2026-12-07 稍后修订：上面「显示原因句」的做法已取消——整个分组（以及全部加载下用不上的其它分组）直接不显示，见下一节 D42。

## 2026-12-07 全部加载下隐藏用不上的内容（D42）

- 起因：用户问「全部加载有工具检索么？」并要求「不能选的都应该隐藏」。核对代码后确认全部加载下用不上的内容共四类：七个策略字段（工具检索 / 加载与列出 / 工具注解与安全三组）、行描述、单台自动关闭与默认自动关闭、行工具规则。本轮把它们在页面显示「全部加载」时全部隐藏；分组改名「本地服务器自动关闭」；「MCP 加载方式」标题加粗。
- `pnpm run typecheck` 退出码 0；`pnpm test` **38 文件 / 435 项通过**（构建后连续 3 轮相同）；`pnpm run build` 通过。
- 本轮新增或改写的测试：
  - `tests/mcp-loading-preview.spec.tsx`（16 项）：默认自动关闭分组在全部加载下**不在页面上**（没有控件也没有说明句），已存策略在切回后原样回来；点「全部加载」即整组消失、点「还原」恢复，两项设置都未写入；动态插入、延迟加载下分组都在；页面把正在显示的那一档（含预览）传给设置分组和编辑器；名册行在全部加载下没有描述也没有「添加描述」、搜索框只按名称、描述里的词不命中；点「还原」后描述回来。
  - `tests/mcp-catalog-controls.spec.tsx`（13 项）：设置分组在动态插入、延迟加载下齐全（7 个策略控件）；全部加载下只剩「工具目录缓存」，没有勾选框和数字框，刷新仍可用且不写设置；不再显示全部加载时分组带着原值回来。
  - `tests/mcp-connection-probe.spec.tsx`（21 项）：全局行的工具列表没有任何规则控件（无勾选框、无「全选/全不选」、无 token 提示句），保存不写规则；全部加载下的预设行：没有描述和自动关闭字段，工具列表只读且不提上限，保存不写规则，描述与自动关闭保持原样（描述走原有的同值回写，数据不变）。
  - `tests/mcp-lifecycle-override.spec.tsx`（9 项）：单台自动关闭在动态插入、延迟加载下有、全部加载下没有；全部加载下保存不动已存策略。
- 真实浏览器（web profile 临时链接安装，1280×900；未点「应用」，加载方式始终是已生效的「动态插入」）：
  - 设置页签：点「全部加载」后页面上只剩加粗的「MCP 加载方式」（实测 `font-weight: 600`、14px）和「工具目录缓存」；点「还原」后五个分组齐全（本地服务器自动关闭 / 工具检索 / 加载与列出 / 工具目录缓存 / 工具注解与安全）。
  - 为验证编辑器，在测试实例里用页面新增了一台本地测试服务器（`fixture`，node 运行 `/tmp/dsh-mcp-autoclose-test/fixture/server.mjs`，61 个工具，写了描述）。动态插入下：行显示描述，编辑器有描述与自动关闭（跟随默认），工具列表 61 个勾选框加「全选/全不选」。
  - 预览全部加载：行只剩「fixture · 61 个工具 · 标准模式」，没有描述也没有「添加描述」，搜索框提示为「筛选名称」；搜描述里的词「测试用」得「匹配 0 / 共 1 行、没有匹配的服务器」，搜名称「fix」命中 1 行；编辑器配置页只剩使用范围、服务器名、JSON 配置；工具列表 61 行、0 个勾选框、无按钮，首行是只读说明。
  - 点「还原」后：行上的描述与搜索提示恢复，搜描述里的词命中 1 行。
  - 测试行留在测试实例里供复查，整个 web profile 之后会从基线快照恢复。
- 截图：/tmp/dsh-mcp-autoclose-test/shots/d42/10-normal.png、20-preview-eager.png、21-preview-eager-list.png、30-add-dynamic.png、31-list-dynamic.png、32-editor-tools-dynamic.png、33-list-preview-eager.png、34-editor-config-preview-eager.png、35-editor-tools-preview-eager.png、40-after-revert-settings.png。
- 测试文件不在 `tsconfig.json` 的 `include` 里；用临时配置单独检查过本轮改动的四个测试文件，本轮新增的行无类型错误，剩余报错为这些文件原有的写法（临时配置已删除）。
- `lib/index.mjs`：SHA-256 `5592fe94cdf26ce91323b0f736a817a353b46c8fc546722c272495528657cd47`，248139 字节（宿主半边未改）。
- `lib/client.js`：SHA-256 `aea832213fd1611caf4bccc74871d106b61e4858f43b698e3514b77044b49d2e`，244388 字节。
## 2026-12-07 选了即刻保存、工具清单读全、删「已保存」、关闭方式行（D43–D46）

- 起因（同一批四条）：① 「默认方式」那一行要单独一行、名称与选项同排，改名「关闭方式」，说明写「stdio 运行的 MCP 服务的关闭方式」，每档那句说明放到「空闲多久后关闭」下面；② 设置页各行的「已保存」删掉；③ 「单台服务器最多拉取」删掉，工具清单必须读全；④ 加载方式下方的「取消 / 应用」删掉，选了即刻保存。
- `pnpm run typecheck` 退出码 0；`pnpm test` **38 文件 / 442 项通过**（最终构建后又连续两轮相同）；`pnpm run build` 通过。
- 本轮新增或改写的测试：
  - `tests/mcp-loading-mode.spec.tsx`（19 项；由 `mcp-loading-preview.spec.tsx` 改名，改写 7 项、新增 3 项）：点「全部加载」就调用写入，控件显示那一档并禁用，下方「正在保存加载方式……」，选择器里没有任何按钮；写入结束后归于空白；写入失败时控件回到已生效的一档、显示原因，再点一次就是重试；点已生效的一档不写；存储跟上后不再算保存中；说明、自动关闭分组、名册行描述与搜索都跟随正在显示的那一档，保存失败即恢复；「关闭方式」行名称与说明在左、三段在右，秒数在前、那句说明在后；行内保存状态只有「保存中」，之后归于空白。
  - `tests/mcp-catalog-controls.spec.tsx`（14 项）：设置分组共 6 个策略控件，没有「单台服务器最多拉取」，字典里也没有相关文案；已存的 `optimize.maxTools` 不影响页面；开关两次写入依次显示「保存中 → 空白 → 保存中 → 保存失败」，全程没有「已保存」。
  - `tests/mcp-discovery.spec.ts`（12 项）：读完整清单；空页后面还有游标时继续读；游标绕圈即停并说明；重复页即停并说明；每页都有新工具的坏服务器读到第 512 页放弃。
  - `tests/mcp-load.spec.ts`（47 项）：三页共 450 个工具全部进会话；页重复时结果说明没读完。
  - `tests/mcp-probe.spec.ts`（13 项）：2001 个工具全部列出（超过原来的 2000 上限）并在重启后从目录恢复；页重复时说明没读完；刷新 HTTP 行读到完整清单。
  - `tests/mcp-connection-probe.spec.tsx`（20 项）：2001 个工具每个都有勾选框、没有「没读完」提示；「没读完」的提示句在测试连接与工具列表旁各出现一次。
- 真实浏览器（web profile 临时链接安装，headless 会话 `mcptest`，1280×900；另看 640 与 520 宽）：
  - 宿主半边也改了（读全清单），但测试实例没有重启，仍在运行旧的宿主代码；「读全」这一条只由上面的自动化测试验证。浏览器验证的是页面半边。
  - 「关闭方式」行：左边「关闭方式」与「stdio 运行的 MCP 服务的关闭方式。」，右边三段（选中「空闲超时」）；下面「空闲多久后关闭（秒）」在左、数字框 300 在右，再下面一句「上一次调用结束 300 秒后关闭……」。640 宽时仍是同一排；520 宽时说明换成两行、三段仍同排；两种宽度都没有横向溢出。
  - 「加载与列出」只剩「默认只列工具名与描述」一行。
  - 点「全部加载」后立刻读取：三段全部禁用、下方「正在保存加载方式……」、页面只剩「工具目录缓存」一个分组；约 1.5 秒后三段恢复可用、提示消失、顶部弹出「加载方式已保存」。选择器里没有任何按钮。点回「动态插入」后五个分组齐全；再点一次已生效的「动态插入」，没有写入、没有任何提示。
  - 切换「默认只列工具名与描述」两次：写入期间行内显示「保存中」（`data-state="saving"`），结束后归于空白（`data-state="idle"`），没有「已保存」；开关已恢复为开。
  - 测试实例已恢复为「动态插入」，测试行 `fixture` 未改动，页面无报错；headless 浏览器已关闭。
- 截图：/tmp/dsh-mcp-autoclose-test/shots/d43/10-settings-top.png（关闭方式行）、11-settings-mid.png（加载与列出只剩一行）、23-pick-eager-in-flight.png（保存进行中）、20-pick-eager-saved.png（保存完成）、22-restored-dynamic.png（点回后）、30-narrow-640-lifecycle.png、31-narrow-520-lifecycle.png（窄窗口）。
- 测试文件不在 `tsconfig.json` 的 `include` 里；用临时配置单独检查过，本轮改动的测试文件里新写的行无类型错误，剩余报错是这些文件原有的写法（临时配置已删除）。
- `lib/index.mjs`：SHA-256 `bf6f53ec28dc321f1a492d46c9232ed569a7eb5cce6579ad1f58cb321a593f59`，247961 字节。
- `lib/client.js`：SHA-256 `95e584111c89dca5f07419da95c829a80512285d9b30501febfcc1c1b6c32800`，238381 字节。

## 2026-12-07 新增默认全局、加载方式后台保存、行描述只读、同字号、目录只报总数（D47–D51）

- 起因（同一批五条，用户先说「似乎问题更多了」）：① 「添加 MCP 的时候，默认的使用范围是全部」；② 「修改 MCP 加载方式异步保存，不要阻塞，不要提示」，追问「要等 2 秒不是很不科学么？为什么要这么久？」，保存失败选「失败也不提示」，速度「应该 0.1 秒才完成才对」；③ 「服务器列表为什么点不开东西？」并要求「列表页不能直接编辑 description，必须打开编辑，列表还要额外显示 tool 数量」；④ 「「空闲多久后关闭（秒）」字体也不对，应该和「关闭方式」一个字号」；⑤ 「工具目录缓存，就不需要列出工具列表了，列两个总数即可」。
- `pnpm run typecheck` 退出码 0；`pnpm test` **39 文件 / 455 项通过**（最终产物上又跑一轮相同）；`pnpm run build` 通过。本轮只改页面半边，`lib/index.mjs` 与上一轮逐字节相同。
- 本轮新增或改写的测试：
  - `tests/mcp-loading-mode.spec.tsx`（由 19 项增至 23 项）：点选立刻写入、从点击起显示所点的那一档，写入进行中控件仍可用；第一次写入没返回就点第二档，两次写入按点的顺序排上；写入失败不出任何提示、页面停在所点的那一档；点已生效的那一档不写；宿主的快照追上后页面不变；「新增 MCP」打开在全局平面；行上的描述是文字，点行的任何一处都打开编辑窗口，唯独开关不打开；没有描述的行以文字提示「添加描述」；点了「全部加载」行上就不带描述，那次写入失败也不弹回。
  - `tests/mcp-connection-probe.spec.tsx`（由 20 项增至 25 项，新分组「where a new row starts: the global plane」）：已有全局文件时直接停在全局且不请求创建；缺文件时让宿主创建；创建结果为 pending / failed 时改为落在第一个预设；宿主打不开全局平面时落在第一个预设且不请求。
  - `tests/mcp-catalog-controls.spec.tsx`（14 项，其中两项改写）：缓存分组里只有两个总数、没有逐台的列表项；宿主传来任何逐台信息也不显示服务器名。
  - `tests/settings-controller-loading.spec.ts`（新文件，4 项）：存的就是所点的那一档时不写；两次点选按顺序排队，快照还显示旧值时第二次也照写；快照追上后重新把「存的就是这一档」当作不用写；失败的写入不堵住排在后面的那次。
- 保存为什么慢（真实浏览器里用 `performance.now` 对设置文件的修改时间）：切到「全部加载」时保存请求 1800 毫秒才返回，文件在请求开始后约 70 毫秒就已写好；切回「动态插入」请求 159 毫秒、文件约 86 毫秒写好。慢在宿主的 `settings/mutate` 要等新方式完全生效才回话（「全部加载」要把每台服务器启动并连上，chrome-devtools 一台约 1.7 秒），不在写文件。所以改成页面不等这次请求。
- 真实浏览器（web profile 临时链接安装，headless 会话 `mcptest`，1280×900；实例未重启，只刷新页面取到新的 `lib/client.js`）：
  - 服务器页签：每行是「名字 · N 个工具」、范围芯片、开关；行里唯一的控件是 `BUTTON[role=switch]`，描述是一个 `SPAN`。点描述文字、点名字、点行的空白处都打开「编辑 MCP 服务器」。
  - 点「新增 MCP」：落点下拉的值是「全局」，保存按钮可用。
  - 设置页签：「关闭方式」与「空闲多久后关闭（秒）」量到的都是 14px / 400（「MCP 加载方式」是 14px / 600 的加粗行标题，「目录状态」14px / 400）。工具目录缓存一组只有标题、提示、「目录状态 已缓存 2 台服务器 / 94 个工具」和「刷新」「清空缓存」，列表项 0 个。
  - 加载方式：每次点选后第一次取样控件就显示所点的那一档，全程没有禁用、没有「正在保存」、没有「加载方式已保存」提示条、没有失败文字。点「延迟加载」后说明与自动关闭分组照常；连点「全部加载」「动态插入」，最终文件里存的是 `dynamic`；单点「全部加载」存的是 `eager`，同时自动关闭分组与行上的描述立刻隐藏。页面无报错。
- 测试实例已恢复为「动态插入」（设置文件里 `loading: dynamic`，13:16:17）；headless 浏览器已关闭。整个 web profile 之后仍会从基线快照恢复。
- 截图：/tmp/dsh-mcp-autoclose-test/shots/d47-51/10-servers.png（服务器页签）、11-editor-from-description.png（点描述打开的编辑窗口）、12-add-default-global.png（新增 MCP 落在全局）、13-settings-top.png（设置页上半）、20-after-pick-lazy.png（点延迟加载后）、21-settings-lifecycle-and-catalog.png（关闭方式行与下方各行）、22-settings-catalog.png（工具目录缓存只报两个总数）。
- 测试文件不在 `tsconfig.json` 的 `include` 里，本轮没有单独对测试文件跑类型检查。
- `lib/index.mjs`：SHA-256 `bf6f53ec28dc321f1a492d46c9232ed569a7eb5cce6579ad1f58cb321a593f59`，247961 字节。
- `lib/client.js`：SHA-256 `e1d07011c1cc07a675c21142a42e5b26ef8a489578e81a0314383f342c4d32eb`，229621 字节。

## 2026-12-07 跟随默认时空闲秒数只读（D52）

- 起因：用户截图圈出编辑窗口的「自动关闭」，要求「每个 mcp server 的配置，如果选了默认跟随，空闲多久关闭也跟随」。此前选「跟随默认」时「空闲多久后关闭（秒）」照常可改，一改这台就变成自己选了「空闲超时」。经确认选「保留秒数框，但只读」。
- 规则：编辑窗口里选「跟随默认」时，秒数框还在、显示「设置」页的数字并跟着它变，但禁用不能改；数字调到弱化文字那一档的颜色（rgb(129,133,140)），不能改的原因写在字段外层的提示（`opt.lifecycle.timeout.inherited`，悬停可见——禁用的输入框自己不弹提示）。要自己定秒数就选「空闲超时」：数字恢复黑色、可以填这台自己的值（从默认的 300 起步）。设置页的默认方式下秒数框照常可改。
- 实现：`McpLifecycleControl` 在「跟随默认」时给输入框加 `disabled`；`.numberInput input:disabled` 配灰——设计系统没有给禁用输入框配色，宿主在输入框上设了文字填充色，所以 `color` 与 `-webkit-text-fill-color` 一起写。
- `pnpm run typecheck` 退出码 0；`pnpm test` **39 文件 / 456 项通过**（构建后又跑一轮相同）；`pnpm run build` 通过。`lib/index.mjs` 仍为 `bf6f53ec…`（247961 字节）；`lib/client.js` = `57170ec5cfddfd17c84733947d315a5925b50fb9dcc4093f748f6a14a322a666`，230543 字节。
- 本轮新增或改写的测试：
  - `tests/mcp-lifecycle-override.spec.tsx`（由 9 项增至 10 项）：默认空闲 120 秒时框显示 120 且禁用、外层带原因；默认改成 45 秒后框跟着变、仍禁用、不产生这台自己的策略；点「空闲超时」后框恢复可改、值接默认的 45、保存写入 idle/45。
  - `tests/mcp-loading-mode.spec.tsx`（23 项）：设置页用例补一句断言——默认方式下秒数框不禁用。
- 真实浏览器（web profile 临时链接安装，headless 会话 `mcptest`，1280×900；实例未重启，只刷新页面取到新的 `lib/client.js`；全程只看不存）：打开 `fixture` 的编辑窗口，「跟随默认」下秒数框 `disabled`、数字 300 灰显 rgb(129,133,140)、外层 `title` 是原因提示；点「空闲超时」后数字恢复 rgb(15,17,21)、可改、值接默认的 300；点回「跟随默认」再次禁用；点「取消」关闭，设置文件未动（修改时间不变），页面无报错。
- 截图：/tmp/dsh-mcp-autoclose-test/shots/d52/10-editor-inherit.png（跟随默认，灰显）、11-editor-own-idle.png（自己选空闲超时）、12-settings-default.png（设置页照常可改）。

## 2026-12-07 代码验收后的六条修复（D53）

- 起因：交付前 `gemini-4-neon` 代码验收列出 6 条 P0/P1。逐条先在测试里复现为真再修（修复前 6 项新测试都是红的），没有改动已确认的交互设计。
- `pnpm run typecheck` 退出码 0；`pnpm test` **39 文件 / 461 项通过**；`node --test tests/plugin-metadata.test.mjs` 2 项通过；`pnpm run build` 通过。新增 5 项测试；其中「A→B→A 连点」与「写入未返回时快照先到」两项先在**未修复**的代码上跑过，确认是红的，其余三项（重复名只收一次、清空描述、重启用失败保留 claim）只在修复后跑过。
- 本轮新增或改写的测试：
  - `tests/mcp-discovery.spec.ts`（重复页一项改写）：`['a','b']` 且 `truncated: true`——重复名不再收第二遍。
  - `tests/mcp-load.spec.ts`（47 项，重复页一项改写）：`total` / `loaded` 都是 2，且动态插入下真的注册出 `mcp__alpha__a` / `mcp__alpha__b`（修复前注册会抛 `listed tool "a" more than once`）。
  - `tests/mcp-connection-probe.spec.tsx`（25 → 27 项，新分组「the row line the model reads」）：清空存过的描述会写入空串、没动过不写。
  - `tests/mcp-loading-mode.spec.tsx`（23 → 24 项）：A→B→A 连点，第一次写入的 A 快照落地后页面仍停在 A，B 的快照落地也不把它带回 B。
  - `tests/settings-controller-loading.spec.ts`（4 → 5 项）：写入没返回时快照先显示这一档，再点同一档不再写第二次。
  - `tests/mcp-pool.spec.ts`（新用例）：空闲超时停掉连接后重启用失败，claim 仍在表里，下一个连接接管，`release` 仍能把它停掉。
- 本轮没有在真实浏览器里复跑：改动都落在已经用 jsdom 覆盖的分支上（重复名、描述写入、连点顺序、池的 claim），页面外观与文案没有变；web profile 在这一批的最后被恢复到基线，测试实例已关闭。
- 顺带删掉的死代码与过期注释：`McpManager` 的 `optimize` 构造参数（`src/index.ts` 与 `tests/mcp-probe.spec.ts` 的调用点一并去掉）、`McpSection.module.css` 里重复的 `.formJson:focus-visible`、`McpLifecycleControl` 反着写的注释、`src/types.ts` 与 `McpEditor.tsx` 里「页面有自己的上限」的旧说法；`.numberInput input:disabled` 加 `pointer-events: none`，禁用秒数框的外层提示因此能被悬停到。
- `lib/index.mjs`：SHA-256 `1535c26cab0e7db966ffce9294346321c055aaf09496a65655ed203cec373064`，247941 字节。
- `lib/client.js`：SHA-256 `97ebdfc5418f2d60b9c5a58e7d05137ad0b8424ed94907c091a0e61e243f96a9`，231066 字节。

## 2026-12-07 刷新覆盖所有服务器、列表跟随、工具页签先读缓存（D55）

- 起因：用户点完设置页的「刷新」（反馈「已刷新 8 台 HTTP/SSE 服务器目录」）回到服务器列表，发现数字没变。查因：刷新只连 HTTP/SSE；刷完没通知列表重读；列表的工具数优先取会话里那条活连接，会盖住刚刷新的目录。
- `pnpm run typecheck` 退出码 0；`pnpm test` **39 文件 / 467 项通过**（连续跑三轮相同）；`node --test tests/plugin-metadata.test.mjs` 2 项通过；`pnpm run build` 通过。
- 产物：`lib/index.mjs` SHA-256 `15ee43ce79dce537846b8aa534c391ca63b2d35ea34d9b460b87d3d3a38611be`（250495 字节）；`lib/client.js` SHA-256 `3d329fb75a3955cb5c85e5d3d859ff24cc9e48257a3eeeb86059fcee8117a6b7`（236215 字节）。
- 本轮新增或改写的测试：
  - `tests/mcp-probe.spec.ts`（13 → 16 项）：原来那条「只刷 HTTP、本地记录不动」拆成「本地声明也会刷新并替换旧记录」（含失败时保留旧记录）与「远程拿不到时保留旧记录」；新增「编辑器读到的缓存」两项——命中时给工具名、描述与 token 且不连接，配置改过就不命中且不绑行键（`stats()[0].key` 仍是回落标签）。
  - `tests/mcp-connection-probe.spec.tsx`（27 → 28 项）：打开工具页签只读缓存、`listMcpTools` 不被调用、页签标注「来自缓存」；点「刷新」才连一次，标注消失。
  - `tests/mcp-catalog-controls.spec.tsx`（14 → 15 项）：刷新失败不通知；刷新成功通知一次；「清空缓存」也通知（它同样改变列表上的数字）。
  - `tests/mcp-connection-probe.spec.tsx` 再加一项「失败时显示真实原因」：拒绝原因带 `reason: 'spawn uvx ENOENT'` 时，探测与工具页签都显示「…：spawn uvx ENOENT」，不再显示那句笼统英文。
- 一处测试环境的事实（不是产品行为）：一次刷新里两张不同 transport 同时首连时，测试对 SDK 动态 `import` 的 mock 会有一路拿到真实模块（`this._transport.start is not a function`），只在整仓并行跑时出现、单跑不复现。因此宿主那两条刷新用例按 transport 各自连接一次；产品侧并发的动态 import 由 Node 自己去重，不受影响。
- 关于旧断言：`tests/mcp-probe.spec.ts` 的「只刷 HTTP」「活连接优先」与 `tests/mcp-connection-probe.spec.tsx` 里依赖「进页签就连接」的用例都是**随行为改写**的，它们锁的正是这次被推翻的旧规则，不算回归。
- 顺带定位到的真实故障（未改代码）：桌面端从图标启动时宿主 `PATH=/usr/bin:/bin:/usr/sbin:/sbin`，`uvx`/`npx` 在 `/opt/homebrew/bin` 下，于是 stdio 行起不来。同一份配置与宿主环境、只把该目录加进 PATH 后，`uvx mcp-atlassian` 1.7 秒列出 61 个工具；按现在的 PATH 直接 `spawn uvx ENOENT`。用户选择先只显示原因，PATH 处理待定。
- 本轮没有在真实浏览器里复跑：改动集中在两个 Remote、列表的取数与通知、以及工具页签的三个状态，jsdom 已覆盖；页面外观与文案顺序未变，只多了一个按钮与一行提示。

## 2026-12-07 工具搜索改用 BM25（D56）

- 起因：用户要求把工具搜索「改成用 BM25」，并参考 `Dumbris/mcpproxy`。旧规则要求查询里的每个词**原样**出现在名字、标题或描述里，多台服务器各自排再拼接；于是 `readMcpToolsCache` 搜 `mcp tools` 搜不到，中文只能整段包含。
- `pnpm run typecheck` 退出码 0；`pnpm test` **39 文件 / 479 项通过**（连跑三轮相同）；`pnpm run test:metadata` 2 项通过；`pnpm run build` 通过。
- 产物：`lib/index.mjs` SHA-256 `dfafc97eed5bac460d496cca929b7e543349d83b7a07b4c83cb21841992440d7`（257319 字节）；`lib/client.js` SHA-256 `105eb17d1725020c42edd8d66ad23a95ecc43d6b9d3a276bd2027d4def7527b1`（237020 字节）。
- `lib/client.js` 比上一版多 15 行（约 1KB）：浏览器端与宿主共用 `mcp-optimize.ts`，那份英文停用词表被打进了浏览器包，打包工具没有把它裁掉。浏览器端不调用搜索，不影响功能；没有为它另开模块。
- 对构建产物本身做过的检查（没有写成仓库里的测试）：直接加载 `lib/index.mjs`，用 16 个接近真实的工具名跑中英文查询——`mcp tools cache` 第一是 `readMcpToolsCache`，`截图` 与 `图片` 各自只命中自己的工具，`搜索工具` 第一是 `search_tools`；`toolMatchesQuery` 与 `matchTools` 的结论逐个一致。代码评审给的例子也在产物上复核：`git`、`e-mail`、`identity`、`project`、`address`、`google`、`catalog` 都不再带出无关工具，`the`、`do`、`all` 什么都匹配不到。
- 本轮新增或改写的测试，按 TDD 一次一个切片：
  - `tests/mcp-optimize.spec.ts`（21 → 30 项）：改写「每个词都必须出现」为「部分命中也列出、命中多的排前」；新增「不匹配的不列出」「英文按开头匹配（反向不算）」「三个字母以下的词只匹配自身」「中文必须相邻才命中」「中文命中整句的排在命中一部分的前面」「忽略英文停用词」「全是虚词的查询什么都匹配不到」「少见的词比人人都有的词值钱」「驼峰与下划线按词切」。原有的「名字完全相同排第一、名字命中排在描述命中前面」保留。
  - `tests/mcp-load.spec.ts`（47 → 50 项）：新增「所有服务的工具一起排」（排在后面的服务器里，名字完全匹配的工具排到第一）、「加载与搜索同一套匹配」、「全是虚词的查询什么都不加载且不留空的挂载」。
- 红在绿前：新增与改写的 13 条里，10 条先在当时的实现上确认是红的再改；另外 3 条（不匹配的不列出、驼峰与下划线、加载与搜索同一套匹配）直接通过，作为防回归保留。
- 代码评审改掉的两处（都先补了失败的测试）：英文原本双向按开头匹配，评审实测搜 `address` 会命中 `git_add`、搜 `git` 会带出描述里写着 `e.g.` 的工具，改成只按查询词的方向并给三个字母的下限；查询全是虚词时原本等同于空查询，会让 `mcp_load` 加载整台服务，改成什么都匹配不到。
- 随行为改写的旧夹具：`mcp_call` 的「没被加载的工具会被拒绝」原本拿单字母 `a` 当查询词，而 `a` 现在是停用词、匹配不到任何工具，改成 `kept` / `dropped` 两个有意义的词；夹具锁的是「查询只放行一部分工具」，不是「`a` 这个词」。
- 实测过的取舍（没有写成测试）：`Intl.Segmenter` 在 DSH 桌面版运行时（Electron 44 / ICU 78.2）里可用，但 截图、上传、服务器、浏览器、数据库、文档 都被切成单字，所以按用户选择改用连续两字三字。
- 没有跑的：真实 Harness 实例里的端到端搜索（要重启日常实例才能加载新的宿主半边，本轮未做）；桌面端 profile 尚未换装这一版。

## 2026-12-07 英文词形归并与搜索模块拆分（D57）

- 起因：D56 留下两个问题——英文词形不同就互相找不到（`issues` 找不到 `issue`），以及停用词表被打进浏览器包 `lib/client.js`。用户选定 `wink-porter2-stemmer`、「词干相等 + 保留开头匹配」、「拆成独立文件」、「先改代码，不发版」。
- `pnpm run typecheck` 退出码 0；`pnpm test` **40 文件 / 483 项通过**（连跑三轮相同）；`pnpm run test:metadata` 2 项通过；`pnpm run build` 通过。
- 产物：`lib/index.mjs` SHA-256 `766c76bf788cf5a3a67bf48811aea6a529a09e7ac54e37bb77114fbe8cd370c9`（259885 字节；第 12 行 `import stemmer from "wink-porter2-stemmer"`，库本身不内联，运行时从插件的依赖加载）；`lib/client.js` SHA-256 `3d329fb75a3955cb5c85e5d3d859ff24cc9e48257a3eeeb86059fcee8117a6b7`（236215 字节，与加入搜索之前的 1.10.0 相同：停用词表与词形库都不在里面）。
- 分两步做，各一次提交：先把搜索原样搬到 `src/mcp-search.ts`（`35a6c16`，行为不变，当时 `lib/client.js` 少 15 行、40 文件 / 479 项照旧通过），再加词形归并。
- 红在绿前：最终留下的 5 条新测试里，4 条先在当时的实现上是红的再改——「按词干匹配」（`issues`、`queries`、`searching`、`deployment`、`copied` 各找到自己的工具）、「`searches` 也找到 `search`」、「`issues` 加载 `create_issue`」，以及评审后补的「每种拼写都保留开头匹配」（当时 `log logs` 返回空）；另 1 条「只共享开头的词仍然分开」（`address`、`google`、`catalog`、`github`）直接通过，作为防回归保留。
- 对构建产物做的检查（没有写成仓库里的测试）：直接加载 `lib/index.mjs`，用 14 个工具跑查询——`issues` → `create_issue`，`queries` → `run_query`，`searching` → `search`、`search_tools`，`deployment` → `deploy`，`copied` → `copy_file`。D56 评审的例子没有退化：`git` → `github_pr`、`git_add`；`address`、`google`、`catalog`、`identity`、`the`、`do`、`all` 什么都匹配不到。带数字的 `v2`、`base64` 照常命中；`截图`、`图片`、`搜索工具` 的结果与 D56 相同；`toolMatchesQuery` 与 `matchTools` 逐个一致（84/84）；560 个工具搜一次 `issues` 最快 4.8 毫秒（7 次取最小）。
- 代码评审改掉的一处（先补了失败的测试）：实现时自己加了「查询里同一个词的不同写法按词干并成一个词」，评审实测它只留下最后一个写法——查 `logs log` 找得到 `login`，换成 `log logs` 就找不到；`file files` 找不到 `filename`，`doc docs` 找不到 `docker_run`，`copy copied` 找不到 `copyright`。这条归并不在需求里，已去掉，改为每种拼写各算一个词。修完在产物上复验，四个查询都找回了对应的工具；另把上一版产物（`48d4d7d`）与新产物放在同一批 392 个查询上逐个对比，上一版命中而新版丢掉的为 0，新版多找到工具的查询 162 个；`toolMatchesQuery` 与 `matchTools` 仍然逐个一致。
- 词形库选型与边角实测（仓库外 `/tmp/stem-test`，不入库）：`stemmer`（Porter 原版）把 `news` 与 `new` 并成一个词、把 `deploy` 与 `deployment` 分开、`status` → `statu`；`wink-porter2-stemmer` 这几组都对。它对空串、单个字母、`v2`、`base64`、`oauth2`、带变音符号的词都不报错；用工具名和描述里的 229 个常见英文词扫一遍，只有单复数被并到一起（`table`/`tables`、`key`/`keys`、`address`/`addresses` 等），没有不相干的词被并起来。
- 本轮没有做的：没有在真实 Harness 实例里做端到端搜索；没有发版——用户选择「先改代码，不发版」，版本号仍是 1.10.0，没有打标签，也没有推送。（同日稍后用户确认发版，见下一节。）

## 2026-12-07 发版 1.11.0

- 内容：D56（工具搜索改用 BM25）与 D57（英文词形归并、搜索拆到 `mcp-search.ts`）两次评审后的全部提交，加上 README 重写（「检索模式」改为写索引与匹配用到的算法）。
- 版本号 1.10.0 → 1.11.0。改完版本号重新 `pnpm run build`，产物与 D57 一节记录的逐字节相同：`lib/index.mjs` SHA-256 `766c76bf788cf5a3a67bf48811aea6a529a09e7ac54e37bb77114fbe8cd370c9`（259885 字节），`lib/client.js` SHA-256 `3d329fb75a3955cb5c85e5d3d859ff24cc9e48257a3eeeb86059fcee8117a6b7`（236215 字节）。
- 发版状态上的检查：`pnpm run typecheck` 退出码 0、`pnpm test` **40 文件 / 483 项通过**、`pnpm run test:metadata` 2 项通过。
- 发版步骤按 `build-and-contract.md` 的「发版」一节：带注释的标签 `v1.11.0` 指向发版提交，`git push origin master --follow-tags` 推送。
- 没有做的：仍然没有在真实 Harness 实例里做端到端搜索。装这一版时插件会多装一个依赖 `wink-porter2-stemmer`（纯函数包，写在 `dependencies`）。

## 2026-12-09 Neon 评审修复

- 背景：四份 Neon 评审（宿主代码 / 客户端与构建 / 测试 / 文档与 README）共 23 项，用户确认后逐项处理；竞品文档按用户要求删除。
- 红在绿前的两条：池的「慢启动不挡别行」（旧实现把整个 `opener.open` 串在全局队列里，新测试在旧实现上挂起直到超时，新实现通过）；闸门的「两个 preset 声明同名行」（`preHeld` 改为按行存列表，新测试在旧的覆盖写法上先红后绿）。连同上一轮的 claim/settle 修复，池的新增用例都有先红记录。
- 宿主侧六处：池 `claim` 清 `unclaimed` 标记、`settle` 有 claim 不关连接（上轮已做，本轮一并提交）；池 `acquire` 只串行记账、打开连接在队列外等待；闸门 `preHeld` 同名行各存各的 `undo`，全局释放只撤销全局那份；`lazy-mcp` 的 `reregister` 补上 proxy 载体早退、`releaseAgent` 删掉代理记录；`index.ts` 的 `publish` 只转发给闸门（逐 fiber 的漏发警告删除，聚合警告保留）；`refreshCatalog` 的目录键改用 `mcpRowKey`（entry id，不再拿 serverName 拼）。
- 客户端四处：工具页签「刷新」在从未列出时按存储规则播种（首次列出失败不再把下一次刷新变成全部隐藏）；保存弹窗改为全部写完再由 `onSaved` 关闭（描述/规则/自动关闭失败不再无声，弹窗留在出错字段上）；`optimizeWritten` 逐字段在快照确认后清除（不再用本页旧值压掉外部修改）；工具列表请求带代次守卫（A 行的慢响应写不进 B 行）。
- 测试侧：新增 `tests/remote-surface.spec.ts` 4 项（`@Remote`、挂载 descriptor、客户端接口三处同名，descriptor 形参必须叫 `request`）；`tests/mcp-pool.spec.ts` 37 项——新增「慢启动不挡别行」「两会话读同一份完整清单」，删掉「`NO_TOOL_FILTER` 存在」的假断言；`tests/mcp-gate.spec.ts` 25 项——新增同名行用例，「发布点拦截」用例补上 entry 与归属树（原先只发裸 fiber，走到的是挂载拦截而非发布拦截），「非本仓树」用例改用 MCP 模块名（原先在模块名一步就返回，`ownsTree` 没被问到）；`tests/plugin-metadata.test.mjs` 删掉本地构造 `titles` 映射的恒真断言；`tests/mcp-probe.spec.ts` 改 import 源码（vitest 能降级装饰器，不再依赖构建产物）。
- 落盘清理：`tests/mcp-catalog-store.spec.ts` 与 `tests/mcp-probe.spec.ts` 补 `afterAll` 自清理（本轮及上一轮运行后各自目录均已为空）；删除历史遗留 `.scratch/mcp-catalog-store-tests`（3.9GB，110 个目录）与 `.scratch/mcp-probe-tests`（37MB，127 个目录）。
- 文档侧：删 `docs/competitive-landscape.md` 及其 7 处引用；重复的 D35 小节改编号 D58 并补清单行（D1–D57 → D1–D58）；规则文件里 `mcpManager`→`mcpUiManager`、`addMcps` 残留、`mcp-manager:` 前缀、preload 判据、10 处相对链接、测试计数等按评审修正；README 中英文「检索模式」改为写索引、匹配、排序用到的算法；AGENTS 目录补齐宿主侧模块。
- 结果：`pnpm run typecheck` 退出码 0；`pnpm test` **41 文件 / 490 项通过**；`pnpm run test:metadata` 2 项通过；`pnpm run build` 通过，产物 `lib/index.mjs` SHA-256 `bc132ee2dd91f22dd7d319e5eeb39e99a5a40e5d6444241fb09a7552b95cc8e5`（261008 字节）、`lib/client.js` SHA-256 `259c9c7448ab84c564d7b84c8a18d35e81d93e51b0ce0b74c08086578fc4bf00`（237468 字节）。
- 没有做的：`pnpm run test:harness` 未跑——默认宿主 checkout `../../deepseek-harness` 不存在，无法复跑（改动了池与闸门，本来应当复跑；本轮以 `mcp-pool` 37 项、`mcp-gate` 25 项、`fiber-publication` 单测覆盖）。客户端四处修复没有真实浏览器复跑，行为由代码审查与 typecheck 保障。

## 2026-12-09 发版 1.11.1

- 内容：Neon 评审 23 项处理的全部提交（宿主 6 处、客户端 4 处、测试 4 项、文档清理），版本号 1.11.0 → 1.11.1。
- 改完版本号重新 `pnpm run build`，产物与前一次逐字节相同（版本号不进产物）：`lib/index.mjs` SHA-256 `bc132ee2dd91f22dd7d319e5eeb39e99a5a40e5d6444241fb09a7552b95cc8e5`（261008 字节），`lib/client.js` SHA-256 `259c9c7448ab84c564d7b84c8a18d35e81d93e51b0ce0b74c08086578fc4bf00`（237468 字节）。
- 发版状态上的检查：`pnpm run typecheck` 退出码 0、`pnpm test` **41 文件 / 490 项通过**、`pnpm run test:metadata` 2 项通过（都在上一提交内跑过，本次只改版本号）。
- 步骤按 `build-and-contract.md` 的「发版」一节：带注释的标签 `v1.11.1` 指向发版提交，`git push origin master --follow-tags` 推送。
- 没有做的：与上一节相同——`pnpm run test:harness` 未跑（默认宿主 checkout 不存在），客户端修复无浏览器复跑。

## 2026-12-10 包名改回 `dsh-mcp-manager`（D59）

- 起因：用户原话「@huangsir/dsh-mcp-manager 名字改改，改成 dsh-mcp-manager」。D54 当初加 scope 的理由（npm 上有同名包，从 git 装时更新可能被顶回 1.7.4）已在提问里说明，用户仍选择照改。
- 跟着改的：`package.json` 的 `name`；`build-client.mjs` 的 `HANDOFF_ID`（必须等于包名）；`cordis.patch.yml` 的行 `name` 与守卫里按模块名比的字符串；`src/remote.ts` 的 typert `package` 与 owner（codec 类型符号前缀随之变成 `dsh-mcp-manager#…`）；`lazy-mcp.ts` 里 MCP `Client` 的 name；`preset-mounts.ts` 的 `Symbol.for` 键；22 个文件的 `@module` 注释；5 个 harness spec 里写死的包名；README（中英标题与 `update` 命令）、`AGENTS.md`、`.claude/rules/build-and-contract.md`。共 49 个文件。
- 不变的：设置命名空间仍是 `mcp-manager-ui`（Loader 行 id）；`locale/*.json` 的标题本来就是 `dsh-mcp-manager`，不用改；仓库地址、homepage、bugs 不变；已存的描述、工具规则、加载方式、自动关闭策略照旧读得到。
- 决策记录：`docs/design-decisions.md` 新增 D59，D54 那行标注「包名部分已被 D59 取代」；`.claude/rules/pitfalls-and-decisions.md` 同步一行，范围说明改为 D1–D59。
- 检查：`pnpm run typecheck` 退出码 0；`pnpm test` **41 文件 / 490 项通过**；`pnpm run test:metadata` 2 项通过（其中一项断言 locale 标题等于包名去掉 scope，无 scope 时取包名本身）；`pnpm run build` 通过，产物 `lib/index.mjs` SHA-256 `a3ae67ebfd771261e7ffcbd60231b343fa97daaafbb42bfc18dbcdf098b38aa9`（260888 字节）、`lib/client.js` SHA-256 `407fb1cb26815a0f120be145cb0fa9a1c2a8cb2a2f765f91a1f6e9141cb4f583`（237318 字节），`HANDOFF_ID` 已随包名更新。
- 没有做的：`pnpm run test:harness` 未跑（默认宿主 checkout 不存在）；没有在真实 profile 上换装（旧名 remove、新名从 git add，等用户确认）；未发版，版本号仍是 1.11.1，标签与推送待确认。

## 2026-12-10 发版 1.12.0

- 内容：D59（包名改回 `dsh-mcp-manager`）与上一节的全部改动，版本号 1.11.1 → 1.12.0（改名按 D54 先例算一次新发布）。
- 改完版本号重新 `pnpm run build`，产物与前一次逐字节相同（版本号不进产物）：`lib/index.mjs` SHA-256 `a3ae67ebfd771261e7ffcbd60231b343fa97daaafbb42bfc18dbcdf098b38aa9`（260888 字节），`lib/client.js` SHA-256 `407fb1cb26815a0f120be145cb0fa9a1c2a8cb2a2f765f91a1f6e9141cb4f583`（237318 字节）。
- 发版状态上的检查：`pnpm run typecheck` 退出码 0、`pnpm test` **41 文件 / 490 项通过**、`pnpm run test:metadata` 2 项通过（都在上一提交内跑过，本次只改版本号）。
- 步骤按 `build-and-contract.md` 的「发版」一节：带注释的标签 `v1.12.0` 指向发版提交，`git push origin master --follow-tags` 推送。
- 换装：web 用 `dsh plugin --profile web remove @huangsir/dsh-mcp-manager` + `add github:Huangsir/dsh-mcp-manager#v1.12.0`（`dsh plugin` 会一并更新 `dsh.profile.bundles`）；desktop 的 `dsh plugin --profile desktop` 被 CLI 直接拒绝（`profile "desktop" is managed exclusively by the Electron application`，`bin-CwxESKe-.js` 里按名字判断），改为在 `~/.dsh/profiles/desktop` 直接 `pnpm remove`/`pnpm add github:Huangsir/dsh-mcp-manager#v1.12.0`，再把该 profile `package.json` 的 `dsh.profile.bundles` 与 `cordis.patch.yml` 里 `mcp-manager-ui` 那行的 `name` 改成新名（行 id 与配置原样保留）。两个 profile 复核：`node_modules/dsh-mcp-manager` 为 1.12.0，两个清单里旧名 0 处。重启前那一行按旧名找不到模块，属预期；web 服务未重启，desktop 未启动。


## 2026-12-10 动态插入下的主动注册（D60）

- 内容：新增三选设置「主动注册」（关闭 / 只给线索 / 直接注册，默认直接注册），只在「动态插入」下生效；每一步开始前在本地已缓存的工具里按最近的对话挑工具，直接注册或只给线索。设计稿与执行计划在 `docs/superpowers/specs/`、`docs/superpowers/plans/`，决策记在 `docs/design-decisions.md` 的 D60。
- 动手前对已安装宿主源码核实的前提：一步里「领取消息」先于「固定工具清单」，`tools.resolve()` 在领取之后；运行期上下文以 `source.kind === 'runtime-context'` 的用户消息落进历史（挑选时排除，线索不会自己喂自己）；剪枝改写历史的消息带 `surfaceOp: replace`，只有 `append` 算新线索；`ctx.on('session/event')` 挂在插件根上下文即可收到所有会话（含子 agent）的事件；`assembleContextFor` 把 agent 带给上下文段落的读取函数。独立审查把这些前提逐条复核了一遍，全部成立。
- 六轮独立审查：前四轮各修一轮（提交 `af78443`、`2cb5aa3`、`db5efbf`、`6a90fff`），第五轮、第六轮结论均为通过；按它们提的次要项补了一处计数，并收紧了三处测试。动手前核实的宿主前提，第一轮逐条复核成立。
- 第一轮修掉的两条严重问题：
  1. 插件启动时的第一次刷新跑在自己的 `apply` 里面，这时按名字严格查找自己刚建好的 `mcpUiManager` 服务会得到空（Cordis 规定：提供方还没启动完成就不给），于是全局行全被悄悄跳过，主动注册要等到下一次刷新才有东西可挑。改为不带就绪检查的查找。这条规则用**真的 Cordis 库**钉了一条测试（`tests/fiber-publication.spec.ts`：启动期间严格查找为空、不带检查的查找能调通方法、启动完成后严格查找也可用）；原测试夹具的 `get` 不分严格与否，所以之前测不出来，现在夹具加了 `startup` 模式。
  2. 工具是按缓存里的定义注册的，第一次真正连上服务器后却没有按服务器当前的列表核对：服务器已经不提供、或按当前规则已不该给这个会话调用的工具，仍然调得到（与 D6「过滤在返回与调用两点强制」不符）。
- 第二轮修掉的问题（对第一轮修复的复审）：
  1. **严重**：第一轮的核对方式是「全部撤掉再重新注册」，而宿主给每一步固定一份工具清单，调用时按**对象身份**核对（`dsh-tools` 的 `resolve` / `toolSet.view`）——没变也换掉，同一步里后面的调用就会报「工具不存在」。测试替身不查身份，所以第一轮没测出来。现在说法没变的原样保留，服务器已不提供的撤掉，说法变了的按最新定义重新注册；夹具加了「一步的工具清单」（`h.step`），按宿主的规则核对身份。
  2. 核对之前多了一次等待，期间别的操作给这台服务器加的工具会被旧快照覆盖：核对改为全同步。
  3. 先全部撤掉再注册，失败时会话一个工具都不剩、视图却还记着失效的注册：改为只撤该撤的，并先记下保留的那份。
  4. 设置行「窄面板下换行」那条样式在构建后够不着容器：构建工具给容器名按样式文件各算一份哈希，只有声明容器的那张样式表里的查询能对上。改为由那张表在窄面板下设一个开关、本行读取，并加了一条测试防止再写出够不着的查询。**自动关闭控件里有一条同样够不着的旧查询，本次没动**（让它在真实页面里生效会改变一个只在真实浏览器里看过的布局），已在测试里列为已知例外。
  5. 其它：「直接注册」在没有工具适配器时不再白跑一次匹配。
- 第三轮修掉的问题（对第二轮修复的复审）：
  1. **重要**：第二轮加的「注册后一个工具都不剩就释放连接」有副作用——服务器只是撤掉了会话已注册的那几个工具、其余的还在时，模型接着用 `mcp_load` 想加载这台服务器会被拒绝。已撤掉这条：这种视图留着，之后的 `mcp_load` 在同一条连接上把其余的工具接过来。
  2. **重要**：第二轮把窄面板开关设在容器元素自己身上，而 CSS 规定元素不能按自己的尺寸给自己设样式，所以还是不生效。改为设在容器里面的页面上；构建后的样式核对过：开关在能对上的那条查询里、设在页面上，由设置行读取。
  3. 「只添加不撤掉」的注册另立一个函数（`addNativeTools`），与整代替换共用同一段「注册、失败则回退」的实现，不再靠往整代替换里塞占位值。新增单测 3 项（两种工具说法是否相同、只添加、添加被拒时回退）。
  4. 说明里写清：说法变了的工具，触发第一次连接的那次调用仍按旧定义发出，同一步里再调它才报找不到。
- 第四轮修掉的问题（对第三轮修复的复审）：
  1. **重要**：工具说法变了、重新注册又被注册表拒绝时，工具确实撤掉了，但会话记录里它还留在「已加载」名单里。于是之后的 `mcp_load` 把它报成已加载（实际调不了），也不会再试着注册；在同一台服务器上加载别的工具还会被它连带挡住。现在注册被拒后会话只认手里还有的注册：`mcp_load` 如实报错，注册表肯收时再加载就把它注册回来。同一条规则也用在 `mcp_load` 加宽已有视图被拒的地方——那是分支之前就有的代码，原先被拒后同样留下「名单里有、注册里没有」的状态。触发第一次连接的那次调用仍按旧定义发出。
  2. 复审指出三处测试「实现坏了也过」，已加强：「只添加不撤掉」的单测原先换成整代替换也能过；样式开关的嵌套检查原先会跨过另一个面板的闭合标签去匹配；「重新注册被拒」的用例没有后续动作。加强后把实现临时改坏五种方式（只添加换成整代替换、设置面板摘掉面板类名、两处收窄各去掉一处、保留项不先记账），每种都有测试失败；随后核对源码逐字节还原。另补两项回归保护：没调用过就直接 `mcp_load`、连上的服务器一个工具都不发布。
- 第五轮（结论通过）之后补的两条次要项：
  1. 注册被拒、会话记录收窄之后，「调不了的工具个数」（`hidden`）没有跟着重算，之后一次不扩大范围的 `mcp_load` 会少报。现在收窄时一并重算，数的是服务器当前列出的工具减去会话现在能调的。两处失败点（首次连接核对、`mcp_load` 加宽被拒）各有一项测试，修复前都确认是红的。
  2. 两处测试再收紧：样式开关的嵌套检查原先靠缩进和截断的标记来定位，改为按完整标记定位并数开着的 `<div`（把面板类名挪到里面的元素上、或让容器在面板之前关闭，都会失败）；「加宽被拒」补了一项先直接调用、中间不插入加载的用例（把那处收窄改成「什么都不认」会失败）。
  3. 第六轮（结论通过）之后：`hidden` 的两项用例各加一个被规则挡在外面的工具——这个数要按服务器列出的全部工具算，而不是按规则放过来的那几个，原先两种算法在用例里得数相同、分不出来；样式嵌套检查改为按出现顺序数开着的 `<div`（「容器先关掉、再另包一层」的写法原先能骗过去）。连同原有检查，四种改坏实现的方式各自都有测试失败。
- 评审提出但没有改的（理由记在执行台账里）：卸载与在途调用抢时间——同一步里的工具调用是逐个排队执行的，卸载插不进一次调用中间；给会话查找结果再加一道「是不是同一个会话」的核对——宿主注册表本身就强制会话号与 agent 号一致。
- 先红后绿：五轮共新增 29 项测试（运行时 21、纯函数 2、真实 Cordis 1、样式 2、载体 3）。核实办法：把每一轮提交里的测试放回该轮修复前的代码上实跑（五轮分别红 14、6、4、2、2 项，含当轮改动的已有用例）。29 项里 23 项在引入它的那一轮确认是红的——其中「只添加不撤掉」的单测在第三轮因函数还不存在而是红的，第四轮改名加强后，另用改坏实现的方式确认它会失败；其余 6 项是回归约束或对已有函数的对照用例，引入前后都通过。另在一条已有用例里加了 1 处断言。
- 结果：`pnpm run typecheck` 退出码 0；`pnpm test` **43 文件 / 556 项通过**；`pnpm run test:metadata` 2 项通过；`pnpm run build` 通过，产物 `lib/index.mjs` SHA-256 `45238e37e900ae4cf1bb08e174895d5307b13c539e83c5050227674a46f1e40a`（285287 字节）、`lib/client.js` SHA-256 `7285b8687aaefad35c46d74dec254c8771aff17ac3092a8c21ad4add05f2b007`（243998 字节）；浏览器包里没有词形库、停用词表和挑选逻辑。
- 耗时读数（合成样本：13 台服务器共 309 个工具，Node v24.22.2，脚本不进仓库）：只做挑选平均 **36.46 毫秒**（20 次，最小 35.12、最大 38.91），只取线索文字 0.004 毫秒。每领到一条消息同步匹配一次，一步领到 k 条即 k 次；一步结束有工具返回结果时再 1 次。这是纯函数读数，不含宿主注册工具的开销。
- 没有做的：
  - `pnpm run test:harness` 未跑——默认宿主 checkout `../../deepseek-harness` 不存在。
  - **没有在真实 Harness 实例里端到端跑过主动注册**（没装进任何实例）。启动修复只有真实 Cordis 库的单测和夹具测试作证；「同一步里多次调用」是照着宿主源码的规则用夹具模拟的，不是在真实宿主里跑出来的实录。
  - 新的设置行没有在真实浏览器里目测，只由组件测试覆盖；「窄面板下换行」只核对了构建后的样式规则（查询能对上容器、开关设在容器里面的元素上），没有看过实际渲染效果。
  - 以下情形没有专门测：服务器在第一次调用之前改了工具的真实服务器的表现；子 agent 会话里的实际效果。

## 2026-12-10 发版 1.13.0

- 内容：D60（动态插入下的主动注册）与上一节的全部改动，版本号 1.12.0 → 1.13.0（新增功能，向后兼容）。
- 改完版本号重新 `pnpm run build`，产物与前一次逐字节相同（版本号不进产物）：`lib/index.mjs` SHA-256 `45238e37e900ae4cf1bb08e174895d5307b13c539e83c5050227674a46f1e40a`（285287 字节），`lib/client.js` SHA-256 `7285b8687aaefad35c46d74dec254c8771aff17ac3092a8c21ad4add05f2b007`（243998 字节）。
- 发版状态上的检查（改完版本号后重新跑）：`pnpm run typecheck` 退出码 0、`pnpm test` **43 文件 / 556 项通过**、`pnpm run test:metadata` 2 项通过。
- 步骤按 `build-and-contract.md` 的「发版」一节：功能分支快进并入 `master`，带注释的标签 `v1.13.0` 指向发版提交，`git push origin master --follow-tags` 推送。
- 没有换装：日常使用的 web / desktop profile 没有升级到 1.13.0，等用户决定。

## 2026-12-11 工具目录的两处自动刷新（D61）

- 内容：保存配置后，页面在后台读一次工具列表（新增，或改了名称 / 连接配置才读，同一配置十分钟内已有记录就跳过）；服务器被插件启动或重启时，用启动时读到的列表刷新这一台的目录，并把所有加载着它的会话同步过去；自动刷新每台服务器十分钟内最多一次；`mcp_load` 等待期注册被销毁时不再写目录、不再注册工具，认领恰好释放一次。设计见 `docs/superpowers/specs/2026-12-10-catalog-refresh-design.md`，规则与被否决的做法见 [design-decisions.md](design-decisions.md) 的 D61。涉及提交 `12b0642`、`e813283`、`7b140d0`、`dfcfa12`、`193bedf`。
- 怎么验的：全部是 vitest 夹具，服务器由替身充当，没有连过真实服务器。
  - 保存后的读取与提示：`tests/mcp-connection-probe.spec.tsx` 的「post-save tool listing handoff」、`tests/mcp-tool-count.spec.tsx` 的「async tool listing after saving a server」、`tests/mcp-catalog-controls.spec.tsx`（目录版本号变了就重读）。
  - 连接池的认领与回收：`tests/mcp-pool.spec.ts`（认领与取连接之间没有空窗、重启中最后一条认领释放时当场回收、多种释放顺序不误关、`retire` 不死锁）。
  - 启动 / 重启后的同步：`tests/mcp-proactive-runtime.spec.ts` 的「a server that slept and was started again」、`tests/mcp-load.spec.ts`（含十分钟窗口内跳过写入后 `list_changed` 与断连仍能清掉旧目录的两项）。
  - 新行为都是先在没有实现的代码上失败、实现后通过。
- 结果（最终状态）：`pnpm run typecheck` 退出码 0；`pnpm test` **43 文件 / 618 项通过**；`pnpm run test:metadata` **2 项通过**；`pnpm run build` 退出码 0，产物与提交的 `lib/` 逐字节相同：`lib/index.mjs` SHA-256 `115a9de9e89945c58877757f9c4a44292e5b45a59bf5f73b53a58286f823784c`（293790 字节），`lib/client.js` SHA-256 `f9bc82aaf6b13654dab352e1159ef7939c18a1850889d82ee39fb890e606dd85`（248009 字节）。
- 没有做的：
  - `pnpm run test:harness` 未跑——默认宿主 checkout `../../deepseek-harness` 不存在。
  - 没有在真实 Harness 实例、真实浏览器或真实 MCP 服务器上跑过，只有夹具和组件测试作证。
  - 十分钟窗口与重启时序用假时钟或注入的 `now`，没有真实等待。
  - 列表读到但 SQLite 写入失败沿用现状（内存已更新、磁盘留旧文件，没有加事务）；「全部加载」下由宿主自己启动的服务器不刷新。

## 2026-12-12 检索时让行描述带出关键词（D62，1.14.0）

- 内容：`mcp_search`（带不带 `server` 参数）与主动注册在多台服务器之间挑工具时，原句命中某行描述后，从该行描述提取「含英文字母、原句词未匹配、且按现有切词与匹配规则匹配本行至少一个可见工具名称」的英文词作扩展词，以 0.5 权重与原句得分在同一份全量候选索引上累加，且不跨行；`mcp_load({ server, query })` 不读行描述。版本号 1.13.0 → 1.14.0。设计见 `docs/superpowers/specs/2026-12-12-server-description-search-design.md`，规则与被否决做法见 [design-decisions.md](design-decisions.md) 的 D62。
- 怎么验的：全部是 vitest 单测与运行时夹具（服务器由替身充当），另在本地已缓存的 394 工具目录快照上对用户提供的单条 bad case 做离线对照。
  - 纯搜索逻辑：`tests/mcp-search.spec.ts`（`matchServerTools`：描述带出工具、仅出现在工具描述而不在工具名的英文词不入选、无描述或描述未提词时与 `matchTools` 逐项一致、非拉丁词与原句已命中词不重复扩展、单行与多行扩展互不串台、0.5 权重低于直接命中、空白与纯停用词查询、空工具行跳过）。
  - 主动注册挑选与运行时接线：`tests/mcp-proactive.spec.ts`（按行描述提起工具、被规则隐藏的工具既不提词也不参与、同名行各自独立且去重为空的行不生效）、`tests/mcp-proactive-runtime.spec.ts`（用户消息触发时按 `descriptionFor` 同步提起且零连接、外部服务器 `externalDescription` 覆盖设置描述）。
  - `mcp_search` 与 `mcp_load` 隔离：`tests/mcp-load.spec.ts`（`mcp_search` 按行描述提起而 `mcp_load({ server, query })` 仍为空、带 `server` 参数照常生效、过滤规则与 `hideDestructive` 隐藏工具不参与提词、`mcp_load` 的 `query` 说明按 `search` 开关区分）。
  - 实库单条 bad case 离线对照（只读读取本地目录快照，17 台服务器 / 394 个工具，查询「帮我看看现在测试环境的表结构里，opr的测试环境，关于qianchuan，有哪些表」，给 `youmi-assetsmgr` 加行描述）：改动前 3 条命中、`clickhouse_query` 第 3、`mysql_query` 搜不到；改动后 11 条命中、`clickhouse_query` 第 1、`mysql_query` 第 8（规范化描述与用户原句描述结果一致）。
- 结果（最终状态）：`pnpm run typecheck` 退出码 0；`pnpm test` **43 文件 / 636 项通过**；`pnpm run test:metadata` **2 项通过**；`pnpm run build` 退出码 0（重跑逐字节一致）：`lib/index.mjs` SHA-256 `9b48b9b7d1a0fa2d06c402ba917db1c76960388de14baf42fe4c0a02c6664087`（299165 字节），`lib/client.js` SHA-256 `f9bc82aaf6b13654dab352e1159ef7939c18a1850889d82ee39fb890e606dd85`（248009 字节，与 1.13.0 / D61 逐字节一致）。
- 没有做的：
  - `pnpm run test:harness` 未跑——默认宿主 checkout `../../deepseek-harness` 不存在。
  - 没有在真实 Harness 实例或真实浏览器中安装运行。
  - 只用用户给的一条 bad case 验证过，没有覆盖其它查询句子或其它服务器描述；主动注册在多轮长对话（最多 6 条消息 / 3000 字）下的误选表现未实测。

## 2026-12-13 系统提示清单只列服务器名，并对齐 mcpproxy-go 的检索引导（1.15.0）

- 内容：`dynamic`/`lazy` 的系统提示清单改为**一律只列服务器名**（每台一行 `- <serverName>`），不再写入行描述，删去 `MAX_DESCRIPTION_CHARS`（80）与 `MAX_INVENTORY_CHARS`（900）及截断逻辑；行描述只留给 `mcp_search` 与主动注册检索（D62），`mcp_load(query)` 仍不读它。同时按 `mcpproxy-go` 重写导语与 `mcp_search` / `mcp_load` 的模型可见文案：上游工具未单独列出、回退 shell CLI（`gh`/`aws`/`kubectl`/`curl`）或手写 HTTP 前先检索 MCP、优先直接传用户原始自然语言请求、首次未命中时换说法或 `mcp_load` 查看目标服务器；`optimize.search = false` 时所有模型可见文案与 `mcp_load` 找不到工具的报错都不提 `mcp_search`。版本号 1.14.0 → 1.15.0。规则与被否决做法见 [design-decisions.md](design-decisions.md) 的 D9（2026-12-13 修订）。
- 怎么验的：全部是 vitest 单测与组件测试（服务器由替身充当），另在本地已缓存目录快照上离线复跑用户给的单条 bad case。
  - 清单渲染：`tests/mcp-inventory.spec.ts`（`dynamic`/`lazy` × `search` 开关四种组合的导语文案、只列服务器名而不含描述、按名去重、空行返回空串）。
  - `mcp_search` / `mcp_load` 文案与开关：`tests/mcp-load.spec.ts`（`inventory()` 辅助函数固定清单原文、`search = true/false` 各自的 `query` 说明、`search = false` 时 `mcp_load` 找不到工具的报错不提 `mcp_search`、清单不含描述时 `mcp_search` 仍按行描述命中）。
  - 设置页标签：`tests/mcp-connection-probe.spec.tsx`（`dynamic` 与 `lazy` 两种描述标签文案，`lazy` 不提主动注册）、`tests/mcp-loading-mode.spec.tsx`。
  - 离线复跑 bad case（只读本地目录快照，17 台服务器 / 394 个工具，查询「帮我看看现在测试环境的表结构里，opr的测试环境，关于qianchuan，有哪些表」）：系统提示清单 `dynamic` + `search = true` 总长 1062 字符、只含 17 个服务器名；行描述仍参与检索——无描述时 `mcp_search` 与主动注册各命中 3 条（`yapi_get_project`、`profile_pprof`、`clickhouse_query`），给 `youmi-assetsmgr` 加 133 字描述后各命中 5 条且 `mysql_query` 排第 2。
- 结果（最终状态）：`pnpm run typecheck` 退出码 0；`pnpm test` **43 文件 / 634 项通过**；`pnpm run test:metadata` **2 项通过**；`pnpm run build` 退出码 0（重跑逐字节一致）：`lib/index.mjs` SHA-256 `9b4cd2bd098dfc3d33eb839d8f1f826923e679538b0f57838c754c3f39a07bac`（300579 字节），`lib/client.js` SHA-256 `cb51ab7082d3d99d877cffb74d4e692b08fafe8f39feb76d3a6c21c03abbef2c`（248316 字节）。
- 没有做的：
  - `pnpm run test:harness` 未跑——默认宿主 checkout `../../deepseek-harness` 不存在。
  - 离线复跑只覆盖检索与主动注册链路，**没有在真实模型上看过模型是否更积极地调 `mcp_search`、是否保留原话传参**；这一步要在装上新版后的真实会话里观察。
  - 只用用户给的一条 bad case 验证，没有覆盖其它查询句子。

## 2026-12-13 放宽 `engines.dsh` 到 0.3.x（1.15.1）

- 内容：`package.json` 的 `engines.dsh` 由 `>=0.1.7-alpha.1 <0.3.0-0` 改为 `>=0.1.7-alpha.1 <0.4.0-0`，版本号 1.15.0 → 1.15.1。只改声明，不改代码，`lib/` 逐字节未变。
- 为什么改：桌面端运行的 DSH 是 `0.3.0-rc.1`，落在旧范围之外，安装 1.15.0 时被 DSH 的插件安装器直接拒绝并回滚（报 `engines.dsh` 不满足）。同一台机器上已装的 1.12.0 声明的是**同一个旧范围**，却在 `0.3.0-rc.1` 上正常运行（`mcp__youmi-assetsmgr__*` 等工具已注册可用），说明旧范围是过时的声明，不是真实的运行时依赖。
- 怎么验的：`pnpm run typecheck` 退出码 0；`pnpm test` **43 文件 / 634 项通过**；`pnpm run test:metadata` **2 项通过**；`pnpm run build` 退出码 0，产物与 1.15.0 逐字节相同：`lib/index.mjs` SHA-256 `9b4cd2bd098dfc3d33eb839d8f1f826923e679538b0f57838c754c3f39a07bac`（300579 字节），`lib/client.js` SHA-256 `cb51ab7082d3d99d877cffb74d4e692b08fafe8f39feb76d3a6c21c03abbef2c`（248316 字节）。
- 没有做的：
  - 没有在 `0.3.0-rc.1` 上跑过本仓的测试套件（本仓测试跑在 Node + vitest，不加载 DSH 运行时），也没有 `pnpm run test:harness`（宿主 checkout 不存在）。
  - 1.15.0 的行为改动（系统提示只列服务器名、检索引导）仍未在真实模型上看过实际调用表现。

## 2026-12-13 修 0.3 的 `getAll`：主动注册在 dsh 0.3.0-rc.1 上恢复（1.15.2）

- 内容：`ToolRegistry` 的名字列举从只认 `schemas(scope)` 改为两者都认——`0.3.0` 把 `schemas(scope)` 改名为 `getAll(scope)`。新增 `registeredToolNames(registry, scope)`（`src/mcp-carrier.ts`）统一读取，`src/lazy-mcp.ts` 的两处调用（主动注册的「别的所有者已占用的名字」判断、`toolNamesFor`）都走它。版本号 1.15.1 → 1.15.2。
- 为什么改：1.15.1 放宽 `engines.dsh` 到 0.4 后装到桌面端（dsh `0.3.0-rc.1`）实测，主动注册一次都没触发。`registry.schemas` 在 0.3 不存在，`registerProactiveMatchesSync` 里 `registry.schemas(scope)` 抛 `TypeError: registry.schemas is not a function`，异常从 `agent/inbox/claimed` 处理器里冒出去，那一轮就什么也没注册。1.15.0/1.15.1 的清单与引导文案改动本身没有问题。
- 怎么验的：先红后绿。
  - 红：把 `src/mcp-carrier.ts`、`src/lazy-mcp.ts` 退回 1.15.1，`pnpm vitest run tests/mcp-proactive-runtime.spec.ts -t "0.3 tool registry"` 两项失败，报 `TypeError: registry.schemas is not a function`。
  - 绿：`tests/mcp-proactive-runtime.spec.ts` 的假 registry 现在按 `harness({ registry })` 决定暴露 `schemas`（0.2 形状）还是 `getAll`（0.3 形状）；新增「只用 `getAll` 也能注册匹配」「只用 `getAll` 时同名工具仍归原所有者」两项，恢复后通过。
- 结果（最终状态）：`pnpm run typecheck` 退出码 0；`pnpm test` **43 文件 / 636 项通过**；`pnpm run test:metadata` **2 项通过**；`pnpm run build` 退出码 0：`lib/index.mjs` SHA-256 `39e5cedd77a333e4001b5c475a7234260db693b806c4b2f7ea8b0254af370cc7`（301224 字节），`lib/client.js` SHA-256 `cb51ab7082d3d99d877cffb74d4e692b08fafe8f39feb76d3a6c21c03abbef2c`（248316 字节，未变）。
- 没有做的：
  - 没有在 0.3.0-rc.1 上跑 `pnpm run test:harness`（宿主只有打包后的 `app.asar`，没有 `tsconfig.base.json` 的源码 checkout）。
  - 只核对了主动注册这一条链路；其它 0.3 与 0.2 的 API 差异没有逐项验证。

## 2026-12-13 发现阶段精简查询中的 HTTP(S) 链接（1.16.0）

- 内容：在 `src/mcp-search.ts` 新增 `normalizeQueryUrls(text)`，仅在 `matchServerTools` 中对查询副本做预处理（`selectProactiveTools` 与 `mcp_search` 共用；`queryTokens`、`matchTools`、`mcp_load({ query })`、行描述与原始消息不变）。单向线性扫描每段有效 HTTP(S) 链接，仅保留主机名去掉最后一段域名后的部分（单段主机名与 IP 保留）及路径，忽略协议、凭据、端口、查询参数与片段；路径解码失败保留原 `pathname`，URL 解析失败退回原文本；同时处理 Markdown 未配对右括号紧邻正文、中文冒号与逗号直连第二条链接。决策与取舍见 [design-decisions.md](design-decisions.md) 的 D63。
- 怎么验的（先红后绿 + 离线只读目录回放）：
  - 初次 TDD 红灯：在 `tests/mcp-search.spec.ts` 新增 3 项、`tests/mcp-proactive.spec.ts` 新增 1 项并扩展 YApi 路径命中后，旧实现 3 项失败（42 通过），复现 `list_network_requests`、`screen_file_page`、端口与片段误命中；实现后 4 个相关测试文件 183 项通过。
  - 独立复核后二次 TDD：针对首轮复核指出的 Markdown 右括号后正文被吞、逗号直连第二条链接、中文冒号以及路径含非法 `%` 编码触发整条 URL 回退，先在 `tests/mcp-search.spec.ts` 补 2 项回归用例观察失败（2 项失败 / 31 项通过）再修复（4 文件 185 项通过）。
  - 复审后三次 TDD：针对复审指出的相邻 Markdown 链接递归处理 `tail` 触发 O(n²) 与栈溢出（2000 个相邻链接抛 `Maximum call stack size exceeded`），先补长串回归用例观察失败（1 项失败 / 33 项通过，耗时 3664ms），改为单向线性迭代扫描后全部 34 项总耗时 30ms 通过。
  - Neon 复核后补齐 Minor：针对 `antigravity/gemini-4-neon` 复核提示，先在 `tests/mcp-search.spec.ts` 补裸域名紧跟英文省略号（`https://penpot.example.net...`）及凭据、尾点、IPv6 断言，复现 `.net` 仍误命中 `network`（1 项失败 / 33 项通过）；将 `.replace(/\.$/, '')` 改为 `.replace(/\.+$/, '')` 后 34 项全部通过。
  - 离线对照（只读本地缓存，15 台服务器 / 324 个工具，仅 `youmi-assetsmgr` 在内存带行描述「生产、测试环境的数据库与表结构（mysql，clickhouse）」；原句未经预清洗直通 `extractProactiveQuery` → `selectProactiveTools`，并逐项核对 `matchServerTools` 前 10 条）：
    - 带原型浏览链接原句：v1.15.2 产出 148 个候选，前 10 仅 2 个 Penpot 工具（`execute_code` 第 5、`penpot_api_info` 第 10，`high_level_overview` 第 18、`export_shape` 第 34）；改后仅选出 4 个且全部是 Penpot 工具（`penpot_api_info`、`high_level_overview`、`execute_code`、`export_shape`）。
    - 无链接原句「你看看这个原型」：0 → 0，与基线一致。
    - 数据库原句「帮我看看现在测试环境的表结构里，opr的测试环境，关于qianchuan，有哪些表」：7 → 7，命中列表与排序与基线逐项一致（`mysql_query` 仍在第 3）。
- 结果（最终状态）：`pnpm run typecheck` 退出码 0；`pnpm test` **43 文件 / 643 项通过**；`pnpm run test:metadata` **2 项通过**；`pnpm run build` 退出码 0（重跑逐字节一致）：`lib/index.mjs` SHA-256 `6626fb65a726e6900b6a72792d7b0cd8e2f3b5b3ceeed6a923ad8297c8ab243c`（303139 字节），`lib/client.js` SHA-256 `cb51ab7082d3d99d877cffb74d4e692b08fafe8f39feb76d3a6c21c03abbef2c`（248316 字节，与 1.15.0/1.15.2 逐字节一致）；`git diff --check` 退出码 0。
- 没有做的（未验证项）：
  - `pnpm run test:harness` 未跑——默认宿主 checkout `../../deepseek-harness` 不存在。
  - **真实隔离 DSH 环境中的宿主工具注入与模型实际调用未验证**：只读核查确认独立空 `DSH_HOME` 下没有可用模型凭据与 Penpot MCP 配置，且按约束不改动日常 DSH 实例、不复用日常凭据、不向第三方发送内部链接；因此插件选中后的宿主实际注入、模型首步工具选择、是否先调 `high_level_overview` 以及是否成功读取目标画板均未实测。

## 2026-12-14 显式加载时显示服务指令（D64 服务指令部分，工单 01；未升版本号）

- 内容：按需加载（`dynamic` / `lazy`）的服务连接成功后，把服务指令按 mcp-client 的方式注册进加载方 agent 的系统提示。新纯模块 `src/mcp-server-context.ts`（归属标题与 `trimEnd`、UTF-8 字节上限与默认 32 768、段落名 `mcp:<服务名>`、顺序 `MCP_SERVERS`、`interpolate: false`、替换/撤回提示措辞）；`connectLazy` 连接后读一次 `getInstructions()`、归属、校验字节，超限关闭连接并抛错；连接池的 `open` 结果与 `PooledConnection` 带上 `instructions`；`LoadedView.instructions` 持有段落的 disposer，`publishInstructions` 在 `mcp_load` 新视图与 `ensureConnected` 拿到连接后各调一次（幂等），`releaseView` 先撤销段落再释放工具与 claim；`McpEntryConfig.maxInstructionBytes` 可选，`listMcpRows` 从行原始配置经 `instructionLimitOf` 读出（只认 ≥ 1 的整数）。决策见 [design-decisions.md](design-decisions.md) 的 D64。
- 怎么验的（先红后绿）：
  - 新增 `tests/mcp-instructions.spec.ts` 21 项（dynamic / lazy 下段落形状与文本；不代读不拦截；双花括号原文与 `trimEnd`；空指令与纯空白段落文本为空；默认、恰好等于默认、自定义、非法上限与超限拒绝且不残留；整台加宽 + 并行加载 + 50 次调用只注册一份；两个 Agent 各自发布与卸载；断连撤销并在下次加载恢复；模式切换撤销；Agent 销毁撤销；池重启后指令替换 / 为空 / 超限保留旧文；无业务工具的整台加载仍发布；收窄未命中与未知服务不注册且不动已加载的；1000 个工具只搜索不注入、精确加载 1 个不带其余定义）。
  - `tests/mcp-proactive-runtime.spec.ts` 的 SDK 替身加 `getInstructions`，每个 agent 的 `ctx.get('systemPrompt')` 返回各自的假注册表，harness 增 `sections(who)` / `sectionText(who, name)`；新增 2 项（主动注册的条目在首次调用连上后发布、`mcp_unload` 后撤销；只给线索时不连接也不发布）。
  - 红灯：临时去掉 `src/lazy-mcp.ts` 两处 `publishInstructions(view)` 调用点，两份规格共 17 项失败（仅「只提示不加载」保持通过）；恢复后转绿。
- 结果（最终状态）：`pnpm run typecheck` 退出码 0；`pnpm test` **47 文件 / 684 项通过**（基线 46 / 661）；`pnpm run test:metadata` **2 项通过**；`pnpm run build` 退出码 0：`lib/index.mjs` SHA-256 `837a436e15fe7ea91dc2bdb5ef48501bf16e5127274175e00dbfc2c722c0eaac`（309299 字节）；`lib/client.js` 保持已提交版本（SHA-256 `7c1dcb09db6ec21fa6a60b89df80e38e346747e225b2444312937d1863ab6237`，256912 字节）——本工单未改客户端源码，工作树里重建只产生目录名派生的 CSS 类名哈希差异，归一化后与已提交版本逐字节一致，故未提交重建结果；`git diff --check` 退出码 0。
- 没有做的（未验证项）：
  - `pnpm run test:harness` 跑了但没进入测试：本机没有 harness 源码 checkout（`../../deepseek-harness` 不存在、`DSH_HARNESS_ROOT` 未设），配置加载即报 `Set DSH_HARNESS_ROOT to a Harness source checkout`，退出码 1。
  - **真实隔离 DSH 宿主未验**：系统提示的实际装配、宿主对段落变更/撤回的增量提示、压缩重建后仍只有一份、与运行中 eager 挂载的并排对照，都只核对了已安装 `@deepseek-ai/dsh-mcp-client` 0.3.0-rc.2 的源码（`connection.ts`、`server-context.ts`），没有在宿主里跑过。
  - 真实浏览器里的模型表现未看。

## 2026-12-14 显式加载后查找和读取资源（D64 资源部分，工单 02）

- 内容：`dynamic` / `lazy` 下 `mcp_load` 成功后，`src/lazy-mcp.ts` 的 `registerResources` 经 `agent.ctx.get('mcpResources')` 把这台服务器登记进调用方会话的作用域，由宿主在该作用域首次登记时注册 `list_mcp_resources` / `list_mcp_resource_templates` / `read_mcp_resource`、末次撤销时移除；`releaseView` 负责撤销。资源请求经 `requestResource` → `pool.requestResource`（`src/mcp-pool.ts` 新增，与 `callTool` 共用抽出来的私有 `onConnection`，同一份 `inFlight` 与空闲计时）；服务器未声明 `resources` 能力时列举回空页不联网、读取照发；失败抛 `MCP <method> on "<server>" failed: …`，配置里 `env` / `headers` 的值替换为 `[redacted]`；宿主没有该服务时跳过登记、不注册替代工具。`src/mcp-carrier.ts` 增 `McpResourceRequest` 类型与 `LazyClient` 的四个资源成员，`src/index.ts` 导出 `McpResourceProvider` / `McpResourceRegistry` / `McpResourceRequest`。README（中英）、`.claude/rules` 的加载与连接池两份、AGENTS.md 与设计决策 D2 / D8 / D17 / D64 里「`lazy` 工具列表不变」「按需模式拿不到资源」的说法同步改掉；设置页「延迟加载」的「工具」「请求缓存」两条说明（`src/client/locales.ts`，中英）一并改了。决策与取舍见 [design-decisions.md](design-decisions.md) 的 D64。
- 怎么验的（先红后绿）：把 `src/` 的改动暂存回基线，只留新测试跑三个文件：`tests/mcp-resources.spec.ts` **17 项里 15 项失败**（过的 2 项是「未命中不登记」「宿主无服务」这类否定断言，基线本来就能过），`tests/mcp-pool.spec.ts` 新增的 3 项全部失败（`requestResource` 不存在），`tests/mcp-discovery.spec.ts` 12 项照常通过；合计 **18 失败 / 56 通过**。恢复改动后三个文件全过。
  - `tests/mcp-resources.spec.ts`（新文件，17 项）：假宿主给每个 Agent 独立作用域，假 `mcpResources` 记下「首个 provider 登记时挂上三个共享工具、末个撤销时摘掉」，脚本化 SDK 记录资源调用。覆盖加载后登记与三工具增减、不调业务工具直接按 URI 读出 `MARKER-7f3a`、目录与正文只在请求时返回、游标原样透传、取消透传并报 abort、`lazy` 仍走 `mcp_call` 且多台服务器共用一套资源工具、纯资源服务按名加载、无能力服务空列表不联网且读取失败可见、仅搜索 / 收窄未命中 / 加载失败不登记、并行加载只登记一次、两个 Agent 共用连接时各归各、休眠后重读、断连 / 模式切换 / Agent 销毁后无残留、空闲关闭后由读取唤醒且慢读不被打断、失败或取消后恢复回收、`env` 与 `headers` 脱敏、宿主无服务时降级。
  - `tests/mcp-pool.spec.ts` 增「resource requests」3 项，用真实 SDK 的 `InMemoryTransport.createLinkedPair()` 与底层 `Server`：无能力服务空列表不发请求、游标透传且结果原样、即用即停策略下慢读不被停且完成后恢复回收。另两个 spec 的客户端替身补 `...noResources`。
- 结果（本分支、合并工单 01 之前）：`pnpm run typecheck` 退出码 0；`pnpm test` **47 文件 / 681 项通过**（基线 46 / 661）；`pnpm run test:metadata` **2 项通过**；`pnpm run build` 退出码 0（重跑逐字节一致）：`lib/index.mjs` SHA-256 `1923c6ca4fc98490946f704d9f0401b77ae8eb761773c9aabfb2b370f6f016e2`（310575 字节），`lib/client.js` SHA-256 `580d085dfcc2482af5364ae4e0ddb5260701d8f2762c37913a077ada20e14fab`（257177 字节）；`git diff --check` 退出码 0。`lib/client.js` 是在工作树 `dsh-mcp-manager-wt-02` 里构建的：`build-client.mjs` 把 CSS 文件的绝对路径写进 `\0dsh-css:` 区段名，lightningcss 的类名哈希也取自这个路径，所以它和主 checkout 构建出的产物不是逐字节相同（内容差异只有这四条文案、类名哈希与区段路径，功能等价）；主 checkout 下次构建会换回那里的哈希。
- 没有做的（未验证项）：
  - `pnpm run test:harness` 跑了但没进入测试：本机没有 harness 源码 checkout（`../../deepseek-harness` 不存在、`DSH_HARNESS_ROOT` 未设），配置加载即报 `Set DSH_HARNESS_ROOT to a Harness source checkout`，退出码 1。
  - **真实隔离 DSH 环境里对照 `eager` 的端到端未验证**：工单第一条要求的「在隔离 DSH 中用本地模拟服务对照 eager」没有做。宿主 `mcpResources` 服务与三个共享资源工具的行为依据的是读宿主包源码（`@deepseek-ai/dsh-mcp-resources` 0.3.0-rc.2 的 `index.ts` / `tools.ts` / `render.ts`，与 `dsh-mcp-client` 的 `connection.ts`）加假宿主模拟，没有在真实宿主里由模型实际调用过；工单第一条复选框因此未勾。
  - 设置页「延迟加载」改过的两条说明没有在真实浏览器里目测（只由 `tests/mcp-loading-mode.spec.tsx` 读 locale 键断言）。
- 合并工单 01 之后（集成分支 `ec49c53`）复跑：`src/lazy-mcp.ts` 冲突一处——两边的 `registerResources` / `requestResource` 与 `publishInstructions` 都插在 `invokerOf` 之后，两者都保留，新视图的路径是「先登记资源、再发布视图、最后发布指令」；`docs/design-decisions.md` 五处（D2 / D8 / D17 / D64 的标题与实现段）合并成「指令与资源均已实现」；`docs/testing.md` 文末两节并存；`lib/index.mjs` 重新构建。合并后 `pnpm run typecheck` 退出码 0；`pnpm test` **48 文件 / 704 项通过**（= 工单 01 的 47 / 684，加本工单新增的 1 文件 / 20 项）；`pnpm run test:metadata` 2 项通过；`pnpm run build` 退出码 0（重跑逐字节一致）：`lib/index.mjs` SHA-256 `827689d94f963df7af2f728c9fb0af82655ea666a695472dc0d21a35ccda5d54`（316023 字节），`lib/client.js` 仍为 `580d085d…`（257177 字节）。

## 2026-12-14 主动注册时同步显示指令（D64 主动注册部分，工单 03；未升版本号）

- 内容：主动注册（`optimize.proactive`）从本地目录选中工具时，Agent 在同一步拿到工具和目录里已有的服务指令；升级后遇到从未记录指令的旧目录，不注册该服务的工具，改为在上下文里提示用 `mcp_load` 加载。具体改动：目录记录 `McpCatalogEntry.instructions` 三态（字符串 = 已有指令，`''` = 已确认没有，缺失 = 旧目录从未记录），`validCatalogRecord` 接受缺失或字符串，`SCHEMA_VERSION` 保持 1，`encodeRecord` 投影该字段；`freshForAutoRefresh(config, now, instructions)` 带指令时记录缺失或不一致一律判为该写（回填不受十分钟窗口限制），设置页 `readMcpToolsCache` 不带指令、行为不变；`registerMcpTools` 里的 `remember` 多一个 `instructions` 参数，四处调用点（`ensureConnected`、`followReplacedConnection`、`mcp_load` 新视图、`mcp_search` 冷索引）都传连接读到的归属后指令；`LoadedView.catalogueInstructions` 记目录那一份，`publishInstructions` 的段文本回退顺序为「当前连接 → 目录记录 → `''`」；`registerProactiveMatchesSync` 对没有视图的服务逐台判定并返回被扣下的匹配，新视图建立后立即 `publishInstructions`；`proactiveHints` 改为带写入时设置（`hint` / `auto`）的记录，运行时上下文 `mcp-manager:proactive-hints` 只在设置与写入时一致时显示；`renderProactiveHints(matches, search, heldBack)` 第三参数换头部文案（说明未加入本次请求、目录没有该服务的指令记录、`mcp_load` 会连带回指令），`ProactiveServerCandidate` / `ProactiveToolMatch` 透传 `instructions`。决策见 [design-decisions.md](design-decisions.md) 的 D64。
- 怎么验的（先红后绿，逐片进行）：
  - 目录这一层：`tests/mcp-catalog.spec.ts` 新增 `server instructions kept with a record` 4 项（三态分清：从未记录、记为没有、记了文本；带指令的记录能恢复、不带的也能；存下来的指令不是字符串就丢弃并告警；记录没有指令、或与刷新连接读到的不同时立即判为该写）。`tests/mcp-catalog-store.spec.ts` 新增 2 项（同一 schema 版本下保留记录的指令、没有时不写该字段；指令不是字符串的记录在触库前被拒）。说明：「触库前被拒」一项在旧代码上因字段被丢弃而假绿，实现后才是真约束。
  - 写入点与连接：`tests/mcp-instructions.spec.ts` 的夹具暴露 `catalog`，新增 `instructions kept with the catalogue` 4 项（显式加载读到的指令写进目录，补上片刻前还没指令的记录；记下「服务没有指令」，之后的匹配不必扣下工具；重启后的服务说的相同时记录不动、变了才重写；指令随重开的目录带过去），并给搜索建索引的用例补上目录断言；`tests/mcp-probe.spec.ts` 的 SDK 替身加 `getInstructions`，新增 2 项（测试连接写的记录带上服务指令并跨重启保留；刷新后服务给的指令替换早先记录的）。设置页的刷新与测试连接走 `src/mcp-remote.ts`，传的是整个连接对象，指令随连接自带。
  - 主动注册（本切片）：`tests/mcp-proactive-runtime.spec.ts` 的夹具 `seed` 默认记「已确认没有指令」，新增 `seedLegacy`（旧目录记录）与 `sectionCount`；既有用例「首次调用连上后才发布」改写为「claim 后即有 `mcp:alpha` 段落、文本为空、首次调用后读连接」。新增 9 项：目录有指令时同一步注册工具 + 段落且零连接；旧目录不注册、无段落、`auto` 下提示含服务·工具行与 `mcp_load`/`mcp_search`、仍可 `mcp_search`、`mcp_load` 接手后发布连接指令并回填目录、下次匹配加宽且提示消失、段落只有一份；三台服务混合逐台判定；已连接视图优先用连接指令（目录被覆写也不变）；目录建的未连接视图加宽不重复段落，`mcp_load` 接手后读连接并更新滞后的目录；重开目录（内存存储 → `flush` → `restore()` → 新 harness）后下次匹配直接注册并发布；`hint` 模式无论目录有无指令都不发布段落且提示相同；扣下的提示在下一次没有扣下的匹配时清掉；扣下的提示只在 `auto` 下显示、`off`/`hint` 不显示、会话结束清除。`tests/mcp-proactive.spec.ts` 新增 2 项（`selectProactiveTools` 把目录指令透传到匹配、从未记录保持缺失；`renderProactiveHints` 第三参数换头部、仍只在检索可用时提 `mcp_search`、空匹配返回空）。
  - 红灯：实现前运行 `tests/mcp-proactive-runtime.spec.ts`，7 项失败 / 77 项通过（1 项改写的既有用例 + 6 项新用例，失败原因分别是「claim 后没有段落」「旧目录照常注册」「目录指令没有发布」「没有扣下的提示」；另 2 项新用例在旧实现下即绿，作为回归守护）；`tests/mcp-proactive.spec.ts` 2 项失败 / 14 项通过（缺字段、缺文案）。实现后一度剩 1 项失败，是把段落注册顺序写成了约定（它跟随匹配相关度，不是契约），改为排序后比较；随后两文件 101 项通过。
  - 变异确认：「扣下的提示只在 `auto` 下显示」是在实现之后写的，没见过红——临时把提示过滤改成一律显示，2 项失败（该项与既有的「off → hint → auto 逐次生效」），恢复后转绿（恢复后与备份逐字节一致）。
- 结果（最终状态）：`pnpm run typecheck` 退出码 0；`pnpm test` **47 文件 / 707 项通过**（基线 47 / 684；六个改动的规格文件合计 161 → 184）；`pnpm run test:metadata` **2 项通过**；`pnpm run build` 退出码 0：`lib/index.mjs` SHA-256 `68ec8cff65d9227484df83dd5985c6c18cfe99f09401952e1fc4a09559260dce`（313623 字节，随源码一起提交）；`lib/client.js` 保持已提交版本——本工单未改客户端源码，工作树里重建只产生目录名派生的 CSS 类名哈希差异（归一化路径与哈希后与已提交版本 0 行差异），按约定恢复、不提交；`git diff --check` 退出码 0。
- 没有做的（未验证项）：
  - 全部验证跑在 vitest 的假注册表、假系统提示注册表与 MCP SDK 替身上，**不是真实 DSH 宿主**：系统提示的实际装配时机（主动注册的段落是否赶在同一步的提示装配之前）、宿主对段落变更/撤回的增量提示、压缩重建后仍只有一份，都只按已安装 `@deepseek-ai/dsh-mcp-client` 的源码核对过接口，没有在宿主里跑过。
  - `pnpm run test:harness` 跑不了：本机没有 harness 源码 checkout（`../../deepseek-harness` 不存在、`DSH_HARNESS_ROOT` 未设），`vitest.harness.config.ts` 加载即失败，退出码 1。
  - 规格里的「隔离 DSH + 本地模拟 MCP 服务」验收入口未执行：不改动日常实例、不复用日常凭据，也没有现成可用的隔离实例与模型凭据；真实浏览器里的模型表现（看到加载提示后是否会主动 `mcp_load`）未看。
  - 真实 SQLite 落盘后的重开只验到 `McpCatalog` 的 `flush` → `restore()` 一层（内存存储替身），没有起独立实例读 `catalog.sqlite`。
- 合并工单 02（集成分支 `799a9f5`）之后复跑：`src/lazy-mcp.ts` 冲突一处——工单 02 在 `publishInstructions` 前插入了 `registerResources` / `requestResource`，本工单改的是 `publishInstructions` 的注释与段文本回退，两边都保留；`mcp_load` 新建视图的路径自动合并为「登记资源 → 发布视图 → 发布指令」，已有视图的路径是「连上 → 加宽 → 登记资源」，主动注册建视图的路径不变（工单 02 已定：这种视图不经显式加载时不登记资源，留给工单 04）。`docs/design-decisions.md` 的 D64 与 `docs/testing.md` 的末尾两节手工合并（指令部分取本工单、资源部分取工单 02，「待实现」只剩工单 04）；`lib/index.mjs` 用合并后的源码重建。复跑结果：`pnpm run typecheck` 退出码 0；`pnpm test` **48 文件 / 727 项通过**（两张工单的用例都在：`tests/mcp-resources.spec.ts` 17 项、`tests/mcp-pool.spec.ts` 45 项，本工单六个规格文件合计 184 项）；`pnpm run test:metadata` 2 项通过；`pnpm run build` 退出码 0：`lib/index.mjs` SHA-256 `8adb9202b00e4a66af99367abeea40b349a22c30383288a646f6b113bcc47f26`（320347 字节，重建两次一致）；`lib/client.js` 保持集成分支已提交版本（本工单未改客户端源码；工作树重建只差工作树路径注释与 CSS 类名哈希，两边路径归一化后 0 行差异，已恢复）；`git diff --check` 退出码 0。

## 2026-12-15 主动注册后可先读规范（D64 主动注册登记资源，工单 04；未升版本号）

- 内容：`dynamic` 下主动注册从本地目录选中工具、为会话新建视图时，在注册工具定义之后、发布视图之前调用同一个 `registerResources(agent, view)`（经 `agent.ctx.get('mcpResources')`），再发布指令段——工具、目录里记下的服务指令、宿主的三个共享资源工具在领到消息的那一步同时生效，此时没有连接、正文没进上下文。资源请求本来就走 `requestResource → liveConnectionFor → ensureConnected / pool.acquire`，所以读 URI、列目录、列模板都可以是首次服务操作并首次连接；服务器休眠后被读取唤醒时，`followReplacedConnection` 把共享该连接 claim 集的所有会话视图搬到新连接，各会话的指令段按 `view.connection?.instructions` 读到新措辞（段落不新增、仍是一份）；未加载该服务的会话没有段落也没有登记。登记被拒时撤掉刚注册的工具定义、不发布视图、记一条 warn；宿主没有 `mcpResources` 服务时与原先一样只注册工具和指令段。`mcp_load` 接手主动注册建出的视图时 `registerResources` 因 `view.resources` 已有而空转，分批加载不重复登记、不重复段落。改动只有 `src/lazy-mcp.ts` 的 `registerProactiveMatchesSync` 一处（加注释与模块说明），没有新增权限检查，不代读、不拦业务调用。决策见 [design-decisions.md](design-decisions.md) 的 D64。
- 怎么验的（先红后绿，逐片进行）：
  - 夹具：`tests/mcp-proactive-runtime.spec.ts` 的 SDK 替身加资源方法（`getServerCapabilities` / `listResources` / `listResourceTemplates` / `readResource`，记录每次资源请求与信号，`readGate` 模拟慢读取）；假宿主加按会话分档的 `mcpResources` 服务（首个登记在该会话作用域注册三个共享工具、末次撤销时移除、请求按调用方会话解析服务器；`resources: 'refuse'` 模拟宿主拒登记），新增 `resources` 选项、`servers(who)` / `provider(who, server)` / `runAs(who, name, args)` 读数。该夹具**默认不挂**资源服务（即「宿主没有可选资源服务」），既有 85 项对会话工具名的精确断言保持不变；新 describe 块显式传 `resources: true`。本地模拟 DAM：指令引用 `skill://dam-mcp/SKILL.md`，正文带 `MARKER-7f3a`，资源列表与模板各一条，两个只读业务工具 `dam_search` / `dam_list_projects`。
  - 新增 describe「proactive registration: reading the specification before any business call」9 项：① 同一步拿到两个业务工具 + 三个共享工具 + 指令段，`servers` 为 `['alpha']`，零资源请求、零连接，另一会话什么都没有；② 不加载、不调业务工具直接读 URI：建连、读出标记、业务调用为零，同一指令段改读连接措辞、目录回填；③ 先列模板、另一会话先列资源也各能建连，共用同一连接；④ 跳过阅读直接调业务工具照常，零资源请求；⑤ 显式加载的会话 + 主动注册的会话 + 旁观的第三个会话：休眠后服务器换措辞重启，由主动注册会话的读取唤醒，两个已加载会话的段落都读到新措辞且各只一份，旁观者无段落/无登记/无工具；卸载一方另一方仍可读；最后卸载后共享工具消失、`read_mcp_resource` 不再注册、旧 provider 句柄被「no longer loaded for this session」拒绝且不启动服务器；⑥ 目录 1 202 个工具、提示语只与 `dam_list_projects` 共词：会话只多 1 个业务工具，指令段只有归属后的指令，提示上下文为空，序列化后不含任何 `publish_`；按名再加载 1 个、整台加载到 1 202 个，段落与资源登记各仍一份，无 warn；⑦ `lazy` 下 claim 不改变任何东西，首次 `mcp_load` 多出三个共享工具，加载第二台、卸载第一台都不变，最后卸载时消失，业务工具始终经 `mcp_call`；⑧ 宿主没有资源服务：工具与指令段照常、没有替代工具、业务调用照常连接；⑨ 宿主拒登记：无工具、无段落、无登记、无连接，`mcp_unload` 返回 `released: false`，有 warn。
  - 红灯：把 `src/lazy-mcp.ts` 暂存回基线只跑这 9 项——**7 失败 / 2 通过**（⑦ lazy 与 ⑧ 无资源服务在旧实现下即绿，作为回归守护）；第一片单独跑时 1 失败 / 85 通过（收到 2 个业务工具、没有共享工具）。实现后 9 项通过。
  - 真实 Loader：`tests/resource-first.harness.spec.ts` 2 项——真实 Cordis `Context` 与事件总线（`ctx.emit('agent/inbox/claimed')` 触发匹配）、`dsh-scope` 铸造的会话作用域与 `scope.dispose()` 跑的 effect、Loader + preset registry + 预加载闸门（与 `on-demand-pool.harness.spec.ts` 同一套）；`tools` / `systemPrompt` / `mcpResources` 是按调用方作用域分档的 Cordis `Service` 替身（`scopeOf(this.ctx)`，与宿主注册表同一原语），mcp-client 为 fixture，`open` 为脚本化服务器。验证：claim 后会话作用域有 2 业务工具 + 3 共享工具、`mcpResources` 登记、`mcp:dam` 段落，零连接零资源请求，另一会话为空；读 URI 首连、业务调用为零、同连接列目录与模板；另一会话跳过阅读直接调业务工具共用连接；`scope.dispose()` 经 effect 撤销该会话的登记/段落/工具、连接不关、另一会话仍可读；最后 `mcp_unload` 关闭服务器。第二项：显式 `mcp_load` 接手主动注册的视图，同一连接、登记与段落各一份、无 warn。**注意**：官方 `pnpm run test:harness` 需要源码 checkout，本机没有；这两项是用临时 vitest 配置直接对**已安装的 0.1.7-rc.2 包**跑过的（连同既有 `on-demand-pool.harness.spec.ts` 4 项，合计 6 项通过），没有在 0.3.0 源码 checkout 上跑过。临时配置已删，不入库。
- `lazy` 首次/末次资源工具变化的实测影响：会话作用域的工具清单只在首次 `mcp_load` 成功时多出 `list_mcp_resources` / `list_mcp_resource_templates` / `read_mcp_resource`（根作用域的 `mcp_load` / `mcp_unload` / `mcp_call` 不变），之后加载/卸载任意台都不再变，直到最后卸载时三个一起消失；业务工具始终不在清单里。`dynamic` 下主动注册的视图在领到消息的那一步就会让这三个工具首次出现在会话作用域。
- 结果（最终状态）：`pnpm run typecheck` 退出码 0；`pnpm test` **48 文件 / 736 项通过**（基线 48 / 727，+9）；`pnpm run test:metadata` **2 项通过**；`pnpm run build` 退出码 0，重建两次一致：`lib/index.mjs` SHA-256 `11d2427c12a070749df2662d0765e608c75e5b68a60b433331e30e28f3b216e4`（320963 字节，随源码一起提交）；`lib/client.js` 保持集成分支已提交版本——本工单未改客户端源码，工作树重建只差 CSS 类名哈希（目录名派生）与 region 路径注释，已恢复、不提交；`git diff --check` 退出码 0。
- 没有做的（未验证项）：
  - `pnpm run test:harness` 跑不了：本机没有 harness 源码 checkout（`../../deepseek-harness` 不存在、`DSH_HARNESS_ROOT` 未设），`vitest.harness.config.ts` 加载即报 `Set DSH_HARNESS_ROOT to a Harness source checkout`，退出码 1，一项都没跑。新 harness 用例只对已安装的 0.1.7-rc.2 包验证过，未对 0.3.0 源码验证。
  - 规格里的「隔离 DSH + 本地模拟 MCP 服务、以 eager 为对照、由模型实际调用」的验收入口未执行：不改动日常实例、不复用日常凭据，也没有现成的隔离实例与模型凭据。模型是否会在调业务工具前先读规范、真实宿主上共享资源工具的装配时机与宿主权限过滤结果，都没有在宿主里看过。
  - 真实 Loader 用例里 `tools` / `systemPrompt` / `mcpResources` 仍是替身（按作用域分档的 Cordis `Service`），不是宿主的真实注册表；`dsh-mcp-resources` 不在本仓 `node_modules` 里。

## 2026-12-15 代码审查后的五条修复补记，与复审发现的回滚回归修复（D64 补充；未升版本号）

本节分两部分：先补记提交 `e3231ad`（`fix(on-demand): 代码审查后的五条修复（D64）`）当时没有写进本文件的读数，再记录代码复审在该提交上发现、本次修掉的一条回滚回归。

### 一、补记：`e3231ad` 代码审查后的五条修复

- 内容（按提交说明）：
  1. **凭据脱敏**：`requestResource` 把 `liveConnectionFor` 也纳入脱敏的 `try`——资源读取触发的首连与休眠唤醒失败同样经 `withoutCredentials`，取消仍按取消报告。
  2. **四处指令字节上限**：新增 `src/mcp-server-context.ts` 的 `withInstructionLimit`（规则只有一份），`mcp_load`、主动注册的 `refresh`、`mcp_search` 冷索引经 `src/lazy-mcp.ts` 的 `resolveRowConfig`，设置页 `refreshCatalog` 经 `src/mcp-remote.ts` 的 `rowDeclaration`，四处都带上行的 `maxInstructionBytes`，不再回退宿主默认的 32 768。
  3. **两条视图创建路径的回滚**：`mcp_load` 新建视图与主动注册建视图里，`registerResources`、存视图、`bindAgentScope`、`publishInstructions` 都在「失败即整体回滚」之内——撤视图、资源登记、工具定义；`mcp_load` 另释放 claim 并重抛，主动注册记 warn、不发布视图。
  4. **清理去重**：`disposeDefinitions(view)` / `forgetView(...)` 两个辅助函数收口四处 reverse+dispose+clear 与视图移除。
  5. **文档同步**：测试台账更新为 48 / 742、8 个 harness spec / 29 项；AGENTS.md 的 `lazy-mcp.ts` 描述涵盖主动注册；`mcp-server-context.ts` 挂入 `loading-modes-and-carrier.md` 的 `paths`，并把资源登记与错误文本两段、D64 的三句改准。
- 改动文件（`git show e3231ad --stat`：12 个文件，+439 / −111）：`.claude/rules/loading-modes-and-carrier.md`、`.claude/rules/testing-and-measurements.md`、`AGENTS.md`、`docs/design-decisions.md`、`lib/index.mjs`、`src/lazy-mcp.ts`、`src/mcp-remote.ts`、`src/mcp-server-context.ts`、`tests/mcp-instructions.spec.ts`、`tests/mcp-proactive-runtime.spec.ts`、`tests/mcp-probe.spec.ts`、`tests/mcp-resources.spec.ts`。
- 怎么验的（按提交说明与 `.claude/rules/testing-and-measurements.md` 末尾的快照）：新增 6 项测试，均先红后绿（在未修复的 `src/` 上各自失败）——`tests/mcp-proactive-runtime.spec.ts` +3（增至 97 项：首连失败的资源读取不带走本行凭据、主动注册路径按行的 `maxInstructionBytes` 拒绝首连、指令段注册被拒时主动注册不留视图）、`tests/mcp-resources.spec.ts` +1（增至 18 项：指令段注册被拒时 `mcp_load` 报错、无视图、无资源登记、claim 已释放）、`tests/mcp-instructions.spec.ts` +1（增至 26 项：`mcp_search` 冷索引按行的上限拒绝）、`tests/mcp-probe.spec.ts` +1（增至 19 项：设置页刷新按行的上限拒绝）。
- 读数（当时记录的）：`pnpm run typecheck` 退出码 0；`pnpm test` **48 文件 / 742 项通过**（在 `9173bc8` 的 736 项上 +6）；`pnpm run test:metadata` **2 项通过**；`pnpm run build` 通过；`lib/index.mjs` SHA-256 `5ae2b9e5…`（324558 字节）；`lib/client.js` 未改、仍为 `580d085d…`（工作树里重建只得到类名哈希与 `\0dsh-css:` 区段路径的噪声，已恢复为集成分支提交的那一份）。
- 当时没有记录、这里也不补写成通过的：重建两次是否逐字节一致、`git diff --check` 的退出码。本次只核对了产物本身——集成分支 `e360418`（`e3231ad` 之后只有文档提交）上已提交的 `lib/index.mjs` 为 SHA-256 `5ae2b9e501879656efe27d8bc29171381b7232ec523d41b9a737ca4aa1fa5e18`、324558 字节，与上面的短哈希和字节数一致。
- 没有做的（当时即未跑）：`pnpm run test:harness` 未跑（本机无宿主源码 checkout）；没有在真实 Harness 实例或浏览器里跑过。

### 二、复审回归修复：主动注册首台回滚后，同一步后续命中的服务脱离 `views`

- 触发场景：`e3231ad` 第 3 条给主动注册建视图的路径加了「指令段注册失败即整体回滚」，但 `registerProactiveMatchesSync` 在循环外缓存了 `const perAgent = viewsFor(agent.id)`。会话此前没有任何视图、同一步主动命中多台服务时：第一台在 `publishInstructions` 抛错后进入 catch，`forgetView(agent.id, serverName, view)` 发现会话的 Map 空了就 `views.delete(agent.id)`；循环继续，第二台在 `perAgent.set(serverName, view)` 写进已经不在 `views` 里的旧 Map。结果是第二台的工具、指令段、资源登记都向宿主注册了，却不在 `views` 中——业务调用与资源读取都报 `MCP server "x" is no longer loaded for this session`，`mcp_unload` 返回 `{ released: false }`，会话结束也不回收。被拒的那台排在最后则不受影响。资源登记被拒的回滚发生在存视图之前、不删 Map，所以既有用例「leaves no view behind when the host refuses the resource registration」没有暴露它；「…refuses the instructions section」只测了一台服务。
- 修法（最小改动，只动 `src/lazy-mcp.ts` 的 `registerProactiveMatchesSync` 一处）：把 `viewsFor(agent.id)` 挪进循环，每台服务读会话当前有效的 Map，已有视图的判断与写入都用这一份。`forgetView` 的语义不动，没有抽回滚辅助函数。
- 怎么验的（先红后绿）：
  - 夹具：`tests/mcp-proactive-runtime.spec.ts` 的 `refuseSections` 加函数形式——按段落名回答是否拒绝（原来只有布尔）；测试自己的闭包顺带记下被问到的段落顺序，用来钉住注册循环的先后。生产代码不为此改动。
  - 新增用例（同一 describe「proactive registration: reading the specification before any business call」，`it.each` 两种顺序）：`rows: ['alpha', 'beta']`、`resources: true`，两台都记了指令（alpha 为 DAM 替身，beta 一个工具 `beta_record`），线索「upload an asset to dam, and record it with beta」同一步命中两台，匹配把 beta 排在前面。分别拒绝第一台（beta）与第二台（alpha）的指令段，断言：被拒的那台不留工具 / 段落 / 登记，`mcp_unload` 为 `released: false`，零连接，恰好一条 warn 且点名它；留下的那台业务工具可调、`list_mcp_resources` 可读、`mcp_unload` 返回 `{ released: true, stopped: true }`；另一会话把它保留到结束时，`servers` / `names` / `sections` 都清空。
  - 红灯：只加测试与夹具、不改 `src/`，`pnpm vitest run tests/mcp-proactive-runtime.spec.ts -t "matched in one step"` → **1 失败 / 1 通过**。失败的是「第一台被拒」：留下的 alpha 工具、段落、登记都在，业务调用却报 `MCP server "alpha" is no longer loaded for this session`。「第二台被拒」在旧实现下即绿（第一台留在 Map 里，Map 没被删），作为对照守护「修法不能把留下的那台也丢了」。实现后 2 项通过。
- 结果（最终状态，分支 `fix/odsc-rereview-regression`）：`pnpm run typecheck` 退出码 0；`pnpm test` **48 文件 / 744 项通过**（基线 48 / 742，+2；原有 742 项全部照常通过）；`pnpm run test:metadata` **2 项通过**；`pnpm run build` 退出码 0，重建两次逐字节一致：`lib/index.mjs` SHA-256 `98c3048baa60ff681049c1b74a6b9f7b0d4ce97f5b8c4f99e4df81d7b4f3328d`（324559 字节，随源码一起提交）；`lib/client.js` 保持集成分支已提交版本（`580d085d…`）——本次未改客户端源码，工作树里重建只得到工作树路径派生的 CSS 类名哈希差异，构建后已用 `git checkout -- lib/client.js` 恢复、不提交；`git diff --check` 退出码 0。
- 没有做的（未验证项）：
  - `pnpm run test:harness` 未跑：本机没有 harness 源码 checkout（`../../deepseek-harness` 不存在、`DSH_HARNESS_ROOT` 未设），配置加载即报错，按约定不再跑。
  - 全部验证跑在 vitest 的假注册表与 MCP SDK 替身上，没有在真实 DSH 宿主里复现或验证，也没有访问真实 DAM。

## 2026-12-17 名册工具数（D65，v1.18.1）

- 现场核对：dam-mcp 当前配置的目录记录里有 11 个工具，服务端声明 `ttlMs: 0`，设置页名册回落到会话连接先前读到的 8 个。另有一条 256 个工具的旧记录属于另一份配置。回归测试保留过期记录报数、连接读得更晚时报新数，以及行配置不匹配时的隔离。
- Neon 复审后的四条回归断言在上一版均失败：`tools/list_changed` 分页重读后卸载仍能读到新记录、重读可更新无行键的记录、十分钟内重启并读到变化就保存、清空后复用连接仍保持目录为空。改为由连接池在实际读取后交回清单后全部通过。还验证了相同记录在十分钟内省一次写入、读取过程中清空目录、重新读取失败后的缓存失效。
- 结果：`pnpm run typecheck` 通过，`pnpm test` **48 文件 / 753 项通过**（基线 744 项），`pnpm run test:metadata` 2 项通过。`pnpm run build` 连续两次产物的 SHA-256 一致：`lib/index.mjs` 为 `51a98e6f3d7c5d95ab61c5d770634552e5a95c4144db21cb5fbcda9ef6a8cbc7`（330 561 字节），`lib/client.js` 为 `172d5283d92c8e41dab4b291a396143407045de6d198b57efc80390a1575bb06`（257 159 字节）。
- 发版前验证使用脚本化 MCP 服务与模拟宿主。`test:harness` 需要宿主源码 checkout，本机未运行。发版前未在真实实例重验设置页。

## 2026-12-17 过期工具清单仍提供加载线索（D60 修订，v1.18.2）

- 用「帮我看看现在创意管家有哪些标签分类」触发 `agent/inbox/claimed`。旧实现对 `ttlMs: 0` 返回空提示。修复后首步提示 `dam-mcp` 的 `tagcategory_list`，尚未连接或发布这台服务器的旧指令。`mcp_load` 成功后注册工具并发布本次读取的指令，下一次匹配不重复提示已注册的工具。
- 只读回放桌面配置和本地目录，`tagcategory_list` 排在首位。当前词法规则仍会命中其他工具。实际模型行为未复验。
- `pnpm run typecheck`、全量单测（48 文件、754 项）、元数据测试（2 项）和构建通过。客户端产物未产生差异。验证使用模拟宿主与脚本化 MCP 服务。

## 2026-12-17 零有效期工具主动注册和加载线索去重（D60，v1.18.3）

- 用「帮我看看现在创意管家有哪些标签分类」触发 `agent/inbox/claimed`，验证 `ttlMs: 0` 的 `tagcategory_list` 与已记录的服务指令在首步完成注册。重复领取时保留注册，首次调用时核对连接清单，撤回或被当前规则隐藏的工具会在调用上游前被拒绝。两种提示模式均覆盖重复命中、新命中、未写入快照和快照被移除的场景。
- 全量单测 48 文件、758 项通过，元数据 2 项通过，类型检查与构建通过。客户端产物没有差异。
- 定向运行 `resource-first.harness.spec.ts` 的 3 项测试均通过，使用本地 `@deepseek-ai` 0.1.7-rc.2 的 Loader、事件分发与作用域，验证模拟 stdio 服务和零有效期 HTTP 服务的首步注册、首次读取资源才连接，以及显式加载接手。完整 `test:harness` 需要宿主源码 checkout，本机未运行。没有连接真实 DAM 或调用模型。

## 2026-12-19 删除 MCP 服务器（D66，v1.19.0）

- 新增 `tests/mcp-remove.spec.ts` 14 项：`withoutEntryRows`（顶层、嵌套 group 保留空 group、重复与不存在）、`updateEntryListFile`（YAML 与 JSON 写回、校验失败时文件不变）、`updatePresetRows`（经 editor 重写、无 editor 报 `mcp/unavailable`）、`removeMcp`（全局成功、补丁层声明的行报 `mcp/read-only` 且不写、不存在报 `mcp/not-found`、preset 成功与不存在、重载后仍挂载报 `mcp/invalid` 且不清缓存）。`tests/mcp-catalog.spec.ts` +1（`forget` 删记录与所有绑定，其它连接保留，落盘后重读一致）。`tests/mcp-gate.spec.ts` +1（`forgetRow` 只撤该平面的 hold、不触发 `update`、同叶子 id 的 preset hold 不受影响、再调返回 false）。
- 新增 `tests/mcp-remove-editor.spec.tsx` 9 项：点击即删（不调 `window.confirm`、入参 `{ target, entryId }`、弹窗关闭、名册重读且该行消失、横幅「已删除 MCP 服务器」、描述/规则/自动关闭按序清空且都在删除之后）、preset 行按预设寻址、宿主拒绝时弹窗留在原处并在自己的错误行显示原因、无重试按钮、清理方法未被调、进行中显示「正在删除……」且删除/取消/保存都禁用、设置清理失败走横幅且不回滚、新增模式无按钮、无 entry id 无按钮、只读行打不开编辑弹窗、中文文案。
- 结果：`pnpm run typecheck` 退出码 0；`pnpm test` **50 文件 / 783 项通过**（基线 48 / 758，+2 文件 +25 项）；`pnpm run test test:metadata` 2 项通过；`pnpm run build` 退出码 0，`lib/index.mjs`（SHA-256 `230925dc…`，338 802 字节）与 `lib/client.js`（`accc9069…`，261 990 字节）随源码重建并一起提交；`git diff --check` 退出码 0。
- 没有做的（未验证项）：`pnpm run test:harness` 未跑（本机无 harness 源码 checkout）；没有在真实 Harness 实例里点过这个按钮——Include 的真实重载、闸门 hold 在真 Loader 上的清理、连接池对被删行连接的释放，都只在假对象上验证过。

## 2026-12-19 插件更新后样式表跟着脚本一起换新（v1.19.1）

- 现象：v1.19.0 装进桌面 profile 后，编辑弹窗里的「删除」没有落在页脚最左，也不是红色（用户截图）。
- 查明：v1.19.0 的样式是对的。逐层排除——类名表里有 `removeButton`，`Button` 会把 `className` 拼到元素上，`Button` 自带的样式与桌面所装换肤插件 `dsh-claude-style` 都没有能压过它的规则；再用 v1.18.3 与 v1.19.0 两份真实样式表在隔离的 Chrome 里渲染同一个页脚：旧表下「删除」左缘 757px、紧挨「取消」、白色，新表下左缘 8px 与页脚左缘重合、红色。截图对应的是旧表。根因在 `build-client.mjs`：样式表标签只按文件名登记，插件更新后页面不整页刷新，脚本换成了新的，同名标签却已在，新表不再注入。
- 修法：标签改为「包名/文件名@内容摘要」；当前标签不存在时，在同一文件旧表（带或不带摘要）的原位置换上新表，其余样式表不动。
- 验证：取 v1.19.0 与本次产物里真实生成的注入代码（样式正文换成占位串），在隔离的 Chrome 里执行。旧代码在已有旧表的页面上不注入，复现问题；新代码原位替换、后面的样式表顺序不变，同插件的另一张表与 `dsh-mcp-manager-plus` 的同名表都不动；重复执行不多出表；换一个内容摘要的后续构建同样原位替换；空页面上照旧追加。产物的差异只有三张样式表的注入代码，样式正文与类名表未变。
- 读数：`pnpm run typecheck` 退出码 0；`pnpm test` 50 文件 / 783 项通过；`pnpm run test:metadata` 2 项通过；`pnpm run build` 退出码 0，`lib/client.js` SHA-256 `50e28dae…`（263 135 字节，比 1.19.0 多 1 145 字节），`lib/index.mjs` 未变；`git diff --check` 退出码 0。
- 没有做的：没在桌面 App 窗口里复看（浏览器连接该 Host 需要配对令牌）；删除按钮仍未经真机点击。

## 2026-12-19 删除按钮落到页脚最左（v1.19.2）

- 现象：v1.19.1 装进桌面 profile 后「删除」已是红色，但仍然紧挨「取消」，没有落到页脚最左（用户截图）。
- 查明：样式表换新这一步已经生效，剩下的是布局问题。宿主 `Modal` 的页脚是右对齐的 flex 容器，插件的按钮行 `.formActions` 是它里面按内容收缩的一项，v1.19.1 下只有 154px 宽；`margin-right: auto` 只能把「删除」推到按钮行自己的左端，推不到页脚左端。上一轮量位置时把页脚强设成 900px，这一点被掩盖了。
- 修法：`.formActions` 加 `width: 100%`，按钮行占满页脚（`src/client/McpSection.module.css`，只多这一条声明）。
- 验证：取宿主真实的 `Modal.module.css`、`Button.module.css` 和插件两版样式表，在隔离的无头 Chrome 里按真实结构（页脚 → 按钮行 → 删除 / 取消 / 保存）渲染后量位置。v1.19.1：按钮行宽 154px，「删除」左缘 462px，「取消」左缘 516px。改后：按钮行宽 592px（与页脚内容区同宽），「删除」左缘 24px，和页脚文字左缘重合，「取消」「保存」位置不变。
- 读数：`pnpm run typecheck` 退出码 0；`pnpm test` 50 文件 / 783 项通过；`pnpm run test:metadata` 2 项通过；`pnpm run build` 退出码 0，`lib/client.js` SHA-256 `97deee58…`（263 146 字节），`lib/index.mjs` 未变；`git diff --check` 退出码 0。
- 没有做的：没在桌面 App 窗口里复看（浏览器连接该 Host 需要配对令牌）；删除按钮仍未经真机点击。

## 2026-12-20 JSON 配置示例

- 配置编辑器的 JSON 文本框前增加两个按钮：`stdio` 与 `streamable-http`。点击会直接替换当前 JSON，使用现有扁平格式；stdio 写出 `type`、`command`、`args`、`env`、`cwd`，远端写出 `type`、`url`、`headers`。只有 `type` 填入协议值，其余字段保持空值或空对象，用户可以继续填写。
- 新增 `tests/mcp-connection-probe.spec.tsx` 2 项，分别核对两个按钮写入的完整 JSON。`pnpm run typecheck` 退出码 0；`pnpm test` **50 文件 / 785 项通过**；`pnpm run test:metadata` 2 项通过；`pnpm run build` 退出码 0，`lib/client.js` SHA-256 `a689975d…`，`lib/index.mjs` SHA-256 `230925dc…`；`git diff --check` 退出码 0；Impeccable UI 静态检查无发现。
- 没有做的：未在真实桌面 App 窗口里点击示例，未做真实 MCP 连接探测。示例字段为空是刻意设计，直接点「探测连接」会因缺少 command 或 URL 失败，填写后再探测即可。
