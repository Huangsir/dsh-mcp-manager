# @huangsir/dsh-mcp-manager

[English](<README.en.md>)

- 让 MCP 服务器按需加载。避免一次性加载全部的 MCP 工具，减少上下文占用。
- 管理 Stdio MCP 服务器的生命周期，避免服务长期运行占用系统资源。

## 安装与更新

安装：

```sh
# desktop 版本
dsh plugin --profile desktop add github:Huangsir/dsh-mcp-manager

# web 版本
dsh plugin --profile web add github:Huangsir/dsh-mcp-manager
```

更新：

```sh
# desktop 版本
dsh plugin --profile desktop update @huangsir/dsh-mcp-manager

# web 版本
dsh plugin --profile web update @huangsir/dsh-mcp-manager
```

![服务器列表](<docs/images/mcp-servers.png>)

## 加载方式

| # | 全部加载 | 动态插入 | 延迟加载 |
| --- | --- | --- | --- |
| 连接时机 | dsh 启动时加载所有已启用的 Mcp Server | 按需加载 | 按需加载 |
| 模型调用 | 直接调用工具 | 加载后将该服务器的工具注册到当前会话（名称形如 `mcp__服务器__工具`），由 dsh 直接调用 | 通过 `mcp_call` 转发 |
| 上下文占用 | 携带全部工具定义 | 携带已加载的工具定义 | 按需读取工具清单与参数 |
| 请求缓存 | 工具列表固定 | 加载工具时，工具列表会变化 | 工具列表固定 |

## 检索模式

采用 **BM25 词法检索**，对工具的名称、标题和描述建立索引，不索引参数。检索计算在本地完成，不依赖向量或 embedding；`mcp_search` 与 `mcp_load(query)` 使用同一套匹配规则。

### 索引

查询和工具文本使用相同的切词规则。先用 NFKC 统一字符形式（如全角字母转半角），忽略大小写，按空白、标点和驼峰拆词：`readMcpToolsCache` → read / mcp / tools / cache。

| 语言 | 算法 | 例子 |
| --- | --- | --- |
| 英文 | 去除停用词（如 the、for），用 **Porter2** 提取词干，识别同一个词的不同形式 | `issues`、`issue` 的词干都是 `issu` |
| 中文 | 用 **Bigram + Trigram** 切出所有相邻的两字、三字片段，无需分词词典 | `搜索工具` → 搜索、索工、工具、搜索工、索工具 |

索引记录各词在工具文本中的出现次数和文本长度，供 BM25 计算相关度。

### 匹配

- **英文**：词干相同即命中，如 `issues` 匹配 `issue`；同时保留前缀匹配，至少三个字符的查询词可匹配工具词的开头，如 `git` 匹配 `github`。
- **中文**：片段完全相同才命中，如 `截图` 匹配「抓取网页并截图」，不匹配「保存图片」。
- 查询中的任一个词命中就返回，不要求全部命中；只有停用词或标点的查询不返回结果。

### 排序

使用 **BM25** 汇总各命中词的得分：在本次参与检索的工具中越少见的词，贡献越大（逆文档频率 IDF）；词频越高，得分越高，但增幅逐渐减小；通过文本长度归一化，避免长描述仅因词多而占优。名称、标题、描述的字段权重为 **4 : 2 : 1**。

`mcp_search` 将各服务器的候选工具一起评分，按相关度从高到低返回；同分时保留原顺序。

## Stdio Mcp Server 自动关闭

仅在「动态插入」和「延迟加载」模式下可用。

| 关闭方式 | 行为 |
| --- | --- |
| 空闲超时 | 调用结束后开始计时，到时关闭；新调用会重新计时 |
| 即用即停 | 每次调用结束后立即关闭，下次调用时重新启动 |
| 常驻 | 不自动关闭，最后一个会话不再使用时才停止 |

单个服务器可在编辑窗口中覆盖默认设置。关闭后，下一次调用会重新启动，因此该次调用会稍慢。

## 常见问题

**升级后仍是旧行为？**

重启 DeepSeek Harness。仅刷新网页，不能保证后台插件加载新版本。

## 许可

[Apache License 2.0](<LICENSE>) · [NOTICE](<NOTICE>)
