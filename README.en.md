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

### Proactive registration

On by default. The model does not have to go looking for tools first: before each step, the plugin picks the tools that fit the recent conversation from the **cached catalogue**, locally, and hands them to the current session.

- **When it picks**: once when the session claims new messages, and once more when a step ends after one of its tools returned a result. The pick is synchronous, so it lands before that step fixes its tool list
- **How it picks**: the same matcher as [Search mode](#search-mode), over the text of the last 6 messages (user messages and tool results); the count follows **Items per listing**
- **No network, no server started**: it reads the tool catalogue cache only. A server the cache holds nothing fresh for is left out of that step
- **Connects on first use**: the picked tools are registered from the cached definitions; the server starts when the model actually calls one, and the connection is shared by every session. Once connected, the plugin checks the registrations against what the server lists now: a tool the server no longer publishes is withdrawn, one it now describes differently is registered again from its current definition (from the next step on), and the unchanged ones stay as they are
- **Add-only**: a registered tool stays available in that session; `mcp_unload` removes it by hand

The setting is **Proactive registration**, in the **Tool search** group of the MCP settings page:

| Option | Behaviour |
| --- | --- |
| Off | Nothing is picked or suggested |
| Hints only | The matched tools are named in the context with a one-line description, not registered; the model still loads them with `mcp_load` |
| Auto-register (default) | The matched tools are registered for the current session at once and can be called right away |

Worth knowing:

- It applies only in **Dynamic insert**, and the settings page shows the row only under that mode
- A server has to be in the cache already (loaded, read automatically after its settings were saved, searched with indexing on, probed in its row editor, or reached by **Refresh**); picking never connects to a server
- Tools are registered from the cached definitions first. If the server changed a tool and the cache has not followed, a call made on the old definition may fail (and is refused when the tool was withdrawn); once connected, the plugin checks the registrations against what the server lists now, so the session works from the current definitions afterwards, with no reload needed. The same check runs each time the plugin starts the server again; see [Tool catalogue cache](#tool-catalogue-cache)
- There is no relevance threshold: a tool that shares any word with the recent conversation is picked, so an occasional useless one takes one of the per-step places
- A row's tool filter still applies: a tool its rules hide is never picked, and neither is a destructive tool while **Hide tools declared destructive** is on
- **Hints only** delivers the hint as runtime context, and the hint text is never itself treated as a cue. If the harness is set to leave out optional runtime context, the hint is left out with it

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

## Tool catalogue cache

Proactive registration and `mcp_search` read the cached tool catalogue only; they never connect to a server to look up tools. The catalogue is filled from these places:

- **Read automatically after saving**: when a server is added, or its name or connection settings are changed in the editor, the plugin reads the tool list once in the background after the save and stores it in the catalogue. Neither the save nor the closing of the editor waits for it. If the catalogue already holds a record for the same settings, written less than ten minutes ago (an empty list of 0 tools included), nothing is read. On success the tool count on that roster row and the catalogue summary in the **Settings** tab are updated, with no extra notice; only a failure is shown, as "Saved, but the tool list could not be read: …", and only for the latest save. If the original settings could not be read when the editor opened, the row counts as changed
- **Refreshed for that one server whenever the plugin starts it**: when the plugin starts an on-demand server (including a restart after an idle close), it updates that server's catalogue record from the list it already read at start-up, with no extra connection. Every session that has the server loaded is checked against what the server lists now: a tool the server no longer publishes is withdrawn, one it now describes differently is registered again from its current definition (from the next step on), and a session that loaded the whole server also gains newly added tools. If the start-up fails, the catalogue and the registered tools stay as they were, and that call fails as usual
- **Other sources**: a `mcp_load`, a search with indexing on, a probe in the row editor, or **Refresh**

**Each server (per connection settings) is refreshed automatically at most once in ten minutes.** Every automatic write above counts, so consecutive calls under **After each call** no longer rewrite the whole catalogue each time. A record the server itself declared expired (an HTTP server's own TTL) is refreshed first, as before. **Refresh**, **test the connection** in the editor, and clearing the cache are not held back: those are done whenever you ask. During those ten minutes the session still gets the tools the server lists now; only the catalogue record (and what `mcp_search` sees) may lag a little.

Under **Load all** the read after saving happens the same way. Servers that dsh itself starts in that mode are not the plugin's to manage, so they are not refreshed at start-up.

## Stdio MCP server auto-close

Available only in **Dynamic insert** and **Lazy** modes.

| Close policy | Behaviour |
| --- | --- |
| Idle timeout | Starts timing after a call finishes and closes the server when the timeout expires; a new call resets the timer |
| After each call | Closes immediately after each call finishes and restarts on the next call |
| Keep running | Does not close automatically; stops only when the last session stops using it |

Individual servers can override the default setting in their editor. Once closed, the next call restarts the server, so that call will be slightly slower. On that restart the plugin refreshes the catalogue from what the server lists now and checks every session that has it loaded (see [Tool catalogue cache](#tool-catalogue-cache)).

## FAQ

**Still seeing the old behaviour after updating?**

Restart DeepSeek Harness. Simply refreshing the web page does not guarantee that the background plugin loads the new version.

## License

[Apache License 2.0](<LICENSE>) · [NOTICE](<NOTICE>)
