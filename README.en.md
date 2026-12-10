# dsh-mcp-manager

[中文](<README.md>)

- Load MCP servers on demand. Avoid loading all MCP tools at once and reduce context usage.
- Manage the lifecycle of Stdio MCP servers so idle processes do not keep consuming system resources.

## Install and update

Install:

```sh
# desktop
dsh plugin --profile desktop add github:Huangsir/dsh-mcp-manager

# web
dsh plugin --profile web add github:Huangsir/dsh-mcp-manager
```

Update:

```sh
# desktop
dsh plugin --profile desktop update dsh-mcp-manager

# web
dsh plugin --profile web update dsh-mcp-manager
```

![Server list](<docs/images/mcp-servers.png>)

## Loading modes

| # | Load all | Dynamic insert | Lazy |
| --- | --- | --- | --- |
| Connection timing | Loads all enabled MCP servers when dsh starts | On demand | On demand |
| Model invocation | Calls tools directly | Registers the server's tools in the current session after loading (named `mcp__server__tool`), called directly by dsh | Forwarded through `mcp_call` |
| Context usage | Carries all tool definitions | Carries loaded tool definitions | Reads tool listings and argument schemas on demand |
| Request cache | Fixed tool list | Tool list changes when tools are loaded | Fixed tool list |

### The server list in the system prompt

With on-demand loading the model does not start out knowing any tools—only which servers it may load. Each server takes one line in the system prompt:

```
- jira — Jira issues: search, read, create
```

- A line is the server name plus one sentence of description from that row in the settings page, truncated at **80 characters**
- The whole section is capped at **900 characters**; past that, the remaining servers keep only their names
- The description feeds this section only, never search: `mcp_search` indexes each tool's own name, title, and description

## Search mode

Tool search uses local **BM25 lexical search**—no vectors or embeddings. It indexes each tool's name, title, and description, but not its arguments. `mcp_search` and `mcp_load(query)` share the same matcher.

### Indexing

Queries and tool text use the same tokenisation rules: NFKC normalisation (such as converting full-width characters to half-width), case folding, and splitting on whitespace, punctuation, and camelCase (`readMcpToolsCache` → read / mcp / tools / cache).

| Language | Algorithm | Example |
| --- | --- | --- |
| English | Drops stop words (such as `the`, `for`), then applies **Porter2** stemming to fold different forms of the same word | `issues` and `issue` both stem to `issu` |
| Chinese | Emits **Bigram + Trigram** fragments of each run of Han characters, with no dictionary | `搜索工具` → 搜索 / 索工 / 工具 / 搜索工 / 索工具 |

The index records each term's frequency in the tool text and the text length for BM25 relevance scoring.

### Matching

- **English**: equal stems match (for example, `issues` matches `issue`); prefix matching is also kept, where a query word of at least three characters matches the start of a tool word (for example, `git` matches `github`).
- **Chinese**: fragments must be identical, so characters must be adjacent (for example, `截图` matches "抓取网页并截图", not "保存图片").
- Any single query word matching is enough—not all terms need to match; a query containing only stop words or punctuation matches nothing.

### Ranking

**BM25** combines the scores of all matched terms: rarer words among the tools being searched count more (inverse document frequency, IDF); higher term frequency increases the score with diminishing returns (term-frequency saturation); and length normalisation prevents longer descriptions from winning simply by containing more words. Field weights for name, title, and description are **4 : 2 : 1**.

`mcp_search` ranks candidate tools from all servers together from highest to lowest relevance; ties keep their original order.

## Stdio MCP server auto-close

Available only in **Dynamic insert** and **Lazy** modes.

| Close policy | Behaviour |
| --- | --- |
| Idle timeout | Starts timing after a call finishes and closes the server when the timeout expires; a new call resets the timer |
| After each call | Closes immediately after each call finishes and restarts on the next call |
| Keep running | Does not close automatically; stops only when the last session stops using it |

Individual servers can override the default setting in their editor. Once closed, the next call restarts the server, so that call will be slightly slower.

## FAQ

**Still seeing the old behaviour after updating?**

Restart DeepSeek Harness. Simply refreshing the web page does not guarantee that the background plugin loads the new version.

## License

[Apache License 2.0](<LICENSE>) · [NOTICE](<NOTICE>)
