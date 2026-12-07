---
description: "Manage MCP servers in DeepSeek Harness: load on demand, filter tools, and start no MCP process at boot by default"
kind: "plugin-readme"
---

# @huangsir/dsh-mcp-manager

[中文](<README.md>)

One place in DeepSeek Harness to manage MCP servers: a single roster for adding, editing and switching them; three loading modes that decide when a server enters the context; per-row tool filtering; and local servers that close themselves when nobody is using them. The UI follows the Host language (中文 / English).

## What it solves

The more MCP servers you configure, the worse two things get:

- the Host starts every server at boot, so start-up keeps getting slower;
- every server's tool definitions ride along with every request, so the context fills up fast.

This plugin separates the two questions: **when a server starts** comes from the loading mode, **which tools the model can see and call** comes from the row's checkboxes and policies. Under the default “Dynamic insert”, the Host starts no MCP server at boot — a server starts when a session uses it — and no declaration file is written.

## Install

```sh
npx @deepseek-ai/dsh plugin --profile web add github:Huangsir/dsh-mcp-manager
```

Restart the Host, then open **Settings → MCP management**. Requires DeepSeek Harness `>=0.1.7-alpha.1 <0.3.0`.

## Three-minute start

1. On the **Servers** tab, click “Add MCP server” and paste the server's connection JSON (the Claude Code shape works), then give it a name.
2. “Who uses it” defaults to **Global**, which reaches every session; or put it under an Agent preset so only that preset's sessions carry it.
3. Save. When a session needs it, the model calls `mcp_load` to load that server and its tools appear.
4. To change the loading mode or a policy, switch to the **Settings** tab.

## Screenshots

**Servers**: one roster for every MCP server; each row carries a switch, a tool count and a read-only description. Clicking anywhere on the row opens its editor.

![Servers tab](<docs/images/mcp-servers.png>)

**Settings**: the loading mode with its six facts, and the close policy below it.

![Settings tab](<docs/images/mcp-settings.png>)

**Editor**: JSON config, description, this row's own auto-close choice, and the tool checkboxes.

![Editor](<docs/images/mcp-editor.png>)

**Tool search, page size and the catalogue cache**: how much one call lists, names only, annotations, and the catalogue state.

![Tool search and catalogue](<docs/images/mcp-optimize.png>)

## The three loading modes

The **MCP loading mode** row at the top of the settings tab; **Dynamic insert** is the default. A pick is saved at once and applies to the next request.

| | Load all | Dynamic insert (default) | Lazy |
| --- | --- | --- | --- |
| When a server starts | At session start the Host starts and connects every enabled server | No server starts at session start; one starts when the model calls `mcp_load`, and one already running is reused | Same as Dynamic insert |
| How tools reach the model | Every tool of every server, with its real argument schema, in the tool list of every request | Only the tools this row's rules allow, registered in the current session (named `mcp__server__tool`) | No tool is registered; `mcp_load` returns a text listing (names, descriptions, schemas on request), which costs a few tokens |
| How the model calls one | By tool name; arguments are validated against the schema | Same | Through `mcp_call`, with arguments written from the listing and not validated before sending |
| Effect on the request cache | The tool list never changes, so the cache prefix is stable; the cost is every definition on every request | A load changes the tool list, so the cached prefix breaks once at the tool list, then stabilises again | The tool list never changes, so a load does not break the cache prefix |
| Per-row tool rules | Not applied: these connections do not pass through the plugin | Applied: an unchecked tool is neither registered nor callable | Applied: both the listing and the callable set contain only allowed tools |
| Auto-close | Not applicable: the Host owns the connections | Applies | Applies |

**Which to pick**: many tools and a tight context budget means Dynamic insert or Lazy; wanting every tool visible from the first request, whatever it costs, means Load all. Lazy pins the tool list completely, which suits long sessions that care about the request cache.

## Tools the model gets

| Tool | Available when | What it does |
| --- | --- | --- |
| `mcp_load` | Dynamic insert / Lazy | Starts a server for the current session and lists its tools. `query` loads only the matching tools, `tool` fetches one tool's full schema, `cursor` / `limit` page through a long listing |
| `mcp_unload` | Same | Releases this session's hold on a server; the server stops only when no other session holds it |
| `mcp_search` | “Enable tool search” is on (the default) | Finds MCP tools by keyword among the ones already discovered, returning names and a one-line description — no argument schemas in the context |
| `mcp_call` | Lazy | Forwards a call: the model writes arguments from the listing and the plugin sends the call to that server |

How many items one listing returns comes from “Items per listing” (10 by default, 1–50); a longer listing carries a `nextCursor` so the model can keep paging.

## Settings, item by item

| Group | Item | Default | What it does |
| --- | --- | --- | --- |
| MCP loading mode | Load all / Dynamic insert / Lazy | Dynamic insert | See the table above |
| Local server auto-close | When to close; Close after this many idle seconds | Idle timeout, 300 seconds | Only for on-demand local (stdio) servers |
| Tool search | Enable tool search (`mcp_search`) | On | Registers `mcp_search` |
| Tool search | Index uncached servers while searching | Off | A search may connect once to a server with no catalogue (at most 3 at a time, 8 seconds each) and record the result |
| Tool search | Items per listing | 10 (1–50) | How many tools `mcp_load` and `mcp_search` list per page |
| Loading and listing | List names and descriptions only | On | `mcp_load` omits argument schemas; when the model calls one tool it fetches that tool's full schema by name |
| Tool catalogue cache | Catalogue state, Refresh, Clear cache | — | See the next section |
| Annotations and safety | Show tool annotations | On | Carries the server's read-only / destructive / idempotent / open-world claims |
| Annotations and safety | Hide tools declared destructive | Off | Removes tools whose `destructiveHint` is true from the visible set, from the next load on |

While the page shows “Load all”, everything that mode cannot use is hidden outright: tool search, loading and listing, annotations and safety, the auto-close group, the row descriptions and the editor's tool checkboxes. Switching back to either other mode brings them back.

## Local server auto-close

It applies only to on-demand local (stdio) servers started by a command. Remote (HTTP / SSE) servers are not started on this machine and are not affected.

- **Idle timeout** (the default, 300 seconds): counted from the end of the last call; a server is never closed while a call is running.
- **After each call**: closes as soon as each call completes; the next call starts it again.
- **Keep running**: never closes on its own; it stops when the last session lets go.

One row can override it in its editor: with “Use the default” the seconds field shows the settings tab's number and follows it, but cannot be changed; with “Idle timeout” the row may take its own number. A server that was closed starts again on its next call, so that call is slower.

## Tool catalogue cache

Tool catalogues (names, descriptions, argument schemas) live in a local SQLite database at `<profile home>/cache/dsh-mcp-manager/<namespace>/catalog.sqlite` and survive a restart.

- Refresh reconnects **every** server and rewrites its catalogue, local stdio included; a local process runs only for that one listing and closes right after;
- The settings tab's server list re-reads its counts, so each row shows the number the refresh just read;
- HTTP / SSE catalogues also expire by the server-declared `ttlMs`; without one, refresh them by hand;
- The settings tab reports two totals only (“N server(s) cached / M tool(s)”), and Clear cache removes every record.

## Compatibility and limits

- **JSON shape**: the Claude Code one. `type` may be omitted (a `command` means stdio, a `url` means HTTP), and `{ "mcpServers": { … } }` wrappers are accepted. The editor parses and validates it; “Test connection” can connect once and read the tool catalogue before saving (testing saves nothing).
- **Tool rules apply to on-demand loading only**: a global row's tool pane is view-only — to filter tools, add the server under an Agent preset and check them there; everything is view-only under “Load all” too.
- **The global plane needs a writable Include of your own**: the plugin can create one (opening “Add MCP server” creates it, or click “Enable global”); when the composition only carries the Include the Host rewrites on every start, the global plane is closed.
- **Annotations are claims**: the MCP spec requires clients to treat them as untrusted, so they are shown as hints and never used for a safety decision.
- **Servers that never finish paging**: the plugin reads until it can confirm the end; when a server keeps paging without progress, the UI says the listing was not read whole.

## FAQ

- **Does anything start at boot?** Under Dynamic insert and Lazy, nothing: no process starts and no declaration is written. Under Load all the Host starts servers as the composition says.
- **How long does a loading-mode pick take?** The page switches at once and the write happens in the background; “Load all” takes effect once every server is started and connected (about 1.8 seconds on this machine), and the page does not wait for it.
- **Why is a server missing from the tool list?** Check whether it was loaded with `mcp_load`, whether its rules unchecked it, and whether “Hide tools declared destructive” removed it.
- **What if a save fails?** A failed loading-mode save says nothing: the page stays on the mode you picked and shows the stored one after a reload. Other rows on the settings tab say “Save failed”.

## Development

```sh
pnpm install
pnpm run typecheck
pnpm test
pnpm run build      # writes lib/index.mjs (host) and lib/client.js (browser) together
```

`lib/` is the built output committed to the repo; `pnpm run test:harness` runs compatibility tests against a real Host. Mechanics and history live in [AGENTS.md](<AGENTS.md>), [design decisions](<docs/design-decisions.md>), [testing records](<docs/testing.md>) and [the competitive landscape](<docs/competitive-landscape.md>).

## License

Apache License 2.0, see [LICENSE](<LICENSE>) and [NOTICE](<NOTICE>).
