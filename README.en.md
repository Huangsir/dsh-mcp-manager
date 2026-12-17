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
| Request cache | Fixed tool list | Tool list changes when tools are loaded | Business tools stay out of the list; it changes once when the session first gains the resource tools and once when it loses the last |

### The server list in the system prompt

With on-demand loading the model does not start out knowing any tools—only which servers it may load. The system prompt lists server names only, one per line:

```
- jira
- youmi-assetsmgr
```

- Row descriptions are not written into the system prompt, keeping it compact; the accompanying guidance explicitly tells the model that upstream tools are not listed individually, to call `mcp_search` (when enabled) or `mcp_load` before falling back to a shell CLI or raw HTTP, to pass the user's original natural-language request directly, and to retry with different wording or inspect a likely server with `mcp_load` on a miss
- Row descriptions configured in the settings page are used exclusively by `mcp_search` and proactive registration (see [Server row descriptions](#server-row-descriptions)); `mcp_load(query)` does not read them

### Server resources

In **Dynamic insert** and **Lazy loading**, once a session has loaded a server with `mcp_load` (under **Dynamic insert**, when proactive registration picks its tools into the session as well), dsh's three shared resource tools are available in that session, taking the server name as the `server` argument:

| Tool | What it does |
| --- | --- |
| `list_mcp_resources` | Lists the resources the server offers |
| `list_mcp_resource_templates` | Lists the server's resource templates |
| `read_mcp_resource` | Reads a resource's contents by URI |

- They are the same tools as under **Load all**: one set shared by every server, however many are loaded. dsh's system prompt lists the server names the session can read
- Listing and reading both reach the server only when the model asks; no business tool call is needed first. A server without resource support is included too: its lists come back empty and a read fails with the error the server gives
- Resource requests use the same connection as tool calls: a local server stopped by auto-close is started again by a read, and a read in progress is not cut off by auto-close
- The session's registration goes away on `mcp_unload`, a lost connection, a loading-mode switch or the end of the session; another session still using that server is not affected
- When dsh does not provide its resource service, on-demand loading works as before without the three tools; the plugin registers no tool in their place

### Proactive registration

On by default. The model does not have to go looking for tools first: before each step, the plugin picks the tools that fit the recent conversation from the **cached catalogue**, locally, and hands them to the current session.

- **When it picks**: once when the session claims new messages, and once more when a step ends after one of its tools returned a result. The pick is synchronous, so it lands before that step fixes its tool list
- **How it picks**: the same matcher as [Search mode](#search-mode), over the text of the last 6 messages (user messages and tool results); the count follows **Items per listing**
- **Local catalogue only**: matching uses the last list read for the current connection configuration, including expired records. A server needs a recorded list to take part
- **Tools, instructions and resource tools in one step**: the picked tools are registered from the cached definitions, and the instructions the catalogue recorded for their server and dsh's three shared resource tools are offered in the same step. So the model can read the specification the instructions point at first (`read_mcp_resource`) and call a business tool afterwards; it can also skip the reading and call straight away — the plugin does not check
- **Connects on first use**: the server starts when the model actually calls a tool, or reads one of its resources, and the connection is shared by every session. Once connected, the plugin checks the registrations against what the server lists now: a tool the server no longer publishes is withdrawn, one it now describes differently is registered again from its current definition (from the next step on), and the unchanged ones stay as they are
- **Add-only**: a registered tool stays available in that session; `mcp_unload` removes it by hand

The setting is **Proactive registration**, in the **Tool search** group of the MCP settings page:

| Option | Behaviour |
| --- | --- |
| Off | Nothing is picked or suggested |
| Hints only | The matched tools are named in the context with a one-line description, not registered; the model still loads them with `mcp_load` |
| Auto-register (default) | Matches are registered immediately from the last recorded definitions when the catalogue records the server's instructions or confirms it has none. A missing instruction record prompts the model to load the tool |

Worth knowing:

- It applies only in **Dynamic insert**, and the settings page shows the row only under that mode
- A server has to be in the cache already (loaded, read automatically after its settings were saved, searched with indexing on, probed in its row editor, or reached by **Refresh**); picking never connects to a server
- Tools are registered from the cached definitions first. If the server changed a tool and the cache has not followed, a call made on the old definition may fail (and is refused when the tool was withdrawn); once connected, the plugin checks the registrations against what the server lists now, so the session works from the current definitions afterwards, with no reload needed. The same check runs each time the plugin starts the server again; see [Tool catalogue cache](#tool-catalogue-cache)
- There is no relevance threshold: a tool that shares any word with the recent conversation is picked, so an occasional useless one takes one of the per-step places
- A row's tool filter still applies: a tool its rules hide is never picked, and neither is a destructive tool while **Hide tools declared destructive** is on
- Loading hints appear in runtime context. Later hints list only tools whose server and tool pair has yet to appear in the session's retained hints. Disabling optional runtime context hides these hints

## Search mode

Tool search uses local **BM25 lexical search**—no vectors or embeddings. It indexes each tool's name, title, and description, but not its arguments. `mcp_search`, proactive registration, and `mcp_load(query)` share the same tokeniser and matching rules, except the first two also read each server row's description and trim HTTP(S) links in the query before matching.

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
- **URLs (`mcp_search` and proactive registration only)**: an HTTP(S) link contributes only its hostname without the final domain label and its path; scheme, credentials, port, query parameters, and fragment are ignored (single-label hostnames and IP addresses keep their host, unparseable links fall back to raw text, and the original message text is never altered). This stops domain suffixes like `.net` or URL metadata like `page-id` from pulling in unrelated tools, at the trade-off that terms appearing only in query parameters or fragments no longer match. `mcp_load(query)` keeps raw query text.

### Ranking

**BM25** combines the scores of all matched terms: rarer words among the tools being searched count more (inverse document frequency, IDF); higher term frequency increases the score with diminishing returns (term-frequency saturation); and length normalisation prevents longer descriptions from winning simply by containing more words. Field weights for name, title, and description are **4 : 2 : 1**.

`mcp_search` ranks candidate tools from all servers together from highest to lowest relevance; ties keep their original order.

### Server row descriptions

When `mcp_search` or proactive registration picks across servers, it also reads the description configured on each server row:

1. A row is selected if any token of its description matches the query (the server name itself is not read, and rows with no visible tools are skipped).
2. From a selected row's description, English words that the query itself does not match—and that match at least one visible tool name in that row under the rules above—become expansion terms (Chinese tokens are not extracted).
3. Each tool in that row scores its query BM25 score plus **0.5×** its expansion BM25 score on the same index over all candidate tools; expansion terms never cross into another row.

When no row description applies or yields an expansion term, results are identical to plain tool search. `mcp_load(query)` **does not** read row descriptions because its server is already named; load a tool found via a row description with `mcp_load({ server, tool })`.

## Tool catalogue cache

Proactive registration reads the local catalogue. `mcp_search` can connect to refresh expired lists. With search indexing enabled, it also tries servers without a recorded list.

After a configuration is saved, the background read is skipped if the same configuration has a usable record from the past ten minutes. The plugin updates the catalogue when it reads the list on a new connection or after `tools/list_changed`. An identical, usable record from the past ten minutes can be kept. A session that reuses a connection uses the list already in memory.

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
