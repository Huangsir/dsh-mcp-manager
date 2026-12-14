# 01: 显式加载时显示服务指令

**What to build:** Agent 在 dynamic 或 lazy 下显式加载服务后，首次看到加载结果时就能看到与 eager 一致的服务指令。分批扩大工具选择时，同一服务的指令只保留一份。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 用隔离 DSH 和本地模拟服务对照 eager，分别验证 dynamic 的原生业务工具和 lazy 的代理调用方式保持不变。关闭主动注册，搜索含 1000 个工具的服务不注入指令，精确加载一个工具不带入其余 999 个工具的完整目录或定义。分别检查展示数量和实际可调用范围。
- [x] 按服务名整台加载成功时，即使没有可见业务工具也提供服务指令。仅提供线索、加载失败、按名称或关键词收窄未命中均不新增注册，也不影响已有服务。
- [x] 服务来源、顺序、双花括号原文、空指令、默认及自定义字节上限和超限结果与 eager 一致。
- [ ] 先加载 A，再并行加载同一服务的 B 和 A，调用 50 次。普通增量不追加相同指令，压缩重建后仍只有一份有效指令。
- [x] 两个 Agent 共用连接时，指令只对各自已加载的服务生效。重连能更新或撤回指令。卸载、异常断连导致服务移除、模式切换和 Agent 销毁后旧指令失效，不影响其他仍在使用的 Agent。
- [x] 插件不自动读取规范，不因未读而拦截业务调用。记录实际测试结果，源码变更同步构建分发产物。

## Comments

2026-12-14，工单 01 实现完成（分支 `feat/odsc-01-explicit-instructions`）。验证手段是 vitest 里的**假系统提示注册表 + MCP SDK 替身**，不是真实 DSH 宿主。逐项说明：

- 第 1 项未勾：没有用隔离 DSH 对照 eager。其中「关闭主动注册，搜索含 1000 个工具的服务不注入指令，精确加载一个工具只带入 1 个」已由假 SDK 用例覆盖（`tests/mcp-instructions.spec.ts`）；dynamic 原生工具与 lazy 代理调用方式不变由既有回归覆盖（全量 47 文件 / 684 项通过）。
- 第 2、3、5、6 项已勾：对应 `tests/mcp-instructions.spec.ts` 21 项与 `tests/mcp-proactive-runtime.spec.ts` 新增 2 项。第 3 项的「与 eager 一致」对照的是已安装宿主 `@deepseek-ai/dsh-mcp-client` 0.3.0-rc.2 的 `connection.ts` / `server-context.ts` 源码（归属标题、`trimEnd`、32 768 默认上限、段落名 `mcp:<服务名>`、顺序 `MCP_SERVERS`、`interpolate: false`、替换/撤回提示措辞），不是与运行中的 eager 挂载并排比对。
- 第 4 项未勾：「并行加载、50 次调用只注册一份」已覆盖（同一作用域对 `mcp:<服务名>` 只调用一次 `section`）；「压缩重建后仍只有一份」依赖宿主按注册重建提示，未在真实宿主验证。
- 撤销语义（卸载、断连移除、模式切换、Agent 销毁）验证到「该视图段落的 disposer 被调用、别的 Agent 的段落不动」；宿主收到 disposer 后给模型的撤回提示未实测。
- 构建产物：`lib/index.mjs` 随源码提交；`lib/client.js` 未变（本工单未改客户端源码，工作树重建只产生目录名派生的 CSS 哈希差异，已恢复为已提交版本）。
- 未做：`pnpm run test:harness`（本机无 harness 源码 checkout，配置加载即报 `Set DSH_HARNESS_ROOT`）；真实隔离 DSH 宿主端到端；真实浏览器。
