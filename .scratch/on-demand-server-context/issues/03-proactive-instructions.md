# 03: 主动注册时同步显示指令

**What to build:** dynamic 主动注册从本地目录选中工具时，Agent 在同一步看到工具和已有的服务指令。升级后遇到没有指令记录的旧目录，Agent 能通过显式加载补齐信息。

**Blocked by:** 01 显式加载时显示服务指令

**Status:** ready-for-agent

- [ ] 在隔离 DSH 中同时匹配有指令、已确认无指令和从未记录指令的服务。前两类照常注册，第三类仍可搜索，只提示 Agent 用 mcp_load 加载。自动匹配过程不额外联网或启动服务。
- [x] 自动注册模式下能看到旧目录的加载提示。单台服务缺少记录不妨碍其他服务，已有连接优先使用当前指令。仅提示工具线索时不注入服务指令。
- [x] 目录写入不足十分钟时，显式加载仍能立即补齐缺失指令。服务指令变化或撤回也及时更新。重新打开目录后，下次主动匹配反映最新记录，未改变普通刷新节流。
- [x] 显式加载、主动注册后首次连接、重连、搜索建索引、设置页刷新与探测均可更新指令。保留有效期、清空、profile 与连接配置隔离规则，目录不保存资源正文或连接凭据。
- [x] 主动注册和显式加载互相接续时不重复追加指令，缓存滞后时以成功连接后的服务指令为准。记录实际测试结果，源码变更同步构建分发产物。

## Comments

2026-12-14，工单 03 实现完成（分支 `feat/odsc-03-proactive-instructions`）。验证手段是 vitest 里的**假注册表 + 假系统提示注册表 + MCP SDK 替身 + 内存/临时文件目录**，不是真实 DSH 宿主。逐项说明：

- 第 1 项未勾：没有在隔离 DSH 里对照。其中「三类服务同时命中、逐台处理、第三类仍可搜索、匹配不联网不启动服务」已由假 SDK 用例覆盖（`tests/mcp-proactive-runtime.spec.ts` 的 `proactive registration: the server’s instructions from the catalogue` 9 项：有指令 → 同一步注册工具 + 段落且零连接；已确认无指令 → 注册 + 空段落；从未记录 → 不注册、`auto` 下写加载提示、`mcp_search` 仍可检索、`sdk.clients` 为 0）。
- 第 2 项已勾：旧目录的加载提示是运行时上下文 `mcp-manager:proactive-hints`，带写入时的设置标记，`auto` 下可见；三台服务混合命中时只扣下缺记录的那一台；会话已有连接的视图优先读连接的指令（目录被改写也不变）；`hint` 模式无论目录有没有指令都不注册段落。
- 第 3 项已勾：`freshForAutoRefresh(config, now, instructions)` 对缺失/变化/撤回一律判为该写（`tests/mcp-catalog.spec.ts`），显式加载补齐片刻前还没指令的记录（`tests/mcp-instructions.spec.ts`），重开目录后的下次匹配直接注册并发布（两份规格各一项），不带指令的读取与「十分钟只写一次」节流不变（既有用例仍绿）。
- 第 4 项已勾：六条写入路径各有用例——显式加载、主动注册后首次连接、重连、检索建索引（`tests/mcp-instructions.spec.ts`），设置页「刷新」与编辑器读取/探测（`tests/mcp-probe.spec.ts`，走 `src/mcp-remote.ts`，记录随连接对象自带指令）。有效期、清空、profile 与连接配置隔离规则没有改动，由既有回归覆盖；记录只多一个归属后的 `instructions` 字符串，`encodeRecord` 仍只投影工具公开字段，不含资源正文或连接凭据。
- 第 5 项已勾：目录建的视图被 `mcp_load` 接手、`mcp_load` 的视图被主动匹配加宽，`sectionCount` 都为 1；目录滞后时以连接读到的为准并回填目录。构建产物 `lib/index.mjs` 随源码提交；`lib/client.js` 未变（工作树重建只有目录名派生的 CSS 哈希差异，已恢复）。
- 全量：`pnpm test` 47 文件 / 707 项通过（基线 684），`pnpm run typecheck` 与 `pnpm run test:metadata` 通过；结果 SHA 与「没有做的」记在 `docs/testing.md` 的 2026-12-14「主动注册时同步显示指令」一节。
- 未做：`pnpm run test:harness`（本机无 harness 源码 checkout，配置加载即失败）；真实隔离 DSH 宿主端到端（含系统提示装配时机：主动注册的段落是否赶在同一步提示装配之前，只按已安装 `@deepseek-ai/dsh-mcp-client` 的接口核对过）；真实浏览器与真实模型看到加载提示后的行为；真实 `catalog.sqlite` 落盘重开（只验到 `McpCatalog` 的 `flush` → `restore()`）。

2026-12-15，合并工单 02（集成分支 `799a9f5`）结果：

- 冲突 4 个文件。`src/lazy-mcp.ts` 一处：工单 02 在 `publishInstructions` 前插入 `registerResources` / `requestResource`，本工单改的是 `publishInstructions` 的注释与段文本回退，两边都保留；`mcp_load` 新建视图的路径自动合并为「登记资源 → 发布视图 → 发布指令」，主动注册建视图的路径不变（按工单 02 的决定，这种视图不经显式加载时不登记资源，留给工单 04）。`docs/design-decisions.md` 的 D64、`docs/testing.md` 的末尾两节手工合并；`lib/index.mjs` 用合并后的源码重建。
- 复跑：`pnpm test` 48 文件 / 727 项通过（两张工单的用例都在），`pnpm run typecheck` 与 `pnpm run test:metadata` 通过，`pnpm run build` 退出码 0（`lib/index.mjs` 随合并提交；`lib/client.js` 只有工作树路径/哈希噪声，恢复为集成分支已提交版本）。
- 读数与 SHA 记在 `docs/testing.md` 的「2026-12-14 主动注册时同步显示指令」一节末尾。
