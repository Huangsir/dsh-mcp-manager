---
description: "dsh-mcp-manager 加载相关决策的参考页：每条决策的结论、理由、被否决的替代方案与已知代价，以及 Claude 延迟加载先例的对照。"
kind: "package-reference"
---

# 设计决策参考 —— MCP 加载

本页是「为什么」的唯一归属：加载相关的每条决策记结论、理由、被否决的替代方案与已知代价。
用户可见行为在 [README.md](../README.md)，实现契约与踩坑在 [AGENTS.md](../AGENTS.md)。
末节是外部先例（Claude Code 与 Anthropic Messages API 的 tool search），作为后续决策的对照基线。
外部资料查阅日期：2026-09-20，来源见文末。

## 决策清单

| 编号 | 决策 | 一句话理由 |
|---|---|---|
| D1 | 「允不允许用」与「什么时候进上下文」是两个开关 | 两件正交的事用一个枚举表达不了 |
| D2 | 三种加载模式，默认 `dynamic` | 省 token 与工具绑定质量之间取默认值 |
| D3 | 按需工具的注册落在 host 平面 | 放 preset 作用域会让 preset 反复重挂 |
| D4 | 连接进宿主级常驻池，按 claim 引用计数释放 | 一台服务器在宿主进程内只起一次、跨会话复用，没有会话再用时才停 |
| D5 | 预加载靠「发布点抑制 + 挂载前拦截 + late hold」三条路径 | 三种建立顺序都不 import 插件；全局行只在内存里拦，绝不写用户文件 |
| D6 | 工具过滤在返回与调用两点强制 | 只挡一处挡不住模型凭记忆直呼工具名 |
| D7 | `mcp_load` 结果带 `hidden` 计数 | 模型必须知道"还有工具但不可调用" |
| D8 | 载体由加载模式决定，规则与收窄只决定可见集合 | 模式才是「绑定 vs 缓存」的取舍；`mount` 载体已删除，`dynamic` 一律 `native` |
| D9 | 服务器清单进系统提示，不做成列目录工具 | 模型看不到名字就加载不了；2026-12-13 参考 `mcpproxy-go` 改为一律只列服务器名（描述专供检索与主动注册），并强化优先检索/原话查询/防 CLI 绕过/重试引导 |
| D10 | 名册读声明 + live fiber，不等任何行的激活 | 等激活等于把 MCP 子进程启动时间（实测 7.5–23s）算进设置页 |
| D11 | 全局行写 Include 的文件 + `refresh()`，不走 Loader 写回 | Loader 写回会把带补丁的树拍平进用户的 `cordis.yml` |
| D12 | 批量新增一次提交（`addMcps`） | 一次 preset 写入 = 该 preset 每台 MCP 重启一轮 |
| D13 | 资源仓库 MCP 经内存接口交给管理器 | 保留资源管理器的数据所有权，同时让加载模式统一生效 |
| D14 | 预设读取经公开 Loader/scope 接口，按代次保存声明 | 不依赖已移除导出，不等待激活，不把旧会话改成新声明 |
| D15 | 配置不完整是独立状态，与加载模式分开 | 「按需可用」是模式的结果，不是用户要处理的状态 |
| D16 | 优化策略粒度分三层，页内「上下文」页签（该页签 2026-10-16 改名「设置」，见 D24） | 规范只给分页与缓存提示，检索/分页/只带名称都得宿主侧做 |
| D17 | 「零拉起 + 宿主级常驻 + 引用计数」是一组取舍（2026-10-15） | 不用就不起、用过就留着、没人用才停（见下文 D17） |
| D18 | 共享目录是 `registerMcpTools` 的必传参数（2026-10-16） | 私有默认实例让设置页目录恒空、清空无效、模式重建丢发现结果；必传让漏接线变成编译错误 |
| D19 | 放弃等待的连接由 `connectLazyWithin` 收尸（2026-10-16） | `connectLazy` 的调用方拥有 client，但超时方收不到它；迟到的 client 必须自关，否则孤儿进程随搜索累积 |
| D20 | 池 claim 按次计数，并行加载收敛为一个视图（2026-10-16） | 按会话计数让一次并行加载共享一个计数、后到覆盖先到（注册与 claim 双双丢失）；按次令牌 + 先到者保留才对得上账 |
| D21 | file-backed 行的发布点接管走 late-hold 同序（2026-10-16） | 先处置后标记是 pitfall 42 的反序：嵌套 Include 的自处置分支会把闸门状态写进用户文件；遮蔽必须在前 |
| D22 | 名册一个平面不分分组，按行标注、按卡片编辑（2026-10-16） | 分组标题把「筛选」读成「隐藏」；卡片可点与「密钥」入口让每行少一次找按钮 |
| D23 | 传输层掉线归池感知：移出池 + 撤回视图 + 下次 `mcp_load` 重开（2026-10-16） | 旧行为只认「我们自己关掉的」一种结束，子进程崩溃后死连接被反复发出，只能重启宿主（见下文 D23） |
| D24 | 第二个页签命名「设置」并把加载方式移进去；名册不再自述开关语义（2026-10-16） | 加载方式与策略行都是页级偏好，名册页签只留列表与它的视图控件 |
| D25 | 密钥页只留标签、字段与状态句（2026-10-16） | 复述控件本身的说明是噪声；`!!js` 值的显示与写回是另一件事，未动 |
| D26 | 名册行去掉「编辑 / 密钥」按钮、状态排到平面标记之前、页内页签占满整列（2026-10-16） | 行内按钮与「点卡片」是同一件事的第二个入口；状态时有时无，夹在平面标记与按钮之间会把同行的元素推得每行都不一样 |
| D27 | 新增与导入的「平面 + 预设」两级下拉合成一个「落点」下拉（2026-10-16） | 全局肯定不是某个 agent，agent 也肯定不是全局，两级下拉是同一个问题的两个答案；第二级在第一级选「全局」时还是空转 |
| D28 | 必填字段打 `*`、服务器名按 JSON 自动填；行右侧平面标记改成 tab 样式的芯片并上下居中（2026-10-16） | 名册里名字与描述是两行，右侧那组贴着顶线就与下一行的开关错开；`standard` 是纯文字，读不出它是「这一行属于哪个范围」；名册里必填的字段没有任何标记，而名字本来就能从 JSON 推出来 |
| D29 | 删除「导入 Claude 配置」整条链路（2026-10-16） | 用户要求删掉；扫描 + 批量写入 + 导入弹窗 + 两个 Remote + 一套字典键都是为它存在的 |
| D30 | 工具列表按 token 展示、加载态居中；设置页删掉两句说明、加载方式占满整行（2026-10-16） | 工具列表原本只说"默认全部启用"，说不出取消勾选省了多少；等待塞在按钮文字里会把上方提示挤动；两句删除的描述都是控件的复述 |
| D31 | JSON 配置的校验结果显示在该字段的标签行上，鼠标失焦时才判（2026-10-16） | 一个读不出来的文档是**当场**能改的问题，报在表单底部的共用错误行里（还会被弹窗滚动裁掉）等于让用户去找；写一半的文档不该被判错 |
| D32 | 工具列表页去掉「加载工具列表」按钮：进页签即列举、表单变了才重列（2026-10-16） | 那一行只有它一个按钮时，下面的说明句会跟着上下掉一行；而"打开这一页"本来就是列举的触发点，按钮只是把同一件事再说一遍 |
| D33 | 没有可写 Include 时由插件自动创建（2026-10-27） | 默认 profile 只有宿主 root anchor，「全局」永远置灰等于半个功能不可用；创建自己的 Include 是唯一能落地全局行的形状，应由插件代劳 |
| D34 | 空态只留一句「还没有」，删掉解释句与平面按钮（2026-10-27） | 用户点名删掉；计数与落点筛选已经把「这一档是谁」说清，空态再复述一遍并给第二个新增入口是重复 |
| D35 | 所有 MCP 目录统一 SQLite 持久化，仅服务器类型按声明 TTL 或手动刷新（2026-10-28） | 去掉用户 TTL 偏好，目录状态紧随缓存标题；刷新不能启动本地进程 |
| D36 | 一行有两个名字：Loader entry id 是地址，config 里的 `serverName` 是模型看到的名字（2026-12-06） | 读取一律拿 entry id 当名字，写进去的新名字没有任何路径读它（设置键 1.7.4 本来就按 entry id 拼，不受影响） |
| D37 | 管理页的工具清单有自己的上限；全局行的工具页只读可看（2026-12-06；上限部分已被 D44 取代） | 「一次会话带多少工具」是模型的预算，管理页的职责是把一台服务器看全，两件事不该共用一个数 |
| D38 | 名册行显示工具数，只读宿主已有的记录（2026-12-06） | 为填一个数字去连服务器，几十行就是几十次冷启动；没有记录要写「未读」，不能写成 0 |
| D39 | stdio 连接按策略自动关闭：统一默认 + 单台覆盖（2026-12-06） | 用户明确提出了需求；默认空闲 5 分钟、可选常驻，改写 D4 / D17 对空闲 TTL 的否决 |
| D40 | 加载方式先预览后应用，说明按要点写原理；筛选点名 Agent（2026-12-06；预览/应用已被 D43 取代，六点说明保留） | 点一下就写入，想读说明只能先切过去；预设名字前没有「Agent」，读不出筛的是什么 |
| D41 | 设置页统一为左名称/说明、右控件的行,说明不单独围框;模式只写名字;自动关闭跟随正在显示的加载方式(2026-12-07) | 各控件各排各的不统一;「Agent：」让人读不出筛的是什么;绑在已生效值上会出现"上面选了全部加载、下面控件还在" |
| D42 | 当前状态下用不上的内容一律隐藏,不置灰也不留说明;按正在显示的加载方式逐项核对(2026-12-07) | 「全部加载」下页面仍列出工具检索等七项策略、行描述、自动关闭和工具勾选,而它们在这一档到不了任何连接,用户看不出哪些设置有用;用户原话「不能选的都应该隐藏」 |
| D43 | 加载方式选了即刻保存,「取消」「应用」删除(2026-12-07;进行中 / 成功 / 失败的显示已被 D48 取代) | 用户要求「选了即刻保存」;与同页其它行一样,控件点了就是写 |
| D44 | 工具清单必须读全:删除「单台服务器最多拉取」与设置页读取上限(2026-12-07) | 用户原话「tool/list 就是要拉全部的 tools 下来…不能不全」;一页多大由服务器定,不是客户端的设置。只有服务器翻页不结束时才停并说明 |
| D45 | 设置页各行不再显示「已保存」(2026-12-07) | 控件已经显示新值,「已保存」是多说一句;只留「保存中」「保存失败」(名册描述旁的那一个到 D49 一并删除) |
| D46 | 「默认方式」改名「关闭方式」,与其它设置行同形(2026-12-07) | 用户截图:名称与选项同一排,说明写「stdio 运行的 MCP 服务的关闭方式」,每档那句说明放到「空闲多久后关闭」下面 |
| D47 | 新增 MCP 默认落在「全局」,全局文件没建就在打开弹窗时自动建(2026-12-07) | 用户要求「添加 MCP 的时候,默认的使用范围是全部」;原来默认停在名册筛到的预设上,全局文件没建时也不会停在「全局」 |
| D48 | 加载方式在后台保存:控件不变灰、不提示,失败也不提示(2026-12-07;取代 D43 的进行中 / 成功 / 失败显示) | 点一档要等约 2 秒才能再点;慢的不是写文件(0.07 秒),是宿主等新方式生效(全部加载要启动并连上每台服务器)。页面不等它,点选就是立刻完成 |
| D49 | 名册行上的描述只读,改描述必须打开编辑窗口(2026-12-07;推翻「点描述就地变输入框」) | 用户原话「列表页不能直接编辑 description,必须打开编辑」;点描述只会变成输入框,打不开编辑窗口 |
| D50 | 「空闲多久后关闭（秒）」与「关闭方式」同字号(2026-12-07) | 用户截图:两处都是这一行的名字,却一个 12px 一个 14px |
| D51 | 工具目录缓存只报两个总数:已缓存几台服务器、几个工具(2026-12-07) | 用户原话「就不需要列出工具列表了,列两个总数即可」 |
| D52 | 编辑窗口选「跟随默认」时,空闲秒数只读:显示设置页的数字并跟着变,不能改(2026-12-07) | 用户要求「如果选了默认跟随,空闲多久关闭也跟随」;此前跟着显示却可以改,一改就变成这台自己选了「空闲超时」 |
| D53 | 代码验收结论落地：重复工具名只收一次、描述能清空、连点不被旧写入带回、失败的重启用不丢 claim（2026-12-07） | Neon 验收提出 6 条 P0/P1，逐条复现后修复；都是「平常用得上、到边角就出错」的那类 |
| D55 | 「刷新」覆盖所有服务器，本地也刷；设置页列表跟着重读；工具页签先读缓存，刷新按钮才真连（2026-12-07） | 用户点完刷新回到列表发现数字没变——刷新只连 HTTP/SSE，也没告诉列表重读 |
| D54 | fork 用自己的包名 `@huangsir/dsh-mcp-manager`，安装改为从 Git 仓取（2026-12-07；包名部分已被 D59 取代） | 沿用原名时装的还是「同名的包换了个来源」，DSH 与插件市场会把它当成 npm 上那个包，更新时可能被顶回 1.7.4 |
| D56 | 工具搜索改用 BM25：部分命中也返回、所有服务的工具一起排、中文按连续两字三字切；`mcp_search` 与 `mcp_load(query)` 共用一套（2026-12-07） | 用户要求「改成用 BM25」并参考 mcpproxy；旧规则要求每个词原样出现，驼峰工具名与中文几乎搜不到 |
| D57 | 搜索的英文词形用库归并（`wink-porter2-stemmer`，Porter2）：`issues` 找得到 `issue`；D56 的开头匹配保留；搜索拆到只跑在宿主的 `mcp-search.ts`，浏览器包不再带搜索（2026-12-07） | D56 留下两个问题：词形不同就互相找不到；`mcp-optimize.ts` 被设置页共用，停用词表被打进 `lib/client.js`。用户选定「由专门的库处理」「词干相等 + 保留开头匹配」「拆成独立文件」「先改代码，不发版」 |
| D58 | 全局平面不再靠 `EntryTree.write()` 认领：持久化判据接受 `write`/`commit`/`flush` 任一，Loader 兜底分支的 `enabled` 改读声明，被闸门按住的行算「用户仍允许」（2026-12-05） | 桌面宿主升 `0.2.3-alpha.3` 后按需清单整体消失：Loader 1.0.0-rc.8 删了 `write()`，旧判据恒为假，全局平面从名册与清单里消失，被按住的行还被兜底分支报成禁用 |
| D59 | 包名改回无 scope 的 `dsh-mcp-manager`（2026-12-10） | 用户原话「名字改改，改成 dsh-mcp-manager」；D54 的同名 npm 包风险仍在，用户知情后选择照改，安装照旧从 Git 仓取 |
| D60 | 动态插入下的主动注册：每一步按最近的对话，在已缓存的工具里本地挑出用得上的；`optimize.proactive` 三选（关闭 / 只给线索 / 直接注册），默认直接注册（2026-12-10） | 用户要插件自己把工具按会话注册好、不让模型自己想关键词，且「这个过程要快，不能有模型或者 api 参与」；宿主在固定一步的工具清单之前没有可等待的异步时机，所以只能同步读缓存，首次调用才连接 |
| D64 | 按需加载时保留服务指令和资源：服务对会话加载成功后（显式 `mcp_load`，或 `dynamic` 下主动注册）经宿主 `mcpResources` 按会话登记，三个共享资源工具由宿主增减，没有资源能力的服务也登记（2026-12-14；2026-12-15 起主动注册也登记，读规范可以是首次服务操作） | 按需加载让 Agent 调得到工具，却看不到服务要它先读的规范与资源；`lazy` 接受首次增加、最后移除资源工具时的一次工具列表变化 |

### D35 统一工具目录数据库

- **结论**：stdio 与 HTTP/SSE 全部写入 `profileContext.home/cache/dsh-mcp-manager/<sha256(profile.dir)>/catalog.sqlite`。不读旧JSON、不迁移/双写、不保留云端memory-only分支。探测成功须在RPC返回前写完，不保存声明；失败不影响用户直接保存。
- **新鲜度**：删除手动catalogTtlMs。stdio长期保存；HTTP仅按服务器ttlMs过期，下一次检索可限并发重新发现；没有ttlMs则由refreshCatalog按钮显式刷新（2026-12-07 修正：**不再限定 HTTP/SSE**，本地行也刷，进程只为这一次列举而起，见 D55）。当时 `tools/list_changed` 使目录失效，重启不重置 `fetchedAt`。通知后重读成功及重启时的写入后来由 D65 修订。0 TTL本次发现可回答当前请求，但不复用下一请求。
- **身份与安全**：SHA-256覆盖传输、namespace及连接配置——stdio 取 command/args/声明的 `cwd`/**行内** `env`，HTTP 取 URL/排序 headers；数据库只存摘要和公开工具定义，不存原始凭据。目录只供检索，实际调用仍开真实连接、仍先校验允许行与过滤规则。
- **身份稳定性（2026-11-05 修正上一条）**：原实现把 `{...process.env, ...config.env}` 与 `resolve(cwd || process.cwd())` 折进摘要，于是宿主**换一次进程环境或工作目录**，同一行配置就算出一个新身份；`remember` 按身份插入，而全仓没有任何地方删除"同一行的旧身份"，设置页 `stats()` 一条记录一行、绑定缺失时回退成 `local:<label>`，于是同一台服务器显示成两行、总数虚高（实测 `profiles/desktop` 的 7 条记录里有 3 对 stdio 记录工具负载逐字节相同，仅身份不同；697 个工具 = 200+24+59 ×2 + 131）。现改为**纯配置摘要**：一行配置在任何一次启动里恒得同一身份，重新发现即原地更新。代价：宿主 PATH 之类变化不再自动失效目录（下次发现本来就会覆盖）。改行内 args/env/cwd 仍会留下一条旧记录（跨重启无法按行回收），靠「清空缓存」或后续按名清理收掉；旧记录永远命中不了 `getFor`，只是占 500 条 / 32 MiB 配额。
- **写入**：Node内置SQLite，schema/user_version校验、短BEGIN IMMEDIATE事务与busy timeout，previous snapshot差异合并、共享clear generation拒绝旧writer复活；clear不删除数据库文件。500目录/32MiB逻辑payload上限，不承诺物理数据库页大小上限。坏库/未知schema拒绝覆盖、失败不假报成功，POSIX权限不等于Windows ACL。
- **UI**：目录状态直接位于工具目录缓存标题下；catalogState纯状态不联网，refreshCatalog才刷新服务器，clearCatalog清全部。失败保留旧目录并逐台提示；没有TTL输入和额外兼容开关。

### D1 允许与进上下文分离

- **结论**：composition 行上的 `disabled` 表示用户**允不允许用**（禁用 = 完全不用：不进系统提示里的按需清单，`mcp_load` 拒绝）；`mcp-manager.loading` 表示允许的服务器**什么时候进上下文**。
- **理由**：服务器实际有三态——不用 / 可用但按需 / 常驻。两个正交输入能表达全部三态，且 UI 能把"已配置但未运行"如实显示出来。
- **被否决**：把"不预加载"编码成 `disabled`。那样"允许但按需"无法表达，用户也无法从界面区分"我关掉了它"和"它按需可用"。
- **代价**：设置页与行开关是两处入口，文案必须持续讲清各自语义（`src/client/locales.ts` 的 `mcp.mode.hint` 承担这件事）。

### D2 三种加载模式

- **结论**：
  - `eager`：允许的行照常挂载（由组合/harness 的 mcp-client 挂），不注册任何按需工具。
  - `dynamic`（默认）：允许的行默认不挂载；`mcp_load` 用 MCP SDK 直连**宿主级常驻池**里的那条连接（D4），把**可见工具**用 harness 的适配器原生注册进**调用方 agent 的作用域**（`agent.ctx.get('tools')`）。绑定质量最好，代价是工具列表每次加载变一次，请求缓存前缀随之失效。工具过滤规则与 `query` / `tool` 收窄只决定**注册哪些定义**（见 D8、D16），载体不变。
  - `lazy`：允许的行默认不挂载；同样走池的 SDK 直连，但**不注册业务工具**，把工具 schema 作为结果返回，模型用固定的 `mcp_call` 代理调用。业务工具不进工具列表；工具列表只在会话首次获得、最后失去宿主的共享资源工具时各变一次（D64），加载本身不改变请求缓存前缀。
- **理由**：默认值要覆盖大多数场景——既省 token，又保持原生工具绑定。`lazy` 的代理通道要求模型照抄 schema 里的参数，质量风险高于收益，因此不做默认。
- **被否决**：默认 `lazy`（把质量风险推给所有用户）；只留 `eager`/`lazy` 两档（丢掉原生绑定这一最有价值的中间态）；让 `dynamic` 的"整台加载"走 harness 挂载而收窄的走插件注册（同一个模式两种代价，见 D8 的被否决 1）。
- **代价**：`dynamic` 下每次 `mcp_load` 破坏一次前缀，长会话里这是真实成本；选择权交给用户。按需模式（`dynamic` / `lazy`）原先拿不到 server instructions 与 `mcp-resources` 工具（D8 的已知代价）；两者自 2026-12-14 起由插件补上——指令在服务加载成功时按 `eager` 的方式提供，共享资源工具在服务加载成功后（显式 `mcp_load`，或 `dynamic` 下主动注册）按会话登记给宿主（D64）。
- **实现**：[`src/lazy-mcp.ts`](../src/lazy-mcp.ts) 的 `registerMcpTools`，模式由 `parseMcpLoadingMode` 收敛（无法识别的存量值回退 `dynamic`，不因一个拼错的值让设置提交失败）；三个模式是否注册按需工具、是否注册 `mcp_call` / `mcp_search` 由 `carrierFor`（[`src/mcp-carrier.ts`](../src/mcp-carrier.ts)）与 `mcpRegistrationKey(policy)` 决定。服务加载成功后由同一文件的 `publishInstructions` 发布服务指令、`registerResources` 向宿主登记服务资源（D64）。

### D3 注册落在 host 平面

- **结论**：按需工具在插件 `apply` 的 root ctx 上用 `ctx.effect` 注册，不做成 preset 行。
- **理由**：实测把注册做成 preset 行（`inject: ['tools']`，在 preset 的 standing 作用域里注册）后，**preset 每 ~5 秒被重挂一次**，MCP 子进程反复重启；撤掉即恢复。
- **代价**：注册的生命周期由插件自身管理——模式切换时 `dispose()` 旧注册再按新模式注册，交换对所有会话的下一次请求生效。

### D4 连接进宿主级常驻池，按 claim 引用计数释放

- **结论**：连接**属于宿主，不属于加载它的会话**。池（[`src/mcp-pool.ts`](../src/mcp-pool.ts) 的 `createMcpConnectionPool`）按「行身份 + 连接配置指纹」去重：键是 `rowKey`（`preset:<id>:<name>` / `global:<name>`）拼上 `connectionFingerprint(config)`（transport / serverName / command / args / env / cwd / url / headers 的 SHA-256 前 16 位十六进制）。同一台服务器的后续加载——同一会话、别的会话、子代理——**复用同一条连接**（stdio 就是同一个子进程）。
  每个会话对条目持有一个 **claim**：
  - `mcp_load` 命中已有条目直接复用（不重连）；`native` 载体在该 agent 的 tools 上重建**这一代**注册，`proxy` 载体按会话保留 `tools` / `hidden` 视图。
  - `mcp_unload` 只释放**调用方那个会话**的 claim，返回三个字段：`released=false`（本会话没加载过）/ `released=true, stopped=true`（最后一个引用，连接已停）/ `released=true, stopped=false`（别的会话仍在用，连接保留）。
  - 会话销毁（`bindAgentScope` 用 `agent.ctx.effect` 注册一次清理，每个会话只注册一次）同样只释放该会话的 claim；**最后一个 claim 释放时才关闭连接**。
- **存活语义**：连接在宿主进程内保持，直到最后一个会话释放引用、**提交了不同的加载模式**（工具面重建、该模式的引用释放，无人再持有时停止）、或插件卸载。常驻 = **宿主进程生命周期内**，**不是**跨宿主重启持久化——宿主重启后要重新 `mcp_load`；而"启动与声明重建永不 spawn"是无条件的（见 D5、D17）。
- **理由**：旧行为在两头都反着来——没加载时启动又杀掉子进程；加载过的服务器在会话结束时被回收，下一个会话又要等一次冷启（`npx -y` 实测 7.5–23 秒）。而 MCP 服务器是**进程级资源**，"谁加载的"与"谁在用"本来就是两件事：连接共享不代表工具泄漏——工具注册仍然落在**调用方 agent 作用域**（D3、D8）。
- **被否决**：
  1. **每会话一份连接 + 延迟回收**（旧行为）：`npx -y` 冷启 7.5–23 秒，第二个会话复用不上就等于每次会话都付一遍；再叠一个"延迟回收定时器"只是在给错误的粒度打补丁。
  2. **给池加空闲 TTL**（5 分钟级）：没有需求支撑，而且会把"用过就留着"改成"过一会儿再付一次冷启"。**2026-12-06 起改为用户可选的策略**，默认值与「常驻」选项见 D39。
  3. **让池跨宿主重启持久化**（守护进程 / 开机自启）：超出插件边界，也绕开组合行的授权语义。
- **代价 / 边界**：
  - 一份进程被多个会话共享：服务器自身崩溃或挂死会影响**所有**持有它的会话（旧行为下各会话相互隔离）。
  - 连接配置变化会开出**新条目**，旧连接继续服务仍在用它的会话；指纹只进键与日志，**`env` / `headers` 的值不落日志、不进错误消息**。
  - 池的操作串行化：两个会话同时加载同一台不会开出两条连接。
  - 模式切换会重建工具面并释放该模式的 claim，届时无人再持有的连接才停止——这是既定语义，不是常驻失效。
- **实现**：`src/mcp-pool.ts`（纯 Map + `node:crypto`，不 import harness 包，vitest 直接跑）；`mcp_load` / `mcp_unload` / `mcp_call` 的接线在 [`src/lazy-mcp.ts`](../src/lazy-mcp.ts)，会话清理在 `bindAgentScope`。
- **测试**：`tests/mcp-pool.spec.ts`（指纹去重、claim 引用计数、最后一个引用关闭、配置变化开新条目）、`tests/on-demand-pool.harness.spec.ts`（真实 Loader/registry 下两个会话只 `opened === 1`、会话销毁后连接存活、末位释放才关闭、切回 `eager` 能恢复挂载）。

### D5 预加载靠三条抑制路径，都不写文件

- **结论**：`dynamic`/`lazy` 下"允许但不预加载"覆盖**两个平面**（preset 行与全局行），靠**三条互补的路径**完成，任一条都不写文件：
  - **(a) 发布点抑制**（行在本插件 `apply` 之后才发布）：gate 订阅 Cordis 的 `internal/plugin`，在 fiber 发布那一刻**同步** `fiber.dispose()`。Cordis 在发布之后才解析依赖并激活，被处置的 fiber 直接跳过激活——**`mcp-client` 的 `apply` 从不执行，子进程不会 spawn**。**只对 preset 行用这条**：`vendor/loader/src/index.ts:160-165` 在 fiber 自处置时会 `entry.options.disabled = true` + `entry.parent.tree.write()`，全局行的树正是 file-backed `Include`，**会把闸门状态写回用户的 `cordis.yml`**。
  - **(b) 挂载前拦截**（行在本插件 `apply` 之前就已建好：Loader 先把组合里的 entry 全建出来，再逐个 import 插件，这段窗口没有发布可观察）：`index.ts` 在 `apply` **第一条语句**同步订阅 `loader/entry-init`，交给 `gate.onEntryInit(entry)`。`holdBeforeMount` 只在**这一个 entry 实例**上遮蔽 `disabled` 自身属性（不动声明）、并拦截它**第一次 `update()`**——Loader 正是用 `update` 赋 options、紧接着 import 插件（options 取自该次调用的入参），所以在 update 里确认 `options.name === '@deepseek-ai/dsh-mcp-client'` 再判归属，命中就让 `update` 直接 return，**插件从不被 import**；不是本插件的行立即还原（无副作用）。**file-backed Include 子树里的全局行走这条；写在组合本身里的全局行走 (c)。**
  - **(c) late hold**（全局行的兜底：行写在**组合本身**里——root anchor 或补丁层 `insert`——Loader 在本插件 import 之前就把它建好并 import 完了）：`run()` 在 `!wantMounted && !held && mounted` 时由 `holdMountedGlobal(entry)` 事后接管。**顺序是硬要求：先 `Object.defineProperty` 遮蔽 `disabled`，再 `fiber.dispose()`**——自处置分支只在 entry 已读作 disabled 时才不落盘。切回 `eager` 由 `releaseGlobalHold` 撤销遮蔽；`Entry.update` 不写文件。
- **归属判据分两种树**：preset tree 用三层判定（reader 快照 / entry 祖先链找 `AGENT_PRESET_MODULE` / `scopes.scopeOf(tree.ctx) !== undefined`）；全局 tree 用 `isGlobalPlaneTree`＝有字符串 `filename` 且 `write` 是函数（file-backed `Include` 的特征），`ownsGlobalTree` 额外接受 owner 名为 `cordis:include` / `@deepseek-ai/cordis-plugin-include` 的树。**不能用 `ctx === undefined` 判定**——`EntryTree` 基类给每棵树都设了 `ctx`（第一版就是这么错的）；preset tree 没有 `filename`。
- **触发点**：`tools/change`、`loader/entry-init`、`loader/partial-dispose`、相关 `internal/status`、`agent-preset/selected` 都使快照失效；`reconcile()` 内部串行化、幂等、可重放。**另有两处"取行集合变化"必须自己上报**：`createMcpPreloadGate(..., onRowTaken)` 与 `createPresetMountReader(ctx, scopes, onCaptured)`，`index.ts` 据此 `queueMicrotask(resync)`——被 hold 的行**没有 fiber**，靠 fiber 状态事件驱动清单刷新会让系统提示里的 MCP 清单**一直为空**（真实回归）。
- **抑制不是闩锁**：切回 `eager` 后同一行要能重新挂载。preset 行由 `reconcile()` 在 `wantMounted` 分支先 `releasePreHeldRow(leaf)` 还原遮蔽与 `update` 拦截、再 `entry.update({disabled:false})`；全局行走 `releaseGlobalHold(entryId)`。**这条有真实反面案例**：只还原 `entry.disabled` 而漏掉遮蔽时，该行 `entry.disabled` 恒为 true，静默死亡直到宿主重启。
- **抑制是一等状态**：被抑制的行 fiber/状态都可能读成"已停止"，所以 gate 单独登记 `suppressedEntryIds()`，名册据此报 `fiberPhase: 'held'`（D10）。全局行的 `enabled` 必须读**声明** `entry.options.disabled !== true`，不能读被自己遮蔽的实例 getter——否则被 hold 的行会被读成"用户禁用"，`mcp_load` 直接拒绝（verify-instance 实测到的 G2 缺陷）。
- **理由**：harness 的 `mcp-client` 在 `apply` 里立刻 spawn，事后纠正总是慢一步；但 fiber 的**发布点**比 `apply` 更早，而 `internal/plugin` 是 Cordis 自己的扩展点。发布点仍漏掉"行在本插件 `apply` 之前建好"的顺序（真实 profile 里 `mcp-manager` 行声明在 preset 之前，bundle 层补丁即如此），所以补 (b)；写在组合本身里的全局行连这个窗口都没有，补 (c)。**三条路径都不需要改 harness。**
- **被否决**：
  1. **继续事后纠正**（挂载后再 `entry.update({disabled})`）：每次宿主启动与声明重建都会真的启动再杀掉一轮子进程，代价随行数放大，用户看得见。
  2. **抢在 `import` 阶段拦截**（不加载 mcp-client 模块、不建 fiber）：`Entry._init()` 走完 import 与 fiber 创建是 Loader 的内部流程，插件只能观察不能改写。
  3. **改 harness 的 `mcp-client`**（让它自己知道被抑制）：跨包改 + 发版，插件随之依赖新版本 harness。
  4. **对全局行也用发布点处置**：fiber 自处置会把 `disabled` 写回用户的组合文件（见 (a) 的理由）。
  5. **用 `ctx === undefined` 认全局树**：`EntryTree` 基类给每棵树都设了 `ctx`，这个判据永远为假。
  6. **late hold 先 dispose 再遮蔽**：自处置分支看到 entry 还没读作 disabled，就会把闸门状态写回用户文件。
  7. **让全局行继续"始终挂载"**：与本决策冲突（全局行同样跟随加载方式），也与 D17 的按需语义冲突。
- **已知代价 / 边界**：
  - 依赖 Cordis"发布点早于激活"这一时序，以及 Loader 用 `update` 赋 options、自处置分支的落盘条件；升级 harness / cordis 后要重跑 `fiber-publication` 与 `global-zero-launch`（5 项）。
  - 两种全局行形状的差别（实测）：放在**独立的 file-backed Include 文件**里→(b) 直接挡住，**连插件回调都不发生**；写在**组合本身**里→(c) 事后接管，`mcp-client` 的 `apply` 会被调用一次，**但没有留下子进程**（"形状 B 会多起一个子进程"在真实实例上不成立）。**推荐形状 A**。
  - 一次 `reconcile()` 会真的 kill 掉 MCP 子进程（`entry.update` 走 `Entry._dispose`），所以设置页先等 `gateState`（它内部 await reconcile）再读名册，否则会看到"摘到一半"的名册。
  - 配置不完整的行也不挂载，与"模式不预加载"共用同一条摘行路径（D15）。
- **证据级别（2026-10-15）**：
  - **harness 真实组合回归**：`npm run test:harness` **6 文件 / 25 项通过**——`zero-launch`（4 项）断言 `dynamic` 下 preset 行的 `mcp-client` 回调执行 **0 次**（`eager` 对照 1 次、声明重建后仍 0），含 `holds a row that was declared before the plugin activated`（(b) 路径）；`global-zero-launch`（5 项）覆盖全局行：非 `eager` 下不被 import、`eager` 下照常挂载、被 hold 的行能按需加载、组合已挂载的行由 **(c) late hold** 接管（先遮蔽再 dispose）、切回 `eager` 后连用户文件一起完好。
  - **单元 / Cordis 层**：`tests/mcp-gate.spec.ts` 的挂载前拦截用例与全局行读取用例；`tests/fiber-publication.spec.ts` 固定"发布点处置 → `apply` 不执行"；`tests/mcp-row-state.spec.ts` 固定"明确 `false` 压过 `suppressed` 兜底"。
  - **隔离实例端到端（真实宿主）**：**读数是最终产物 `lib/index.mjs` = `121B8C0A…` / `lib/client.js` = `E1B1051A…`**，宿主 `@deepseek-ai/dsh@0.2.0-rc.2`（隔离 `DSH_HOME`）——`dynamic` 启动后 marker 文件从未创建、进程 0、stderr 为空；两种全局行形状经 1 秒采样复测都是零拉起；`eager` 对照长期存活；多次 `mcp_load` 复用同一条子进程。较早产物 `9B5D8D19…` / `D498FEC7…` 的读数保留在 [testing.md](testing.md) 里作为历史，不再代表当前产物。
  - **验证基线口径**：`0.2.0-rc.2` 就是 npm 上的 `latest` / `next`，也是日常实例实际运行的宿主版本——**实测版本 = 正在使用的版本**。较早的一次兼容性验证在 `0.2.1-alpha.1`（2026-10-07 提交 `19d02aa`，针对 `livePresetMounts` 移除的适配）；该 `alpha` tag 现为 `0.2.1-alpha.4`，本次两条线合并**未**在 alpha 线上复跑（也**不**表示 alpha 线失效，只是没有新读数）。
  - 原始读数与复现命令见 [testing.md](testing.md)。

### D6 工具过滤两点强制

- **结论**：被隐藏的工具既不出现在 `mcp_load` 的结果里，也不能被 `mcp_call` 调用。
- **理由**：只做前者挡不住模型凭历史记忆直呼工具名。
- **两点各自的适用范围**：代理载体（`lazy`）两点都需要——`mcp_call` 的入参校验是它唯一的闸门；原生载体（`dynamic`）在
  `mcp_load` 的返回处过滤，隐藏的工具**根本没有注册**，`mcp_call` 对这类行直接拒绝（工具按名字调用，不在列表里就是不存在）。
- **`mcp_call` 只在 `lazy` 下注册**：那个模式不注册任何工具，代理是唯一的调用通道；`dynamic` 下加载进来的工具按公开名直接调，所以默认模式的工具面只有 `mcp_load` + `mcp_unload`。
- **规则是活闭包**：`filterFor` 每次 load 现读，改规则对下一次 `mcp_load` 生效；已加载的服务器保持加载时那套工具（不追溯），
  服务器自己发 `tools/list_changed` 时也按**加载时那套规则**重新同步。

### D7 结果里的 `hidden` 计数

- **结论**：`mcp_load` 的输出带 `hidden` 字段，render 里有一行提示。
- **理由**：模型需要知道"这台服务器还有工具但不可调用"，否则会照历史里的名字硬调，失败后无法归因。

### D8 载体由加载模式决定，`mount` 已删除

- **结论**：`carrierFor(mode, _filter, _narrowed)` 只返回三种结果：`lazy` → `proxy`；`dynamic` → **`native`**；`eager` → `undefined`（整台交给 harness 的 mcp-client 常驻挂载，规则不生效并 warn）。**规则与 `query` / `tool` 收窄只决定注册哪些定义，不决定载体**——`narrowed` 参数只为调用点兼容保留，它不能改变载体。
- **`mount` 载体已删除**。它把整台服务器交给 harness 的 `mcp-client` 挂进调用方 agent 作用域，而那个插件**按挂载作用域连接**：per-session 挂载必然得到 per-session 子进程，与「一台服务器在宿主内只起一次、跨会话复用」（D4）不可兼得。`native` 与原生挂载共用同一个适配器（`createMcpToolDefinition`），绑定质量不变。
- **理由**：模式回答的正是「绑定质量 ↔ 缓存与 token」这个取舍（D2）。旧实现让"配了规则"把行从原生踢到代理，等于用一条可见性设置替用户改了代价模型；而"整台加载走 mount、收窄加载走 native"是同一个毛病的另一种形态——同一个 `dynamic` 模式两种代价，用户不读文档根本不知道。改完之后 `dynamic` 只有一条路径：**SDK 直连常驻池的连接 → `listTools` → 过滤/收窄 → 原生注册进调用方 agent 作用域**，差别只在注册哪些定义。
- **实现**：[`src/mcp-carrier.ts`](../src/mcp-carrier.ts) 的 `carrierFor`；`nativeDefinitions` / `swapNativeTools` 用 harness 自己的 `createMcpToolDefinition`（`@deepseek-ai/dsh-mcp-client` 的公开根导出，经 loader 取同一实例）造定义，注册进 `agent.ctx.get('tools')`。注册代次按公开名字做 diff 替换：新增的先注册、消失的最后撤销、存活的名字保持原注册。工具名必须用 `mcpToolPublicName` 复刻 mcp-client 的命名契约，否则 `mcp__<serverName>__` 前缀的 toolview 与命名空间会失准。
- **被否决**：
  1. **「配了规则/收窄就换载体」**：隐式改代价，用户无法预期（旧实现的实测教训）。
  2. **保留 `mount` 作为"整台加载"的快速路径**：与本插件自己的常驻池直接冲突（两个进程并存），也是这一轮删掉它的原因。
  3. **改 harness 的 `mcp-client` 加工具过滤字段**：语义上最正，但要跨包改并发版；适配器已是公开导出，插件侧能拿到同样的绑定质量。
  4. **`agent.ctx.tools.restrict({ deny })` 事后遮罩**：它拒绝 scope-local 名字，而原生载体的工具正是 scope-local 的。
- **已知代价（如实记录，不隐去）**：
  - 按需加载（`dynamic` / `lazy`）绕开了 mcp-client。工具本身的参数绑定、结果、错误与图片呈现与原生挂载一致（同一个适配器）。这是删掉 `mount` 载体换来的：以前只有"过滤行"付这份代价，现在所有按需行都付。原先一并拿不到的 server instructions 与 `mcp-resources` 的共享资源工具，2026-12-14 起都由插件自己补上：指令按 mcp-client 的方式注册系统提示段落，共享资源工具在服务加载成功后（显式 `mcp_load`，或 `dynamic` 下主动注册）按会话登记给宿主、与 `eager` 下是同一组工具（D64）。
  - 同一条 `mcp__<serverName>__` 命名空间在同一作用域只能有一个载体占着：同一 (会话, server) 的载体互斥，换载体 / 重载前必须先释放旧的一代。
  - `tools/list_changed` 的重同步由**池装在连接上的 `fallbackNotificationHandler`** 扇出到各会话视图（`resyncView` 不再逐视图串行；池自己的重新列目录是串行的），且**目录只由 `mcp_load` 的发现路径写回，重同步不回写目录缓存**——所以重同步只保证"已加载的会话看到新集合"，不会让缓存悄悄变新。
  - 服务器换工具列表时按**加载时那套规则**重新同步，不重新读设置（与 D6 一致）。

### D9 服务器清单进系统提示

> 2026-12-13 修订（参考 `mcpproxy-go`）：系统提示清单改为**一律只列服务器名**（每台一行 `- <名称>`），不再写入服务器描述，删去 `MAX_DESCRIPTION_CHARS` 与 `MAX_INVENTORY_CHARS`；设置页里的服务器描述改为专供 `mcp_search` 与主动注册检索（D62），前端表单标签与说明同步调整。同时重写系统提示导语与 `mcp_search` / `mcp_load` 描述：明确上游工具未单独列出、回退 shell CLI 或手写 HTTP 前先查 MCP、优先直接传用户原始自然语言请求、首次无结果时换种说法或直接用 `mcp_load` 查看目标服务器（不引导拿服务器名当 `mcp_search` 的 `query`，因为 `mcp_search` 不索引服务器名）。`mcp_search` 关闭时，`mcp_load` 的 `query` 描述不再提及系统提示里的服务器描述。

- **结论**：`dynamic`/`lazy` 下，可加载的服务器清单作为一段系统提示出版（`MCP_SERVERS` 位置）：每台一行
  `- <名称> — <用户在设置页写的描述>`，配一句用法说明。原先的 `mcp_list` 工具删掉，它的内容就是这段清单。
- **理由**：按需模式下没有任何 MCP 工具 schema 在请求里，**模型不知道名字就永远加载不了任何服务器**；而列目录工具是
  "为了知道有什么，先花一次工具调用和一轮往返"，对每次会话都要做的事不划算。清单常驻换来的是零往返 + 名字始终可见。
  同时它把工具面从 4 个降到 `dynamic` 2 个 / `lazy` 3 个（优化页打开检索时各多一个 `mcp_search`，见 D16）。
- **成本**：常驻 token 由预算封顶 —— 单条描述截断 80 字符、整段描述预算 900 字符，**名字永远列全**（宁可丢描述，
  也不让一台服务器变得不可加载）。实测本机 4 台服务器约 70 token，与删掉 `mcp_list` 的定义大致相抵。
- **不写加载状态**：那会让每次 `mcp_load` 都重写系统提示，把系统 + 工具 + 历史整个前缀打断一次，比工具列表变化贵得多；
  而"已经加载了什么"本来就在会话历史里。
- **被否决**：
  1. **保留 `mcp_list`、清单不进提示**：模型每次都得先问一次，且清单在压缩后可能丢失，等于把加载能力建立在一次调用上。
  2. **清单里带 scope（`global` / `preset <id>`）**：那是组合词汇，不是模型需要判断的东西；`mcp_load` 只吃名字。
  3. **清单里列每台服务器的工具名**：工具名的规模随服务器增长，正是要避免的部分；工具集合在 `mcp_load` 的结果里。
- **实现**：[`src/mcp-inventory.ts`](../src/mcp-inventory.ts) 的纯渲染器 + `registerMcpTools` 的注册句柄；
  段文本是快照，`refresh()` 在每次 `gate.reconcile()` 与模式提交后重算（见 AGENTS.md 的「按需清单」）。
- **代价**：系统提示里多一段"配置相关"的文本；描述是用户手写的，所以**它现在会到达模型**（设置页的文案与
  `settings.ts` 的契约同步改了）。

### D10 名册读声明 + live fiber，不等激活

- **结论**：设置页的名册由插件自己的 `mcpManager.listMcps`（[`src/mcp-roster.ts`](../src/mcp-roster.ts)）回答：全局行由 `gate.globalRows()` 提供（从 Include 子树递归读，按 entryId 去重），preset 行优先来自 live mount 树的 entry、没挂载时退回该代次声明；**`enabled` 一律读声明**（全局行读 `entry.options.disabled !== true`，preset 行读该代次声明而非 live 行的 `!entry.disabled`），`fiberPhase` 取 live fiber；被抑制的行报 `held`（`gate.suppressedEntryIds()`）。**任何一处都不 await 激活。**
- **理由**：名册原先来自 `remote.pluginInventory.list`，它经 agent-preset registry 的
  `compositionInventory()` → `diagnostic()` → `auditRows()`，而 `auditRows` 会 `tree.await()` 并逐行
  `fiber.await()`。MCP 行的 `apply` 要等子进程完成握手，本机实测 `cmd /c npx -y @upstash/context7-mcp`
  冷启 23.3 秒 / 热启 7.5 秒，`alibabacloud-devops-mcp-server` 8.4 秒；同一次实测里 `loader.create()` 3 毫秒返回、
  紧接着的 `loader.await()` 等了 5004 毫秒。也就是说：**谁 await 激活，谁就把子进程启动时间算进设置页**——
  打开页面、每次新增/开关/导入后的刷新都会卡这么久。
- **被否决**：
  1. **继续用 `pluginInventory.list`，只在前端做乐观刷新**：前端只能藏住等待，名册内容仍然要等激活；
     而且撤销一个 `await` 比在 UI 上打补丁小。
  2. **给名册加缓存**：缓存要自己维护失效点，而声明与 live fiber 本来就同步可读，没有需要缓存的慢读。
- **代价**：preset 未挂载（声明读）时 `!!js` 的 `disabled` 无法求值，报 `conditional` 而不是猜；
  group 的 `disabled` 继承规则在本模块复刻了一份（镜像 Loader 的语义，见 AGENTS.md 的「名册读取」）。
- **两个"被抑制"不是一回事（本轮 bug 的根源）**：`gate.suppressedKeys()` 回答的是"模式正在扣住一个**用户允许**的行"，
  只作设置页的兜底标志，且**被用户停用的行必须退出它**；`gate.suppressedEntryIds()` 回答的是"闸门此刻实际扣住了
  哪些行"，名册据此报 `fiberPhase: 'held'`（D15：不给它加任何标记）。把前者当用户意图的后果是：运行中停用一行后，
  开关仍显示"已启用"，再点只是把 `disabled: true` 重复写一次（幂等 no-op），只有重启实例才显示正确。
  客户端侧的对应规则是 `rowAllowed(enabled, suppressed)`（`src/client/mcp-row-state.ts`，不依赖 React 的纯模块）：
  **Host 明确的 `enabled: false` 优先于兜底标志**。
- **行级只读是第二个判据**：平面可写 ≠ 这一行可写。全局行只有在该行 id 出现在那个可写 Include 的**文件行**里时
  才可写；组合或补丁层声明的行报 `readOnly: 'composed-row'`（平面的问题报 `no-writable-include` /
  `several-writable-includes` / `unreadable-include`）。客户端置灰并说明原因，服务端同时以 `mcp/read-only` 拒绝。

### D11 全局行写文件 + 重读 Include

- **结论**：全局平面的写（新增 / 编辑 / 开关）改 **file-backed Include 自己的文件**（`writeEntryListFile`，
  只写用户自己的行列表），然后调 `Include.refresh()` 让组合重读该文件并重新套用补丁层；**不再用
  `loader.create` / `loader.update`**。
- **可写判据（本轮修正）**：`globalWritable` = 组合里是否**恰好挂着一个用户自己的** file-backed Include。
  `writableGlobalIncludes` **排除宿主的 root anchor**（`app-boot` 固定 Loader id `include` →
  `$DSH_HOME/profiles/<profile>/cordis.yml`，`prepareProfile` 每次启动把它重写成空模板）：把它算进来时，
  "profile 自己声明了一个 Include"的组合会被读成两个 Include，整个平面被判只读。排除之后，**推荐形状 A
  （行写在自己的 Include 文件里）可以真正开关全局行**；只有 anchor → 只读；≥2 个用户 Include → 仍拒绝
  （定不出文件）；唯一那个文件读不出 → `unreadable-include`。行级再判一次文件行（见 D10）。
- **理由**：`loader.create` / `loader.update` 会走到 `EntryTree` 的写回，`Include.write()` 把**带过补丁的树**
  序列化回文件——bundle 层与用户补丁层被拍平进用户的 `cordis.yml`。旧版为避免这一点把全局平面判为只读，
  于是 CLI 默认 profile 里"新增到全局"必然失败。改文件 + `refresh()` 既保住分层，又当场生效（不需要重启）。
- **被否决**：
  1. **维持只读，导流到 preset**：全局平面本来就是这个组合的合法入口，用户明确要求能写；
  2. **把新行插进 profile patch 的顶层 `insert:`**：那要插件自己实现 `configEditor` 的 YAML 文档事务
     （`!!js` 标签、锁、回滚），而 `cordis.yml` 的 Include 就是为此存在的；
  3. **写文件后用 `loader.create` 补一次挂载**：那正是会拍平的那一步；
  4. **把 root anchor 也当成可写目标**：它的文件每次启动都被宿主重写，写进去等于写进一个会被丢弃的模板。
- **代价（如实记录）**：`writeEntryListFile` 用 `yaml.dump` **整表重写**文件，所以**用户文件里的注释会丢**、
  引号风格被规范化、启用后的行会留下显式的 `disabled: false`（实测 1247B → 942B）。功能正确
  （`disabled: true` 确实被移除、行当场生效），但**不回到逐字节原样**——是否改成"只改该行的 `disabled` 键"
  待定。写入后做一次"行确实挂上了"的校验，校验失败就报错而不是假装成功。
- **一次性异常（未复现，不要当成已解决）**：某一轮里 root anchor 曾被写成 46973B 的完整组合树——正是
  "Loader 树的写回把组合烘进 anchor"的形态。此后四次对照（纯运行 / 完整往返六时点 / 两实例并发共用
  `DSH_HOME` / 又一次纯运行）**全部复现不出**，anchor 始终 223B，而且宿主每次启动都会重写它。它**不波及
  用户自己的 Include**（那些文件的内容与行都在），所以按"观察到一次、未能复现、有自愈行为"记录。
- **实现**：`src/mcp-remote.ts` 的 `writeGlobalRow` / `writeGlobalOne`；行查找不能走 `loader.resolve`
  （它只看根 store），见 AGENTS.md 的「MCP 行编写」。

### D12 批量新增走一次写

- **结论**：导入这类批量写入走 `addMcps`（[`src/mcp-remote.ts`](../src/mcp-remote.ts)）：整批**一次 patch 提交**，
  逐行校验、逐行报结果（`outcomes[].entryId === null` + `reason`）。单行编辑仍走 `addMcp`。
- **理由**：一次 preset 写入 = 该 preset 的声明行重建 = 里面**每一台** MCP 重新挂载并重启子进程。导入 N 台按
  `addMcp` 循环就是 N 轮全量重启，本机实测 `cmd /c npx -y …` 一台 7.5–23 秒，四台就是分钟级——用户看到的就是
  "导入卡住"。一次提交把 N 轮压成 1 轮。
- **被否决**：
  1. **前端并发发 N 个 `addMcp`**：Host 侧 `enqueue` 本就串行化写，重挂次数不变；
  2. **只按"逐行失败不中断"的旧要求做单行循环**：那条要求是**报错粒度**，`outcomes` 同样满足它，不必用 N 次写入换。
- **代价**：一个 preset 里若有一条与批次中某行同名的行，冲突检测要同时覆盖"声明里已有的"和"本批次内的"
  （两处都做了）；批内任一行在锁定文件后仍冲突时，会把整批标成失败（保守，不部分写）。
- **实现**：`addMany` / `writeGlobalBatch` / `writePresetBatch`；客户端一次调用，全部成功即关窗，有失败才留在
  弹窗里逐条列出（见 AGENTS.md 的「导入 Claude 配置」）。
  **（2026-10-16 更新：这条路径随「导入 Claude 配置」一起删除，见 D29；D12 的取舍本身仍成立，重做导入时照它做。）**

### D13 资源仓库 MCP 的内存交接

- **结论**：`dsh-resource-manager` 保留仓库同步、文件校验、凭据和 Agent 作用域，向运行中的 `mcpManager` 服务提交已解析的 MCP 定义。管理器持有定义，并让这些定义走**宿主级常驻池**（D4）：`dynamic` / `lazy` 时加入按需清单并由 `mcp_load` 加载；不改写用户组合文件。
- **理由**：资源管理器原先直接 `ctx.plugin(mcp-client)`，这条路径绕过组合行闸门，无法响应加载方式。强行把资源写进 profile patch 会混淆仓库来源与用户配置，还会触发 preset 整体重挂。
- **作用域**：全局资源对所有 Agent 可见；Agent 资源只有在调用方 scope 链包含资源所属的 preset scope 时可见。Agent scope 不可辨认时拒绝托管，防止专属 MCP 泄漏给别的 Agent。
- **切换**：交接前释放资源管理器旧连接。管理器更换定义时释放受影响的按需引用（claim）；切换加载方式时先释放旧模式的 claim、再按新模式注册（无人再持有的连接随之停止，D4）。管理器离线时资源管理器恢复原有直接加载。
- **界面**：资源管理器的 MCP Tab 展示托管状态及当前模式；资源配置与密钥仍从该页维护。管理器的组合行编辑器不把内存定义写回用户配置。

### D14 新注册表的预设代次适配（2026-10-07）

- **结论**：移除顶层 `livePresetMounts` 导入。通过 `ctx.registry.values()` 的 live fibers 及 `entry.parent.tree` 定位 Loader 树；使用宿主内部解析得到的 `createScope` 创建短命、空的父 scope 探针，交给 `agentPresets.composedPreset` 读取身份，随即销毁。不读注册表私有 generations/bindings，不给真实 Agent 重组。
- **代次**：gate 首次接触树时保存不含连接凭据的声明元数据，按每代自己的祖先 `disabled` 和 Loader `evaluate` 判断允许状态。恢复 `eager` 前等待旧 fiber 的卸载收尾，避免旧连接尚未关闭就挂新连接。root-local WeakMap / WeakRef 让 manager-only HMR 或关闭再启用不会把上一次抑制当成用户禁用；宿主树销毁后不保留强引用。模式作用于所有保留代次，清单与连接配置只对加入该代的 Agent 可见。
- **非阻塞**：设置名册可以读未挂载声明；按需清单只能读已发布、带 scope 的代次。初始化、刷新和 `mcp_load` 不调用 `compositionInventory`，避免 `diagnostic → loader.await` 等待 manager 自身。未知或拒绝求值的 `!!js` 不授权加载。
- **宿主准入**：初始声明快照来自经过宿主 compatibility preflight 的树，因此不撤销宿主已经拒绝的 MCP 行。全局 Include 行仍不被 gate 改写。
- **被否决**：空挂载表静默降级（按需模式变常驻）；`inspectCompositions` 代替树（只给 detached 模块引用，无法摘行）；按模块名单猜 preset（同内容可以属于多个预设）；用最新 profile 声明控制旧代（破坏已有会话）；为 activation audit 加 timeout（等待环仍存在）。
- **测试**：`npm test` 覆盖纯 allowance/gate；`npm run test:harness` 先重建实际分发产物，再对真实源码 Loader/registry/scope 验证导入、启动、pending injection、禁用矩阵、代次保留、manager 重载和作用域隔离。`DSH_HARNESS_ROOT` 可指定宿主 checkout。

### D15 配置不完整是独立状态，不是加载模式（2026-10-13）

- **结论**：名册行新增一个**配置诊断**状态（`McpConfigIssue`），与 gate 的"摘行"状态彻底分开。不完整配置只有三类：`command`/`url` 为空、`${env:NAME}` 在本进程解析不出、credential 形状的 `env`/`headers` 值留空。命中任一即：设置页显示「未配置」并**禁止把开关打开**；gate 不挂载该 preset 行（即使模式是 `eager`）；`mcp_load` 直接报出原因。
- **理由**：用户要求"预加载状态不显示，只有未配置时显示"。原先 `dynamic`/`lazy` 下**每一行**都写着「待加载」，那是模式的必然结果、不是任何状态，等于给整张列表加噪声；而真正需要用户动手的"少填了东西"反而被淹没。两者混在一个标签里，UI 无法表达"我允许用它，它也确实能跑，只是现在没进上下文"与"我允许用它，但它根本起不来"的区别。
- **判定口径**：
  - `unsupported-config`：transport 无法识别，或声明连 spec 都解析不出。**保存时直接拒绝**。
  - `unresolved-variable` / `empty-credential`：保存时接受（Host 的环境、或用户后续补的密钥都可能让它在下次启动前变好），但行保持「未配置」且不可开启。
  - 浏览器里的编辑器**不能**判断变量是否解析（它没有环境），所以它只把结构性错误挡在保存前；变量类问题交给名册读回时由 Host 判定，保存成功时弹窗给一句提示说明该行为何还不能开启。
- **`${env:NAME}` 复用资源管理器的语法**：`dsh-resource-manager` 已用同一拼写解析它自己的 MCP 定义，且**未配置变量的行不交接**给本插件。这里不发明第二套语法，配置里写 `"TOKEN": "${env:TOKEN}"` 在两边含义一致。本插件不解析变量、只做诊断与拦截（变量管理不在本次范围内）。
- **被否决**：
  - 把"配置不完整"编码进行上的 `disabled`。那会篡改用户的授权意图：变量在宿主环境里补上后，行不会自己恢复。
  - 为了省一个状态而在 `dynamic`/`lazy` 下继续显示「待加载」。它不指向任何可执行动作。
  - 全局行不参与"配置不完整"判据：闸门不读它们的配置，它们的树是 file-backed `Include`（D5、D11），所以配置不完整只能"标记 + 不许开启"；模式造成的未挂载由 D5 的内存拦截另行处理，两件事不混。
  - 完全放开保存不做检查，或反过来把未解析变量也挡在保存前。前者让配错的行静默存在，后者让用户在浏览器里永远存不下一行等着 Host 填变量的配置。
- **实现**：[`src/mcp-diagnostics.ts`](../src/mcp-diagnostics.ts)（纯函数，环境由参数传入）、[`src/mcp-variable-refs.ts`](../src/mcp-variable-refs.ts)（不引用环境的扫描规则，可进浏览器包）、[`src/mcp-gate.ts`](../src/mcp-gate.ts)、[`src/mcp-remote.ts`](../src/mcp-remote.ts) 的 `assertRunnableConfig`、[`src/client/McpSection.tsx`](../src/client/McpSection.tsx) 的 `statusOf`。
- **测试**：`tests/mcp-diagnostics.spec.ts` 覆盖三类判定与两种输入形状（Claude spec / 归一化 config）；`tests/mcp-gate.spec.ts` 断言 `eager` 下配置不完整的行仍被摘掉。

### D16 优化策略粒度分三层，页内「上下文」页签（2026-10-15，2026-10-16 合并入口）

- **结论**：上下文预算由 MCP 设置页的第二个页签（设置 → MCP 管理 → 上下文）控制，字段全部存在 `mcp-manager-ui` 命名空间的 `optimize` 开映射里，由 `parseMcpOptimizeFlags` 在读点收敛。粒度分三层，互不替代：
  1. **选择**：`mcp_load` 的 `query`（BM25 词法匹配，无 embedding，见 D56）与 `tool`（按名取一个）收窄本次会话**能调用**的集合；**载体不变**——`dynamic` 一律 `native`，收窄只决定注册哪些定义（D8）。已经加载过的服务器再给新 `query` 只会**加宽**（`widen`），永不收窄。
  2. **列表**：`cursor` / `limit` 只分页**结果**，不改变会话能调用的工具（分页是上下文预算，不是能力开关）。默认 `pageSize` 10。
  3. **形态**：`namesOnly` 默认让 `mcp_load` 只带名称与描述；按名字要一个工具（`tool`）时默认 `full`，因为那正是要参数的时机。
  另有 `mcp_search`（规范称之为 Layer 1 目录）、目录缓存（`catalogTtlMs`，同时尊重服务器自己给的 `ttlMs`、`tools/list_changed` 立即失效）、`maxTools` 采集上限，以及注解策略（`annotations` / `hideDestructive`）。
- **理由**：规范侧能用的只有 `tools/list` 的游标分页（**必须**把游标当不透明字符串、空串是合法游标、只有缺 `nextCursor` 才是结束）和 2026-07-28 新增的 `ttlMs` / `cacheScope`（`CacheableResult`，收到通知即失效）；**没有** `query` 参数，也没有「只列名称」的线上形态（`inputSchema` 必填）。官方《Client Best Practices》明确把渐进式发现放在宿主侧（`search_tools` → `get_tool_details` → 执行），并把「提供多档详情」列为实现建议。本插件因此在这一层实现，而不是发明协议字段。
- **命名的对应关系**：`mcp_search` 即 Layer 1（目录：名称 + 一行描述），`mcp_load` 带 `tool` 即 Layer 2（Inspect：单个工具的完整 schema），`mcp_call` / 原生工具即 Layer 3。插件不用单独注册 `get_tool_details`，省一个常驻工具定义。
- **被否决**：
  - **给 `tools/list` 加 `query` 参数**：规范没有这个字段，写了也只有自己的客户端认。
  - **磁盘持久化目录**：冷启动就能检索很诱人，但需要一个本插件并不拥有的数据目录，而且过期目录比空目录更难解释。当前只做进程内缓存。
  - **检索默认允许连接未缓存服务器**：20 台服务器的部署会因为模型问一句就 spawn 20 个子进程。默认关闭，用 `searchIndex` 显式打开（并发 3、单台 8 秒）。
  - **把分页做成能力开关**（只加载当前页的工具）：模型的下一句可能就要第 11 个工具，而它不知道要翻页；用 `query` 精确选择才是根治，分页只用来省上下文。
  - **让 `hideDestructive` 追溯已加载的服务器**：加载后换一套注册会让模型手上有名字、实际不可调；策略在下一次加载生效，与工具过滤同一条契约。
- **代价**：`mcp_load` 的结果多了 `total` / `shown` / `loaded` / `truncated` / `nextCursor` 五个字段，渲染文本变长；检索只覆盖「曾经列出过」的服务器，未索引的服务器只能列出名字让模型先加载。
- **实现**：[`src/mcp-optimize.ts`](../src/mcp-optimize.ts)（纯策略：收敛、匹配、分页、注解）、[`src/mcp-catalog.ts`](../src/mcp-catalog.ts)（有界 TTL 目录）、[`src/lazy-mcp.ts`](../src/lazy-mcp.ts)（`listAllTools` 游标遍历、`mcp_load` / `mcp_search`）、[`src/client/McpOptimizeSection.tsx`](../src/client/McpOptimizeSection.tsx)（页签内容）。
- **测试**：`tests/mcp-optimize.spec.ts`、`tests/mcp-catalog.spec.ts`、`tests/mcp-discovery.spec.ts`；`tests/mcp-load.spec.ts` 用被 mock 的 MCP SDK 驱动真实的 `registerMcpTools`，覆盖分页、收窄、names-only、注解策略、检索与 `tools/list_changed` 失效。

#### 合并入口（2026-10-16）

- **结论**：策略面与名册面合并为**一个** `settings.section`（id `mcp-manager-ui`，order 14），页内用 `SegmentedTabs` 分「服务器 / 上下文」；第二条注册（id `mcp-manager-optimize`）删除。
- **理由**（用户反馈 + 源码核对）：宿主设置壳的 `settings.section` 契约只有 `id` / `order` / `label` 三个选项，没有分组或子级导航，所以一个插件注册两次必然多出一行侧栏入口；而那条注册用的 `order: 15` 与内置插件区（`plugins`）和服务管理（`service-manager`）撞号，稳定排序把「MCP 优化」排到了「内置插件」后面，两个 MCP 入口不相邻；`navIcon()` 只认五个固定 id，两个入口又都拿到同一枚兜底齿轮图标。实现者在注释里写的"正交的另一个问题"是**实现轴**，用户轴是「作用域 × 配置/状态 × 生效时机」，按用户轴这两面属于同一个任务。
- **代价**：深层链接不再能直接打开策略面（宿主设置壳本来也没有按 section 的 URL）；「上下文」页签在名册读取完成前也会挂载（读的是一次内存快照，开销可忽略）。
- **被否决**：保留两条注册、只错开 `order` 并改名（侧栏仍是两行、仍需用户自己判断去哪一页）；为页内分区再声明一个子 slot（为插件内部的两页引入 slot 机制，除非将来还要加第三个 MCP 页）。

#### 名册布局：一个平面、按行标注、按卡片编辑（2026-10-16，D22）

- **结论**：删除「全局 · N 行」「Agent 预设 · N 行」两个分组标题与预设下拉里的「全部 Agent 预设」项；列表恒为一行一卡的平铺列表，全局行在最前并带「全局」标签，预设行的预设名以一行小字报出。工具栏的预设下拉只决定 Agent 行，全局行在任何取值下都列出。点卡片本身打开编辑器（描述、开关、按钮照旧各管各的），行内按钮在**该行配置带 `env`/`headers`** 时是「密钥」并直接落在编辑器新增的「密钥」页，否则仍是「编辑」。（行内按钮与「编辑 / 密钥」两个按钮文案已于同日第三轮按用户要求**删除**，行右侧顺序同轮调换，见 D26。）
- **理由**（用户标注截图 + 代码核对）：分组标题嵌在两张卡片之间，把工具栏上的「筛选」读成了「切换平面」——用户的原话是「有筛选栏，可以选择 agent，agent 下面都显示全局，全局标签就是全局」。两个分组标题同时是两处冗余：「Agent 预设」与控件区标题同义，「全局 · 0 行」只是一句 0 行的说明。行内按钮原名「编辑」而旁边紧跟一个开关，位置关系读起来像「编辑这个开关」；用户要的是「配置密钥」这类明确的入口，「密钥」比一个泛化的「编辑」更贴内容。
- **代价**：
  - 名册接口每条行多一个 `secretKeys: string[]`（键名，绝不含值）；行数为 0 时是空数组，不进日志、不改任何加载语义。
  - 编辑器多一个页签（配置 / 密钥 / 工具列表），`env`/`headers` 与 JSON 是同一份数据的两个视图，不是第二份草稿。
  - 卡片可点 + 行内控件各自可点，需要一次命中判定（`closest('button, input, select, textarea, a, label')` 直接返回），只读行的卡片不进入这条路径。
- **被否决**：
  1. **把「全局」做成范围切换器、全局行只在那一档显示**：与「会话本来就带着全局行」不符，隐藏一个平面比标注它更容易误判组合挂载了什么。
  2. **保留标题、只把文案改短**：用户要的是去掉标题本身。
  3. **卡片做成整块 `<button>`**：描述是就地编辑按钮、开关是 `input`，把交互控件嵌进按钮会同时破坏两者的语义与键盘行为；改为在行容器上命中判定。（2026-12-07 修订：描述自 D49 起不再是按钮，只是文字；开关仍是控件，结论不变。）
  4. **「密钥」对每一行都显示**：没有 `env`/`headers` 的行打开一个空页签只是噪声，所以按钮按是否有密钥在「编辑 / 密钥」之间选择。
- **实现**：[`src/client/McpSection.tsx`](../src/client/McpSection.tsx)（列表、筛选、卡片命中判定）、[`src/client/McpEditor.tsx`](../src/client/McpEditor.tsx)（`config | credentials | tools` 三页与 `tab` 入参）、[`src/client/credential-fields.ts`](../src/client/credential-fields.ts)（JSON 视图的纯读写与「只写改动过的字段」合并）、[`src/mcp-config.ts`](../src/mcp-config.ts) 的 `storedCredentialKeys`、[`src/mcp-roster.ts`](../src/mcp-roster.ts) 的行投影。
- **测试**：`tests/credential-fields.spec.ts`（读、写、只合并改动字段、拒绝不可写形态）、`tests/mcp-roster.spec.ts` 的 `secretKeys` 断言（含「序列化结果里不出现密钥值」）；浏览器验收读数见 [testing.md](testing.md)。

### D17 「零拉起 + 宿主级常驻 + 引用计数」是一组取舍（2026-10-15）

- **结论**：三件事一次定死：
  1. `dynamic`/`lazy` 下允许的行被抑制，**宿主启动与声明重建都不 spawn**（D5 的三条路径）；**两个平面都算**"允许的行"——preset 行与全局行（全局行只在内存里拦，绝不落盘）。
  2. 加载过的连接进**宿主级常驻池**，跨会话、跨子代理复用（D4）；全局行的 `mcp_load` 也走同一个池、同一份连接。
  3. 释放按**每会话 claim 引用计数**，最后一个引用释放才关闭连接（D4）。
  工具注册仍然落在**调用方 agent 作用域**（D3、D8），所以"常驻"说的是连接，不是"工具漏给所有会话"。
- **理由**：旧行为在两个方向上都与"按需"这个名字相反——没加载时启动又杀掉子进程；加载过的服务器在会话结束时被回收，下一个会话又要等一次冷启（`npx -y` 实测 7.5–23 秒）。改完之后：不用就不起、用过就留着、没人用才停。
- **被否决**（本轮合并考虑的替代组合）：
  1. **每会话一份 + 延迟回收**：见 D4 的被否决 1。
  2. **抢在 `import` 阶段拦截**：见 D5 的被否决 2。
  3. **保留 `mount` 载体**：见 D8 的被否决 2。
  4. **把"常驻"做成跨宿主重启持久化**（守护进程 / 开机自启）：没有需求支撑，也绕开组合行的授权语义；边界明确限定为**宿主进程生命周期内**。
  5. **给池加空闲 TTL**：见 D4 的被否决 2（2026-12-06 起由 D39 改为可选策略）。
  6. **对全局行也用发布点处置、或让全局行继续"始终挂载"**：前者会把闸门状态写回用户文件，后者与本决策冲突；三条路径的分工见 D5。
- **代价 / 边界**：
  - 常驻只到宿主重启为止，重新加载要再付一次冷启；**提交不同的加载模式会重建工具面并释放该模式的引用**，届时无人再持有的连接会停止——这是模式切换的既定语义，不是常驻失效。
  - 一份进程被多个会话共享：服务器自身崩溃会影响所有持有它的会话（旧行为下各会话相互隔离），但现在**崩溃可被感知并恢复**（D23）；**挂死**（进程还在、既不结束也不响应）仍然没有超时，那部分影响照旧。
  - **全局行的行为变了**：`dynamic`/`lazy` 下它们不再在启动时被组合挂载，而是被内存拦截、由 `mcp_load` 按需拉起；工具过滤对全局行仍不生效（规则藏不掉组合已经注册的工具，见 D6）。设置页的全局分组文案随之改了。
  - **按需模式原先拿不到 server instructions 与 `mcp-resources`**（`mount` 载体删除的代价，见 D8）；两者自 D64 起由按需加载自己提供——指令按 mcp-client 的方式注册系统提示段落，共享资源工具经宿主 `mcpResources` 服务按会话登记——不必为此选 `eager`。
  - "启动零拉起"依赖三条机制都成立（D5）；被 hold 的行没有 fiber，所以取行集合的变化必须由 `onRowTaken` / `onCaptured` 上报。
- **证据**：
  - **框架层**：`npm run test:harness` **6 文件 / 25 项通过**——`zero-launch`（4 项）断言 `dynamic` 下 `mcp-client` 回调执行 **0 次**（`eager` 对照 1 次）；`global-zero-launch`（5 项）把同一条结论扩到全局行（含 late hold 接管与"用户文件完好"）；`on-demand-pool` 断言两次 `mcp_load` 只 `opened === 1`、会话销毁后连接存活、末位释放才关闭、切回 `eager` 能恢复挂载；`global-toggle` 覆盖全局行开关与只读判据。
  - **单测层**：`npm test` **19 文件 / 204 项通过**（`tests/mcp-pool.spec.ts` 的 claim / 引用计数语义、`tests/mcp-gate.spec.ts` 的挂载前拦截与全局行读取、`tests/mcp-row-state.spec.ts` 的 `rowAllowed` 优先序等）。
  - **真实宿主（隔离实例）**：**读数是最终产物 `lib/index.mjs` = `121B8C0A…` / `lib/client.js` = `E1B1051A…`**，宿主 `@deepseek-ai/dsh@0.2.0-rc.2`（= npm `latest`/`next`，也是日常实例实际运行的版本）：`dynamic` 启动后 marker 从未创建、进程 0、stderr 为空；`eager` 对照长期存活；两个真实会话多次 `mcp_load` 只产生 **1 条 spawn / 1 个存活进程**（同一个 pid），末位释放后进程归零；`mcp_unload` 三分支逐条命中；全局行的开关（形状 A）在设置页真正可用，被用户停用的行开关立即显示为关。**较早产物 `9B5D8D19…` / `D498FEC7…` 的读数保留为历史**（见 [testing.md](testing.md)），不再代表当前产物。
  - **已知限制/异常**：全局写入是整表重写（丢注释、留显式 `disabled: false`，见 D11）；root anchor 被写成完整组合树的现象**观察到一次、未能复现**（D11）。
  - **未覆盖**（与 testing.md 一致）：真实 `npx -y` 冷启动路径、GUI 里由模型决定的调用路径、`tools/list_changed` 跨会话 resync、活动实例内运行中切换加载模式、活动实例里的 `lazy` 池复用、`mcp_search` 工具本身、新增/导入/删除行与编辑弹窗「保存」的浏览器实测、用户 Include 的注释保留。
  - 原始读数见 [testing.md](testing.md)。

### D23 传输层掉线由池感知，视图撤回，下次 `mcp_load` 重开（2026-10-16）

- **结论**：连接多了一个「丢失」状态，与「我们自己关掉的」分开：
  1. `LazyClient` 暴露 `onclose` —— SDK 的传输层结束回调。它**对我们自己的 `close()` 同样触发**，所以它本身分不清两者；
  2. 池在 `watch` 里装上它，回调进入这条连接自己的 `end(lost)` 闸门：已经结束过的连接直接返回，于是**主动关闭不会被记成丢失**；
  3. 判定为丢失时，连接立刻移出池、warn 一次（带服务器名，不含凭据），再调 `onConnectionLost`；
  4. 注册侧收到后**撤回每个会话对这条连接的视图**（释放注册与 claim）。服务器行仍留在按需清单里，所以下一次 `mcp_load` 会拉起新进程并注册新的一代工具。
- **理由**：旧行为下池只认一种结束——我们自己 `dispose()`。子进程崩溃后连接对象的 `closed` 仍是 `false`，`acquire` 照旧把它发出去，会话拿到的工具永远调不通，**只能重启宿主**才能恢复。三处独立证据指向同一个洞：本仓 `LazyClient` 根本没有存活信号；[MaxHou-infinity/dsh-mcp-session-recovery](https://github.com/MaxHou-infinity/dsh-mcp-session-recovery) 为同类问题专门发了一个插件；IBM ContextForge 的内置健康检查用「连续 3 次失败标 Offline、恢复自动 Active」处理同一件事。
- **被否决**：
  1. **在池里加自动重连监督器**（照抄宿主 `mcp-client` 的 500ms→30s 退避 + 10 次预算）：池是按需语义，没有「保持在线」的义务；崩溃后最便宜的恢复是下次 `mcp_load` 重开，而不是在后台反复拉起一个当前没人用的进程。宿主 `mcp-client` 需要监督器，是因为 `eager` 行的工具常驻每次请求，掉线必须自动补上。
  2. **保留死工具、只让调用失败**：模型会照历史里的名字反复调一个已经不在的服务器。宿主 `mcp-client` 能这么做，是因为它有重连预算与「耗尽后摘除」的终点；我们没有预算，摘除才是诚实的表达。
  3. **给池加空闲 TTL**：与 D4 的被否决 2 相同，仍留在路线图待评估项。
- **代价 / 边界**：
  - 丢失判定依赖 SDK 触发 `onclose`；**stdio 子进程被强杀后传输层是否必然回调，本轮未实测**（见 [testing.md](testing.md) 未覆盖项）。
  - 撤回视图会让该会话这批工具消失，模型看到的是工具列表变化；行仍在按需清单里，可以重新 `mcp_load`。
  - 丢失的连接仍会走一次 `dispose()` 释放传输，所以 `closed`（能否再用）与 `disposed`（是否已释放）是两个标志；否则「已经不可用」会连带漏掉 transport 句柄。
  - **挂死不等于崩溃**：进程还在、只是不响应时既没有 `onclose` 也没有超时，池不会做任何事。这是本轮明确不解决的边界。
- **证据**：`tests/mcp-pool.spec.ts` 新增 5 项，`tests/mcp-load.spec.ts` 新增 1 项。**并且验证过这些用例会因缺少本次接线而失败**：摘掉 `onclose` 赋值后 4/5 池用例变红；摘掉 `connectionLost` 接线后注册层用例报 `mcp__alpha__a` 仍留在会话里。读数见 [testing.md](testing.md)。

### D24 第二个页签改叫「设置」，加载方式移进去，名册不再自述开关语义（2026-10-16）

- **结论**（三条一次改完）：
  1. 页内两个页签从「服务器 / 上下文」改为「服务器 / 设置」；「设置」页签的内容仍是 D16 的策略行。
  2. 加载方式块（`mcp.mode.*`）从名册页签移到「设置」页签，排在策略行之前。
  3. 删除 `mcp.list.hint` 那句页内说明；标题旁的计数不再带 `· 筛选：{name}` 后缀（`mcp.count.narrowed` 删除，不筛选时改用已有的 `mcp.count.rows`）。
- **理由**（用户截图 + 原话，2026-10-16）：用户按自己读到的页面直接给出三条——「服务器和上下文 tab 改成 服务器、设置」「MCP 加载方式移入设置」「删除 开关决定…这段描述、删除 筛选：standard 这个描述」。加载方式与策略行放在一起，是因为两者都是「改一次、影响之后所有会话」的页级偏好；名册页签因此只剩列表本身与它的视图控件（搜索框、预设下拉）。
- **代价**：
  - D1 那条「开关 = 允不允许用、加载方式决定何时进上下文」的区分不再有一句常驻说明，只由开关控件、加载方式块所在页签与 D9 的按需清单承载；要恢复说明就把 `mcp.list.hint` 加回去。
  - 计数后缀删除后，预设下拉的当前取值只在下拉里显示一次；`mcp.count.narrowed` 从两份字典移除。
  - `activePresetName` 仍被空态文案使用（`mcp.empty.row.hint`），未删除。
- **被否决**：
  1. **页签保留「上下文」、只把加载方式放进去**：同一个页签里既有加载方式又有检索/分页/缓存策略，名字要覆盖两者；用户也已经点名了「设置」。
  2. **加载方式留在名册页签**：那正是用户要求移走的位置，且它不随列表变化，留在列表里会被读成列表的属性。
  3. **把页内说明压成更短的一句**：用户要的是删掉这段。
- **实现**：[`src/client/McpSection.tsx`](../src/client/McpSection.tsx)（`McpTab` 取 `settings`、`loadingSection` 与两个 tabpanel 的 id）、[`src/client/locales.ts`](../src/client/locales.ts)（`mcp.tab.settings` 取代 `mcp.tab.context`，删 `mcp.list.hint` 与 `mcp.count.narrowed`）、[`src/client/McpSection.module.css`](../src/client/McpSection.module.css)（删 `.listHint`）。
- **测试**：`tests/client-css.spec.ts` 会拒绝样式表里没人引用的类，所以删类必须同步删引用；`npm test` 22 文件 / 259 项通过。浏览器读数见 [testing.md](testing.md)。

### D25 密钥页去掉说明句，只留标签 + 字段 + 状态（2026-10-16）

- **结论**：删掉密钥页的三句说明 —— `mcp.credential.envHint` / `headerHint`（`环境变量` / `请求头` 标签下那句）与 `mcp.credential.hint`（面板底部「改完直接点保存…」），两份字典同步删除；保留 `mcp.credential.empty` / `unreadable` / `busy`。
- **理由**（用户看着密钥页截图提的原话：「去掉密钥这里乱七八糟的描述」）：三句里两句只是标签的复述（「子进程的环境变量，值只保存在本机配置里」），第三句讲的是数据模型（`env`/`headers` 与 JSON 是同一份数据），而不是用户此刻要做的事。
- **代价**：`env`/`headers` 与「配置」页 JSON 是同一份数据这件事不再有页内说明；要恢复就把 `mcp.credential.hint` 加回去。
- **被否决**：把它们压缩成更短的一句 —— 用户要的是删掉。空态那句保留：删掉后一个空面板没有任何解释，而空态说的是状态、不是对控件的复述。
- **实现**：[`src/client/McpEditor.tsx`](../src/client/McpEditor.tsx)（`McpCredentialsPane` 的标签下说明与面板底部说明）、[`src/client/locales.ts`](../src/client/locales.ts)（删三键 × 中英各一份）。
- **遗留（另一件事，本轮未动）**：`!!js` 表达式的值以 `{"__jsExpr":"…"}` 原样显示，且在该输入框里改动后会以普通字符串写回、把表达式写坏 —— 复现截图与读码记录见 [testing.md](testing.md) 第十节。

### D26 行内按钮去掉、状态排到平面标记之前、页签占满整列（2026-10-16）

- **结论**（用户看着名册截图一次提了三条，2026-10-16）：
  1. **名册行不再渲染「编辑 / 密钥」按钮**：整张卡片就是编辑入口，有 `env`/`headers` 的行落在编辑器「密钥」页、其余落在「配置」页；行内只剩开关。`mcp.edit` / `mcp.credential.button` / `mcp.credential.buttonHint` 三个字典键与 `.mcpActions` 容器一并删除。
  2. **行右侧顺序改为「状态 → 平面标记（全局标签 / 预设名）→ 开关」**（原先「平面标记 → 状态 → 按钮+开关」）。状态是唯一"有时没有"的元素，原先夹在平面标记与动作组之间，它一出现就把同一行别的元素推位，几行并排看就是没对齐；平面标记贴住恒渲染的开关后，每行的标记右缘与开关左缘都落在同一列。
  3. **页内「服务器 / 设置」两个页签占满整列宽度**：删掉 `.tabs` 的 `max-width: 320px` 与 `align-self: flex-start`，`@container (max-width: 480px)` 里那条 `max-width: none` 随之删除（该覆盖已无对象）。
- **理由**：卡片可点之后按钮与它是同一件事的第二个入口（D22 已经为「编辑」这个读法把按钮改名「密钥」，但它仍是重复入口）；对齐问题的根因是状态的可选性，不是间距，所以只能靠换序解决。
- **被否决**：
  1. **保留按钮、只把它挪到开关之后**：仍是第二个编辑入口，且用户明确要求去掉。
  2. **给状态留一个固定宽度的占位**：54 行的列表里就是 54 个空列，比不给状态更占地方。
  3. **只把平面标记右对齐、状态留在原位**：换序才是用户的要求，且换序后平面标记与开关之间不再有第三个元素。
- **代价**：没有 `env`/`headers` 的行只剩"点卡片"一条路径进编辑器（只读行本来两条都没有）；卡片是 Tab 停靠点、Enter/Space 可开（上一轮已做），键盘路径不受影响。想恢复入口就把按钮加回 `.mcpRight`，并同步补回三个字典键。
- **实现**：[`src/client/McpSection.tsx`](../src/client/McpSection.tsx)（`McpRow` 的右侧区、`openEditor` 不再收页签名、`onEdit(tab)` 改为必传）、[`src/client/McpSection.module.css`](../src/client/McpSection.module.css)（`.tabs` 全宽、删 `.mcpActions`、容器查询删 `.tabs` 覆盖）、[`src/client/locales.ts`](../src/client/locales.ts)（删三键 × 中英各一份）。
- **测试**：`tests/client-css.spec.ts` 会拒绝没人引用的类，所以删 `.mcpActions` 必须同步删 TSX 里的引用；`npm test` **22 文件 / 259 项**、`npm run test:harness` **6 文件 / 25 项**均全绿（项数与改动前相同）。浏览器盒子读数见 [testing.md](testing.md) 第十一节。

### D27 两级下拉合成一个「落点」下拉（2026-10-16）

- **结论**：新增弹窗的「配置范围」（全局 / Agent 预设）与它下面那级「Agent 预设」下拉合并成**一个**「配置范围」下拉，选项是 **全局 + 全部已声明预设**；导入弹窗的「导入到」同样合并（该弹窗原来也是两级）。两个弹窗共用新组件 [`src/client/McpTargetSelect.tsx`](../src/client/McpTargetSelect.tsx)，同一份哨兵语义：**空串 = 全局平面**，否则是该预设 id（预设 id 非空，与名册筛选的 `MCP_ALL_PRESETS` 同一约定）。
- **理由**（用户看着新增弹窗截图的原话：「这两个不能合并成一个吗，全局肯定就不是某个agent agent就肯定不是全局。所以选择范围就可以选择全局或者某个agent」）：两条下拉是同一个问题的两个答案，第一级选「全局」时第二级是个空转的控件；而第一级选「Agent 预设」时用户还得回答第二个问题才知道行写到哪。一个落点就是一个值，一个值就该一个控件。
- **附带的行为**：
  1. **初值**：编辑某行仍只读显示该行自己的平面（不出现下拉）；新增/导入按调用方给的平面与预设开，**全局平面不可写时初值直接回落到第一个预设**（旧行为是停在不可写的「全局」上、把保存按钮禁用），一个落点都没有才禁用保存。
  2. **不可写时那一档在下拉里禁用**，原因写在控件下方（`mcp.global.unavailable`）——它现在解释的是"这个下拉里被灰掉的那一项"，而不是"旁边的另一个下拉为什么不见了"。
  3. 预设项文案统一为 `预设 · <名>`（导入弹窗原来就是这个写法，新增弹窗原来只写名字）；兜底项保留：一个已不在名册里的预设 id 仍会作为一项渲染，控件不会出现"有值但显示不出来"。
- **被否决**：
  1. **保留两级、只在第一级选「全局」时隐藏第二级**：隐藏一个字段不会让问题变少，只是让用户看不见自己在回答什么。
  2. **用 optgroup 把预设分组、再留一个「全局」组**：全局与预设不是同一维度的分类，分组会把"落点"读成"先选类型再选实例"。
  3. **两个弹窗各改一份**：同名控件两份实现必然漂移（同一个 `preset · ` 前缀、同一个哨兵、同一个兜底项），所以抽成一个组件。
- **代价**：`mcp.form.presetScope`（`Agent 预设`）与 `mcp.form.noPreset`（"这个组合里没有可写入的 Agent 预设"）两个字典键不再有任何消费点，中英各删一份；`mcp.form.noTarget` 仍由新增弹窗在"没有预设、也没有可写全局"时使用。要找编辑入口或落点语义，看 `McpTargetSelect.tsx`。
- **实现**：[`src/client/McpTargetSelect.tsx`](../src/client/McpTargetSelect.tsx)（新）、[`src/client/McpEditor.tsx`](../src/client/McpEditor.tsx)（`planeOf` + 两级下拉删除，`initialTarget` / `editorTarget(mode, server, choice)`）、原 Claude 导入弹窗（同上，后随 D29 删除）、[`src/client/locales.ts`](../src/client/locales.ts)（删两键 × 中英各一份）、`tests/client-css.spec.ts`（把新组件纳入"用到的类必须被定义、定义的类必须被引用"的检查名单）。
- **测试**：`npm test` **22 文件 / 259 项**全绿；浏览器读数（两个弹窗各只剩 1 个下拉、选项集合、不可写全局的灰项与原因、保存可用）见 [testing.md](testing.md) 第十二节。

### D28 必填标记与自动命名、平面标记改芯片并居中（2026-10-16）

- **结论**（用户看着名册与新增弹窗提的两条，2026-10-16）：
  1. **新增弹窗的必填字段打 `*`**：`服务器名` 与 `JSON 配置` 的标签后各加一个 `*`（`aria-hidden` 的装饰，控件本身带 `aria-required="true"`）。其余字段（描述、密钥、工具列表）不标，因为空着也能保存。
  2. **能给默认值就默认、能自动就自动**：服务器名在**用户还没自己填**之前由 JSON 现推（`npx -y @upstash/context7-mcp` → `context7`，`https://mcp.yunxiao.com/mcp` → `yunxiao`）；落点下拉已经默认在名册筛到的那个预设上（2026-12-07 修订：D47 起默认在「全局」）；JSON 框本来就有 stdio 骨架。推断规则进 `src/mcp-spec.ts` 的 `serverNameFromSpec`，与 `serverNameFromCommand` 同一份实现。
  3. **行右侧的平面标记改成 tab 样式的芯片**：`全局` 与预设名现在是同一个 `.rowScope` 芯片（R12 + `--dsw-alias-border-l3` 细线 + `--dsw-alias-bg-layer-3`，就是宿主页签选中态那套 token），不再是一个 `Tag` 加一段纯灰字。
  4. **行右侧那组上下居中**：`.mcpRight` 加 `align-self: center`，让状态、平面芯片、开关落在卡片的中线上；容器 ≤480px 的堆叠布局里改回 `align-self: stretch`，否则那组会缩成内容宽、开关离开右缘。
- **理由**：名册行左边是「名字 + 描述」两行，右边原来贴顶线，于是每张卡片里开关的高度都跟着左边第一行的高度走，而下一张卡片的描述长短不同——同一列看着就是没对齐；平面标记原来是灰字，和旁边的状态、开关不在一个视觉层级上，改成芯片后它与宿主页签同款，读起来才像"我这一行属于哪个范围"。必填标记与自动命名是同一件事的两面：这个表单只有两个字段真的不能空，而其中一个（名字）本来就写在 JSON 里。
- **被否决**：
  1. **只把 `*` 写进字典文案**（`服务器名 *`）：那是把标记画进文案，中英各要维护一遍，而且屏幕阅读器会把 `*` 读出来；分层渲染 + `aria-required` 才是标记与语义各归各位。
  2. **自动命名写成占位符（placeholder）**：占位符不算值，用户以为没填、保存时才发现；写进输入框则一眼可见、可直接改。
  3. **名字一旦自动填过就永远跟随 JSON**：那样用户手填的名字会被下一次粘贴覆盖——名字是行的主键，不能被"顺便"改掉，所以用户一碰这个字段就不再自动填。
  4. **平面标记沿用 `Tag`**：`Tag` 是 11px 的只读徽标，比旁边的状态与开关小一档，读起来像附注；芯片（24px、R12）才与开关同一层级。
  5. **行整体 `align-items: center`**：那会把左边的名字与描述也一起居中，长描述的行读起来会散；只居中右边那组。
- **实现**：`src/mcp-spec.ts`（新增 `serverNameFromSpec`，抽出 `programName`，`serverNameFromCommand` 改为复用它）、[`src/client/McpEditor.tsx`](../src/client/McpEditor.tsx)（`syncName` + `nameTouched`、必填标记与 `aria-required`、`.requiredMark`）、[`src/client/McpSection.tsx`](../src/client/McpSection.tsx)（`planeLabel`，两级标记合成一个芯片）、[`src/client/McpSection.module.css`](../src/client/McpSection.module.css)（`.rowScope` 改芯片、`.mcpRight` 居中与堆叠覆盖、`.requiredMark`）。
- **测试**：新增 `tests/mcp-spec.spec.ts`（5 项：包名推断、命令回退、URL 主机推断、推不出名字的四种形态、文档自带名优先），`npm test` **23 文件 / 264 项**全绿；浏览器读数（芯片几何、右侧组与行中线一致、`*` 与 `aria-required`、粘贴后自动填名、手填名不被覆盖）见 [testing.md](testing.md) 第十三节。

### D29 删除「导入 Claude 配置」（2026-10-16）

- **结论**（用户原话：「删除导入Claude配置的功能」）：整条链路删除 ——
  `src/claude-import.ts`（读 `~/.claude.json`、`~/.claude/settings*.json`、`<cwd>/.mcp.json`）、
  `mcp-remote.ts` 的 `addMcps` 与 `scanClaudeMcp` 两个 Remote 及批次写入的私有实现
  （`addMany` / `writeGlobalBatch` / `writePresetBatch` / `PlannedRow`）、`src/remote.ts` 的两个 descriptor、
  `src/client/ClaudeImportDialog.tsx`、`src/types.ts` 的 `AddMcpBatch*` / `AddMcps*` / `ClaudeMcp*` /
  `ScanClaudeMcp*` 类型、`mcp.import.*` 全部字典键（中英各 33 条）、`.import*` 全部样式、
  `mcpActionError` 样式（只被导入弹窗用）、`tests/claude-import.spec.ts`，以及名册工具栏的「导入」按钮。
- **理由**：功能是用户不要的，不是"暂时不用"；留着就是死代码 + 一套要维护的 RPC 契约 + 一份会让后来者以为它还在的文档。`addMcp`（单行新增）保留，新增弹窗仍走它。
- **代价**：想导入别人的 Claude 配置只能手工粘贴 JSON 到新增弹窗（`parseSpecText` 仍收 `mcpServers` 单键映射与 `{ "name": { … } }` 包装，粘贴一次一行）；恢复要重写扫描与批量写入 —— 批量写入的价值（一次 patch、一次预设重挂）在 D12 有记录，可以照它重建。
- **实现**：见上列文件；`src/mcp-spec.ts` 的解析规则不受影响（它服务于编辑器）。
- **测试**：`npm test` 从 **23 文件 / 264 项**降到 **22 文件 / 253 项**（删掉 `tests/claude-import.spec.ts` 的 11 项）；`npm run typecheck` 通过。浏览器读数见 [testing.md](testing.md) 第十四节。

### D30 工具列表按 token 展示、加载态居中、设置页去掉两句说明（2026-10-16）

- **结论**（用户原话：「描述改成，取消勾选则不加载进入上下文，当前加载 xx token，取消 xx token。下面的方法列表 后面显示token量」「这个连接中应该是一个loding，可以放在中间吗，不要把描述挤下来」「去掉这些描述。然后MCP加载方式下面的tab占满整行」）：
  1. **工具列表页**：每行右侧显示该工具定义估算的 token；提示句换成「取消勾选则不加载进上下文：当前加载 ≈{n} token，取消 ≈{m} token。」，两个数是勾选与未勾选定义之和。
  2. **加载态**：等待时不再把「加载工具列表」按钮的文字换成「连接中……」，而是把转圈 + 同一句文案放到**面板中间**（`.toolsLoading`，`role="status"`），上方的提示句原地不动。
  3. **设置页**：删掉加载方式块标题旁的「立即生效：切换会重建工具面，已加载的连接可能被释放。」（`mcp.mode.when`）与策略区上方那段总述（`opt.intro`）；加载方式的三段控件**占满整块**（与页面页签同宽）。
- **理由**：工具列表是"这次请求要花多少上下文"的界面，而它原来只说"默认全部启用"，用户看不出取消一个大工具省了多少；等待塞在按钮里会让整行文字变长、把下方提示挤动，而这行提示正是解释当前状态的那句；两句被删的描述都是控件自身的复述（加载方式的生效时机由控件与每个模式的说明句承载，策略行各有标题与说明）。
- **token 估算的口径**（`src/mcp-tokens.ts`）：**本地估算，不是 tokenizer** —— 两侧都没有可用的分词器，而这个数字的用途是横向比较（哪个工具贵、勾掉省多少），不是预测计费。算法是"把定义序列化成 JSON（name/title/description/inputSchema）后按约 4 字符/token 计，CJK 约 2 字符/token"，界面一律写 `≈`。**在哪算**：host 侧列出工具的那一次算好、随 `McpToolRow.tokens` 下发 —— schema 本来就在 host 手里，浏览器拿不到也不需要。
- **被否决**：
  1. **把 schema 传给浏览器自己算**：多传一份大对象，还要在浏览器里维护第二份估算规则（违反"规则只实现一份"）。
  2. **用真实 tokenizer**：要在 host 里给一次设置页列举引入一个分词器依赖，且不同 provider 的分词器不同，估算反而更假。
  3. **等待用骨架行**：工具列表的行高与数量都要等第一页才知道，骨架会先给一个错的形状；转圈 + 一句文案更诚实。
  4. **把 `≈` 省掉、只写数字**：那是把估算说成精确值，用户会拿它跟宿主的用量统计对账。
  5. **只删文案、保留占位空行**：用户要的是这两句消失，不是变短。
- **实现**：`src/mcp-tokens.ts`（新）、`src/types.ts`（`McpToolRow.tokens`）、`src/mcp-remote.ts`（列表落点）、[`src/client/McpEditor.tsx`](../src/client/McpEditor.tsx)（每行 chip、提示句、居中加载态）、[`src/client/McpSection.tsx`](../src/client/McpSection.tsx) + [`McpOptimizeSection.tsx`](../src/client/McpOptimizeSection.tsx)（删两句）、`McpSection.module.css`（`.toolTokens`、`.toolsLoading`、`.spinner`、`.modeBlock` 拉伸）。
- **测试**：新增 `tests/mcp-tokens.spec.ts`（5 项：schema 占比、CJK 高于同长度 ASCII、空串兜底、向上取整）；`npm test` **23 文件 / 258 项**全绿。浏览器读数（真实 MCP 服务器的三条工具 ≈26/≈46/≈778、合计 850 = 提示句里的数、取消勾选后 72/778、加载态居中且提示 Y 不变、加载方式控件 564 = 块宽、两句已消失、名册无导入按钮）见 [testing.md](testing.md) 第十五节。

### D31 JSON 校验显示在字段标签行上，失焦才判（2026-10-16）

- **结论**（用户看着新增弹窗的两张截图提的原话：「这个校验在配置json旁边，鼠标失焦的时候就进行显示」，红框画在「JSON 配置 \*」标签右侧）：
  1. **位置**：JSON 文档的校验结果显示在 `JSON 配置 *` 的标签行上、标签右侧（`.fieldError`），不再落在表单底部那条共用错误行里。
  2. **时机**：输入时**不判**（`onChange` 只清掉上一次的结论），**失焦时**才判（`onBlur`）；`aria-invalid` 跟着结论走。
  3. **范围**：只报"这个文档能不能用"——能不能解析（`parseSpecText`）、传输结构是否完整（`diagnoseMcpSpec` 里 `isBlockingConfigIssue` 的那几条）。缺服务器名、落点不可用、Host 拒绝仍走表单自己的错误行。
  4. **联动**：在工具列表页点「加载工具列表」而文档读不出来时，结论进这个字段旁边、并切回「配置」页签——原来它报成工具列表页的连接错误，用户会以为服务器有问题。
- **理由**：读不出来的文档是当场能改的问题，报在表单底部（弹窗内容区还会滚动，实测那条信息被裁在可视区外）等于让用户去找；而"写一半"是编辑中的常态，逐键判定只会一直红着。
- **被否决**：
  1. **放在文本框下面**：正是先试的写法 —— `.editorPanel` 的最小高度 + 弹窗 640px 滚动区把那条信息挤到可视区外（截图 `d31-json-error-from-tools.png` 里被下边缘裁掉），所以才移到标签行。
  2. **逐键校验**：用户明确要求失焦时再显示。
  3. **用 `formError` 那条共用行 + 滚动到该字段**：滚动位置依赖布局，且用户要的是"在旁边"。
  4. **把 Host 才能回答的 `${env:…}` 也算进来**：那是名册读的职责（D15），在浏览器里判会误报。
- **实现**：[`src/client/McpEditor.tsx`](../src/client/McpEditor.tsx)（`jsonError` 状态、`jsonProblem`、`onBlur`/`onChange`、`loadToolsFromForm` 与 `submit` 的分流）、`McpSection.module.css`（`.fieldError`）。
- **测试**：`npm test` **23 文件 / 258 项**全绿；浏览器读数（输入时不报、失焦即报、消息与标签同行 `labelDelta = 0`、在可视区内、改对后消失、从工具列表页触发也会切回配置页）见 [testing.md](testing.md) 第十六节。

### D32 工具列表页去掉加载按钮（2026-10-16）

- **结论**（用户看着加载中的工具列表页提的原话：「这个按钮也去掉，其他按钮都隐藏，导致下面描述掉一行很奇怪」）：
  1. **删掉「加载工具列表」按钮**（`mcp.form.toolsReload` 字典键一并删除）。
  2. **进页签就是列举的触发点**：`pickTab('tools')` 在有话可说时直接列举，新增（add）与编辑（edit）两种模式都算 —— 旧实现只在编辑模式自动列举，新增行只能靠那个按钮。
  3. **表单变了才重列**：记住这次列举所依据的「命名空间 + spec」（`listedFor`），再次进入页签时若表单已改（JSON 或名字）就重新列举，否则保留现有列表（不为了看一眼再连一次）。
  4. **工具行固定占位**：`.toolsHead` 加 `min-height: 28px` 并**始终渲染**；`3/3` 计数与「全选/全不选」只在有列表时出现，下面那行说明（token 合计）因此不会因为按钮出现/消失而上下跳。
- **理由**：那一行原来在"只有按钮"和"计数+按钮"两种状态之间切换，说明句就跟着掉一行；而列举本来就不需要一个额外动作去点 —— 打开这一页就是"我要看它的工具"。新增模式没有按钮后仍要能列举，否则那一页对新行是死的。
- **被否决**：
  1. **保留按钮、只把它变成图标**：用户明确要去掉；而且问题不在外观，在"这一行有时有内容有时没有"。
  2. **只删按钮、其他不动**：新增弹窗的工具页签会变成一个永远空的页面（旧代码只在 `mode === 'edit'` 时自动列举）。
  3. **每次进页签都重列**：`listMcpTools` 会真的连一次（stdio 就是起一个子进程），为没变过的表单重复连接是白花钱。
  4. **把说明句放进固定高度的容器**：那只是把跳动换成一个更难解释的空白块；根因是那一行本身不需要存在。
- **实现**：[`src/client/McpEditor.tsx`](../src/client/McpEditor.tsx)（`pickTab` / `listingTarget` / `listedFor` / `loadToolsFromForm`）、`McpSection.module.css`（`.toolsHead` 的 `min-height`）、`locales.ts`（删 `mcp.form.toolsReload`，`toolsNeedsName` 文案改成不再提按钮）。
- **测试**：`npm test` **23 文件 / 258 项**全绿；浏览器读数（四种状态下提示行都在 y=373、工具行 28px、没有加载按钮、改过表单后重列会进 connecting、新增弹窗也能列举）见 [testing.md](testing.md) 第十七节。

### D33 没有可写 Include 时由插件自动创建（2026-10-27）

- **背景**（用户原话：「我刚安装的，为什么全局置灰，是默认就这些？不能写全局？」）：全新 profile 只挂宿主的 root anchor Include，`globalWritable` 恒为 false，于是「全局」永远置灰、「新增到全局」永远不出现。用户能写预设，却以为整台 MCP 管理只支持预设；这也让插件自述的「全局平面 + 各 agent preset」少了一半。
- **结论**：
  1. **远端新增 `enableGlobalPlane`**：没有可写 Include 时，在 profile 目录写 `mcp.cordis.yml`（`[]`），向 `cordis.patch.yml` 追加一行 `insert` 的 `cordis:include`（`initial: []`），随后经 boot 包的 `readProfilePatches` + `reconcileProfilePatches` 重建组合；返回 `includePath / created / patchChanged / mounted`。
  2. **首次名册读取时自动创建一次**（2026-10-27 晚些的用户要求：「这个还要我手动启用，不能插件自己自动启用一次吗」）：`listMcps` 在每个宿主进程的第一次调用里，若组合没有可写 Include 且存在 `profileContext`，先执行同一次创建再返回名册——打开「MCP 管理」就自动完成，不用点任何按钮。每个进程只试一次；失败只记 warn，名册照常返回 `no-writable-include`，页面保留显式按钮重试。
  3. **只改 profile patch 层，不动宿主 root**：root anchor 的文件每次启动被 `prepareProfile` 重写，写它等于丢；`loader.create` 会触发 Include 写回并把补丁拍平（D11 的老坑）。patch 层追加是唯一同时满足「持久」「不拍平」「能热重载」的路径。
  4. **显式入口保留**：名册按钮与「在新增弹窗里把落点切到「全局」」仍执行同一创建，用于自动创建失败、老宿主或手动重试；写成功但没挂载时返回 `mounted: false` 并提示重启后生效。
- **被否决**：
  1. **默认组合里预置一个 Include**：等于替所有用户改组合，且安装前的 profile 不受控；插件安装本身不应重写组合。
  2. **把全局行写到宿主 root Include**：下次启动即丢（D11）。
  3. **只修文案、让用户自己手改 `cordis.patch.yml`**：这正是用户报的问题本身；能自动做的事不该让用户手工编辑 YAML。
  4. **在 `apply` / 启动阶段创建**：boot 期间更新 root Include 的补丁层有重入与时序风险，且用户可能从不打开 MCP 管理；「首次 roster 读」既是用户真的要用它的时机，又不需要按钮。
- **实现**：[`src/mcp-global-include.ts`](../src/mcp-global-include.ts)（纯计划 `planGlobalInclude` + 落盘 `ensureGlobalInclude`）、[`src/mcp-remote.ts`](../src/mcp-remote.ts)（Remote 方法、`listMcps` 的一次性自动创建、boot 重载）、[`src/mcp-roster.ts`](../src/mcp-roster.ts)（名册带 `globalReason`）、[`src/client/McpSection.tsx`](../src/client/McpSection.tsx) / [`McpEditor.tsx`](../src/client/McpEditor.tsx) / [`McpTargetSelect.tsx`](../src/client/McpTargetSelect.tsx)、`locales.ts`。
- **测试**：`npm test` **24 文件 / 268 项**、`npm run test:harness` **7 文件 / 27 项**全绿（含 `tests/global-auto-enable.harness.spec.ts` 的 2 项自动创建用例）；隔离实例真实点击读数见 [testing.md](testing.md) 第十八、二十节。

### D34 空态只留一句「还没有」（2026-10-27）

- **背景**（用户原话指着名册空态的高亮块说：「然后去掉这个描述和新建按钮」）：预设为空时，空态除了标题「这个筛选下还没有 MCP 服务器」，还有一句解释「当前筛选显示…加上所有全局行（全局行已在上面列出）…」和一个「新增到 Agent 预设」按钮。
- **结论**：
  1. **删掉解释句**（`mcp.empty.row.hint` 字典键一并删除）：它把计数与落点筛选已经说清的事再说一遍，而且在全局平面只读时那句「全局行已在上面列出」是错的。
  2. **删掉空态里的新增按钮**（`mcp.empty.addGlobal` / `mcp.empty.addAgent` 一并删除）：列表右上角的「新增 MCP」是唯一的创建入口，空态不必给第二个，也不该替用户预设落点。
  3. **搜索无命中的分支保留**：`mcp.noMatch` + 「换个关键词，或清空筛选框。」说的不是同一件事（那是搜索没命中，不是这一档为空），原样保留。
- **被否决**：
  1. **保留说明句、只删按钮**：说明句本身就是用户要去掉的「这个描述」，而且它在只读全局时是错的。
  2. **把说明句改成一句更短的**：计数「0 行 · 已启用 0」与筛选下拉已经把同一信息说完，再加一句仍属重复。
  3. **保留按钮、把落点做成两个按钮**：正是 D27 收掉的「同一问题两个答案」。
- **实现**：[`src/client/McpSection.tsx`](../src/client/McpSection.tsx) 的 `emptyList`、`locales.ts`（删三个键）。
- **测试**：`npm test` **24 文件 / 268 项**、`npm run test:harness` **7 文件 / 27 项**全绿；隔离实例真实点击读数见 [testing.md](testing.md) 第十九节。

### D36 一行有两个名字：Loader entry id 是地址，`serverName` 是模型看到的名字（2026-12-06）

- **背景**（用户报告：「改服务器名保存不生效」）：在编辑弹窗里改「服务器名」并保存，弹窗报成功，但名册、系统提示里的按需清单、`mcp_load` 用的还是旧名字。
- **根因**：读的一侧（名册 `readMcpRoster`、按需清单 `listMcpRows`、闸门的行集合）一律把 **Loader entry id** 当服务器名，而保存写的是该行 config 里的 `serverName` 字段。写入成功，却没有任何读取路径读它。按行设置的键不受影响：核对 1.7.4 代码，宿主与页面本来就都按 entry id 拼键，改名不会丢描述与工具规则。
- **结论**：
  1. **一行两个名字**。**entry id** 是行的地址，从写入起不变；config 里声明的 **`serverName`** 是命名空间——模型按它调用，设置页改的也是它。读取只有一处：[`src/mcp-config.ts`](../src/mcp-config.ts) 的 `rowServerName(config, rowId)`，声明了就用声明的，没声明才退回 entry id（手写行，以及命名空间成为必填之前写入的行）。两个平面的名册、按需清单与闸门都走它。
  2. **按行设置的键按 entry id 拼**：`mcpRowKey(target, rowId)` → `preset:<preset>:<entryId>` / `global:<entryId>`，客户端 `mcp-row-state.ts` 同拼写。改名不再影响描述、工具规则与自动关闭设置。
  3. **存量兼容**：不需要迁移。1.7.4 的设置本来就按 entry id 存，旧值原样读得到。（2026-12-07 更正：此处曾写「1.7.4 把改名后的行存在新名字键下」，并据此加过「entry id 键 → 名字键」的回退读取；对照 1.7.4 代码确认该说法不成立，回退已删除。）
  4. 弹窗改的是名字，不是换一行：entry id 不动，在用的连接、目录记录与设置都继续对着同一行。
- **被否决**：
  1. **改 entry id 来改名**：Loader 的地址一变等于删一行再加一行，在用的连接、目录记录与按行设置全部对不上。
  2. **只改显示层**（名册显示新名字，模型仍按旧名字调用）：看到的名字和实际能加载的名字不一致，比不改更糟。
- **代价**：没声明 `serverName` 的行照旧显示 entry id，与从前一致。
- **实现**：[`src/mcp-config.ts`](../src/mcp-config.ts)（`declaredServerName` / `rowServerName`）、[`src/mcp-gate.ts`](../src/mcp-gate.ts)（`mcpRowKey` 改按 entry id）、[`src/mcp-roster.ts`](../src/mcp-roster.ts)、[`src/lazy-mcp.ts`](../src/lazy-mcp.ts)、[`src/mcp-remote.ts`](../src/mcp-remote.ts)、[`src/client/mcp-row-state.ts`](../src/client/mcp-row-state.ts)、[`src/client/McpEditor.tsx`](../src/client/McpEditor.tsx)。
- **测试**：`tests/mcp-identity.spec.ts`（两个读者）、`tests/row-keys.spec.tsx`（按宿主报告的名字显示、键按 entry id）、`tests/mcp-rows.spec.ts` 与 `tests/mcp-roster.spec.ts` 里「按 config 声明的名字、按 entry id 作键」的用例。

### D37 管理页的工具清单有自己的上限；全局行的工具页只读可看（2026-12-06）
> 2026-12-07 修订：本节的「清单上限」已被 D44 取代——清单不再有上限，读的就是整台服务器；「全局行的工具页只读可看」保留。

- **背景**（用户报告：「编辑器『工具列表』看不全」）：工具多的服务器在编辑弹窗的「工具列表」里只列出一部分，也没有任何提示。
- **根因**（两处）：
  1. `listMcpTools` 拿**模型预算** `optimize.maxTools`（默认 200）当管理页的列举上限。`maxTools` 管的是「一次会话加载把多少工具带进请求」，管理页的职责是把一台服务器有什么看全，两件事用了同一个数。
  2. `.toolsList` 写死 `max-height: 220px`，而弹窗内容区可用高度是 `min(70dvh, 640px)`，列表只用了其中一小块。
- **结论**：
  1. 管理页的列举上限独立成 `MCP_TOOL_LISTING_MAX = 2000`（[`src/mcp-optimize.ts`](../src/mcp-optimize.ts)），与目录单条记录能容纳的工具数一致，整份清单保存后仍能完整进目录供检索。超出时结果带 `truncated: true`，工具页在列表上方提示只列出了前多少个（`mcp.form.toolsTruncated`）。
  2. 列表高度改为 `calc(var(--mcp-editor-body-max) - 224px)`，随弹窗内容区高度走，列表内部滚动。
  3. **全局行的工具页可以看**：进页签照常列举（会连一次服务器），按钮与勾选框禁用并说明原因，保存不写规则。以前全局行进页签直接返回、什么都不列——「规则对全局行不生效」不等于「用户不需要知道它有哪些工具、每个定义多大」。
  4. 「工具数超过 `maxTools`」的提示（`mcp.form.toolsOverBudget`）保留：它说的是另一件事——超过预算的那部分工具，任何规则都让会话够不着。
- **被否决**：
  1. **提高 `maxTools` 的默认值**：那是模型侧预算，改它等于改每个会话的请求成本。
  2. **全局行继续不列举**：看不到工具，就无从判断要不要把这一行挪到 Agent 预设里。
- **代价**：两千个工具的清单是一次较长的 `listTools`；连接仍受列举超时约束，超时报错、不改规则。
- **实现 / 测试**：[`src/mcp-remote.ts`](../src/mcp-remote.ts)（`listMcpTools` 的上限与 `truncated`）、[`src/client/McpEditor.tsx`](../src/client/McpEditor.tsx)、[`src/client/McpSection.module.css`](../src/client/McpSection.module.css)；`tests/mcp-probe.spec.ts`、`tests/mcp-connection-probe.spec.tsx`「tool listing limits」。

### D38 名册行显示工具数，只读宿主已有的记录（2026-12-06）

- **背景**（用户报告：「主列表不显示工具数量」）。
- **结论**：
  1. 名册每行的名字后面显示工具数，三种写法：`N 个工具`；`N+ 个工具`——这份记录被上限截断过，N 是下限；`工具数未读`——宿主还没有这台服务器的记录。**没有记录不是 0**。
  2. 数据只来自宿主**已经持有**的两处（[`src/mcp-remote.ts`](../src/mcp-remote.ts) 的 `recordedListing`）：池里这条连接列出的清单（`pool.listingOf`，按行键与连接配置指纹匹配），否则目录缓存里的记录（`catalog.peek`）。名册读取不连接任何服务器。（次序与读法后来修订：D55 改为目录优先、没有记录才回落到连接；D65 改为记录与连接谁后读到听谁的，记录用 `catalog.recorded` 读、过期与否不论。）
  3. 记录在会话 `mcp_load`、编辑弹窗的工具页列举与「测试连接」时写入目录（列举成功即写入，不必保存）。
- **被否决**：为了填这个数字去连一次服务器。名册有几十行，每行一次冷启动（`npx -y` 实测 7.5–23 秒）；D10 已经为同样的理由不让名册等激活。
- **代价**：从没加载过、也没在工具页看过的新行显示「工具数未读」，直到第一次加载或列举。
- **实现 / 测试**：[`src/mcp-roster.ts`](../src/mcp-roster.ts)、[`src/mcp-remote.ts`](../src/mcp-remote.ts)、[`src/mcp-pool.ts`](../src/mcp-pool.ts)（`listingOf`）、[`src/mcp-catalog.ts`](../src/mcp-catalog.ts)（`peek`）、`McpRow`；`tests/mcp-tool-count.spec.tsx`、`tests/mcp-roster.spec.ts`、`tests/mcp-pool.spec.ts`「recorded listing」、`tests/mcp-catalog.spec.ts`。

### D39 stdio 连接按策略自动关闭：统一默认 + 单台覆盖（2026-12-06）

- **背景**（用户报告：「dynamic / lazy 下 stdio MCP 没有到期自动关闭」）：`mcp_load` 拉起的本地进程一直活到最后一个会话释放引用或宿主重启，加载过几台之后子进程常驻、占内存。
- **结论**：
  1. **三种停止方式**：`idle` 空闲超时（从上一次调用**结束**、或服务器启动起计时，到期关闭；默认 **300 秒**）；`per-call` 即用即停（每次调用结束就关闭）；`keep-alive` 常驻（从不自动关闭，即 1.7.4 及以前的行为）。
  2. **统一默认 + 单台覆盖**：设置页「本地服务器自动关闭」分组（原名「本地进程自动关闭」，2026-12-07 改名）设默认方式；某一台要不一样，在它自己的编辑器里选（跟随默认，或三种方式之一；空闲超时可以填这一台自己的秒数——2026-12-07 修订：D52 起选「跟随默认」时秒数框只读），随「保存」写入。存储为设置字段 `lifecycle = { stdio: { mode, idleTimeoutSec }, overrides: { <rowKey>: { mode, idleTimeoutSec } } }`；手改坏的值在读取时收敛（`parseMcpLifecycle`），不影响其它字段。
  3. **作用范围**：只有 `dynamic` / `lazy` 下经池加载的 **stdio** 行。HTTP 服务器没有进程可停，恒按常驻。`eager` 的连接由宿主自己挂载、不经池，设置页显示「全部加载」时整个分组不显示（D41/D42）；选择保留，切到另外两种模式后生效。
  4. **什么时候真的关**：有调用在进行时不关；最后一个 claim 释放且没有在途调用时立即关（D4 的规则不变；调用进行中释放的，等这次调用结束再关）。否则按策略计时。到点时若已无人持有，直接移出池。
  5. **关闭不夺走会话的 claim**：主动关闭后条目留着，各会话的视图保留；下一次调用重新打开一条连接，它接过**同一组** claim 令牌，所以「末位释放才停」照旧成立，对已停连接执行 `mcp_unload` 也不会把服务器再拉起来。重开沿用视图加载时的配置，不追溯。
  6. **不重试、不监督**：自动关闭是主动关闭，不算 D23 的「丢失」；不自动重连，进行中的调用不会被切断，失败的调用只报告、不重发。
  7. **活设置**：池在每次要作决定的时候读当前策略（[`src/index.ts`](../src/index.ts) 里 opener 的 `lifecycle` 回调），不靠重建注册；设置提交后调用 `pool.reconcilePolicies()`，已打开的连接立刻按新策略重算——从常驻改成空闲超时，已有连接也开始计时，反过来计时被取消。
- **被否决**：
  1. **只有一个全局开关、不给单台覆盖**：启动要十几秒的重服务器与轻服务器，想要的节奏不同。
  2. **默认「即用即停」**：每次调用都付一次冷启动，和 D4 否决「每会话一份连接」是同一个代价。
  3. **维持 D4 / D17 的否决（「没有需求支撑」）**：用户现在明确提出了这个需求。默认空闲 5 分钟、另给「常驻」，让「用过就留着」在默认下仍然基本成立；升级后想恢复原行为，把默认设成常驻即可。
  4. **把自动关闭也加到 `eager`**：那些连接不归本插件管，无从关闭。
- **代价**：停止后的第一次调用要等一次冷启动。`per-call` 下 `mcp_load` 一返回进程就停，等于每次调用都重启服务器。`dynamic` 模式下会话里已注册的工具定义不因连接关闭而撤回——工具名不变，请求前缀不失效，调用时才重连。
- **实现**：[`src/mcp-lifecycle.ts`](../src/mcp-lifecycle.ts)（纯规则：模式、默认值、`parseMcpLifecycle`、`withLifecycleDefault` / `withLifecycleOverride`、`connectionLifecycle`）、[`src/mcp-pool.ts`](../src/mcp-pool.ts)（`callTool`、`settle`、`reconcilePolicies`）、[`src/lazy-mcp.ts`](../src/lazy-mcp.ts)（`callUpstream` 每次调用向池取当前连接；`mcp_call` 传调用方的取消信号）、[`src/mcp-carrier.ts`](../src/mcp-carrier.ts)（`nativeDefinitions` 收调用回调，不再持有连接）、[`src/settings.ts`](../src/settings.ts)、[`src/index.ts`](../src/index.ts)、[`src/client/settings-controller.ts`](../src/client/settings-controller.ts)（`setLifecycleDefault` / `setMcpLifecycle`）、[`src/client/McpLifecycleControl.tsx`](../src/client/McpLifecycleControl.tsx) / [`McpLifecycleSection.tsx`](../src/client/McpLifecycleSection.tsx) / [`McpEditor.tsx`](../src/client/McpEditor.tsx)。
- **测试**：`tests/mcp-lifecycle.spec.ts` 11 项；`tests/mcp-pool.spec.ts`「stdio auto-close」11 项（空闲到期关闭、调用中不关、即用即停、常驻、末位释放、已提交的策略变更作用到已打开的连接、对被替换的连接释放会关掉现在那条、池销毁后不留定时器）；`tests/mcp-load.spec.ts`「stdio auto-close through the on-demand tools」5 项（`mcp_call` 与原生工具调用都重开已停的服务器、`per-call` 下加载完成即停、取消信号透传、释放已停的服务器不会把它拉起来）；界面见 `tests/mcp-loading-mode.spec.tsx`（原名 `mcp-loading-preview`）与 `tests/mcp-lifecycle-override.spec.tsx`。**真实进程的到期退出未在隔离实例里实测**（见 [testing.md](testing.md)）。

### D40 加载方式先预览后应用，说明按要点写原理；筛选点名 Agent（2026-12-06）

> 2026-12-07 修订：下面第 3 点「筛选点名 Agent」已被 D41 取代（选项直接写模式名，说明改成讲筛选项本身的作用）。
> 2026-12-07 再修订：第 1 点「先预览后应用」已被 D43 取代——选了即刻保存，「取消」「应用」两颗按钮删除；第 2 点的六点说明照旧。

- **背景**（用户报告两条）：「三种加载模式说明不足，点击即生效，想看说明却被切换」；「标准模式 / 极简模式 / PTC模式 / 创造模式在本插件里作用不清晰」。
- **根因**：
  1. 分段控件点一下就写入加载模式（会重建工具面、改变哪些行被挂载），而每个模式只有一句说明、写在选中项下方——想读另一个模式的说明，只能先切过去。
  2. 筛选下拉只显示预设的名字（「标准模式」），没有任何地方说明它是宿主的 **Agent 预设**、筛的是「这个 Agent 自己的行」。
- **结论**：
  1. **点分段只是预览**：控件切到被点的模式并显示它的说明，出现「取消」与「应用」两个按钮（2026-12-07 修订：原为「还原」「应用『X』」并带一句「正在预览…还没有生效」，用户截图要求删掉提示、按钮改用这两个名字）；只有「应用」才写入。写入失败时提示留在原处，「应用」就是重试，不再有单独的重试按钮。预览的模式后来成了生效的模式（应用成功，或在别处被改成一样），预览状态自动清掉。
  2. **说明按同样的六个要点写原理**：加载时机、工具怎么交给模型、模型怎么调用、对请求缓存的影响、按行设置的工具规则、自动关闭。一次只显示正在看的那个模式，三个模式可以逐点对照。文字直接写机制，不用比喻。
  3. **筛选点名 Agent**：筛选按钮与菜单项写成「Agent：<名字>」，筛选下方一句说明列表显示的是全局行加这个 Agent 自己的行（「标准模式」「极简模式」等都是 Agent）；编辑弹窗「使用范围」下加一句说明它决定这一行对谁生效。
  4. 加载方式的默认值不动（D2）。
- **被否决**：
  1. **在分段旁加问号或弹层放说明**：说明与选择分离，多一次点击；分段控件本身就是「点开看」的形状，缺的只是「点开不等于应用」。
  2. **三个模式的说明同时铺开**：篇幅三倍，而多数时候只需要看正在选的那个。
  3. **改筛选的分组方式或翻译预设名**：下拉只列 Agent（全局行永远在列表里），名字由宿主给；缺的只是一句「它们是 Agent」。
- **代价**：切换加载方式多一次点击（「应用」）。预览只存在于当前页面，刷新后回到生效的模式——预览本来就没有写入。
- **实现**：[`src/client/McpSection.tsx`](../src/client/McpSection.tsx)（`McpLoadingPicker`、`previewMode`、`mcp.filter.scope`）、[`src/client/locales.ts`](../src/client/locales.ts)（`mcp.mode.<模式>.<要点>`、`mcp.mode.aspect.*`、`mcp.mode.previewing` / `apply` / `revert`、`mcp.filter.option` / `scope`、`mcp.form.scope.hint`；删除 `mcp.mode.*.desc`）、[`src/client/McpEditor.tsx`](../src/client/McpEditor.tsx)。
- **测试**：`tests/mcp-loading-preview.spec.tsx`（预览 / 应用 / 还原 3 项、说明 2 项、筛选 1 项；2026-12-07 文件改名 `tests/mcp-loading-mode.spec.tsx`，用例改为验证选了即保存）、`tests/mcp-lifecycle-override.spec.tsx`（使用范围说明）、`tests/mcp-preset-name.spec.tsx`（两种语言下的菜单项与按钮文案）。

## 先例：Claude 的 MCP 延迟加载

### 现状（Claude Code，2026-09-20 的文档口径）

tool search 默认开启：会话启动时进上下文的只有**工具名 + 服务器 instructions**（官方 context-window 页给的示意值是 ~120 tokens），完整 schema 不发。会退回**全量前置加载**的条件：

| 条件 | 行为 |
|---|---|
| `ANTHROPIC_BASE_URL` 指向非第一方主机 | 关闭 tool search（多数代理不转发 `tool_reference` 块） |
| Google Cloud Agent Platform 上 4.5 之前的模型 | 前缀加载（serving 栈拒绝 beta header） |
| Azure 上的 Microsoft Foundry 部署 | 服务端拒绝，SDK 检测到后改为前缀加载 |
| `ENABLE_TOOL_SEARCH=false` | 不延迟，每轮都带全部定义 |
| `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` | 强制关，`ENABLE_TOOL_SEARCH` 覆盖不了 |
| `ENABLE_TOOL_SEARCH=auto` / `auto:N` | 阈值模式：可延迟定义合计不到窗口的 10%（或 N%）就前置加载 |

另有两条相关能力：`alwaysLoad: true`（服务器级）或工具 `_meta["anthropic/alwaysLoad"]: true`（工具级）可豁免延迟；`MCP_DISCOVERY_CACHE` 让远端服务器**不连接**就给出工具列表（`/mcp` 显示 `cached … connects on first use`）。

**反例要记住**：claude.ai / 桌面端的 connectors 有 issue 报告"按需加载"开关并未真正延迟 schema，仍全量前置；旧版 Claude Code 也是全量。所以"Claude 已经不全量加载"只对 CLI / Agent SDK 这条线成立。

### API 机制（真正的"规范"）

1. 请求的 `tools` 数组仍带**全部工具的完整定义**，靠 `defer_loading: true` 标记哪些不进上下文；搜索工具自身必须非延迟，且至少有一个非延迟工具。
2. 客户端在 `tools` 里加一个服务端工具：`tool_search_tool_regex_20251119`（模型写 Python `re.search()` 风格正则）或 `tool_search_tool_bm25_20251119`（自然语言）。两者都检索工具名、描述、参数名、参数描述。
3. 模型调用它，返回 `server_tool_use`（`srvtoolu_…`）+ `tool_search_tool_result`，内容是 `tool_reference` 块（默认 5 个，模型可传 `limit`，1–10000）。
4. **API 就地展开** `tool_reference` 为完整定义，内联进对话，**system 前缀不动**——所以 prompt caching 保留；strict mode 的语法按全量工具集编译，与 defer 正交。
5. 续接要求：历史块原样回传，继续发同一份含全部延迟定义的 `tools`；**不要**给 `srvtoolu_…` 回 `tool_result`（400）；检索无匹配返回空数组而不是错误。
6. 边界：`defer_loading` 的工具不能同时带 `cache_control`（400）；MCP connector 场景在 `mcp_toolset.default_config` 或 per-tool `configs` 上设；**自定义检索是官方支持的逃生舱**——自己实现检索（含 embedding），在普通 `tool_result` 的 `content` 里返回 `tool_reference` 即可，被引用的工具仍需在顶层 `tools` 里有定义。
7. 动机数字：多服务器（GitHub + Slack + Sentry + Grafana + Splunk）全量约 55k tokens 定义，tool search 通常砍掉 85%+；超过 30–50 个工具后选择准确率下降。

### 与本插件三种模式的对照

| 维度 | Claude 的 tool search | `dynamic` | `lazy` |
|---|---|---|---|
| 未加载时的上下文 | 工具名 + instructions（约百 token） | 0 个工具 schema；常驻清单段（仅服务器名 + 按需引导文案，2026-12-13 起不再带描述） | 同左 |
| 定义何时进上下文 | 搜索结果内联 `tool_reference` | `mcp_load` 原生注册，进工具段（前缀断一次） | `mcp_load` 结果，作为对话内容 |
| 每轮是否仍发全部定义 | **是**（服务端要靠它展开引用） | 否 | 否 |
| 谁做检索 | 服务端 regex/BM25，或客户端自定义检索 | `mcp_search`（打开时）或模型自己选服务器 | 同左 |
| 粒度 | 单个工具 | 单个工具（`query` / `tool` 收窄）或整台 | 单个工具（同左）或整台 |
| 缓存前缀 | 不破（前缀不动） | 每次 load 断一次 | 永不破 |
| 依赖 | 需支持 `tool_reference` 的模型 + 第一方 API | 纯 harness | 纯 harness |
| 服务器进程 | 发现缓存 / 首用才连 | 加载时才 spawn（连接此后留宿主持久池） | 同左 |

### 可迁移结论

1. **前缀稳定优先于"少发请求"。** Claude 宁可每轮把全部定义发出去，也不动 system 前缀。我们的 `lazy` 更进一步（连定义都不发），`dynamic` 则每次 load 付一次前缀失效——这条支持 D2 把默认值留给用户而不是替用户选。
2. **粒度是下一个可优化维度（已落地一部分）。** Claude 是单工具检索；我们原来只有"整台服务器"这一档，一次 `mcp_load` 会把该行**可见的**全部 schema 倒进历史。D16 补齐了 `query`（只加载命中）与 `tool`（按名取一个及其参数），所以不必再靠工具过滤把可见集合收到能接受的范围。仍未做的是 10,000 工具规模下的相关度排序与上限调优。
3. **检索可以自己做（已实现）。** 官方明确允许自定义 search tool 返回 `tool_reference` 等价物；我们的 `mcp_search`（Layer 1 目录）+ `mcp_load` 的 `tool`（Layer 2 单个工具 schema）+ 原生工具 / `mcp_call`（Layer 3）就是这套分层的对应物，见 D16。
4. **"允许/进上下文"分离是共识。** Claude 用 `alwaysLoad` + `ENABLE_TOOL_SEARCH` 表达同一对正交输入，与本插件 D1 同构。
5. **隐藏必须在执行点强制。** Claude 的 `blocked` 工具是"模型看不见 + 调用被拒"，与 D6 同构。

### 不可直接照搬之处

- `tool_reference` 是 Anthropic API 的服务端能力，依赖第一方 API 与支持该块的模型；DSH 面向任意 provider，没有这个原语。
- 服务端检索的代价转移到了**请求体**：每轮都要发全部定义。受限网络或超大目录下不划算，我们的 `lazy` 恰好相反。
- `ToolSearch` / `WaitForMcpServers` / `MCP_DISCOVERY_CACHE` 是 Claude Code 的客户端私有行为，只能作设计参照，不构成接口。

## 来源

- [Claude Code — Connect to tools via MCP](https://code.claude.com/docs/en/mcp)：Scale with MCP tool search / Configure tool search / Exempt a server from deferral / Server status detail。
- [Agent SDK — Scale to many tools with tool search](https://code.claude.com/docs/en/agent-sdk/tool-search)。
- [Messages API — Tool search tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool)：延迟加载、`tool_reference` 展开、Prompt caching、自定义实现。
- [Claude Code — Explore the context window](https://code.claude.com/docs/en/context-window)：`MCP tools (deferred)` 一项的 token 示意值与说明。
- 反例报告：[claude-ai-mcp#401](https://github.com/anthropics/claude-ai-mcp/issues/401)、[claude-code#49073](https://github.com/anthropics/claude-code/issues/49073)。
- 本插件实现：[AGENTS.md](../AGENTS.md)（延迟加载 / 预加载闸门 / 工具过滤）、[`src/lazy-mcp.ts`](../src/lazy-mcp.ts)、[`src/mcp-gate.ts`](../src/mcp-gate.ts)、[`src/mcp-tool-filter.ts`](../src/mcp-tool-filter.ts)。


### D41 设置页面统一布局与自动关闭联动（2026-12-07）

- 用户要求说明直接排版，不加外框；统一整个设置页的左右布局，不能只修改加载方式。
- 加载方式、默认自动关闭方式、超时秒数统一左名称/说明、右控件；工具目录状态去掉卡片底色和阴影。窄列允许换行。
- 筛选与使用范围直接显示宿主模式名，不加「Agent：」「预设 · 」；解释筛选作用，不介绍每个模式用途。
- 用户明确选择：显示「全部加载」时，隐藏默认自动关闭控件与单台覆盖项，保留配置；切回动态插入或延迟加载后恢复。（当天稍后按同一原则扩大到页面上所有用不上的内容，并把分组改名，见 D42。）
- 联动跟随页面正在显示的那一档（含只点选、未应用的预览）。首版绑在已生效的值上，用户点「全部加载」后看到「默认方式」没变，指出不一致；页面既然已经在讲这一档，下面就该是这一档的样子，点「取消」即恢复（D43 后：正在显示的那一档指已生效或点了的那一档；D48 后写入失败页面也停在被点的那一档，刷新才回到存下的那一档）。
- 加载方式继续先预览、再显式应用（当天稍后被 D43 取代：选了即刻保存）。没有修改宿主管理的连接或默认加载方式。
- 预览时不再显示「正在预览…还没有生效；当前生效的是…」提示句（`mcp.mode.previewing` 已删），两个按钮改名「取消」「应用」，靠右排在六条说明下方（用户截图标注「删掉」「取消 / 应用」）。控件选中的那一档就是正在看的模式，两颗按钮出现即表示尚未生效；保存中的状态与失败反馈保留（D43 删除了两颗按钮）。

### D42 当前状态下用不上的内容一律隐藏（2026-12-07）

- 起因：用户问「全部加载有工具检索么？」，并说「不能选的都应该隐藏」。核对代码：`registerMcpTools` 在 `eager` 下直接返回空注册，`search` / `searchIndex` / `pageSize` / `namesOnly` / `maxTools` / `annotations` / `hideDestructive` 七个策略字段只在按需工具里读取；行描述只进按需清单（系统提示里那一段）；行工具规则与自动关闭在 `eager` 下同样到不了任何连接。页面却把它们原样列出，等于展示一批不起作用的设置。
- 规则：页面上不能在**正在显示的加载方式**（含只点选、未应用的预览）下使用的东西，一律不显示——不置灰、不留一句「不适用」。已存的原样保留，切回可用的一档或点「取消」即恢复。
- 逐项核对的结果：
  - 「设置」页签：全部加载下只剩「MCP 加载方式」与「工具目录缓存」（后者给名册的工具数供数，任何一档都在用）；「本地服务器自动关闭」「工具检索」「加载与列出」「工具注解与安全」四组只在动态插入、延迟加载下显示。
  - 编辑器：全部加载下不显示描述与单台自动关闭；工具列表只读查看，没有勾选框、「全选/全不选」和计数；也不再提「单台服务器最多拉取」的上限（全部加载会收下全部工具）。
  - 名册行：全部加载下不显示描述，也不提供「添加描述」；搜索框只按名称筛选（提示改成「筛选名称」），描述里的词不命中。
- 边界：因**权限**用不了的控件（没有可写的全局 Include 时的「全局」选项与「启用全局」、整页不可用）不在此列，仍按原设计置灰并给原因——那是「暂时没权限」，不是「这一档用不上」。
- 文案：「本地进程自动关闭」改名「本地服务器自动关闭」，说明改成大白话；「MCP 加载方式」标题加粗（600）。
- 落点：`McpSection` 把页面正在显示的加载方式（`shownMode`）作为 `loading` 传给 `McpLifecycleSection`、`McpOptimizeSection`、`McpEditor`，把 `describes`（= 不是全部加载）传给名册行。回归测试：`tests/mcp-loading-mode.spec.tsx`（原名 `mcp-loading-preview`）、`tests/mcp-catalog-controls.spec.tsx`、`tests/mcp-connection-probe.spec.tsx`、`tests/mcp-lifecycle-override.spec.tsx`。

### D43 加载方式选了即刻保存，「取消」「应用」删除（2026-12-07）
> 2026-12-07 修订：本节「写入进行中控件禁用并显示正在保存、成功弹提示条、失败回到已生效的一档并说明」已被 D48 取代——写入改在后台，页面不等它，控件不变灰，也不提示；「选了即保存、选择器里没有按钮」照旧。

- 起因：用户截图圈出加载方式下方的「取消 / 应用」，要求「这里也删掉吧，改为选了即刻保存」。这推翻了 D40 的「点分段只是预览」：说明已经按六个要点写清楚，不再需要先把说明和写入分开。
- 规则：点分段就是保存，和同页其它行一样。写入进行中，控件先显示点的那一档并禁用，下方一行「正在保存加载方式……」；写入成功，提示条「加载方式已保存」；写入失败，控件回到已生效的那一档，下方显示原因（`mcp.mode.saveFailed`），再点一次那一档就是重试。点的就是已生效的那一档时不写。
- 页面联动照旧跟随**正在显示的加载方式**（D41、D42）：现在是已生效的那一档，或点了正在保存的那一档；保存失败就跟着回到已生效的一档。
- 删除：`mcp.mode.apply` / `mcp.mode.revert` 两个文案键、`.modeActions` 样式、`McpSection` 的 `previewMode` / `lookAtMode` / `revertMode`。新增一个状态 `savingMode`（点了正在写的那一档）。
- 被否决：保留一个「保存失败时重试」的按钮——控件本身就是重试，按钮是多余的一颗。
- 测试：`tests/mcp-loading-mode.spec.tsx`（原 `mcp-loading-preview.spec.tsx`，改写 7 项、新增 3 项：「存储跟上后不再算保存中」、D46 的「关闭方式行形状」、「关闭方式行保存中后归于空白」；改写的用例覆盖点选即写入并显示保存中、失败回退并可重试、点已生效的一档不写）。

### D44 工具清单必须读全：删除「单台服务器最多拉取」与设置页读取上限（2026-12-07）

- 起因：用户看到设置页「单台服务器最多拉取」，说「这个设置不合理，删掉这个设置，tool/list 就是要拉全部的 tools 下来，至于一次拉多少你定即可。可以一次拉完也可以翻页，但是不能不全」。经确认，设置页自己的 2000 个读取上限一并去掉。
- 规则：`listAllTools(client)` 一页页读到服务器的末尾（`nextCursor` 缺失才算完），会话加载、`tools/list_changed` 重读、工具检索的冷发现、设置页列举与目录刷新都走它，**没有任何工具数上限**。一页多大由服务器决定，所以「一次拉多少」不是客户端的设置。
- 仍然提前停的只有一种情况——服务器的翻页不结束，这时结果带 `truncated: true`，界面说「这台服务器的工具列表翻页翻不到头」：① 游标绕回已经跟过的那个（页在绕圈）；② 非空的一页里没有没收过的工具名（新游标后面没有新东西）；③ 跟满 512 页仍有下一页（`MAX_TOOL_PAGES`，防「每页都有新东西」的坏服务器把遍历拖死；原值 64 是和采集上限一起用的页数封顶，现在只做这道保护，放宽到真实服务器不可能碰到的程度）。空的一页后面还有游标的，照常往下读。
- 删除：策略字段 `optimize.maxTools`（及范围、默认值、设置页那一行、`mcp.form.toolsOverBudget` 提示、编辑器的 `modelToolBudget` 属性）、`MCP_TOOL_LISTING_MAX`、工具检索命中数的同一上限、目录记录「不超过 2000 个工具」的校验（存储的 32 MiB 字节上限保留）。设置文档里已存的 `optimize.maxTools` 不再读取，不做迁移。
- 取代 D37 的「管理页工具清单有自己的上限」；D37 的另一半（全局行的工具页只读可看）保留。
- 测试：`tests/mcp-discovery.spec.ts`（读完整清单、空页后继续、游标绕圈即停、重复页即停、512 页后放弃）、`tests/mcp-load.spec.ts`（三页共 450 个工具全部进会话、页重复时说明没读完）、`tests/mcp-probe.spec.ts`（2001 个工具全部列出并在重启后从目录恢复、页重复时说明没读完）、`tests/mcp-connection-probe.spec.tsx`（2001 个工具每个都有勾选框）。

### D45 设置页各行不再显示「已保存」（2026-12-07）

- 起因：用户截图圈出某一行的「已保存」，要求删掉；经确认范围是设置页所有行（关闭方式、工具检索、加载与列出、工具注解与安全的各行）。
- 规则：行内保存状态只有两种——写入进行中的「保存中」和写入失败的「保存失败」。写入成功后提示位归于空白：控件已经显示新值，「已保存」只是多说一句。
- 不在范围：服务器页签名册描述旁的「已保存」保留（2026-12-07 修订：到 D49 随就地编辑一起删除）。
- 删除：`McpOptimizeSection` 与 `McpLifecycleSection` 的 `'saved'` 状态、2.5 秒自动消失的定时器、`.rowState[data-state='saved']` 配色（`opt.state.saved` 文案键当时留给名册描述；2026-12-07 修订：D49 删掉名册描述的就地编辑后，这个键也一并删除）。
- 测试：`tests/mcp-catalog-controls.spec.tsx`（开关两次写入：保存中 → 空白 → 保存中 → 保存失败，全程没有「已保存」）、`tests/mcp-loading-mode.spec.tsx`（关闭方式行同理）。

### D46 「默认方式」改名「关闭方式」，与其它设置行同形（2026-12-07）

- 起因：用户截图标注三处——「单独一行，默认方式和选项放同一排」「默认方式改为关闭方式」「说明里写 stdio 运行的 MCP 服务的关闭方式」；并指出「上一次调用结束 300 秒后关闭……」那句应放到「空闲多久后关闭」下面。
- 规则：这一行和设置页其它行同一种形状——左边行名「关闭方式」与说明「stdio 运行的 MCP 服务的关闭方式。」，右边保存状态 + 三段控件；下面先「空闲多久后关闭（秒）」与数字框，再这一档的那句说明。数字框宽度与同页其它数字框一致（88px）。编辑器里那一项仍叫「自动关闭」，提示句里的「默认方式」改称「关闭方式」。
- 实现：`McpLifecycleControl` 多一个 `status` 插槽（`.headSide`：保存状态 + 分段），每个分段的面板里秒数在前、说明在后；`McpLifecycleSection` 改用标准行（`.row` + `.rowFill`，`.rowStack` / `.rowHead` 删除）。
- 测试：`tests/mcp-loading-mode.spec.tsx`「是名为关闭方式的一行」。

### D47 新增 MCP 默认落在「全局」，全局文件没建就在打开弹窗时自动建（2026-12-07）

- 起因：用户要求「添加 MCP 的时候，默认的使用范围是全部」。此前新增弹窗的落点默认停在名册筛到的预设上（没有筛到预设时才是「全局」），全局文件还没建时也不会停在「全局」。
- 规则：`McpSection.openAdd()` 把弹窗的 `plane` 定为 `'global'`，落点下拉默认选中「全局」。全局文件还没建时，打开弹窗就调一次 `ensureGlobal()`——与手选「全局」是同一次调用——把文件建好，等同于用户自己选了一次「全局」。经用户确认，选的是「默认全局，文件没建就自动建」。
- 建文件期间：落点下拉暂时不可改，下方显示「正在创建全局配置……」。
- 回落：建了要重启才挂上（`pending`）时落点回落到第一个预设并说明原因；创建失败、或宿主根本打不开全局平面（不可写也不可建）时回落到第一个预设，后一种情况不去创建。一个可写的落点都没有才禁用保存（照旧）。
- 测试：`tests/mcp-loading-mode.spec.tsx`「opens 新增 MCP on the global plane」；`tests/mcp-connection-probe.spec.tsx` 的「where a new row starts: the global plane」五项（已有文件时直接停在全局且不请求创建；缺文件时让宿主创建；创建结果为 pending / failed 时改为落在第一个预设；宿主打不开全局平面时落在第一个预设且不请求）。

### D48 加载方式在后台保存：控件不变灰、不提示，失败也不提示（2026-12-07）

- 起因：D43 之后点一档要等约 2 秒才能再点（期间控件禁用、下方显示「正在保存加载方式……」）。用户要求「修改 MCP 加载方式异步保存，不要阻塞，不要提示」，追问「要等 2 秒不是很不科学么？为什么要这么久？」；保存失败选的是「失败也不提示」，速度「应该 0.1 秒就完成才对」。
- 为什么慢（实测，`performance.now` 对设置文件的修改时间）：切到「全部加载」时保存请求 1800 毫秒才返回，而文件在请求开始后约 70 毫秒就已写好；切回「动态插入」请求 159 毫秒、文件约 86 毫秒写好。慢的不是写文件：宿主的 `settings/mutate` 要等新方式完全生效才回话（提交 → 过渡 → 刷新注册 → 闸门对账），「全部加载」要把每台服务器都启动并连上（chrome-devtools 一台启动约 1.7 秒）。
- 规则：点选后控件立刻显示所点的那一档并照常可点，页面不等这次保存；没有「正在保存」、没有「加载方式已保存」提示条，写失败也不提示——页面停在被点的那一档，刷新后显示真正存下的那一档。说明、自动关闭分组、名册行描述照旧跟随页面正显示的那一档。
- 实现：`McpSection.pickMode` 先把 `shownMode` 换成所点的那一档，再不等结果地写（`setMcpLoading(...)` 返回后才刷新名册）。controller 的 `setMcpLoading` 走 `enqueueWrite` 排队：连点按顺序写，最后一次算数；`loadingWritten` 记着还没被快照确认的写入，有它就不能把「存的已是这一档」当成不用写（快照可能滞后），快照追上后清掉。点的是页面正显示的那一档时不写——所以静默失败后，点回真正存下的那一档会把页面带回，再点失败的那一档就是重试。
- 取代 D43 的「写进行中控件禁用并显示保存中、成功弹提示条、失败回到已生效的一档并说明」。删除：`modeSave` 状态与 `ModeSave` 类型、`mcp.mode.saving` / `mcp.mode.saveFailed` / `mcp.notice.modeSaved`、`.modeStatus` 样式。
- 被否决：只去掉提示、保留「写入期间禁用」——禁用本身就是阻塞，用户要的是「不要阻塞」。让宿主提前回话——要改宿主半边并重启实例；页面不等它，点选本身就已经立刻完成。
- 测试：`tests/mcp-loading-mode.spec.tsx`（点选立刻写入并从点击起显示所点的那一档，写入进行中仍可点；第一次写入还没返回就点第二档，两次写入按点的顺序排上；写入失败不出任何提示、页面停在所点的那一档；点已生效的那一档不写；宿主的快照追上后页面不变；说明与自动关闭分组跟随所点的那一档，写入失败也不弹回），`tests/settings-controller-loading.spec.ts`（新文件：存的就是所点的那一档时不写；两次点选按顺序排队，快照还显示旧值时第二次也照写；快照追上后重新把「存的就是这一档」当作不用写；失败的写入不堵住排在后面的那次）。

### D49 名册行上的描述只读，改描述必须打开编辑窗口（2026-12-07）

- 起因：用户原话「服务器列表为什么点不开东西？」，接着要求「列表页不能直接编辑 description，必须打开编辑，列表还要额外显示 tool 数量」。此前行上的描述是一颗按钮，点它只会就地变成输入框，不会打开编辑窗口。
- 规则：行上的描述是一段只读文字（`span.descText`，空值显示淡色的「添加描述」）；行里唯一的控件是右侧开关。点名字、描述、范围芯片或行的其它任何地方都打开「编辑 MCP 服务器」；描述在编辑窗口「配置」页签的描述框里改，随「保存」一起写入。工具数照旧显示在名字旁（D38）。
- 实现：删除 `McpDescription` 组件、`McpSection` 的 `onEditDescription` 属性、`.mcpDesc` / `.descState` 样式，以及 `mcp.descriptionPlaceholder` / `mcp.descriptionLabel` / `mcp.description.budget` 文案；行的点击照旧走 `clickProps`，来自行内控件（开关）的点击不算。
- 连带：名册描述旁的「已保存」（D45 当时留下的那一个）随就地编辑一起删除；页面不再提示描述超出长度——描述仍由宿主按 `MAX_DESCRIPTION_CHARS` 截断后写进系统提示。
- 测试：`tests/mcp-loading-mode.spec.tsx`（行上的描述是文字不是控件，点行的任何一处都打开编辑窗口，唯独开关不打开；没有描述的行以文字提示可以添加，不是控件；行上没有描述时不按描述搜索）。

### D50 「空闲多久后关闭（秒）」与「关闭方式」同字号（2026-12-07）

- 起因：用户截图指出「「空闲多久后关闭（秒）」字体也不对，应该和「关闭方式」一个字号」。实测「关闭方式」是 14px 的行名，而它用的是编辑器里 12px 的表单标签样式。
- 规则：设置页里这个标签与「关闭方式」同字号、同颜色（14px、主文字色）；编辑器「自动关闭」里仍是表单标签的 12px——那里它是表单字段的名字，不是设置行的名字。两处是同一个 `McpLifecycleControl`：`McpLifecycleSection` 传了 `heading`，标签就加上 `.rowFieldLabel`；编辑器没传，仍是 `.fieldLabel`。
- 测试：`tests/client-css.spec.ts` 守住 `.rowFieldLabel` 有定义且被引用；两处字号在真实浏览器里量过，都是 14px / 400。

### D51 工具目录缓存只报两个总数（2026-12-07）

- 起因：用户原话「工具目录缓存，就不需要列出工具列表了，列两个总数即可」。
- 规则：目录状态只剩一行「已缓存 N 台服务器 / M 个工具」；逐台的一行（服务器名、工具数、缓存了多久、是本地手动刷新还是按保存时长、「已过期」、「目录不完整」）删除。「刷新」「清空缓存」两个按钮与操作后的反馈照旧。
- 连带：逐台的「目录不完整 / 已过期」标记在设置页不再出现；某台没读全时，编辑窗口的工具列表旁仍会说明。
- 删除：`opt.catalog.row`、`opt.catalog.age.seconds` / `.minutes`、`opt.catalog.retention.local` / `.manual` / `.ttl`、`opt.catalog.expired`、`opt.catalog.truncated`，以及 `.catalogList` / `.catalogRow` / `.catalogKey` / `.catalogMeta` / `.catalogExpired` 样式。
- 测试：`tests/mcp-catalog-controls.spec.tsx`（缓存分组里只有两个总数、没有逐台的列表项；宿主传来任何逐台信息也不显示服务器名；上述文案键已不存在）。

### D52 选「跟随默认」时，空闲秒数只读（2026-12-07）

- 起因：用户截图圈出编辑窗口的「自动关闭」，要求「每个 mcp server 的配置，如果选了默认跟随，空闲多久关闭也跟随」。此前「跟随默认」下秒数框照常可改，一改这台就变成自己选了「空闲超时」。经确认选「保留秒数框，但只读」。
- 规则：编辑窗口里选「跟随默认」时，「空闲多久后关闭（秒）」框还在、显示「设置」页的数字并跟着它变，但禁用不能改；数字调到弱化文字色，不能改的原因写在字段外层的提示里。要自己定秒数就选「空闲超时」，数字恢复可改、从默认的值起步。设置页的默认方式下照常可改。
- 实现：`McpLifecycleControl` 按所选是否为「跟随默认」给输入框 `disabled`；`.numberInput input:disabled` 自己配灰——设计系统没有给禁用输入框配色，宿主又在输入框上设了文字填充色，所以 `color` 与 `-webkit-text-fill-color` 一起写。禁用的输入框自己不弹提示，原因（`opt.lifecycle.timeout.inherited`）放在字段外层的 `title` 上。
- 测试：`tests/mcp-lifecycle-override.spec.tsx` 增至 10 项（默认空闲 120 秒时框显示 120 且禁用、外层带原因；默认改成 45 秒后框跟着变、仍禁用、不产生这台自己的策略；点「空闲超时」后框恢复可改、值接默认的 45、保存写入 idle/45）；`tests/mcp-loading-mode.spec.tsx` 的设置页用例断言秒数框不禁用。真实浏览器（同前会话，只看不存）：跟随默认时数字灰显、点「空闲超时」恢复、点回再次禁用；点「取消」关闭，设置文件未动，页面无报错。

### D53 代码验收的六条修复，与顺手删掉的死代码（2026-12-07）

- 起因：交付前用 `gemini-4-neon` 做了一次代码验收（`/ask-matt` 的代码审查），结论「带条件可交付」，列出 6 条 P0/P1 与若干 P2。逐条在测试里复现为真后修复，没有改动任何已确认的交互设计。
- 1. **一页里重复的工具名只收一次**（`listAllTools`）。此前一页先整页收下、再判断这页是不是新的，于是服务器把同名的工具列两遍时，列表里就有两个同名工具：动态插入注册时宿主直接抛 `MCP server "…" listed tool "x" more than once — invalid tool list`，编辑器的工具页签也会出现两个同名勾选框。终止条件不变：一页里没有新名字仍然算「翻页翻不到头」，结果带 `truncated: true`。
- 2. **编辑窗口的描述「改了就写」，清空也算改**。此前只有非空时才写，所以存过的描述永远清不掉——D49 把行上的就地编辑删掉之后，这个窗口是唯一能改描述的地方。表单没动过就不写（全部加载下不显示这个框，表单拿着原值，什么都不写）。
- 3. **连点 A→B→A 不会被 B 的写入带回**。页面用 `pendingWrites` 数着还没落地的写入：只要还有一次在飞，就不把「选的那一档已经是快照里那一档」当成写完。此前第一次写入（A）的快照落地时页面就认为点选完成，B 的写入随后把快照改成 B，页面就跳到用户已经离开的那一档。
- 4. **`loadingWritten` 在 `await` 之前落下、失败时撤回**。快照可能在写入返回之前就显示这一档，那次发布才是确认；标记写在 `await` 之后会被这次确认清掉又重新立起来，永远挂着。
- 5. **`callUpstream` 先取 `previous = view.connection` 再遍历**。此前先把 `view` 自己挪到新连接，遍历时就再也找不到共享那条已停连接的其它会话，它们留在死连接上。
- 6. **重启用失败不丢 claim**。带着 claim 重启失败时，把被停掉的那条连接放回表里，下次启用的连接继续接管 claim；此前直接删表项，那些会话的 release 再也关不掉后来起的进程。
- 顺手删掉的死代码：`McpManager` 未使用的 `optimize` 构造参数（连同文档里那句「两个发现入口都按它采集」的错说法）、`src/client/McpSection.module.css` 里重复的 `.formJson:focus-visible`；禁用的秒数框加 `pointer-events: none`，让外层的提示真能被悬停到；改正反着写的注释（「切到空闲超时保留秒数」说的是相反的事）与几处「页面有自己的上限」的过期注释。
- 没做：D47 的几个边角（创建还在进行时重开配置界面会显示失败、名册加载中「新增」可点、创建失败时弹窗里不报错）只是假设场景，按奥卡姆不动；各设置行自己的保存状态在连点时会互相覆盖，已知，记录在此不扩。
- 测试：`tests/mcp-discovery.spec.ts`（重复页结果只留 `['a','b']` 且 `truncated`）、`tests/mcp-load.spec.ts`（页重复时 `total`/`loaded` 都是 2，且动态插入真的注册出 `mcp__alpha__a`/`b`）、`tests/mcp-connection-probe.spec.tsx`（清空保存写入 `''`、没动过不写）、`tests/mcp-loading-mode.spec.tsx`（A→B→A：B 的快照落地后页面仍停在 A）、`tests/settings-controller-loading.spec.ts`（写入未返回时快照先显示这一档，再点同一档不再写）、`tests/mcp-pool.spec.ts`（重启用失败后 claim 仍在，release 仍能停掉下一个进程）。新增 5 项；其中 A→B→A 连点与「快照先到」两项先在未修复的代码上确认是红的，其余三项只在修复后跑过。

### D54 fork 独立包名与安装方式（2026-12-07）

- 起因：用户指出「都已经 fork 了新的项目，为什么安装方式还是旧的」。核对后两处仍是旧身份：`package.json` 的 `name` 还是 `@guowenzhang/dsh-mcp-manager`、`repository` 还指着原作者的仓库；README 的安装命令 `… add @guowenzhang/dsh-mcp-manager` 装的是 npm 上那个 1.7.4。经确认改成用户自己的 scope。
- 规则：包名改为 `@huangsir/dsh-mcp-manager`，仓库地址、homepage、bugs 指向 `github.com/Huangsir/dsh-mcp-manager`；安装一律从 Git 仓取（`dsh plugin add github:Huangsir/dsh-mcp-manager`，可用 `#v1.9.0` 固定 tag），不再从 npm 装。沿用原名会让 DSH 与插件市场把它当成 npm 上的那个包，`pnpm add` 的更新路径可能把 fork 顶回 1.7.4，这正是「安装方式还是旧的」的根子。
- 跟着改的：`build-client.mjs` 的 `HANDOFF_ID`（必须等于包名）、`cordis.patch.yml` 的行 `name` 与那条安装顺序守卫里按模块名比的字符串、`src/remote.ts` 的 typert `package` 与 owner、`lazy-mcp.ts` 里 MCP `Client` 的 name、`preset-mounts.ts` 的 `Symbol.for` 键、各文件的 `@module` 注释、测试里写死的包名、README 与 `AGENTS.md`、`.claude/rules/build-and-contract.md` 的安装与发版命令。
- 不变的：设置命名空间仍是 `mcp-manager-ui`（Loader 行 id），已存的描述、工具规则、加载方式、自动关闭策略照旧读得到；`lib/` 照旧随源码提交。
- 已在用这个插件的 profile 要一起改：profile 的 `dsh.profile.bundles` 里那条名字、`cordis.patch.yml` 里那一行的 `name`，否则重启后这一行找不到模块。桌面端 profile 已按此换装（`remove` 旧名 → `add github:Huangsir/dsh-mcp-manager#v1.9.0`）。
- 版本与标签：改名是一次新发布，`1.8.0` → `1.9.0`，tag `v1.9.0`（`v1.8.0` 仍指旧名的最后一次提交）。
- 测试：`pnpm run typecheck` 退出码 0；`pnpm test` 39 文件 / 461 项通过；`pnpm run test:metadata` 2 项通过（这两项正是「locale 标题等于包名去掉 scope」与「bundle 补丁按包名守卫」）；`pnpm run build` 通过。

### D55 「刷新」覆盖所有服务器，列表跟着重读，工具页签先读缓存（2026-12-07）

- 起因：用户点完「刷新」（反馈「已刷新 8 台 HTTP/SSE 服务器目录」）回到服务器列表，发现数字没变，问「为什么」。查到三处缺口：刷新只连 HTTP/SSE；刷完没有通知列表重读；列表的工具数优先取会话里那条活连接，会盖住刚刷新的目录。用户据此提了三条要求——列表要能看到新的；刷新不能只管 HTTP/SSE，本地也要刷；单台服务器的工具列表第一次自动读，有缓存时给按钮手动刷。
- **规则 1：刷新覆盖每一行。** `refreshCatalog` 不再按 transport 过滤，roster 行与 external 行一视同仁。代价说清楚：刷新是唯一一处「替用户连接」，本地 stdio 行会被临时启动一次，读完即关，不注册、不写行；所以「刷新不会启动本地进程」的旧承诺（D35）取消。并发仍是 3，失败逐台记在 `failed` 里，失败的服务器保留上一次目录。
- **规则 2：目录一变，列表就重读。** `McpOptimizeSection` 的刷新与清空成功后调用 `onCatalogChanged`，设置页据此重跑 `refreshMcps`；「清空缓存」同样改变那些数字，所以它也通知。名册那一行的工具数改成**目录优先**：最新一次发现比会话里那条活连接更可信（活连接记的是加载当时读到的东西），只有目录里没有这条配置时才回落到活连接。（这一次序后来由 D65 修订：记录与活连接谁后读到听谁的。）
- **规则 3：单台工具列表先读缓存，刷新按钮才真连。** 新 Remote `readMcpToolsCache`（三处齐：`@Remote` 方法 + `src/remote.ts` descriptor + `src/client/index.ts` 接口，另加 controller 的 authoring/face 两处与 `McpEditor` 的 prop）按「服务器名 + 连接配置摘要」查目录，命中就直接渲染并在计数行下标注「来自缓存，没有连接这台服务器」；没命中才连一次（沿用旧行为，即「第一次自动读」）。页签里新增「刷新」按钮，随时可以真连一次并重写目录。配置改过就查不到（身份不同），编辑中的表单照旧连一次。
- 改写的文案：`opt.catalog.refreshed` 改为「已刷新 {n} 台服务器目录」，`opt.catalog.refreshing` 与 `opt.group.catalog.hint` 不再声称只刷远程、并说明本地会临时启动一次；新增 `mcp.form.toolsRefresh`、`mcp.form.toolsCached`。README 中英两份的「刷新不会启动本地进程」删去。
- **规则 4：失败要说清原因。** 宿主本来就把原因放在 `RemoteError` 的 details 里（`{ reason }`），客户端拆包时只取 `message` 丢掉了。现在 `unwrapRemote` 把 `reason` 挂到抛出的错误上，工具页签与「探测连接」都用「本地化句子 + 原样原因」呈现（`mcp.form.toolsFailed` / `mcp.form.probeFailed`），不再只显示一句「did not answer a tool listing」。起因：用户截图报工具页签报错，查下来真实原因是桌面端从图标启动时 `PATH=/usr/bin:/bin:/usr/sbin:/sbin`，`uvx` 在 `/opt/homebrew/bin` 里找不到（宿主环境里 `spawn uvx ENOENT`；补上该目录后同一台服务器 1.7 秒列出 61 个工具）。**PATH 本身没有改**——按用户选择，先只把原因显示出来。
- 测试：宿主 `tests/mcp-probe.spec.ts` 把原来那条「只刷 HTTP、本地记录不动」拆成「本地声明也会刷新并替换旧记录」「远程拿不到时保留旧记录」两条，新增「编辑器读到的缓存」两条（命中给工具与 token，改过配置就不命中且不绑行键）；浏览器 `tests/mcp-connection-probe.spec.tsx` 新增「打开页签只读缓存、点刷新才连」与「失败时显示真实原因」（29 项）、`tests/mcp-catalog-controls.spec.tsx` 新增「目录变了通知设置页重读，清空也算」（15 项）。三处旧断言是随行为改的：它们原本锁的正是「只刷远程」「活连接优先」「页签没有加载按钮」，不是回归。
- 边角（如实记）：一次刷新两张不同的 transport 同时首连时，测试里对 SDK 动态 `import` 的 mock 会有一路拿到真实模块（`this._transport.start is not a function`），这是测试环境的竞态而非产品行为，所以那两条宿主用例按 transport 各自连接一次，不测「一次刷新里两种 transport 并存」。

### D56 工具搜索改用 BM25：部分命中也返回，所有服务一起排，中文按连续两字三字切（2026-12-07）

- 起因：用户要求「改成用 BM25」，并让参考 `Dumbris/mcpproxy`。读下来它的做法是：把工具的名字、描述、参数拼成一段文字，用 `bm25s` 库建索引，每次取前 5 个。但它的切词只认「连续的字母和数字」，中文没有空格，「搜索工具」整段会被当成一个词，停用词表也只用英文——照搬对中文无效。
- 旧规则与问题：`mcp_search` 与 `mcp_load(query)` 共用一套匹配。查询按空格切开，每个词都必须**原样**出现在名字、标题或描述里（全部命中才算），命中后按「在哪个字段」加分排序；多台服务器按配置顺序各自排、再拼在一起。于是 `readMcpToolsCache` 搜 `mcp tools` 搜不到，`searches` 搜不到 `search`。
- **规则 1：一套逻辑，两处生效。** `matchTools`（排序）与 `toolMatchesQuery`（判定）仍只有一份，`mcp_search` 与 `mcp_load(query)` 都用它，结论一致：`toolMatchesQuery` 为真，当且仅当 `matchTools` 会列出这个工具。
- **规则 2：部分命中也返回，按 BM25 排序。** 工具命中查询里的任一个词就算匹配；分数是对各查询词的 BM25 求和（k1 = 1.5、b = 0.75）。少见的词比人人都有的词值钱；同一个词出现在名字里记 4、标题里记 2、描述里记 1（沿用原先「名字 > 标题 > 描述」的次序）；文字短的比文字长的占优。分数相同的保持原顺序，所以同一个查询每次翻页结果一样。
- **规则 3：怎么切词、怎么算同一个词。** 英文按空格和标点切，驼峰与下划线也切（`readMcpToolsCache` → read / mcp / tools / cache）。查询里的英文词按**开头**匹配工具里的词：`search` 能命中 `searches`，`issue` 能命中 `list_issues`；少于三个字母的词只匹配自身，否则 `e.g.` 切出的 `e` 会匹配所有 e 开头的词。反过来不算，所以工具里的 `add` 不会因为 `address` 而命中。中文按**连续两字和连续三字**切（`搜索工具` → 搜索、索工、工具、搜索工、索工具），必须相邻才算命中，所以「截图」搜不到「保存图片」。英文停用词（NLTK 的词表去掉 26 个带撇号的形式，共 153 个；`bm25s` 带的是同一份原表）两边都去掉——否则「search for issue」里的 for 会把所有带 for 的工具带出来。
- **规则 4：所有服务的工具一起排。** `mcp_search` 把每台服务器过滤后的工具放进同一个列表排一次，最相关的排最前，不再按服务器配置顺序分组。
- 被否决的做法：不切中文（就是 mcpproxy 的实际效果，中文等于没改）；`Intl.Segmenter`（DSH 运行时自带、不加依赖，但内置词典偏旧——实测 截图、上传、服务器、浏览器、数据库 都被切成单字，而「截」「图」这种单字到处都是，结果会多出只沾边的工具）；引入分词库（要加依赖）。没有做的两项：把参数名和参数说明也拿去索引（未经确认）；把索引存到硬盘（工具只有几十到几百个，每次现算是毫秒级）。
- 评审后改掉的两处（代码评审在构建产物上实测出来的）：一是英文原本双向按开头匹配（工具里的词是查询词的开头也算命中），结果搜 `address` 命中 `git_add`、搜 `google` 命中 `go_build`、`e.g.` 切出的 `e` 让搜 `git` 带出 `send_mail`，于是改成只按查询词的方向并加三个字母的下限；二是查询全是虚词时原本等同于空查询，`mcp_load` 会因此加载整台服务，于是改成什么都匹配不到。停用词表里 26 个带撇号的形式（`don't` 之类）在本切词方式下永远出现不了，一并删去。
- 用户另问「除了搜索，有没有办法单独列出某个服务的全部工具」：没有单独的入口。`mcp_load({ server })` 不带 `query` 就会加载该服务的全部工具，动态与延迟模式下用它兜底；用户认可不加新入口。
- 测试：`tests/mcp-optimize.spec.ts`（21 → 30 项）按新规则重写并新增——部分命中、命中多的排前、英文按开头匹配、三个字母以下的词只匹配自身、驼峰与下划线、中文必须相邻、中文命中多寡、停用词、全是虚词的查询匹配不到、少见的词更值钱；`tests/mcp-load.spec.ts`（47 → 50 项）新增「所有服务一起排」「加载与搜索同一套匹配」「全是虚词的查询什么都不加载且不留空的挂载」。随行为改写的旧断言：「每个词都必须出现」（`issue project` 原本期望空结果）和拿单字母 `a` 当查询词的夹具（`a` 现在是停用词，匹配不到任何工具）。
- 边角：空查询仍然等于全部；全是虚词或只有标点的查询什么都匹配不到。英文的词形变化仍是限制——`issues` 找不到只写了 `issue` 的工具，`searching` 找不到 `search`，`queries` 找不到 `query`，与旧版一致（旧版的子串匹配同样找不到）。浏览器产物 `lib/client.js` 因为与宿主共用 `mcp-optimize.ts`，多带了那份停用词表（约 1KB），打包工具没有把它裁掉；评审建议把搜索拆成独立模块来解决，属于结构调整，待用户决定。→ 这两点（英文词形、浏览器包）后来都由 D57 处理。

### D57 搜索的英文词形用库归并，搜索拆到独立模块（2026-12-07）

- 起因：D56 评审后留下两个问题。一是英文词形不同就互相找不到——`issues` 找不到只写了 `issue` 的工具，`searching` 找不到 `search`，`queries` 找不到 `query`。二是搜索代码和设置页要读的默认值同在 `mcp-optimize.ts`，那份停用词表被打进了浏览器包 `lib/client.js`（多 15 行、约 1KB）。用户逐项选定：英文词形「由专门的库来处理，而不是一个一个挑挑拣拣的处理」；库用 `wink-porter2-stemmer`；规则是「词干相等 + 保留开头匹配」；搜索「拆成独立文件」；顺序是「先改代码，不发版」。
- **规则 1：英文词按词干算同一个词。** 查询和工具里的每个英文词都先归成词干（Porter2 算法：`issues`、`issue` → `issu`，`queries`、`query` → `queri`，`copied`、`copy` → `copi`），词干相等就算命中。D56 的开头匹配原样保留，查询词仍要三个字母以上，所以 `git` 照旧能命中 `github`；和 D56 相比，命中的工具只会变多（392 个查询逐个和上一版产物对比，丢掉的命中为 0）。查询里每种不同的拼写各算一个词：`log logs` 是两个词，各自保留开头匹配，所以词序不影响结果。中文不做词干，仍按连续两字三字。停用词仍在归词干之前按原拼写去掉。
- **规则 2：搜索只跑在宿主。** `matchTools`、`toolMatchesQuery` 与切词、词干、BM25 全部搬到 [`src/mcp-search.ts`](../src/mcp-search.ts)；`mcp-optimize.ts` 只留设置默认值、分页与注解策略。`lib/client.js` 回到加入搜索之前的大小（236215 字节），停用词表和词形库都不在里面。
- **为什么是这个库**：在仓库外实测两个候选。`stemmer`（最早的 Porter 算法）把 `news` 与 `new` 并成一个词，却把 `deploy` 与 `deployment` 分开，还把 `status` 变成 `statu`；`wink-porter2-stemmer`（改进版 Porter2）这几组都处理对了，零依赖、26KB、每月约 79 万次下载，最后一次发布在 2019 年（算法早已定型）。再用工具名和描述里的 229 个常见英文词扫一遍，它只把单复数并到一起（`table`/`tables`、`key`/`keys`、`address`/`addresses`），没有把不相干的词并起来；带数字的词（`v2`、`base64`、`sha256`）和一两个字母的词原样返回。它不带类型声明，仓库里补了一份 `src/wink-porter2-stemmer.d.ts`。它写在 `dependencies` 里（纯函数包，装插件时 profile 一定会装上），构建时不内联进 `lib/index.mjs`。
- 被否决的做法：手工列词尾规则（用户明确不要「挑挑拣拣」，也列不全）；把词形库打进浏览器包（浏览器端不搜索）；按词干把查询里的不同写法并成一个词（实现时自己加的，评审实测它只留下最后一个写法——查 `logs log` 找得到 `login`，换成 `log logs` 就找不到了，`file files` 找不到 `filename`——违背「保留开头匹配」，已去掉）。D56 否决的是中文分词库，这次加的是英文词形库，不是同一件事。没有做的：缓存词干（560 个工具搜一次实测 4.8 毫秒，不需要）。
- 边角（如实记）：D56 保留开头匹配带来的重叠仍在——查 `address` 不会命中 `add`，但查 `add` 会按开头命中 `address`。中文没有词形变化，不涉及。
- 测试：新增 `tests/mcp-search.spec.ts`（搜索测试从 `tests/mcp-optimize.spec.ts` 原样搬出，16 → 19 项）——新增「按词干匹配」「只共享开头的词仍然分开」「每种拼写都保留开头匹配（`log logs` 与 `logs log` 都找到 `login`）」，「按开头匹配」那条补上 `searches` 也能找到 `search`；`tests/mcp-load.spec.ts`（50 → 51 项）新增「`issues` 加载 `create_issue`」。模型看到的两个参数说明（`mcp_search.query`、`mcp_load.query`）同步写明「按词干或开头匹配」。

### D58 全局平面不再靠 `EntryTree.write()` 认领（2026-12-05）

- **背景**（用户原话：「mcp管理插件，在系统提示词是有注入有哪些mcp，现在好像没有了呢」）：桌面宿主当天升到 `0.2.3-alpha.3` 后，新会话的系统提示里没有按需清单，`mcp_load` 对全部全局服务器报 `unknown or disabled MCP server`；过一段时间清单又以系统更新消息的形式补发进来，那时才加载得动。
- **根因**：Loader 1.0.0-rc.8 / Include 1.2 删除了 `EntryTree.write()`，改为 `commit(change)` + `flush()`（见该版本升级指南）。插件用 `filename: string && typeof write === 'function'` 认「文件支撑的 Include」（`isGlobalPlaneTree`），这个判据在新宿主上恒为 false：
  1. `gate.globalRows()` 返回空 → 全局平面从名册与按需清单里整体消失；
  2. 闸门对全局行只能走「先影藏 `disabled` 再 dispose」的晚接管分支，该分支同样用 `write` 判据，于是拿不到影藏 → 行要么被写回声明，要么被当成用户禁用；
  3. `listMcpRows` 的 Loader 兜底分支读的是**实例 getter** `entry.disabled`，而闸门用它自己的影藏表达「我按住了这一行」——被按住的行因此报 `enabled: false`，`renderMcpInventory` 渲染出空段（空段不贡献 section），`allowedRows` 也把它们滤掉。
- **结论**：
  1. **持久化判据跨两代**：`filename` 是真正的判别项（内存组合树没有它），持久化方法接受 `write` / `commit` / `flush` 任一。收敛成一个 `persistsToFile()`，`isGlobalPlaneTree()` 与晚接管分支共用，不再各写一份。
  2. **全局行的 `enabled` 读声明**：Loader 兜底分支改读 `entry.options.disabled`，并把闸门 `suppressedEntryIds()` 里的行当作「用户仍允许」（这正是 D17 的规则，此前只在大 walk 分支实现，兜底分支漏了）。
  3. **不动旧宿主**：`write` 仍在判据里，0.2.2 及更早的宿主行为不变。
- **被否决**：
  1. **只改 `isGlobalPlaneTree`**：修好大 walk 后兜底分支仍会把被按住的行报成禁用，切回 `eager`/重建声明期间名册会闪一下错状态。
  2. **用 `commit` 当唯一判据**：`EntryTree` 基类的每个子树都实现 `commit`（内存树是空操作），单看它会把预设树也认成全局平面。
  3. **改用 `instanceof Include`**：要把 `@deepseek-ai/cordis-plugin-include` 变成硬依赖，而插件对所有宿主服务都是探测式读取。
- **实现**：[`src/mcp-gate.ts`](../src/mcp-gate.ts)（`persistsToFile` / `isGlobalPlaneTree` / `holdAtPublication`）、[`src/lazy-mcp.ts`](../src/lazy-mcp.ts)（`listMcpRows` 的兜底分支）；回归用例 [`tests/mcp-rows.spec.ts`](../tests/mcp-rows.spec.ts)、[`tests/mcp-gate.spec.ts`](../tests/mcp-gate.spec.ts)（fixture 改为 Include 1.2 形状，保留 legacy `write` 形状）。
- **测试**：`pnpm run typecheck` 通过；`pnpm test` **32 文件 / 337 项**全绿（新增 `mcp-rows.spec.ts` 4 项）。隔离实例复跑见 [testing.md](testing.md)。

### D59 包名改回无 scope 的 `dsh-mcp-manager`（2026-12-10）

- 起因：用户原话「@huangsir/dsh-mcp-manager 名字改改，改成 dsh-mcp-manager」。D54 当初加 scope 的理由是 npm 上有同名的 `dsh-mcp-manager`（原作者发布到 1.7.4），从 git 装时 DSH 与插件市场会把它当成 npm 上那个包，更新路径可能把 fork 顶回 1.7.4。这条风险照旧存在，已向用户说明，用户仍选择改成 `dsh-mcp-manager`。
- 规则：包名 `dsh-mcp-manager`；仓库地址、homepage、bugs 不变（仍是 `github.com/Huangsir/dsh-mcp-manager`）；安装一律从 Git 仓取（`dsh plugin add github:Huangsir/dsh-mcp-manager`），不要用裸包名从 npm 装。
- 跟着改的（同 D54 那次的范围）：`build-client.mjs` 的 `HANDOFF_ID`（必须等于包名）、`cordis.patch.yml` 的行 `name` 与守卫里按模块名比的字符串、`src/remote.ts` 的 typert `package` 与 owner、`lazy-mcp.ts` 里 MCP `Client` 的 name、`preset-mounts.ts` 的 `Symbol.for` 键、各文件的 `@module` 注释、harness spec 里写死的包名、README 与 `AGENTS.md`、`.claude/rules/build-and-contract.md`。
- 不变的：设置命名空间仍是 `mcp-manager-ui`（Loader 行 id），已存的描述、工具规则、加载方式、自动关闭策略照旧读得到；locale 标题本来就是 `dsh-mcp-manager`，不用改。
- 已在用这个插件的 profile 要重装：`remove` 旧名后 `add github:Huangsir/dsh-mcp-manager#v1.12.0`，否则重启后那一行按旧名找不到模块。
- 版本与标签：1.11.1 → 1.12.0，tag `v1.12.0`（`v1.11.1` 仍指旧名的最后一次提交）。

### D60 动态插入下的主动注册（2026-12-10）

- 起因：用户要插件自己把 MCP 工具按会话注册好，不让模型自己想关键词去查；硬约束是原话「这个过程要快，不能有模型或者 api 参与」。用户确认的设计：一个三选设置「主动注册」，默认「直接注册」；条数跟随「每次列出条数」；每一步都看新线索（含工具返回结果）；只在「动态插入」下生效；只增不减。
- 规则：`optimize.proactive` 取 `off` / `hint` / `auto`，默认 `auto`（收敛在 `mcp-optimize.ts`）。挑选在 `mcp-proactive.ts`：从最近 6 条用户消息或工具结果取线索，用 `mcp-search.ts` 同一套规则匹配，应用行过滤规则与注解策略，每一步最多 `pageSize` 条。同步读取同一连接配置最近一次的目录记录，包括 `ttlMs: 0`，首次使用时按连接读到的清单核对。`mcp_search` 仍按 TTL 判断何时重读。
- 时机（对已安装宿主的 agent loop 源码核实）：① 会话领取消息（`agent/inbox/claimed`，一条消息一个事件）——宿主紧接着就固定这一步的工具清单；② 一步结束（`session/event` 的 `step/end`），且这一步有 `surfaceOp === 'append'` 的 `tool/result`——宿主紧接着固定下一步的工具清单。剪枝改写历史的替换型 `tool/result` 不算新线索。每领到一条消息就把它并进来匹配一次（一步里领到的消息累积在一起算），`turn/start` 与 `step/end` 清空（某一步被 pre-step 拒绝时没有 `step/start`，清空只能靠下一轮的 `turn/start`）。
- `auto`：按缓存里的定义同步注册进调用方 agent 作用域（名称 `mcp__服务器__工具`），模型真正调用时才经池连接；与 `mcp_load` / `mcp_unload` 共用同一个会话视图，`mcp_load` 可以接手或加宽，`mcp_unload` 可以撤掉。第一次真正连上服务器时按它当前的列表核对一遍（与 D6 一致）：已不提供的工具撤掉注册并拒绝这一次调用，说法变了的按最新定义重新注册，不新增。说法没变的**原样保留**：宿主给每一步固定一份工具清单，调用时按对象身份核对，没变也换掉会让同一步里后面的调用报「工具不存在」。注册后一个工具都不剩的视图也留着：之后的 `mcp_load` 在同一条连接上把服务器其余的工具接过来，不必重新启动。`hint`：经 `systemPrompt.context`（`mcp-manager:proactive-hints`，排序 300，不插值）把工具名与一句说明写进上下文，不注册；线索消息本身不会再被当成线索。
- 监听落点：插件根上下文（无作用域标记）。依据是 `dsh-scope` 分发过滤器的规则「无作用域标记的监听一律放行」，宿主自己的顶层插件也是直接 `ctx.on("session/event")`；所以子 agent 的会话同样覆盖。
- 提示去重：`hint` 和 `auto` 两种模式只提示会话保留的 `mcp-manager:proactive-hints` 快照中未出现的服务器与工具组合。请求被拒时，宿主尚未写入快照，后续仍可提示。历史压缩移除快照后，对应工具可以再次出现。
- 设置页：「MCP 管理」里「工具检索」分组的首行，三选一分段控件加所选选项的一句说明，只在「动态插入」下显示（D42）；「每次列出条数」的说明在这一档多一句「主动注册每步最多挑多少条也按这个数」。
- 被否决的做法：先连接再注册（固定工具清单之前没有可等待的异步时机）；在 `agent/pre-step` 里注册（它排在固定工具清单之后，对本步已经晚了——设计核查时纠正）；按相关度门槛过滤（`matchTools` 不暴露分数）；话题变了自动撤销（用户要求只增不减）。
- 已知限制：按缓存里的定义注册，服务器改了工具而缓存没跟上时，模型照旧定义发起的调用可能失败。说法变了的工具：触发第一次连接的那次调用仍按旧定义发出，同一步里再调它会报找不到，下一步起按服务器当前的定义；新定义被注册表拒绝时这个工具就撤掉，留一条告警，并且会话记录同步收窄到手里还有的注册——`mcp_load` 不会再把它报成「已加载」，注册表肯收时下一次 `mcp_load` 或主动匹配会把它重新注册（`mcp_load` 加宽已有视图时被拒，走的是同一条规则）；没有相关度门槛，偶尔会挑到用不上的；被压缩掉或一步中途注入的文字要到下一步才参与；一步被 pre-step 拒绝时，这一步已注册的工具保留；`hint` 在宿主关闭「可选运行期上下文」时一并不显示。
- 代价：每领到一条消息同步匹配一次（一步领到 k 条即 k 次），一步结束再有工具结果时再一次；309 个工具的合成样本上一次约 37 毫秒，读数见 `docs/testing.md`。

### D61 工具目录的两处自动刷新：保存后读一次，服务器重启时刷新这一台（2026-12-11）

D65 修订了运行时的写入时机。下面记录当时的决定，现行规则见 D65。

- 起因：主动注册（D60）与 `mcp_search` 只认本地工具目录，目录却有两处跟不上。① 保存服务器时没有读工具列表：新增或改了连接配置的服务器要等模型第一次加载、检索到它，或用户在编辑窗口打开「工具列表」页签才有记录，在那之前主动注册挑不到它，名册这一行显示「工具数未读取」。② 本地（stdio）服务器的目录记录不过期，而插件只在**第一次**为会话连接它时写目录；服务器按策略自动关闭（D39）后再被启动时，启动时读到的列表没有写回目录，会话手里的工具也只在「调用触发重启」这一条路径上换了连接指针——`mcp_load` 唤醒时别的会话还停在已休眠的连接上，工具集也不按服务器现状核对。服务器升级后目录会一直停在旧的样子。
- 用户确认的五条取舍，另加一条提示规则（2026-12-11）：
  1. 「全部加载」下保存后也执行同一规则。
  2. 保存后，同一配置在目录里已有有效记录（包括 0 个工具的空列表）就跳过；没有才在后台连一次、读完断开。
  3. 读到不额外提示，只更新名册这一行的工具数和「设置」页签的目录汇总；失败才提示。
  4. 编辑时读不到原配置（`describeMcp` 失败，或读回的是 `command` / `url` 为空的未配置行）→ 视为变了，按同一规则读取。
  5. 服务器重启后，与首次连接按同一规则校对各会话的工具。
  6. 连续保存时只提示**最近一次保存**的失败；更早那次晚到的失败直接丢弃，不重试（之后打开工具页签、点「刷新」或服务器被启动时会重新读）。
- **保存后（页面一侧）**：`McpEditor` 只在这一行的全部写入成功后调 `onSaved(listing?)`。新增保存，或编辑后「名称 + 规范化连接配置」与打开窗口时不同，才带 `listing`；原样保存不带。规范化键是 `normalizedConnectionKey`，用嵌套数组比较，`env` / `headers` 按键排序：省略空字段、键序不同、`http` / `sse` / `streamable-http` 互换都不算变化，`args: ['/tmp'], cwd: ''` 改成 `args: [], cwd: '/tmp'` 算变化。`McpSection.finishEditor` **同步**关窗、弹保存提示、重读名册并递增 `catalogVersion`，然后才在后台读：先 `readMcpToolsCache`（读缓存本身失败按「没有记录」处理），命中或页面已卸载就结束；没命中才 `listMcpTools`，成功后重读名册并再递增 `catalogVersion`——隐藏但已挂载的 `McpOptimizeSection` 据此重读目录的两个总数；失败且仍是最近一次保存时弹 `mcp.notice.toolsFailed`（「已保存，但工具列表没拉到：{reason}」）。`{reason}` 走共用的 `failureReason`（`src/client/failure-reason.ts`），优先取 Remote 错误的 `.reason`。保存与关窗不等任何一次读取。
- **服务器启动或重启后（插件一侧）**：插件经 `pool.acquire` 启动服务器的三处——`callUpstream`、`ensureConnected`、`mcp_load` 新建视图——拿到连接后都调 `followReplacedConnection`。它用连接池交给新连接的**同一个 `claims` Set** 找出所有仍指向被替代旧连接的会话视图，用 `acquire` **之前**读到的 `catalog.epoch` 把启动时读到的列表写进目录一次，再逐个视图**先换连接指针、后校对**（`reconcileLiveListing`）。校对就是首次连接那一套：说法没变的工具保留原注册，服务器改了说法的按最新定义替换，已不提供的撤掉；整台加载的视图补登记服务器新增的工具，窄加载（带 `query` / `tool`）的视图不扩大；`proxy` 载体的视图只更新工具清单、隐藏数与 `truncated`。不多连一次、不多发一次 `tools/list`；SQLite 落盘仍是 `McpCatalog.persist()` 的异步写入，不挡调用。`followLiveListing` 去掉了「还没有已注册的工具就早退」：一台起初 0 个工具、或上次重启时被清空的全量视图，由别的会话唤醒后能重新登记工具（它自己没有工具可触发调用，唤不醒服务器）。已加载但休眠的视图上再 `mcp_load`（翻页、加宽）不唤醒服务器，所以不触发这次刷新。
- **调用怎么判**：`callUpstream` 入口先查插件是否已销毁、视图是否仍是该会话当前的那个——已卸载或已销毁后留下的旧句柄直接报「不再为该会话加载」，不为谁拉起服务器。视图已持有连接时，从这道检查到 `pool.acquire` 入队之间没有 `await`，同一轮里的 `mcp_unload` 必然排在请求之后，服务器起来后随即因无人认领而关闭。返回后先同步旧连接上的各个会话，再复查视图存活。连接被替换过的调用（`live !== held`）按**调用前**的 `asked` 判定：服务器已不提供的工具报错且不发上游；定义变了的（含重新登记被拒）这一次仍按旧定义发出——所以并发唤醒的几笔调用不会被先返回那笔收窄后的结果误拒。
- **连接池的配合**（内部接口 `McpConnectionPool.acquire(key, config, claimId?)`，不对外导出）：`ensureConnected` 与 `mcp_load` 先生成 `claimId` 再 `acquire`，认领在池的串行段里完成（命中活连接直接加进 `claims`；命中进行中的打开记进 `pendingClaims`，打开返回后的同步段再合并），不再有「`acquire` 与 `claim` 之间」的空窗。重启进行中最后一条 claim 被释放（会话在服务器启动期间卸载）时，`release` 只给这次打开标上 `reclaim` 并立即返回，不等打开；打开返回后若无人认领，当场关闭并返回一条已关闭的连接——常驻策略下也不泄漏进程。并发的新 `claimId` 无论先后都不会被误关；打开失败不污染旧 `claims`（条目回退成休眠连接，D53）；崩溃丢失的连接与无关的新打开互不影响（`stale` 判定在先，已被替换的旧打开用独立的空 Set）。调用点拿到已关闭的连接时先释放令牌再抛 `already closed`。
- **清空与存储边界**：三处 `acquire` 都在等待前读 `catalog.epoch`，等待期间目录被清空则这次发现不写回（内存目录保持为空）。连接或列举失败时目录（内存与磁盘）保持原样，调用照常报错，现有注册不动。列表读到了但 SQLite 写入失败时沿用现状：`remember` 已更新内存，`flush` 才报 `catalogue database write failed`，磁盘留着旧文件——本次**不增加数据库事务或内存回滚**。读到空列表时该记录保留、工具清空（空列表也是一次读取）。
- 不做：宿主启动时扫全部服务器；定时刷新；「全部加载」下由宿主自己启动的服务器（插件不持有那条连接）；改 `tools/list_changed` 的现有处理；新增 Remote、设置项或依赖。
- 被否决的做法：保存时等列表读完再关窗（保存变慢）；由宿主在保存里自己发起读取再通知页面（要新增一条宿主到页面的通道）；重启后再发一次 `tools/list`（启动时已经读过）；让空的全量视图自己去唤醒服务器（见上）；数据库事务（范围超出本次）。
- **自动刷新的上限（同日追加）**：每台服务器（同一连接配置）的目录记录，**十分钟内最多**由自动刷新写一次。自动刷新分两种入口：**运行时三处**——视图第一次连接（`ensureConnected`）的写入、`mcp_load` 新建视图的写入、服务器重启后 `followReplacedConnection` 的写入——都走 `registerMcpTools` 里同一个 `remember` 辅助函数（检索的冷发现也走它；那条路径只在没有新鲜记录时才启动，窗口挡不到它）；**页面保存后的那一次不走它**——页面先调 `readMcpToolsCache`，宿主回一个 `recent`（用同一个方法判断十分钟与服务器 TTL，不看浏览器时钟），页面只在 `cached && recent` 时跳过，否则调 `listMcpTools` 连一次、由它自己写。判定只有一份：`McpCatalog.freshForAutoRefresh(config, now)`（`src/mcp-catalog.ts`，常量 `CATALOG_AUTO_REFRESH_MS` = 10 分钟）在记录还在、距 `fetchedAt` 不足十分钟、且没按服务器声明的 TTL 过期时为真，为真就不写。服务器声明过期的记录优先刷新：HTTP 记录一旦过期，即使在十分钟内也照常写。显式的「刷新」「测试连接」「清空缓存」不经过这个判定，用户点了就做。**跳过写入时仍要把 rowKey 绑到那条记录**（`McpCatalog.bind(key, config)`：只写绑定，不写盘、不动 `fetchedAt`，记录不存在就什么都不做）：保存后的列举与宿主重启后的 `restore` 写下的记录不带 rowKey，若不补绑定，服务器随后 `tools/list_changed` 或断连时 `onToolsChanged` / `onConnectionLost` 调的 `catalog.invalidate(rowKey)` 查不到它，旧目录会一直留着，检索与主动注册继续看到旧工具。效果：即用即停（`per-call`）下连续调用不再每次重写整份目录，最多十分钟写一次；这期间会话仍按服务器当前的列表上工具，只是目录记录（以及 `mcp_search` 看到的内容）可能旧至十分钟。
- **加载等待期被销毁**：`mcp_load` 新建视图的路径上，`await pool.acquire` 返回后、`await resolveAdapter()` 返回后各查一次 `disposed`（切换加载模式、开关 `search`、重载插件都会在等待期销毁注册）。第一次在写目录之前：释放这次 load 的认领，抛「不再为该会话加载」，不写目录；第二次在注册之前：由已有的 `catch` 释放同一认领。这两处之后到发布视图之间没有 `await`，所以「释放恰好一次、认领不留在池里、进程被关掉、不写目录、不注册僵尸工具」都成立。
- 测试：页面一侧见 `tests/mcp-connection-probe.spec.tsx`（`onSaved` 的传参：新增、原样编辑、等价配置、字段边界、未配置行、后续写入失败）、`tests/mcp-tool-count.spec.tsx`、`tests/mcp-catalog-controls.spec.tsx`（后台读取、命中缓存跳过、`.reason`、连续保存分离、卸载后丢弃、目录版本号变了重读两个总数）；连接池见 `tests/mcp-pool.spec.ts`（原子认领、打开期间三种释放时序不误关、无人认领立即回收、打开失败不污染、`lost` 隔离、`retire` 不死锁）；服务器重启见 `tests/mcp-proactive-runtime.spec.ts`（43 → 68 项）与 `tests/mcp-load.spec.ts`（51 → 55 项，代理载体）；自动刷新上限见 `tests/mcp-catalog.spec.ts`（十分钟边界、无记录、配置不同、服务器声明过期、读不变）与 `tests/mcp-load.spec.ts` 的即用即停用例（连续调用只写一次，过十分钟再写）、`tests/mcp-tool-count.spec.tsx`（`cached && recent` 才跳过）；`mcp_load` 等待期销毁见 `tests/mcp-proactive-runtime.spec.ts`（打开期间、适配器导入期间各一项）；跳过写入时补的绑定见 `tests/mcp-load.spec.ts`（记录没有 rowKey 时，`list_changed` 与断连都能清掉它）。结果见 `docs/testing.md` 的 D61 一节。

### D62 检索时让行描述带出关键词（2026-12-12）

- 起因：`mcp_search` 与主动注册只拿工具自己的名称、标题、描述去匹配（D56），服务器行上用户填的描述不参与检索。用户的 bad case（原句）：「帮我看看现在测试环境的表结构里，opr的测试环境，关于qianchuan，有哪些表」，只搜到 3 个工具，搜不到要用的 `mysql_query`——它的描述里没有「测试环境」「表结构」，原句里也没有 `mysql`。用户给 `youmi-assetsmgr` 这一行写的描述是「访问生产和测试环境中的 MySQL、ClickHouse 数据库及数据表。」。
- **规则 1：原句命中某行的描述，就选中这一行。** 行描述按现有切词规则切，任一词被原句词按现有匹配规则命中即选中，不设门槛。服务器名不参与。没有可见工具的行不参与。
- **规则 2：从选中行的描述里取英文词作扩展词。** 三个条件：含英文字母；原句词匹配不到它；按现有切词与匹配规则，能匹配本行至少一个可见工具的**名称**（`tokenize(tool.name)`，不含标题与描述）。中文一律不取。
- **规则 3：扩展得分只加给选中行的工具。** 最终得分 = 原句得分 + 0.5 × 扩展得分。两部分在**全体候选工具的同一份索引**上算，共用平均长度与逆文档频率，所以尺度一致，打分仍覆盖工具的名称、标题、描述。多行同时被选中时各自提各自的词，互不串。同分保持原顺序（行序、行内工具序）。
- **规则 4：只在两处生效。** `mcp_search`（带不带 `server` 参数都生效）与主动注册（D60）。`mcp_load({ server, query })` **不生效**：服务器已由模型指定，不需要再选；加了会让加载范围悄悄变大。
- 这是对 D56「一套逻辑，多处生效」的明确例外：`mcp_search` 列出的工具，`mcp_load({ query })` 用同一句话不一定加载得到。`mcp_load` 的 `query` 说明（开启 `mcp_search` 时点名按 `tool` 加载，关闭时不提 `mcp_search`）与 `mcp_search` 的说明已相应改写。
- 没填行描述、或提不出扩展词时，结果与改动前逐项相同。
- 实测（394 个工具、上面那句原句、上述规范化描述与用户原句描述结果一致）：改动前 3 个命中、`mysql_query` 搜不到；改动后 11 个命中，`clickhouse_query` 第 1、`mysql_query` 第 8。扩展词实际取到 `sql` 与 `click`：`MySQL` 按现有规则切成 `sql`（`my` 是停用词），由本行两个 Archery 工具（`archery_check_workflow_sql`、`archery_submit_workflow_sql`）名称里的 `sql` 使其入选，`mysql_query` 再靠自身描述里的 `SQL` 获得加分；`ClickHouse` 切成 `click` 与 `house`，`click` 靠前缀匹配 `clickhouse_query` 等工具名入选，`house` 未入选。
- 被否决的做法（同一句原句、同一条描述的离线对照）：**整台服务器统一加分**（62 个工具同分，排序只剩比描述长短）；**描述里凡是与工具有交集的词都拿来扩展**（中文泛词「访问」「中的」「数据」给无关工具加了分，且若放宽到匹配工具描述文本则英文泛词如 `api`/`data` 同样会把整行工具拉起）；**先按工具文本聚类再分摊扩展分**（同样被泛词拖累）；**给单个工具补描述**（用户明确不要）；**按「读/写」筛工具**（没有通用性）；**先选服务器再由模型挑工具**（替换了现有方案，且主动注册里不能有模型调用）；**本地 embedding**（用户不考虑）。另写一套「保留英文整词」的切法不沿用仓库分词规则，不采用。
- 已知限制：描述里必须写到能匹配本行至少一个可见工具**名称**的英文词，否则第 2 步提不出词、等于没生效（若上述两个 Archery 工具不可见且没有其他工具名匹配 `sql`，就无法靠 `MySQL` 带出 `mysql_query`）；`mysql_kill`、`clickhouse_kill_*` 这类终止工具会跟着进结果，本次不区分操作意图；只用这一条 bad case 验证过；主动注册拿的是最近 6 条消息、最长 3000 字，多轮对话下的误选没有测过。
- 测试：`tests/mcp-search.spec.ts`（19 → 28 项，`matchServerTools` 一组：原句只命中描述时提起工具、仅出现在工具描述而不在工具名的英文词不入选、无描述或描述未提词时与 `matchTools` 逐项相同、非拉丁词与原句已命中词不重复扩展、单行与多行扩展互不串台、0.5 权重低于直接命中、空白与纯停用词查询、空工具行跳过）；`tests/mcp-proactive.spec.ts`（10 → 13 项：按行描述提起工具、被规则隐藏的工具既不提词也不参与、同名行各自独立且去重为空的行不生效）；`tests/mcp-load.spec.ts`（58 → 62 项：`mcp_search` 按行描述搜到工具而 `mcp_load({ query })` 不受影响、带 `server` 参数照常生效、过滤规则与 `hideDestructive` 隐藏的工具不参与提词、`mcp_load` 的 `query` 说明按 `search` 开关区分）；`tests/mcp-proactive-runtime.spec.ts`（70 → 72 项：用户消息触发时按 `descriptionFor` 提起工具、外部服务器 `externalDescription` 覆盖设置描述）。结果见 `docs/testing.md` 的 D62 一节。

### D63 发现阶段精简查询中的 HTTP(S) 链接（2026-12-13）

- 起因：带原型浏览链接的用户原句（含 `.net` 域名与 `screen`、`file-id`、`page-id`、`board-id`、`index`、`section` 等查询参数）在主动注册里产生 148 个候选，默认前 10 个里挤进了无关工具，4 个 Penpot 工具只进了 2 个（`execute_code` 第 5、`penpot_api_info` 第 10），首次使用需要的 `high_level_overview` 排在第 18，`export_shape` 排在第 34。
- **规则**：在 `src/mcp-search.ts` 新增私有函数 `normalizeQueryUrls(text)`，仅在 `matchServerTools` 中对查询副本做预处理（`selectProactiveTools` 与 `mcp_search` 共用该入口），空白判断仍用原句。对每段 HTTP(S) 链接用内置 `URL` 解析，保留主机名去掉最后一个域名标签后的部分（单段主机名与 IPv4/IPv6 保留原主机名）以及路径；协议、凭据、端口、查询参数与片段不参与匹配。解析失败时保留原文本；原消息及传给工具的链接保持完整。
- **不改的范围**：`queryTokens`、`matchTools`、`mcp_load({ query })`、服务器描述解析、工具索引、过滤规则、BM25 权重和默认 10 条上限均不变。
- **离线对照（只读本地 15 台服务器 / 324 工具目录缓存，仅 `youmi-assetsmgr` 在内存带行描述「生产、测试环境的数据库与表结构（mysql，clickhouse）」）**：
  - 带原型链接原句：改动前 148 个候选、前 10 仅含 2 个 Penpot 工具；仅去协议和参数后仍有 5 个无关工具入选（含 `.net` 命中 `network`）；再去掉主机名最后一段后，候选降为 4 个且全部是 Penpot 工具（`penpot_api_info`、`high_level_overview`、`execute_code`、`export_shape`）。
  - 无链接原句「你看看这个原型」：0 → 0，与基线一致。
  - 数据库原句「帮我看看现在测试环境的表结构里，opr的测试环境，关于qianchuan，有哪些表」：7 → 7，命中与排序与基线逐项一致，`mysql_query` 仍在第 3。
- **取舍与已知限制**　只出现在查询参数或片段里的词不参与匹配。域名只去掉最后一段，`.co.uk` 仍保留 `co`。全角括号用来分隔中文备注，路径中未经百分号编码的全角括号会提前结束链接，后面的参数可能参与匹配。裸链接的查询参数后若紧贴 Markdown 链接，后者可能被当作参数值忽略，两个链接之间加空格即可分开。真实模型调用顺序未验证，见 `docs/testing.md`。
- **测试**：`tests/mcp-search.spec.ts` 新增 6 项（脱敏链接忽略参数与 `.net` 同时 `matchTools` 保持原样；多链接、中文标点、路径、单段主机名与 IPv4/IPv6、凭据、尾点与省略号、端口与片段；畸形链接退回原文；Markdown 右括号紧接正文、路径内配对半角括号、中文冒号与全角括号备注及逗号直连多链接；路径含非法 `%` 编码时仍保留链接精简；2000 个相邻 Markdown 链接单向线性扫描不栈溢出）；`tests/mcp-proactive.spec.ts` 新增 1 项脱敏原型链接全选 4 个 Penpot 工具且原消息链接完整保留，并在现有 YApi 用例补 `interface` 只靠路径命中验证。结果见 `docs/testing.md`。

### D64 按需加载时保留服务指令和资源（2026-12-14；服务指令、主动注册时的指令与共享资源工具均已实现，2026-12-15 起主动注册也登记资源）

D8 记录的按需加载限制使 Agent 能调用 DAM 工具，却看不到服务要求它先读的规范。`dynamic` 和 `lazy` 将保留业务工具的按需选择，在服务加载成功时按 `eager` 的方式提供服务指令和三个共享资源工具。插件只管理各 Agent 已加载的服务，权限由 DSH 处理，阅读和遵守规范由 Agent 负责。插件不额外检查权限，不代读或拦截业务调用。

即使服务没有资源能力，也纳入共享工具。接受 `lazy` 首次增加和最后移除这组工具时可能影响请求缓存。主动注册使用随工具目录保存的指令，旧目录未记录指令时先提示显式加载。详见[设计与验收场景](superpowers/specs/2026-12-14-on-demand-server-context-design.md)。

- **已实现：服务指令（工单 01）与主动注册时的指令（工单 03）**。
  - 指令随连接走：`connectLazy` 连接成功后读一次 `client.getInstructions()`，经 `attributedInstructions` 归属（`### MCP server: <服务名>` 标题，只去尾部空白，花括号原样），再按行的 `maxInstructionBytes` 校验 UTF-8 字节数（未声明、或不是 ≥ 1 的整数时用 32 768，与 mcp-client 相同）。超限与原生挂载一致：连接被拒绝、服务记为未加载，不截断、不发布、不影响已加载的服务。行的上限随每条连接配置走：`maxInstructionBytes` 不在 spec 里，所以 `mcp_load`、主动注册的 `refresh`、`mcp_search` 建索引与设置页 `refreshCatalog` 四处都经 `withInstructionLimit`（规则只在 [`src/mcp-server-context.ts`](../src/mcp-server-context.ts) 一份）把它补回，2026-12-15 起四条路径一致（此前后三处回退默认的 32 768）。
  - 发布落点：每个已加载视图（`LoadedView`）建立时，经**加载方 agent** 的 `agent.ctx.get('systemPrompt')` 注册一个段落：名字 `mcp:<服务名>`、顺序 `MCP_SERVERS`、`interpolate: false`，替换与撤回提示的措辞与 mcp-client 相同。段文本每次装配时从视图当前持有的连接读取，连接之前读目录记录的那一份（`catalogueInstructions`），所以池重启换上的连接带来新指令时无需新的注册；重启后的指令超限时重启被拒绝、视图仍持有原连接，段落文本不变。作用域里没有 `systemPrompt` 时工具照常加载，只是没有指令段。
  - 一份注册：`publishInstructions` 对同一视图幂等，整台加宽、并行加载、反复调用都不新增段落。0.1.7 的宿主对同作用域重名注册会抛错，所以这是硬约束。
  - 目录随工具发现保存指令：记录多一个 `instructions` 字段，三态——字符串是已有指令（归属后的文本）、`''` 是已确认没有、缺失是从未记录（本功能之前写下的旧目录）。显式加载、主动注册后的首次连接、重连、检索建索引、设置页刷新与测试连接都写它；沿用原来的有效期、清空、profile 与连接配置隔离，不保存资源正文或连接凭据。`SCHEMA_VERSION` 保持 1，读不出该字段的旧记录照常有效。
  - 回填不受十分钟窗口限制：`freshForAutoRefresh(config, now, instructions)` 带上连接读到的指令时，记录缺失或与连接读到的不一致就立即写回；设置页问「能不能跳过这次列举」时不带指令，仍只按时间与 TTL 判断，普通刷新节流不变。回填只发生在本来就要连接的时刻，不为此额外连接服务。
  - 主动注册逐台判定：会话已有该服务的视图（已连接或未连接）时照旧只加宽，段落不重复；没有视图而目录记录有指令或已确认没有时，在同一步注册工具**并注册指令段**（文本先读目录记录，首次调用连上后改读连接）；没有视图而目录从未记录时**不注册这台服务的工具**，把命中写进 `mcp-manager:proactive-hints` 运行时上下文——头部说明「未加入本次请求、目录没有该服务的指令记录」，并指引用 `mcp_load({ server, tool })` 加载（加载会连上服务并带回指令、回填目录，下次匹配即可直接注册）。一台缺记录不妨碍其他服务；匹配过程不连接、不启动服务，该服务仍可被 `mcp_search` 检索。
  - 提示按写入时的设置打标：`hint` 模式写的提示切到 `auto` 后不显示（原有语义），`auto` 下扣下的提示在 `hint` 模式下也不显示，`off` 一律不显示；会话结束或下一次匹配没有扣下任何工具时清掉。只给线索（`proactive: 'hint'`）不连接、不发布指令段，无论目录有没有指令。
  - 撤销：`mcp_unload`、异常断连导致服务移除、模式切换（`registration.dispose()`）、Agent 销毁都经 `releaseView` 先撤销该视图的段落，再释放工具与 claim；其他 Agent 的段落不受影响。
  - 不发布的情形：按名或关键词收窄未命中、未知服务、仅 `mcp_search` 检索（只索引不连接）、仅线索、主动注册命中了目录从未记录指令的服务（改为提示）。
  - 不做的事：不代读规范、不检查阅读记录、不因未读拦截业务调用，也不新增权限判断（权限由 DSH 处理）。
  - 规则只在 [`src/mcp-server-context.ts`](../src/mcp-server-context.ts) 一份（纯模块，宿主侧，`src/client/` 不要引用）；[`src/lazy-mcp.ts`](../src/lazy-mcp.ts) 只在视图生命周期里调用它。
  - 验证：见 [testing.md](testing.md) 的 2026-12-14 三条记录（显式加载时显示服务指令、显式加载后查找和读取资源、主动注册时同步显示指令）——用假的系统提示注册表、假的宿主资源服务、内存/落盘目录与 SDK 替身，验证到段落的注册形状、文本、回填与撤销，资源的登记、请求与撤销，以及主动注册的同一步生效、逐台判定与旧目录提示；真实宿主上的装配、变更/撤回提示与压缩重建未验证。
- **已实现：共享资源工具（工单 02；工单 04 把主动注册建出的视图也纳入）**。
  - **登记**：服务对会话加载成功后——`mcp_load` 新建视图（认领检查之后、发布视图之前）、`mcp_load` 接手已有视图，以及 `dynamic` 下主动注册为会话新建视图（工具定义注册之后、发布视图之前，与指令段同一步）——[`src/lazy-mcp.ts`](../src/lazy-mcp.ts) 的 `registerResources(agent, view)` 经 `agent.ctx.get('mcpResources')` 调宿主服务的 `register(serverName, provider)`。服务按**调用方 ctx 的作用域**归属，所以必须用 `agent.ctx`，用插件 root ctx 会变成全局登记。宿主在该作用域首次登记时注册三个共享工具、末次撤销时移除，多台服务器共用一套；没有资源能力的服务器也登记。同一视图只登记一次，登记或指令段注册被拒则撤掉这次加载的视图、工具定义与资源登记、释放认领并重抛，不留半成品（2026-12-15 起指令段注册失败同样整体回滚）。
  - **撤销**：`releaseView` 撤完工具定义后调用登记返回的撤销函数——`mcp_unload`、Agent 销毁、连接丢失、切换加载方式都经它，不留残留。
  - **请求**：`provider.request` 转给 `requestResource(view, request, signal)`，与 `callUpstream` 共用 `liveConnectionFor` 取当前那条连接（首次连接与休眠唤醒同一套），再走 `pool.requestResource`：与 `callTool` 记同一本账（`inFlight` 与空闲计时），所以读取进行中不会被自动关闭打断，完成、失败或取消后恢复回收；取消信号透传，已取消时抛 abort。
  - **能力短路**：服务器未声明 `resources` 能力时，`resources/list` 与 `resources/templates/list` 直接回空页、不联网（本仓的 MCP SDK 1.30.1 会把请求原样发过去，只得回 `-32601 Method not found`；宿主自己的 mcp-client 也是不问直接回空），`resources/read` 照发，失败对模型可见。
  - **错误文本**：失败统一抛 `MCP <method> on "<server>" failed: <原因>`，原因里与本行配置 `env`（stdio）或 `headers`（HTTP）的值相同的片段替换为 `[redacted]`（按长度降序整值替换），不附 cause；取连接（首连、休眠唤醒）的失败也在脱敏范围之内（2026-12-15 起），取消仍按取消报告。
  - **降级**：宿主没有 `mcpResources` 服务时跳过登记，按需加载照常可用，不注册替代工具。权限完全交给 DSH，插件不加权限检查或过滤。
  - **请求缓存**：`lazy` 下业务工具仍不进列表；会话首次获得、最后失去三个资源工具时工具列表各变一次，前缀随之失效——即上面接受的那一次变化。设置页「延迟加载」的两条说明（工具、请求缓存）与 README 同步改了。
  - **测试**：`tests/mcp-resources.spec.ts` 17 项（假宿主 + 脚本化 SDK）与 `tests/mcp-pool.spec.ts` 的「resource requests」3 项（真实 SDK 内存服务端），读数见 [testing.md](testing.md) 的「2026-12-14 显式加载后查找和读取资源」一节。
  - **未验证**：真实宿主实例里对照 `eager` 的端到端未跑。
- **已实现：主动注册后可先读规范（工单 04，2026-12-15）**。
  - **同一步三样**：`dynamic` 下主动注册从目录选中工具时，在注册工具定义之后、发布视图之前调用同一个 `registerResources`，再发布指令段——工具、指令、三个共享资源工具在领到消息的那一步同时生效，连接仍未建立，正文未进上下文。登记或指令段注册被拒时撤掉刚注册的工具定义与资源登记、不发布视图、记一条 warn，不留半成品（与 `mcp_load` 的「登记被拒则撤掉这次加载」对称）。宿主没有 `mcpResources` 服务时与原先一样只注册工具和指令段，不另建替代工具。
  - **读取即首连/唤醒**：资源请求本来就走 `requestResource → liveConnectionFor → ensureConnected / pool.acquire`，主动注册的视图没有连接时由它首次连接（列目录、列模板同理）；服务器休眠后被读取唤醒时，`followReplacedConnection` 把共享该连接 claim 集的所有会话视图搬到新连接，各会话的指令段按 `view.connection?.instructions` 读到新措辞（没有新注册、段落仍是一份）；未加载该服务的会话没有段落、没有登记，不受影响。跳过阅读直接调业务工具照常可用，插件不检查是否读过。
  - **卸载**：`releaseView` 撤销登记，宿主随之撤掉该会话的共享工具；旧 provider 句柄再被调用时由 `liveConnectionFor` 以「no longer loaded for this session」拒绝，不会为它启动服务器。
  - **`lazy` 首次/末次资源工具变化（实测）**：`lazy` 没有主动注册，领到消息不改变任何东西；会话工具清单只在首次 `mcp_load` 成功时多出会话作用域的 `list_mcp_resources` / `list_mcp_resource_templates` / `read_mcp_resource` 三个（根作用域的 `mcp_load` / `mcp_unload` / `mcp_call` 不变），加载第二台、卸载第一台都不再变化，最后卸载时三个一起消失；业务工具始终不在清单里（仍经 `mcp_call`）。`dynamic` 下主动注册的视图在同一意义上也会让这三个工具首次出现在会话作用域——在领到消息的那一步，而不是等到调用。
  - **上千工具只选一个**：目录里 1 202 个工具、提示语只与其中一个共词时，会话作用域只多出这 1 个业务工具（加三个共享工具），指令段正文只有归属后的指令，提示上下文为空，没有任何其余工具的名称或描述；随后按名再加载 1 个、整台加载到 1 202 个，指令段与资源登记都仍是一份。
  - **验证**：见 [testing.md](testing.md) 的「2026-12-15 主动注册后可先读规范」一节——`tests/mcp-proactive-runtime.spec.ts` 的「reading the specification before any business call」9 项（假宿主，带按会话分档的 `mcpResources` 与脚本化 SDK）与 `tests/resource-first.harness.spec.ts` 2 项（真实 Loader / Cordis 事件总线 / `dsh-scope` 作用域，三个服务为按作用域分档的 Cordis `Service` 替身；本机以已安装的 0.1.7-rc.2 包跑过，官方 `test:harness` 需源码 checkout，未跑）。真实宿主上由模型实际发起的端到端、对照 `eager` 的隔离实例复跑均未做。

### D65 名册显示最近一次读到的工具数（2026-12-17）

- dam-mcp 声明 `ttlMs: 0`，刚写入的 11 个工具已无法作为缓存复用。旧名册经 `catalog.peek` 跳过这条记录，显示会话连接早先读到的 8 个。现在用 `catalog.recorded` 取同一配置的记录，同时看活连接最近一次读取的 `listedAt`。两者取后读到的一个，同一毫秒取目录记录。只有一边有记录时直接使用，都没有时显示「工具数未读取」。
- 会话首次连接、休眠后重启，以及收到 `tools/list_changed` 后成功重读时，连接池各交回一次实际读取的清单。`remember` 用读取完成时间保存。复用连接没有新读取，即使目录刚清空也不会写回旧清单。连接正常关闭后，名册仍能用保存的数。
- 十分钟内，已有记录仍有效且工具定义、截断标志、TTL 和服务指令都相同时，自动写入可以省掉。内容变化立即保存。保存配置后的后台读取仍按 D61 的 `cached && recent` 判断。`ttlMs: 0` 要求检索时重读，名册和主动注册使用最近一次记录。
- 读取开始时记下目录代次。读取过程中清空了目录，结果只供活连接使用。重读失败或连接意外中断仍沿用缓存失效处理。
- 例子：会话先读到 8 个，设置页后来读到 11 个，名册显示 11。服务器通知工具变化后，连接重读并记录 12，正常卸载后名册仍显示 12。验证经过见 [testing.md](testing.md)。

### D66 删除 MCP 服务器：编辑弹窗底部左侧的一个红色按钮（2026-12-19）

- **入口与范围**：只删选中的那一条配置。入口在编辑弹窗底部左侧，红色「删除」；列表行不加按钮。全局行和某个 Agent 预设里的同名配置彼此独立，别处的照旧保留。不可写的行（补丁层或组合声明的全局行）照旧打不开编辑弹窗，也就没有删除入口；弹窗里另按同一判据把按钮禁用。
- **点击即删，不弹确认框，不提供重试**（用户确认）。成功后关闭弹窗、刷新名册、横幅提示「已删除 MCP 服务器」。失败时弹窗不关，弹窗自己的错误行显示「这次删除没有生效：原因」；要不要再试，由用户看着原因决定。
- **怎么删**：Loader 的补丁没有删除语义，所以是把声明该行的那张表去掉这一行后写回。全局行走 `updateEntryListFile`（改 Include 文件再 `refresh()`，与新增、编辑同一条路，同样不碰 `loader.create/update/remove`）；重载后该行仍在（补丁层又声明了同一个 id）就报 `mcp/invalid`，因为删除没有生效。preset 行走 `updatePresetRows`（经 `configEditor.edit`）。文件里没有这一行时拒绝（全局 `mcp/read-only`，preset `mcp/not-found`），什么都不写。行的连接配置不要求能启动——启动不了的行也必须能删。
- **顺带清掉的两样**：
  - 工具目录里这条连接的记录（`catalog.forget`，按连接身份删，连带指向它的行键）。目录按连接、不按行，所以别处声明同一连接的服务器也失去缓存，下次用到时自动重读；不推进目录代次，别的连接在途的发现照常有效。用户接受这一点（Q7）。
  - 闸门对这一行的内存拦截（`gate.forgetRow(rowId, 平面)`）。非 eager 模式下全局行在挂载前就被闸门按住，这个 hold 记在行 id 下，行被删后没有任何事件会去撤销它。不清理的话，同 id 重建后列表里是「旧的那条 + 新的那条」，切回 eager 时 `releaseGlobalHold` 会取到旧的那条，对已经被 Loader 丢弃的 Entry 调 `update`，拉起一个没人跟踪的 fiber/进程，而新行的 hold 反而没放行。`forgetRow` 只撤销该叶子 id 下属于该平面的 hold，不挂载任何东西。preset 侧若另一个预设声明了同叶子 id 的行，也会一并放行，但紧随其后的 `reconcile` 会经 `entry.update({disabled:true})` 重新按住，功能自洽。
- **为什么不放在 `reconcile` 里通用清理**：`createPresetMountReader.read()` 会跳过仍在激活的树（`presetId === undefined → continue`），而 `ownsTree` 对它返回 true；按「是否出现在活树里」清理会误删正在构建的 preset 行的 hold。所以由删除路径在写回成功后显式通知闸门。
- **会话里的工具不撤回**：已加载这台服务器的会话保留它的工具到会话结束（与禁用一致）；之后的 `resync` 让新请求的清单里不再有它。连接归池，最后一个 claim 释放时才关。
- **按行 id 存的设置一并清掉**（Q8）：描述、工具过滤规则、自动关闭覆盖三项在行删掉之后按顺序清空；任一失败不回滚删除（行已经不在了），横幅提示「已删除 MCP 服务器，但它原来的描述或规则没有清掉：原因」。清理放在删除之后，是为了不让同 id 后加的行继承旧设置。
- **被否决的做法**：弹窗确认（用户不要）；失败后给重试按钮（用户不要）；列表行加删除按钮（入口放编辑弹窗里）；用 Loader 补丁的删除语义（没有）；在 `reconcile` 里按活树清理 hold（会误删构建中的 preset 行）；删行时顺带撤回会话里已加载的工具（与禁用的行为不一致，也没有既有的撤销路径）。
- **落地备注（1.19.1、1.19.2）**：「删除」落在页脚最左靠两件事，缺一件就会退回紧挨「取消」——样式表要跟着脚本换新（插件热更新后页面不整页刷新；样式表标签自 1.19.1 起按「文件名 + 内容摘要」登记，在旧表位置换新），按钮行要占满页脚（宿主 `Modal` 页脚右对齐，按钮行按内容收缩时 `margin-right: auto` 无处可推；`.formActions` 自 1.19.2 起 `width: 100%`）。设计本身不变。
- 验证见 [testing.md](testing.md)。

### D67 JSON 配置示例：两个协议按钮直接填入完整空骨架（2026-12-20）

- **入口**：在 JSON 文本框前放两个按钮，名称直接使用 `stdio` 与 `streamable-http`。点击后完整替换当前 JSON，不做片段插入，也不增加单独的传输方式表单；这样用户能直接看到应填写的 `type` 值。
- **内容**：两个示例继续使用编辑器当前接受的扁平格式。stdio 展示 `type`、`command`、`args`、`env`、`cwd`；streamable-http 展示 `type`、`url`、`headers`。只有 `type` 填入真实协议值，其余字段为空或空对象，用户继续补齐后再保存或探测。
- **为什么只放两个**：用户只需要先解决「type 写什么、字段怎么排」的问题，两个协议各一个完整骨架足够；具体服务名、命令、URL、凭据不应被插件示例替用户猜测，也不应暗示可以直接连接。
- 验证见 [testing.md](testing.md)。
