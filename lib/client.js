window.__ModuleLoader__.load({
	id: "dsh-mcp-manager",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let _deepseek_ai_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		let react_jsx_runtime = require("react/jsx-runtime");
		let _deepseek_ai_dsh_client_store = require("@deepseek-ai/dsh-client-store");
		//#region node_modules/@deepseek-ai/dsh-agent-preset-registry/lib/types/display.js
		/**
		* Display resolution for roster presets, shared by every surface that renders
		* preset names: shipped presets resolve through locale dictionary keys, and
		* user-authored metadata is never translated. A pure fold with no imports, so
		* browser bundles inline it and the Host uses the same single home for which
		* shipped id carries which copy key.
		* @module @deepseek-ai/dsh-agent-preset-registry/display
		*/
		const BUILT_IN_PRESET_KEYS = {
			standard: {
				name: "presetStandardName",
				description: "presetStandardDescription"
			},
			ptc: {
				name: "presetPtcName",
				description: "presetPtcDescription"
			},
			minimal: {
				name: "presetMinimalName",
				description: "presetMinimalDescription"
			},
			cordis: {
				name: "presetCordisName",
				description: "presetCordisDescription"
			}
		};
		/**
		* Whether a roster row is one of the shipped presets whose copy the dictionaries carry.
		* A shipped preset publishes no `name`; a declaration that names itself owns its copy.
		* @param preset - roster row.
		* @returns true for a shipped preset id without a published name.
		*/
		function isBuiltInPreset(preset) {
			return preset.name === void 0 && BUILT_IN_PRESET_KEYS[preset.id] !== void 0;
		}
		/**
		* Resolve preset display copy without making user-authored metadata translatable.
		* @param preset - roster row whose copy is being rendered.
		* @param t - active locale lookup covering {@link BuiltInPresetCopyKey}.
		* @returns localized copy for a known shipped preset, otherwise declaration metadata.
		*/
		function presetDisplayText(preset, t) {
			const keys = isBuiltInPreset(preset) ? BUILT_IN_PRESET_KEYS[preset.id] : void 0;
			if (keys !== void 0) return {
				name: t(keys.name),
				description: t(keys.description)
			};
			return {
				name: preset.name ?? preset.id,
				...preset.description === void 0 ? {} : { description: preset.description }
			};
		}
		//#endregion
		//#region src/client/preset-name.ts
		/** Agent names use the same render-time resolver and dictionary as the Host session picker. */
		/**
		* Resolve shipped copy for the current language without translating authored names.
		* Missing Host dictionaries fall back to the raw id, never a locale key.
		* @param preset - original declaration metadata, with an absent name kept absent.
		* @param translate - live lookup bound to settings.agentPreset.
		* @returns the current display name.
		*/
		function mcpPresetName(preset, translate) {
			let missing = false;
			const display = presetDisplayText(preset, (key) => {
				const value = translate(key);
				if (value === key && key.endsWith("Name")) missing = true;
				return value;
			});
			return missing ? preset.name ?? preset.id : display.name;
		}
		//#endregion
		//#region src/mcp-lifecycle.ts
		/** Every mode a user can choose, in the order the settings page shows them. */
		const MCP_LIFECYCLE_MODES = [
			"idle",
			"per-call",
			"keep-alive"
		];
		/** What every stdio row does until the user says otherwise. */
		const MCP_LIFECYCLE_DEFAULTS = {
			mode: "idle",
			idleTimeoutSec: 300
		};
		const isRecord$2 = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
		/**
		* Read one policy out of a hand-editable value.
		* @param value - the stored policy, or anything a typo may have left behind.
		* @param fallback - the policy an unusable field is taken from.
		* @returns the policy with every field usable.
		*/
		function policyOf(value, fallback) {
			const entry = isRecord$2(value) ? value : {};
			const mode = entry.mode;
			const timeout = entry.idleTimeoutSec;
			return {
				mode: MCP_LIFECYCLE_MODES.includes(mode) ? mode : fallback.mode,
				idleTimeoutSec: typeof timeout === "number" && Number.isInteger(timeout) && timeout >= 1 ? timeout : fallback.idleTimeoutSec
			};
		}
		/**
		* Read the `lifecycle` settings field.
		*
		* A missing or malformed default is the built-in one. An override that is not
		* an object is no override; one that names only a mode takes the default's
		* timeout, so switching a row to `idle` keeps the number the user already chose.
		* @param value - the field as stored, or undefined when nothing was stored.
		* @returns the default policy and the overrides that are usable.
		*/
		function parseMcpLifecycle(value) {
			const field = isRecord$2(value) ? value : {};
			const stdio = policyOf(field.stdio, MCP_LIFECYCLE_DEFAULTS);
			const overrides = {};
			const stored = isRecord$2(field.overrides) ? field.overrides : {};
			for (const [rowKey, entry] of Object.entries(stored)) {
				if (!isRecord$2(entry)) continue;
				overrides[rowKey] = policyOf(entry, stdio);
			}
			return {
				stdio,
				overrides
			};
		}
		/**
		* The `lifecycle` field with one field of the default policy changed.
		*
		* A read-modify-write over whatever is stored: every other field, including
		* one this build does not read, is carried over as it is.
		* @param stored - the field as the settings snapshot reports it.
		* @param change - the default-policy field or fields the user changed.
		* @returns the whole field to store.
		*/
		function withLifecycleDefault(stored, change) {
			const field = isRecord$2(stored) ? stored : {};
			return {
				...field,
				stdio: {
					...policyOf(field.stdio, MCP_LIFECYCLE_DEFAULTS),
					...change
				}
			};
		}
		/**
		* The `lifecycle` field with one row's override replaced.
		* @param stored - the field as the settings snapshot reports it.
		* @param rowKey - the settings key of the row (`global:<id>` or
		*   `preset:<preset>:<id>`).
		* @param override - the row's own policy, or undefined to make the row follow
		*   the default again.
		* @returns the whole field to store.
		*/
		function withLifecycleOverride(stored, rowKey, override) {
			const field = isRecord$2(stored) ? stored : {};
			const overrides = isRecord$2(field.overrides) ? { ...field.overrides } : {};
			if (override === void 0) Reflect.deleteProperty(overrides, rowKey);
			else overrides[rowKey] = { ...override };
			return {
				...field,
				overrides
			};
		}
		//#endregion
		//#region src/mcp-tool-filter.ts
		/**
		* Tool-level filters for on-demand MCP servers.
		*
		* A server that publishes fifty tools but is used for three of them pays for
		* all fifty input schemas every time the session loads it. One row's rules live
		* in the `context-injection` settings namespace under `mcpTools`, keyed as
		* `mcpRowKey`, and decide which of a server's discovered tools reach the model
		* at load time:
		*
		* - a plain entry keeps matching tools, so a row with at least one plain entry
		*   is an allow list and everything else is hidden;
		* - a `!`-prefixed entry drops matching tools, so a row with only `!` entries
		*   is a deny list and everything else survives;
		* - `*` matches any run of characters and `?` matches exactly one.
		*
		* Filtering happens where the tools are discovered and again where they are
		* called, so a hidden tool is neither advertised nor callable. The settings
		* document is a user-editable file: an absent, empty, or unparsable rule set
		* filters nothing, because a typo must not silently hide a server.
		*
		* @module dsh-mcp-manager/mcp-tool-filter
		*/
		/** Marker that turns one rule entry into an exclusion. */
		const EXCLUSION_PREFIX = "!";
		/**
		* Read one row's stored rules as trimmed entries.
		*
		* The value arrives from a durable settings document, so every malformed entry
		* is skipped rather than raised: a rule set that parses to nothing filters
		* nothing. A bare string is accepted as a one-entry list because the document is
		* hand-edited.
		*
		* @param value - the stored rule value for one row, of any shape.
		* @returns the non-blank entries in their stored order, with their markers.
		*/
		function toolRuleEntries(value) {
			const entries = typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
			const text = [];
			for (const entry of entries) {
				if (typeof entry !== "string") continue;
				const trimmed = entry.trim();
				if (trimmed !== "") text.push(trimmed);
			}
			return text;
		}
		/**
		* Compile one row's stored rules into patterns.
		* @param value - the stored rule value for one row, of any shape.
		* @returns the patterns to keep and the patterns to drop.
		*/
		function parseMcpToolFilter(value) {
			const keep = [];
			const drop = [];
			for (const entry of toolRuleEntries(value)) {
				if (entry.startsWith(EXCLUSION_PREFIX)) {
					const pattern = entry.slice(1).trim();
					if (pattern !== "") drop.push(compilePattern(pattern));
					continue;
				}
				keep.push(compilePattern(entry));
			}
			return {
				keep,
				drop
			};
		}
		/**
		* Whether one tool name survives a filter.
		* @param filter - the row's parsed rules.
		* @param name - the server's own tool name.
		* @returns true when an exclusion does not match and either no allow pattern
		* exists or one matches.
		*/
		function admits(filter, name) {
			if (filter.drop.some((pattern) => pattern.test(name))) return false;
			return filter.keep.length === 0 || filter.keep.some((pattern) => pattern.test(name));
		}
		/**
		* Compile one entry into an anchored pattern.
		*
		* Every regular-expression metacharacter except the two wildcards is escaped,
		* so a rule matches tool names literally apart from `*` and `?`.
		*
		* @param pattern - one trimmed rule entry without its exclusion marker.
		* @returns an anchored, case-sensitive pattern.
		*/
		function compilePattern(pattern) {
			const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&");
			return new RegExp(`^${escaped.replaceAll("*", ".*").replaceAll("?", ".")}$`);
		}
		//#endregion
		//#region src/client/config-issues.ts
		/**
		* Fill one `{name}`-style placeholder.
		* @param template - localized text carrying the placeholder.
		* @param values - placeholder name to replacement text.
		* @returns the filled text, or the template when it carries no placeholder.
		*/
		function fill(template, values) {
			let text = template;
			for (const [key, value] of Object.entries(values)) text = text.replace(`{${key}}`, value);
			return text;
		}
		/**
		* One gap, in the reader's language.
		* @param issue - the gap, as the Host reported it.
		* @param t - this section's dictionary lookup.
		* @returns the localized sentence for that kind.
		*/
		function describeIssue(issue, t) {
			const names = issue.names ?? [];
			switch (issue.kind) {
				case "missing-command": return t("mcp.issue.missingCommand");
				case "missing-url": return t("mcp.issue.missingUrl");
				case "unsupported-config": return t("mcp.issue.unsupportedConfig");
				case "unreachable-variable": return fill(t("mcp.issue.unreachableVariable"), { names: names.join(", ") });
				case "empty-credential": return fill(t("mcp.issue.emptyCredential"), { name: names[0] ?? "" });
				default: return issue.reason;
			}
		}
		/**
		* Render every gap of one row as one line, for a tooltip or a save error.
		* @param issues - the gaps `diagnoseRowConfig` / `diagnoseMcpSpec` reported.
		* @param t - this section's dictionary lookup.
		* @returns the localized reasons joined for display.
		*/
		function formatMcpConfigIssues(issues, t) {
			return issues.map((issue) => describeIssue(issue, t)).join("; ");
		}
		//#endregion
		//#region src/client/failure-reason.ts
		/**
		* Extract the most specific reason from a failed Remote or host call.
		*
		* A Host failure carries a generic message plus, when it has one, the reason
		* that actually says what happened (`spawn uvx ENOENT`, a refused connection).
		* Callers that frame their own error sentence pick `.reason` over `.message`.
		* @param cause - whatever the call rejected with.
		* @returns the non-empty `.reason` when present, else the Error message or stringified cause.
		*/
		function failureReason(cause) {
			const reason = cause?.reason;
			if (typeof reason === "string" && reason !== "") return reason;
			return cause instanceof Error ? cause.message : String(cause);
		}
		//#endregion
		//#region src/mcp-config.ts
		/**
		* MCP config authoring helpers: convert the settings form's JSON spec
		* (Claude Code-style `type`/`command`/`args`) into the `mcp-client` Config
		* shape, and back, so the roster and the edit form share one form. The spec is
		* validated strictly — a malformed or unknown-transport spec is refused before
		* it reaches a composition file.
		* @module dsh-mcp-manager/mcp-config
		*/
		/** mcp-client `serverName` namespace pattern (`mcp__<serverName>__<rawName>`). */
		const MCP_SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
		/**
		* Validate a server-name string.
		* @param serverName - candidate server namespace.
		* @returns the value when valid.
		* @throws when it does not match the mcp-client namespace pattern.
		*/
		function assertServerName(serverName) {
			if (!MCP_SERVER_NAME_PATTERN.test(serverName)) throw new Error(`MCP serverName must match ${String(MCP_SERVER_NAME_PATTERN)}`);
			return serverName;
		}
		/**
		* Convert a form spec + identity into the mcp-client entry config.
		* @param spec - the user-supplied JSON spec.
		* @param serverName - the server namespace (unique per entry).
		* @returns the mcp-client connection config shape. Display descriptions stay in
		* the `context-injection` settings namespace and are not written to MCP rows.
		* @throws when the spec is malformed or the transport fragment is incomplete.
		*/
		function mcpEntryConfig(spec, serverName) {
			assertServerName(serverName);
			switch (spec.type) {
				case "stdio": {
					const command = spec.command;
					if (typeof command !== "string" || command.length === 0) throw new Error("MCP stdio spec requires a command string");
					return {
						transport: "stdio",
						serverName,
						command,
						args: [...spec.args ?? []],
						env: { ...spec.env },
						cwd: spec.cwd ?? ""
					};
				}
				case "http":
				case "sse":
				case "streamable-http": {
					const url = spec.url;
					if (typeof url !== "string" || url.length === 0) throw new Error("MCP http spec requires a url");
					return {
						transport: "streamable-http",
						serverName,
						url,
						headers: { ...spec.headers }
					};
				}
				default: throw new Error(`Unknown MCP transport type: ${String(spec.type)}`);
			}
		}
		//#endregion
		//#region src/mcp-spec.ts
		/** True for a decoded JSON object (not null, not an array). */
		function isRecord$1(value) {
			return value !== null && typeof value === "object" && !Array.isArray(value);
		}
		/**
		* Read one server object (Claude-shaped, `spec` fields at the top level) into
		* the normalized spec. A missing `type` is inferred: `command` means stdio and
		* `url` means streamable HTTP, matching what Claude Code writes.
		* @param candidate - one decoded server entry.
		* @param invalid - message used for a malformed or unknown-transport entry.
		* @returns the normalized transport spec.
		* @throws when the entry declares an unsupported transport or lacks its
		* required field.
		*/
		function specFromObject(candidate, invalid) {
			const declared = candidate.type;
			const type = declared === void 0 ? typeof candidate.command === "string" ? "stdio" : typeof candidate.url === "string" ? "streamable-http" : void 0 : declared;
			if (type === "stdio") {
				const command = candidate.command;
				if (typeof command !== "string" || command.trim() === "") throw new Error(invalid);
				const args = Array.isArray(candidate.args) ? candidate.args.map(String) : void 0;
				const env = isRecord$1(candidate.env) ? Object.fromEntries(Object.entries(candidate.env).map(([k, v]) => [k, String(v)])) : void 0;
				const cwd = typeof candidate.cwd === "string" ? candidate.cwd : void 0;
				return {
					type: "stdio",
					command,
					...args === void 0 ? {} : { args },
					...env === void 0 ? {} : { env },
					...cwd === void 0 ? {} : { cwd }
				};
			}
			if (type === "streamable-http" || type === "http" || type === "sse") {
				const url = candidate.url;
				if (typeof url !== "string" || url.trim() === "") throw new Error(invalid);
				const headers = isRecord$1(candidate.headers) ? Object.fromEntries(Object.entries(candidate.headers).map(([k, v]) => [k, String(v)])) : void 0;
				return {
					type,
					url,
					...headers === void 0 ? {} : { headers }
				};
			}
			throw new Error(invalid);
		}
		/**
		* Which transport one decoded server object declares, without asserting that it
		* is complete: a missing `type` is inferred from `command`/`url`, exactly as
		* {@link specFromObject} does. Callers use it to decide which field a partial
		* object is about — the credentials editor edits the object the user typed into
		* the JSON box, which may be neither valid nor finished yet.
		* @param candidate - one decoded server entry.
		* @returns the transport kind, or undefined when the entry names none.
		*/
		function transportKindOf(candidate) {
			const declared = candidate.type;
			if (declared === "stdio") return "stdio";
			if (declared === "streamable-http" || declared === "http" || declared === "sse") return "http";
			if (declared !== void 0) return void 0;
			if (typeof candidate.command === "string") return "stdio";
			return typeof candidate.url === "string" ? "http" : void 0;
		}
		/**
		* Parse an MCP connection document. Accepts a flat spec, a single-entry named
		* map (`{ "<name>": { command|url } }`), or a Claude `mcpServers` wrapper; a
		* name carried in the JSON is returned so a caller can fill an empty title.
		* @param text - raw JSON text.
		* @param invalid - message used for malformed JSON or an unrecognized shape.
		* @returns the normalized spec and the entry's own name when it declared one.
		* @throws when the text is not JSON or does not describe exactly one server.
		*/
		function parseSpecText(text, invalid) {
			let value;
			try {
				value = JSON.parse(text);
			} catch {
				throw new Error(invalid);
			}
			return parseSpecValue(value, invalid);
		}
		/**
		* Parse one decoded MCP connection document; the JSON-text entry point above
		* and the file scanner share this so both accept the same shapes.
		* @param value - decoded JSON value.
		* @param invalid - message used for an unrecognized shape.
		* @returns the normalized spec and the entry's own name when it declared one.
		* @throws when the value does not describe exactly one server.
		*/
		function parseSpecValue(value, invalid) {
			if (!isRecord$1(value)) throw new Error(invalid);
			let root = value;
			if (isRecord$1(root.mcpServers)) root = root.mcpServers;
			let serverName;
			if (root.type === void 0 && root.command === void 0 && root.url === void 0) {
				const pairs = Object.entries(root);
				if (pairs.length !== 1) throw new Error(invalid);
				const [name, entry] = pairs[0];
				if (!isRecord$1(entry)) throw new Error(invalid);
				serverName = name;
				root = entry;
			}
			return {
				spec: specFromObject(root, invalid),
				...serverName === void 0 ? {} : { serverName }
			};
		}
		/**
		* Flatten a spec into a Claude-shaped object (`spec` fields at the top level),
		* the inverse of {@link specFromObject} for display and round-tripping.
		* @param spec - normalized transport spec.
		* @returns the Claude-shaped object.
		*/
		function flattenSpec(spec) {
			if (spec.type === "stdio") return {
				type: "stdio",
				command: spec.command,
				...spec.args === void 0 ? {} : { args: spec.args },
				...spec.env === void 0 ? {} : { env: spec.env },
				...spec.cwd === void 0 ? {} : { cwd: spec.cwd }
			};
			return {
				type: spec.type,
				url: spec.url,
				...spec.headers === void 0 ? {} : { headers: spec.headers }
			};
		}
		/**
		* Derive a server namespace from a launch command, used when an imported entry
		* declares no name of its own. Strips the scope, the `-mcp`/`-server` suffixes,
		* and any version, so `@upstash/context7-mcp` reads as `context7` and
		* `alibabacloud-devops-mcp-server` reads as `alibabacloud-devops`.
		* @param command - the stdio command or first package argument.
		* @returns a namespace candidate, or an empty string when nothing survives.
		*/
		function serverNameFromCommand(command) {
			return programName(command).replace(/^@[^/]+\//, "").replace(/-mcp(-server)?$/, "").replace(/-server$/, "").replace(/@[^@]*$/, "").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
		}
		/** A command's own program, without its path or script extension. */
		function programName(command) {
			return (command.split(/[\\/]/).at(-1) ?? command).replace(/\.(cmd|exe|ps1|js|mjs|cjs|py)$/i, "");
		}
		/**
		* Programs that only ever launch another program.
		*
		* A row whose command is one of them and that carries no package argument is
		* unfinished — `npx` alone is not a server called `npx`, and naming one after
		* its launcher would put a wrong name in the roster and the system prompt.
		*/
		const PACKAGE_RUNNERS = /* @__PURE__ */ new Set([
			"bun",
			"bunx",
			"deno",
			"dnx",
			"node",
			"npm",
			"npx",
			"pipx",
			"pnpm",
			"pnpx",
			"python",
			"python3",
			"uv",
			"uvx",
			"yarn"
		]);
		/** Host labels that name a role rather than a product, so a URL's own name skips them. */
		const GENERIC_HOST_LABELS = /* @__PURE__ */ new Set([
			"mcp",
			"www",
			"api",
			"server",
			"sse",
			"http",
			"https"
		]);
		/**
		* The name a spec implies when the document it came from declared none.
		*
		* A stdio row is named after the package it launches (`npx -y
		* @upstash/context7-mcp` → `context7`), an HTTP row after the most specific label
		* of the host it calls (`https://mcp.yunxiao.com/mcp` → `yunxiao`). Nothing is
		* derived where nothing names a server: an address is not a name, and neither is
		* a launcher waiting for its package.
		* @param spec - the parsed transport spec.
		* @returns a namespace candidate, or an empty string when nothing usable is left.
		*/
		function serverNameFromSpec(spec) {
			if (spec.type === "stdio") {
				const pkg = (spec.args ?? []).find((argument) => !argument.startsWith("-"));
				if (pkg !== void 0) return serverNameFromCommand(pkg);
				return PACKAGE_RUNNERS.has(programName(spec.command)) ? "" : serverNameFromCommand(spec.command);
			}
			let host;
			try {
				host = new URL(spec.url).hostname;
			} catch {
				return "";
			}
			if (host === "" || /^[\d.]+$/.test(host)) return "";
			const labels = host.split(".").filter((label) => label !== "");
			return serverNameFromCommand(labels.find((part) => !GENERIC_HOST_LABELS.has(part)) ?? labels[0] ?? "");
		}
		//#endregion
		//#region src/mcp-variable-refs.ts
		/**
		* The placeholders an MCP config may reference, and how to spot them.
		*
		* Kept apart from the diagnostics module on purpose: this file never touches
		* `process.env`, so it can be bundled into the browser half. The editor needs
		* the same rules — to warn about a `${env:NAME}` while the Host is the only side
		* that can say whether it resolves — and the browser has no environment at all.
		*
		* @module dsh-mcp-manager/mcp-variable-refs
		*/
		/**
		* Placeholder syntax this plugin understands: `${env:NAME}`.
		*
		* The same spelling `dsh-resource-manager` resolves before it hands rows over.
		* It is reused here rather than invented a second time, so a row authored for
		* either surface means the same thing.
		*/
		const MCP_ENV_REFERENCE = /\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g;
		/** Credential-shaped keys whose blank value means "not configured yet". */
		const CREDENTIAL_KEY = /token|secret|password|passwd|api[_-]?key|apikey|auth|credential|cookie/i;
		/** True for a non-empty string. */
		function isFilled(value) {
			return typeof value === "string" && value.trim() !== "";
		}
		/**
		* Collect the unset variables a value references.
		* @param value - one string from a config or spec.
		* @param env - environment to resolve against.
		* @param missing - sink collecting unresolved names.
		*/
		function collectMissingReferences(value, env, missing) {
			for (const match of value.matchAll(MCP_ENV_REFERENCE)) {
				const name = match[1];
				if (name !== void 0 && !(env[name] ?? "").trim()) missing.add(name);
			}
		}
		/**
		* Every string an MCP spec or row config may carry a reference in.
		*
		* Env and header VALUES are included, not just the transport fields: the
		* documented way to keep a credential out of the config is
		* `"env": { "TOKEN": "${env:TOKEN}" }`, so the reference lives there.
		* @param spec - a parsed spec, or a normalized `mcp-client` config.
		* @returns the strings to scan, in no particular order.
		*/
		function specStrings(spec) {
			if (spec === null || typeof spec !== "object" || Array.isArray(spec)) return [];
			const record = spec;
			const strings = [];
			for (const key of [
				"command",
				"url",
				"cwd"
			]) if (typeof record[key] === "string") strings.push(record[key]);
			if (Array.isArray(record.args)) {
				for (const arg of record.args) if (typeof arg === "string") strings.push(arg);
			}
			for (const field of ["env", "headers"]) {
				const map = record[field];
				if (map === null || typeof map !== "object" || Array.isArray(map)) continue;
				for (const value of Object.values(map)) if (typeof value === "string") strings.push(value);
			}
			return strings;
		}
		/**
		* The env/header keys of a spec that are present but blank.
		* @param spec - a parsed spec (or a raw declaration config).
		* @returns the credential-shaped key names, deduplicated.
		*/
		function blankCredentialKeys(spec) {
			if (spec === null || typeof spec !== "object" || Array.isArray(spec)) return [];
			const record = spec;
			const blank = /* @__PURE__ */ new Set();
			for (const field of ["env", "headers"]) {
				const map = record[field];
				if (map === null || typeof map !== "object" || Array.isArray(map)) continue;
				for (const [key, value] of Object.entries(map)) {
					if (value === void 0 || value === null) continue;
					if (CREDENTIAL_KEY.test(key) && !isFilled(value)) blank.add(key);
				}
			}
			return [...blank].sort();
		}
		//#endregion
		//#region src/mcp-diagnostics.ts
		/**
		* Whether a gap can be closed from the settings page alone.
		*
		* An unresolved `${env:NAME}` depends on this process's environment, and an
		* empty credential can be filled in later, so a save that already cleaned up
		* everything the author controls is accepted and the row stays flagged. A blank
		* `command`/`url` is structural: a save carrying one is refused outright.
		* @param issue - one diagnostic entry.
		* @returns whether the row must be refused rather than accepted and flagged.
		*/
		function isBlockingConfigIssue(issue) {
			return issue.kind === "missing-command" || issue.kind === "missing-url";
		}
		/** Render the accumulated variable and credential gaps in report order. */
		function issues(missing, credentials) {
			const issues = [];
			const names = [...missing].sort();
			if (names.length > 0) issues.push({
				kind: "unreachable-variable",
				reason: `referenced environment variable(s) are not set: ${names.join(", ")}`,
				names
			});
			for (const key of [...new Set(credentials)].sort()) issues.push({
				kind: "empty-credential",
				reason: `"${key}" is empty`,
				names: [key]
			});
			return issues;
		}
		/**
		* Diagnose an authoring SPEC (the Claude-shaped form the editor edits).
		*
		* The editor holds the spec, not the `mcp-client` config, at the moment it
		* decides whether a save may proceed 鈥?and the config builder refuses a blank
		* `command`/`url` on its own. This narrows the check to what only the spec can
		* show: `${env:NAME}` references, and credential-shaped env/header fields left
		* empty. The caller supplies the environment, because the browser half has none
		* and must not assume one.
		* @param spec - the parsed spec the dialog is about to submit.
		* @param env - environment used to resolve references; the browser passes `{}`.
		* @returns the variable and credential gaps, in report order.
		*/
		function diagnoseMcpSpec(spec, env) {
			const missing = /* @__PURE__ */ new Set();
			for (const value of specStrings(spec)) collectMissingReferences(value, env, missing);
			return issues(missing, blankCredentialKeys(spec));
		}
		//#endregion
		//#region src/client/credential-fields.ts
		/**
		* The credential view of the editor's JSON box.
		*
		* The dialog keeps ONE document — the JSON the user types — and the credentials
		* pane is a view of its `env`/`headers` map, not a second copy of it. These
		* rules read and write that view, so the pane never has to reconcile a draft
		* with the box: what the pane shows is what the box holds, and a save writes
		* the box.
		*
		* They live here rather than in the editor component because they are pure and
		* carry the fiddly part — a partial, hand-typed document may be a flat spec, a
		* single named entry, or a Claude `mcpServers` wrapper, and none of those is
		* required to be valid yet.
		* @module dsh-mcp-manager/client/credential-fields
		*/
		/** True for a decoded JSON object (not null, not an array). */
		function isRecord(value) {
			return value !== null && typeof value === "object" && !Array.isArray(value);
		}
		/**
		* The object one credential map lives on, unwrapping the two containers the
		* parser also accepts. Undefined when the text is not an object at all.
		* @param decoded - the decoded JSON box.
		* @returns the object carrying the transport fields.
		*/
		function entryOf(decoded) {
			if (!isRecord(decoded)) return void 0;
			const root = isRecord(decoded.mcpServers) ? decoded.mcpServers : decoded;
			const keys = Object.keys(root);
			if (transportKindOf(root) === void 0 && keys.length === 1) {
				const only = root[keys[0]];
				if (isRecord(only)) return only;
			}
			return root;
		}
		/**
		* Read one credential map out of the JSON box.
		*
		* Every value is a string once saved, but the box is free text until then, so a
		* non-string value is rendered as its JSON text and written back as the string
		* it shows: the pane edits exactly what the user can see.
		* @param json - the JSON box's current text.
		* @param kind - the map to read (`env` for stdio, `headers` for HTTP).
		* @returns the pairs in declaration order and whether the shape is writable, or
		*   undefined when the text is not a document this pane can show.
		*/
		function credentialValues(json, kind) {
			let decoded;
			try {
				decoded = JSON.parse(json);
			} catch {
				return;
			}
			const entry = entryOf(decoded);
			if (entry === void 0) return void 0;
			const source = entry[kind];
			if (source === void 0) return {
				entries: [],
				editable: true
			};
			if (!isRecord(source)) return {
				entries: [],
				editable: false
			};
			return {
				entries: Object.entries(source).map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)]),
				editable: true
			};
		}
		/**
		* Write one credential value back into the JSON box, leaving every other field
		* of the document as it was typed.
		* @param json - the JSON box's current text.
		* @param kind - the map to write (`env` or `headers`).
		* @param key - the entry's key.
		* @param value - the entry's new value.
		* @returns the box's new text, or undefined when the text is not a document
		*   this pane can write to.
		*/
		function credentialText(json, kind, key, value) {
			let decoded;
			try {
				decoded = JSON.parse(json);
			} catch {
				return;
			}
			const entry = entryOf(decoded);
			if (entry === void 0) return void 0;
			const source = entry[kind];
			if (source !== void 0 && !isRecord(source)) return void 0;
			entry[kind] = {
				...source ?? {},
				[key]: value
			};
			return JSON.stringify(decoded, null, 2);
		}
		/**
		* Fold the credential fields the user changed into the document about to be
		* saved.
		*
		* Only the changed ones: the pane edits a box the user also edits by hand, and
		* a value it never showed must not be replaced by the version the pane read
		* when it opened.
		* @param current - the JSON box's current text.
		* @param opened - the text the credentials pane opened with.
		* @returns the text to save, or `current` unchanged when nothing was edited.
		*/
		function mergeCredentialEdits(current, opened) {
			if (opened === "" || opened === current) return current;
			let next = current;
			for (const kind of ["env", "headers"]) {
				const before = credentialValues(opened, kind);
				const now = credentialValues(next, kind);
				if (before === void 0 || now === void 0 || !before.editable || !now.editable) continue;
				const shown = new Map(now.entries);
				for (const [key, value] of before.entries) {
					const edited = shown.get(key);
					if (edited === void 0 || edited === value) continue;
					next = credentialText(next, kind, key, edited) ?? next;
				}
			}
			return next;
		}
		//#endregion
		//#region \0dsh-css:/Users/huangruijie/Workspace/dsh-plugins/dsh-mcp-manager/src/client/McpLifecycleControl.module.css.mjs
		const css$2 = ".S37YXW_control{flex-direction:column;gap:8px;min-width:0;display:flex}.S37YXW_panel{flex-direction:column;gap:8px;display:flex}.S37YXW_panel[hidden]{display:none}.S37YXW_head{flex-wrap:var(--mcp-row-head-wrap,nowrap);justify-content:space-between;align-items:center;gap:16px;display:flex}.S37YXW_headSide{flex-wrap:wrap;flex:none;justify-content:flex-end;align-items:center;gap:8px;max-width:100%;display:inline-flex}.S37YXW_field{justify-content:space-between;align-items:center;gap:16px;display:flex}.S37YXW_fieldLabel{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary)}.S37YXW_rowFieldLabel{font:var(--dsw-font-s-14);color:var(--dsw-alias-label-primary)}.S37YXW_numberInput{width:88px}.S37YXW_numberInput input{box-sizing:border-box;width:100%;height:32px;font:var(--dsw-font-xs-13);text-align:right;padding:0 10px}.S37YXW_numberInput input:disabled{color:var(--dsw-alias-label-tertiary);-webkit-text-fill-color:var(--dsw-alias-label-tertiary);pointer-events:none}.S37YXW_desc{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary);margin:0}";
		const tagId$2 = "dsh-mcp-manager/McpLifecycleControl.module.css@49c436e5bacd";
		const fileTag$2 = "dsh-mcp-manager/McpLifecycleControl.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$2) + "]") === null) {
			const stale = [...document.querySelectorAll("style[data-plugin-css]")].filter((el) => {
				const id = el.dataset.pluginCss;
				return id === fileTag$2 || id.startsWith(fileTag$2 + "@");
			});
			const tag = document.createElement("style");
			tag.dataset.pluginCss = tagId$2;
			tag.textContent = css$2;
			if (stale.length === 0) document.head.appendChild(tag);
			else {
				stale[0].before(tag);
				for (const el of stale) el.remove();
			}
		}
		var McpLifecycleControl_module_css_default = {
			"control": "S37YXW_control",
			"desc": "S37YXW_desc",
			"field": "S37YXW_field",
			"fieldLabel": "S37YXW_fieldLabel",
			"head": "S37YXW_head",
			"headSide": "S37YXW_headSide",
			"numberInput": "S37YXW_numberInput",
			"panel": "S37YXW_panel",
			"rowFieldLabel": "S37YXW_rowFieldLabel"
		};
		//#endregion
		//#region src/client/McpLifecycleControl.tsx
		/**
		* The control that picks one stdio auto-close policy.
		*
		* Shared by the settings page (the default policy) and the row editor (one
		* row's own policy), so the two cannot name or explain the three modes
		* differently. The idle time is asked for only while the policy is an idle
		* timeout, and the selected policy's explanation closes the control: under the
		* idle time when there is one, under the segments otherwise. While the row
		* follows the default, the idle time is the default's: the field stays, shows
		* that number and follows it, but takes no input.
		*
		* @module dsh-mcp-manager/client/McpLifecycleControl
		*/
		/** The segment that means "nothing chosen here, follow the default". */
		const FOLLOW_DEFAULT = "default";
		/** Policy mode → localized option name. */
		const MODE_LABEL$1 = {
			idle: "opt.lifecycle.idle",
			"per-call": "opt.lifecycle.perCall",
			"keep-alive": "opt.lifecycle.keepAlive"
		};
		/** Policy mode → localized one-line explanation. */
		const MODE_DESC = {
			idle: "opt.lifecycle.idle.desc",
			"per-call": "opt.lifecycle.perCall.desc",
			"keep-alive": "opt.lifecycle.keepAlive.desc"
		};
		/**
		* Render the auto-close policy control.
		* @param props.value - the policy chosen here; undefined while the choice is to
		*   follow `props.defaultPolicy` (offered only with `allowDefault`).
		* @param props.defaultPolicy - the policy in effect while nothing is chosen
		*   here; also where an idle time is taken from when none is in effect.
		* @param props.allowDefault - offer "follow the default" as the first segment;
		*   while it is selected, the idle time is the default's and takes no input.
		* @param props.disabled - whether the surrounding form refuses input.
		* @param props.onChange - called with the policy the user asked for, or
		*   undefined to follow the default again.
		* @param props.label - the control's accessible name.
		* @param props.heading - the name and explanation shown at the left of the
		*   segments; absent where the surrounding form labels the control itself. It
		*   also decides what the idle time's name is: a row name beside it, a form
		*   label without it.
		* @param props.status - the row's save state, shown beside the segments.
		* @param props.t - the section's translator.
		* @returns the segments with the selected policy's field and explanation.
		*/
		function McpLifecycleControl({ value, defaultPolicy, allowDefault = false, disabled, onChange, label, heading, status, t }) {
			const controlId = (0, react.useId)();
			/** What is in effect right now: the choice here, else the default. */
			const current = value ?? defaultPolicy;
			const selected = value === void 0 && allowDefault ? FOLLOW_DEFAULT : current.mode;
			/** Whether the idle time in effect is the default's: this row neither keeps nor changes it. */
			const followsDefault = selected === FOLLOW_DEFAULT;
			const [draft, setDraft] = (0, react.useState)(String(current.idleTimeoutSec));
			(0, react.useEffect)(() => {
				setDraft(String(current.idleTimeoutSec));
			}, [current.idleTimeoutSec]);
			/**
			* The policy a segment stands for: the default for "follow the default",
			* else what is in effect, else what picking it would put in effect. A row
			* that is on an idle timeout carries its seconds into the mode picked next,
			* so switching back to idle finds them; a row on any other mode takes the
			* default's.
			*/
			const policyOf = (choice) => {
				if (choice === FOLLOW_DEFAULT) return defaultPolicy;
				if (choice === current.mode) return current;
				return {
					mode: choice,
					idleTimeoutSec: current.mode === "idle" ? current.idleTimeoutSec : defaultPolicy.idleTimeoutSec
				};
			};
			const pick = (choice) => {
				if (choice === FOLLOW_DEFAULT) {
					onChange(void 0);
					return;
				}
				onChange(policyOf(choice));
			};
			/** The idle time is a draft until the field is left; an unusable one is dropped. */
			const commitTimeout = () => {
				const parsed = Number(draft);
				if (draft.trim() === "" || !Number.isInteger(parsed) || parsed < 1) {
					setDraft(String(current.idleTimeoutSec));
					return;
				}
				setDraft(String(parsed));
				if (parsed !== current.idleTimeoutSec) onChange({
					...current,
					idleTimeoutSec: parsed
				});
			};
			const options = [...allowDefault ? [{
				value: FOLLOW_DEFAULT,
				label: t("mcp.form.lifecycle.inherit")
			}] : [], ...MCP_LIFECYCLE_MODES.map((mode) => ({
				value: mode,
				label: t(MODE_LABEL$1[mode])
			}))];
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: McpLifecycleControl_module_css_default.control,
				"data-lifecycle-mode": current.mode,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: McpLifecycleControl_module_css_default.head,
					children: [heading, /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: McpLifecycleControl_module_css_default.headSide,
						children: [status, /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.SegmentedControl, {
							id: controlId,
							value: selected,
							options,
							onChange: pick,
							label,
							disabled
						})]
					})]
				}), options.map((option) => {
					const policy = policyOf(option.value);
					return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						id: `${controlId}-${option.value}-panel`,
						role: "tabpanel",
						"aria-labelledby": `${controlId}-${option.value}`,
						className: McpLifecycleControl_module_css_default.panel,
						hidden: option.value !== selected,
						children: [option.value === selected && current.mode === "idle" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: McpLifecycleControl_module_css_default.field,
							title: followsDefault ? t("opt.lifecycle.timeout.inherited") : void 0,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
								className: `${McpLifecycleControl_module_css_default.fieldLabel} ${heading === void 0 ? "" : McpLifecycleControl_module_css_default.rowFieldLabel ?? ""}`,
								htmlFor: `${controlId}-timeout`,
								children: t("opt.lifecycle.timeout")
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Input, {
								id: `${controlId}-timeout`,
								className: McpLifecycleControl_module_css_default.numberInput ?? "",
								type: "number",
								inputMode: "numeric",
								min: 1,
								value: draft,
								"aria-label": t("opt.lifecycle.timeout"),
								disabled: disabled || followsDefault,
								title: followsDefault ? void 0 : t("opt.lifecycle.timeout.desc"),
								onChange: (event) => {
									setDraft(event.currentTarget.value);
								},
								onBlur: commitTimeout,
								onKeyDown: (event) => {
									if (event.key === "Enter") event.currentTarget.blur();
								}
							})]
						}) : null, /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: McpLifecycleControl_module_css_default.desc,
							children: t(MODE_DESC[policy.mode]).replace("{n}", policy.idleTimeoutSec.toLocaleString())
						})]
					}, option.value);
				})]
			});
		}
		//#endregion
		//#region \0dsh-css:/Users/huangruijie/Workspace/dsh-plugins/dsh-mcp-manager/src/client/McpSection.module.css.mjs
		const css$1 = ".JJXnta_section{box-sizing:border-box;width:100%;max-width:760px;height:100%;min-height:0;color:var(--dsw-alias-label-primary);flex-direction:column;gap:16px;display:flex;container:JJXnta_mcp-manager/inline-size}.JJXnta_topBar{display:contents}.JJXnta_section[data-standalone]{--page-gutter:clamp(16px, 4%, 48px);max-width:calc(960px + 2 * var(--page-gutter));padding:0 var(--page-gutter) 20px;margin-inline:auto;overflow-y:auto}.JJXnta_section[data-standalone] .JJXnta_topBar{flex-direction:column;flex:none;gap:16px;padding-top:28px;display:flex}[data-platform=darwin] .JJXnta_section[data-standalone] .JJXnta_topBar{padding-top:calc(28px + var(--dsh-frame-top-clearance,0px))}.JJXnta_section[data-standalone] .JJXnta_pageTitle{font:var(--dsw-font-l-20)}.JJXnta_section[data-standalone] .JJXnta_tabPanel,.JJXnta_section[data-standalone] .JJXnta_rosterBlock{min-height:min-content}.JJXnta_section[data-standalone] .JJXnta_tabPanel[data-scroll=settings]{min-height:160px}.JJXnta_section[data-standalone] .JJXnta_rosterBody{flex:160px;min-height:160px}@container JJXnta_mcp-manager (width>=720px){.JJXnta_section[data-standalone] .JJXnta_topBar{flex-direction:row;justify-content:space-between;align-items:center;gap:24px;padding-bottom:8px}.JJXnta_section[data-standalone] .JJXnta_pageHead{flex:1}.JJXnta_section[data-standalone] .JJXnta_tabs{width:220px}}.JJXnta_pageHead{flex-direction:column;flex:none;gap:4px;display:flex}.JJXnta_pageTitle{font:var(--dsw-font-base-strong-16);margin:0}.JJXnta_pageIntro{font:var(--dsw-font-s-14);color:var(--dsw-alias-label-tertiary);margin:0}.JJXnta_tabs{box-sizing:border-box;flex:none;width:100%}.JJXnta_tabPanel{flex-direction:column;flex:1 1 0;gap:16px;min-height:0;display:flex}.JJXnta_tabPanel[data-scroll=settings]{overscroll-behavior-y:contain;overflow-y:auto}.JJXnta_tabPanel[data-scroll=settings]>*{flex:none}.JJXnta_tabPanel[hidden]{display:none}.JJXnta_block{flex-direction:column;gap:12px;display:flex}.JJXnta_blockTitle{font:var(--dsw-font-s-14);margin:0;font-weight:600}.JJXnta_modeRow{border-bottom:.5px solid var(--dsw-alias-border-l2);flex-direction:column;display:flex}.JJXnta_modeHead{justify-content:space-between;align-items:center;gap:16px;padding:12px 0 14px;display:flex}.JJXnta_modeLabel{min-width:0;font:var(--dsw-font-s-14);color:var(--dsw-alias-label-primary);font-weight:600}.JJXnta_modeControl{flex:none}.JJXnta_modeSub{flex-direction:column;gap:10px;padding:0 0 14px;display:flex}.JJXnta_modeFacts{flex-direction:column;gap:8px;margin:0;display:flex}.JJXnta_modeFact{grid-template-columns:112px minmax(0,1fr);gap:12px;display:grid}.JJXnta_modeTerm{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary)}.JJXnta_modeDetail{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;margin:0}.JJXnta_listHead{flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px 12px;display:flex}.JJXnta_listHeadText{align-items:baseline;gap:8px;min-width:0;display:flex}.JJXnta_count{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}.JJXnta_listActions{flex-wrap:wrap;align-items:center;gap:8px;margin-left:auto;display:inline-flex}.JJXnta_listFilters{flex-wrap:wrap;gap:8px;display:flex}.JJXnta_globalCallout{border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px 12px;padding:10px 12px;display:flex}.JJXnta_globalCalloutText{flex-direction:column;flex:280px;gap:4px;min-width:0;display:flex}.JJXnta_globalCalloutText p{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary);margin:0}.JJXnta_globalCalloutText .JJXnta_globalCalloutHint{color:var(--dsw-alias-label-tertiary)}.JJXnta_rosterSearch{box-sizing:border-box;border-radius:var(--dsw-radius-md);border:.5px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1);min-width:0;height:36px;color:var(--dsw-alias-label-primary);font:var(--dsw-font-xs-13);flex:220px;padding:0 10px}.JJXnta_rosterSearch::placeholder{color:var(--dsw-alias-label-caption)}.JJXnta_mcpFilterMenu{min-width:0;max-width:240px}.JJXnta_mcpFilterSelect.JJXnta_mcpFilterSelect{justify-content:space-between;gap:8px;width:100%}.JJXnta_mcpFilterName{text-overflow:ellipsis;white-space:nowrap;min-width:0;overflow:hidden}.JJXnta_mcpFilterSelect>svg{flex:none}.JJXnta_rosterBlock{flex-direction:column;flex:1 1 0;gap:12px;min-height:0;display:flex}.JJXnta_rosterBlock>.JJXnta_listHead,.JJXnta_rosterBlock>.JJXnta_globalCallout,.JJXnta_rosterBlock>.JJXnta_listFilters,.JJXnta_rosterBlock>.JJXnta_filterScope{flex:none}.JJXnta_filterScope{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary);margin:0}.JJXnta_rosterBody{overscroll-behavior-y:contain;scrollbar-gutter:stable;min-height:0;margin:-4px calc(-1 * var(--dsh-scrollbar-width)) -4px -4px;flex:1 1 0;padding:4px 0 4px 4px;overflow-y:auto}.JJXnta_rosterBody:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}.JJXnta_mcpList{flex-direction:column;gap:10px;display:flex}.JJXnta_emptyBlock{flex-direction:column;align-items:flex-start;gap:6px;padding:2px 0 4px;display:flex}.JJXnta_empty{font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-tertiary);margin:0}.JJXnta_emptyHint{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary);margin:0}.JJXnta_mcpRow{box-sizing:border-box;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill);transition:background-color var(--ds-transition-duration-fast) var(--ds-ease-in-out);justify-content:space-between;align-items:flex-start;gap:14px;padding:12px 14px;display:flex}.JJXnta_mcpRow[data-clickable=true]{cursor:pointer}.JJXnta_mcpRow[data-clickable=true]:hover{background:var(--dsw-alias-interactive-bg-hover)}.JJXnta_mcpRow[data-clickable=true]:active{background:var(--dsw-alias-interactive-bg-active)}.JJXnta_mcpRow[data-clickable=true]:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}.JJXnta_rowScope{border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-3);height:24px;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);white-space:nowrap;align-items:center;padding:0 10px;display:inline-flex}@media (prefers-reduced-motion:reduce){.JJXnta_mcpRow{transition:none}}.JJXnta_mcpMain{flex-direction:column;flex:auto;gap:4px;min-width:0;display:flex}.JJXnta_mcpTitle{flex-wrap:wrap;align-items:baseline;gap:8px;min-width:0;display:flex}.JJXnta_mcpName{font:var(--dsw-font-s-14);font-weight:600;font-family:var(--ds-font-family-code);overflow-wrap:anywhere}.JJXnta_toolCount{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;white-space:nowrap;flex:none}.JJXnta_descText{color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxs-12);text-align:left;overflow-wrap:anywhere}.JJXnta_descText[data-empty=true]{color:var(--dsw-alias-label-dimmed)}.JJXnta_mcpFilterSelect:disabled,.JJXnta_formSelect:disabled,.JJXnta_formJson:disabled,.JJXnta_toolRow input:disabled{opacity:.5;cursor:default}.JJXnta_descOver{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-state-warn-label)}.JJXnta_mcpRight{flex-wrap:wrap;flex:none;justify-content:flex-end;align-self:center;align-items:center;gap:8px;max-width:100%;display:inline-flex}.JJXnta_status{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary);align-items:center;gap:6px;display:inline-flex}.JJXnta_rowFailure{flex-wrap:wrap;align-items:center;gap:8px;display:flex}.JJXnta_rowFailure p{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere;margin:0}.JJXnta_mcpStatus,.JJXnta_unavailable{font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-tertiary);margin:0}.JJXnta_positionError{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-state-error-primary)}.JJXnta_mcpFailure{color:var(--dsw-alias-state-error-primary);flex-wrap:wrap;align-items:center;gap:10px;display:flex}.JJXnta_mcpFailure p{font:var(--dsw-font-xs-13);margin:0}.JJXnta_mcpNotice{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-state-success-primary);margin:0}.JJXnta_skeletonList{flex-direction:column;gap:10px;display:flex}.JJXnta_skeletonRow{border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill);flex-direction:column;gap:8px;padding:15px 14px;display:flex}.JJXnta_skeletonBar{border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-bg-skeleton);width:38%;height:14px}.JJXnta_skeletonBar+.JJXnta_skeletonBar{width:78%;height:12px}.JJXnta_visuallyHidden{clip-path:inset(50%);white-space:nowrap;width:1px;height:1px;position:absolute;overflow:hidden}@keyframes JJXnta_mcp-skeleton-pulse{0%{opacity:1}40%{opacity:.55}80%,to{opacity:1}}@media (prefers-reduced-motion:no-preference){.JJXnta_skeletonBar{animation:2s ease-in-out infinite JJXnta_mcp-skeleton-pulse}}@media (prefers-reduced-motion:reduce){.JJXnta_skeletonBar{animation:none}}.JJXnta_mcpForm{flex-direction:column;gap:12px;display:flex}.JJXnta_mcpEditorDialog.JJXnta_mcpEditorDialog{--mcp-editor-body-max:min(70dvh, 640px);box-sizing:border-box;width:min(640px,100%);max-height:100%}.JJXnta_mcpEditorDialog.JJXnta_mcpEditorDialogStandalone{--mcp-editor-body-max:min(78dvh, 760px);width:min(760px,100%)}.JJXnta_mcpEditorContent.JJXnta_mcpEditorContent{min-height:0;max-height:var(--mcp-editor-body-max);flex:0 auto;overflow:auto}.JJXnta_editorTabs{flex:none}.JJXnta_editorPanel{flex-direction:column;gap:12px;min-height:320px;display:flex}.JJXnta_editorPanel[hidden]{display:none}.JJXnta_formActions{flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:8px;width:100%;display:flex}.JJXnta_formActions .JJXnta_removeButton{margin-right:auto}.JJXnta_formActions .JJXnta_removeButton:not(:disabled){color:var(--dsw-alias-state-error-primary)}.JJXnta_formActions .JJXnta_removeButton:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover-danger)}.JJXnta_formField{flex-direction:column;gap:6px;display:flex}.JJXnta_formLabel{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary)}.JJXnta_requiredMark{color:var(--dsw-alias-state-error-primary);margin-left:2px}.JJXnta_fieldError{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere;margin-left:8px}.JJXnta_jsonExamples{flex-wrap:wrap;gap:8px;display:flex}.JJXnta_fieldHint{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary)}.JJXnta_formSelect{box-sizing:border-box;border-radius:var(--dsw-radius-md);border:.5px solid var(--dsw-alias-border-l4);background:var(--dsw-alias-bg-layer-1);width:100%;height:36px;color:var(--dsw-alias-label-primary);font:var(--dsw-font-xs-13);padding:0 10px}.JJXnta_formJson{box-sizing:border-box;border-radius:var(--dsw-radius-lg);border:.5px solid var(--dsw-alias-border-l4);background:var(--dsw-alias-bg-layer-1);width:100%;min-height:220px;color:var(--dsw-alias-label-primary);font:12px/18px var(--ds-font-family-code);resize:vertical;white-space:pre;padding:10px 14px;overflow:auto}.JJXnta_mcpEditorDialogStandalone .JJXnta_formJson{min-height:260px}.JJXnta_formError{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere;margin:0}.JJXnta_rosterSearch:focus-visible,.JJXnta_mcpFilterSelect:focus-visible,.JJXnta_formSelect:focus-visible,.JJXnta_formJson:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}.JJXnta_toolsHead{flex-wrap:wrap;align-items:center;gap:8px;min-height:28px;display:flex}.JJXnta_toolsCount{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}.JJXnta_toolsActions{flex-wrap:wrap;align-items:center;gap:6px;margin-left:auto;display:flex}.JJXnta_toolsList{max-height:calc(var(--mcp-editor-body-max) - 224px);border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1);padding:4px;overflow:auto}.JJXnta_toolsNotice{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-state-warn-label);margin:0}.JJXnta_toolRow{border-radius:var(--dsw-radius-sm);cursor:pointer;align-items:center;gap:8px;padding:4px 6px;display:flex}.JJXnta_toolRow:hover{background:var(--dsw-alias-interactive-bg-hover)}.JJXnta_toolRowStatic,.JJXnta_toolRowStatic:hover{cursor:default;background:0 0}.JJXnta_toolName{font:12px/18px var(--ds-font-family-code);color:var(--dsw-alias-label-primary);white-space:nowrap}.JJXnta_toolDesc{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary);text-overflow:ellipsis;white-space:nowrap;overflow:hidden}.JJXnta_toolTokens{font:12px/18px var(--ds-font-family-code);color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;white-space:nowrap;flex:none;margin-left:auto;padding-left:8px}.JJXnta_toolsLoading{min-height:120px;font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-tertiary);flex:auto;justify-content:center;align-items:center;gap:8px;display:flex}.JJXnta_toolsLoading .JJXnta_spinner{box-sizing:border-box;border:2px solid var(--dsw-alias-bg-skeleton);border-top-color:var(--dsw-alias-label-tertiary);border-radius:50%;width:14px;height:14px}@keyframes JJXnta_mcp-tool-spin{to{transform:rotate(360deg)}}@media (prefers-reduced-motion:no-preference){.JJXnta_toolsLoading .JJXnta_spinner{animation:.8s linear infinite JJXnta_mcp-tool-spin}}@media (prefers-reduced-motion:reduce){.JJXnta_toolsLoading .JJXnta_spinner{animation:none}}.JJXnta_credentialFields{flex-direction:column;gap:8px;width:100%;display:flex}.JJXnta_credentialField{grid-template-columns:minmax(96px,34%) minmax(0,1fr);align-items:center;gap:4px 12px;display:grid}.JJXnta_credentialKey{font:12px/18px var(--ds-font-family-code);color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}@container JJXnta_mcp-manager (width<=480px){.JJXnta_listActions{margin-left:0}.JJXnta_tabPanel{--mcp-row-head-wrap:wrap}.JJXnta_modeHead{flex-direction:column;align-items:stretch;gap:8px}.JJXnta_modeControl{align-self:stretch}.JJXnta_modeFact{grid-template-columns:minmax(0,1fr);gap:2px}.JJXnta_mcpRow{flex-direction:column;align-items:stretch}.JJXnta_mcpRight{justify-content:space-between;align-self:stretch}.JJXnta_mcpFilterMenu,.JJXnta_rosterSearch{flex:100%;max-width:none}}@media (pointer:coarse){.JJXnta_mcpRow,.JJXnta_mcpFilterSelect,.JJXnta_toolRow{min-height:44px}}@media (width<=600px){.JJXnta_rosterSearch,.JJXnta_mcpFilterSelect,.JJXnta_formSelect,.JJXnta_formJson{font-size:16px;line-height:24px}}";
		const tagId$1 = "dsh-mcp-manager/McpSection.module.css@23dea41c7154";
		const fileTag$1 = "dsh-mcp-manager/McpSection.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$1) + "]") === null) {
			const stale = [...document.querySelectorAll("style[data-plugin-css]")].filter((el) => {
				const id = el.dataset.pluginCss;
				return id === fileTag$1 || id.startsWith(fileTag$1 + "@");
			});
			const tag = document.createElement("style");
			tag.dataset.pluginCss = tagId$1;
			tag.textContent = css$1;
			if (stale.length === 0) document.head.appendChild(tag);
			else {
				stale[0].before(tag);
				for (const el of stale) el.remove();
			}
		}
		var McpSection_module_css_default = {
			"block": "JJXnta_block",
			"blockTitle": "JJXnta_blockTitle",
			"count": "JJXnta_count",
			"credentialField": "JJXnta_credentialField",
			"credentialFields": "JJXnta_credentialFields",
			"credentialKey": "JJXnta_credentialKey",
			"descOver": "JJXnta_descOver",
			"descText": "JJXnta_descText",
			"editorPanel": "JJXnta_editorPanel",
			"editorTabs": "JJXnta_editorTabs",
			"empty": "JJXnta_empty",
			"emptyBlock": "JJXnta_emptyBlock",
			"emptyHint": "JJXnta_emptyHint",
			"fieldError": "JJXnta_fieldError",
			"fieldHint": "JJXnta_fieldHint",
			"filterScope": "JJXnta_filterScope",
			"formActions": "JJXnta_formActions",
			"formError": "JJXnta_formError",
			"formField": "JJXnta_formField",
			"formJson": "JJXnta_formJson",
			"formLabel": "JJXnta_formLabel",
			"formSelect": "JJXnta_formSelect",
			"globalCallout": "JJXnta_globalCallout",
			"globalCalloutHint": "JJXnta_globalCalloutHint",
			"globalCalloutText": "JJXnta_globalCalloutText",
			"jsonExamples": "JJXnta_jsonExamples",
			"listActions": "JJXnta_listActions",
			"listFilters": "JJXnta_listFilters",
			"listHead": "JJXnta_listHead",
			"listHeadText": "JJXnta_listHeadText",
			"mcp-manager": "JJXnta_mcp-manager",
			"mcp-skeleton-pulse": "JJXnta_mcp-skeleton-pulse",
			"mcp-tool-spin": "JJXnta_mcp-tool-spin",
			"mcpEditorContent": "JJXnta_mcpEditorContent",
			"mcpEditorDialog": "JJXnta_mcpEditorDialog",
			"mcpEditorDialogStandalone": "JJXnta_mcpEditorDialogStandalone",
			"mcpFailure": "JJXnta_mcpFailure",
			"mcpFilterMenu": "JJXnta_mcpFilterMenu",
			"mcpFilterName": "JJXnta_mcpFilterName",
			"mcpFilterSelect": "JJXnta_mcpFilterSelect",
			"mcpForm": "JJXnta_mcpForm",
			"mcpList": "JJXnta_mcpList",
			"mcpMain": "JJXnta_mcpMain",
			"mcpName": "JJXnta_mcpName",
			"mcpNotice": "JJXnta_mcpNotice",
			"mcpRight": "JJXnta_mcpRight",
			"mcpRow": "JJXnta_mcpRow",
			"mcpStatus": "JJXnta_mcpStatus",
			"mcpTitle": "JJXnta_mcpTitle",
			"modeControl": "JJXnta_modeControl",
			"modeDetail": "JJXnta_modeDetail",
			"modeFact": "JJXnta_modeFact",
			"modeFacts": "JJXnta_modeFacts",
			"modeHead": "JJXnta_modeHead",
			"modeLabel": "JJXnta_modeLabel",
			"modeRow": "JJXnta_modeRow",
			"modeSub": "JJXnta_modeSub",
			"modeTerm": "JJXnta_modeTerm",
			"pageHead": "JJXnta_pageHead",
			"pageIntro": "JJXnta_pageIntro",
			"pageTitle": "JJXnta_pageTitle",
			"positionError": "JJXnta_positionError",
			"removeButton": "JJXnta_removeButton",
			"requiredMark": "JJXnta_requiredMark",
			"rosterBlock": "JJXnta_rosterBlock",
			"rosterBody": "JJXnta_rosterBody",
			"rosterSearch": "JJXnta_rosterSearch",
			"rowFailure": "JJXnta_rowFailure",
			"rowScope": "JJXnta_rowScope",
			"section": "JJXnta_section",
			"skeletonBar": "JJXnta_skeletonBar",
			"skeletonList": "JJXnta_skeletonList",
			"skeletonRow": "JJXnta_skeletonRow",
			"spinner": "JJXnta_spinner",
			"status": "JJXnta_status",
			"tabPanel": "JJXnta_tabPanel",
			"tabs": "JJXnta_tabs",
			"toolCount": "JJXnta_toolCount",
			"toolDesc": "JJXnta_toolDesc",
			"toolName": "JJXnta_toolName",
			"toolRow": "JJXnta_toolRow",
			"toolRowStatic": "JJXnta_toolRowStatic",
			"toolTokens": "JJXnta_toolTokens",
			"toolsActions": "JJXnta_toolsActions",
			"toolsCount": "JJXnta_toolsCount",
			"toolsHead": "JJXnta_toolsHead",
			"toolsList": "JJXnta_toolsList",
			"toolsLoading": "JJXnta_toolsLoading",
			"toolsNotice": "JJXnta_toolsNotice",
			"topBar": "JJXnta_topBar",
			"unavailable": "JJXnta_unavailable",
			"visuallyHidden": "JJXnta_visuallyHidden"
		};
		//#endregion
		//#region src/client/McpTargetSelect.tsx
		/**
		* The home a dialog's picker opens on, from the plane its caller named.
		*
		* The caller always hands over a plane; only the agent plane can also name the
		* preset it was narrowed to. An agent plane without a preset to name falls back
		* to the global plane, and the list arriving behind it is what offers the first
		* preset instead.
		* @param plane - the plane the caller opened the dialog on.
		* @param preset - the preset the caller was narrowed to, when it was.
		* @returns the picker's initial value.
		*/
		function initialTarget(plane, preset) {
			return plane === "global" ? "" : preset ?? "";
		}
		/**
		* Render the labeled target picker of one write.
		* @param props.label - localized field name, and the control's accessible name.
		* @param props.value - chosen home: `''` for the global plane, else a preset id.
		* @param props.presets - every preset a write can address, in roster order.
		* @param props.presetName - live Host locale name resolver; ids remain write targets.
		* @param props.globalSelectable - whether the global plane can be chosen at all:
		*   either it already has a file to write, or the caller will have the Host
		*   create one when the option is picked.
		* @param props.disabled - whether the surrounding form refuses input.
		* @param props.onChange - called with the chosen value.
		* @param props.t - the section's translator.
		* @returns the field, as the `<label>`'s own contents.
		*/
		function McpTargetSelect({ label, value, presets, presetName, globalSelectable, disabled, onChange, t }) {
			const unlisted = value !== "" && !presets.some((option) => option.id === value);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				className: McpSection_module_css_default.formLabel,
				children: label
			}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
				className: McpSection_module_css_default.formSelect,
				value,
				disabled,
				"aria-label": label,
				onChange: (event) => {
					onChange(event.currentTarget.value);
				},
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
						value: "",
						disabled: !globalSelectable,
						children: t("mcp.scopeGlobal")
					}),
					presets.map((option) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
						value: option.id,
						children: presetName(option)
					}, option.id)),
					unlisted ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
						value,
						children: presetName({ id: value })
					}) : null
				]
			})] });
		}
		//#endregion
		//#region src/client/locales.ts
		/** Locale namespace owned by this plugin's settings section. */
		const NS = "settings.mcpManager";
		const zh = {
			"nav": "MCP 管理",
			"mcp.position.title": "MCP 位置",
			"mcp.position.sidebar": "侧边栏",
			"mcp.position.settings": "设置页",
			"mcp.position.both": "从左侧导航打开独立页面，也可以继续在设置中管理 MCP。",
			"mcp.position.only": "仅在设置中管理 MCP。",
			"mcp.page.title": "MCP",
			"mcp.page.intro": "管理可用的 MCP 服务器，决定它们何时进上下文、一次把多少工具内容交给模型。",
			"mcp.tabs.label": "MCP 设置分区",
			"mcp.tab.servers": "服务器",
			"mcp.tab.settings": "设置",
			"mcp.list.title": "服务器列表",
			"mcp.count.rows": "{n} 行 · 已启用 {m}",
			"mcp.count.filtered": "匹配 {n} / 共 {m} 行",
			"mcp.search.label": "按名称或描述筛选服务器",
			"mcp.search.label.name": "按名称筛选服务器",
			"mcp.search.placeholder": "筛选名称或描述",
			"mcp.search.placeholder.name": "筛选名称",
			"mcp.filter.label": "按模式筛选，列表中同时显示全局行",
			"mcp.filter.option": "{name}",
			"mcp.filter.scope": "只影响这张列表显示什么，不改任何设置。服务器有两种：「全局」的对所有模式生效；属于某个模式的，只有那个模式的会话会用它。选一个模式，就只看「全局」的和它自己的服务器。",
			"mcp.empty.row": "这个筛选下还没有 MCP 服务器",
			"mcp.noMatch": "没有匹配的服务器",
			"mcp.noMatch.hint": "换个关键词，或清空筛选框。",
			"mcp.description.add": "添加描述",
			"mcp.description.count": "{n}/{m}",
			"mcp.mode.title": "MCP 加载方式",
			"mcp.mode.eager": "全部加载",
			"mcp.mode.eager.when": "会话开始时，宿主就启动并连接每一台已启用的服务器；这些连接由宿主管理，本插件不接管。",
			"mcp.mode.eager.tools": "每台服务器的全部工具，在会话开始时以真实参数格式注册进系统工具列表，随每次请求发给模型。",
			"mcp.mode.eager.call": "模型直接按工具名调用；参数按工具声明的格式校验后再发给服务器。",
			"mcp.mode.eager.cache": "工具列表在整个会话里固定不变，请求缓存前缀稳定；代价是每次请求都带上全部工具定义。",
			"mcp.mode.eager.rules": "不生效：这些连接不经过本插件，无法隐藏单个工具。要筛选工具，请选另外两种方式。",
			"mcp.mode.eager.close": "不适用：连接由宿主管理，「自动关闭」设置对它们没有作用。",
			"mcp.mode.dynamic": "动态插入",
			"mcp.mode.dynamic.when": "会话开始时不启动任何服务器；模型调用 mcp_load 时才启动那一台，已经在运行的直接复用。",
			"mcp.mode.dynamic.tools": "只把这台服务器里规则允许的工具，以真实参数格式注册进当前会话的工具列表。",
			"mcp.mode.dynamic.call": "模型直接按工具名调用（名字形如 mcp__服务器__工具）；参数按格式校验后再发给服务器。",
			"mcp.mode.dynamic.cache": "每次加载都会改变工具列表，已缓存的请求前缀从工具列表处失效一次，之后的请求重新稳定。",
			"mcp.mode.dynamic.rules": "生效：没勾选的工具既不注册，也不能调用。",
			"mcp.mode.dynamic.close": "适用：本地（stdio）服务器按「自动关闭」设置停止，下次调用时重新启动。",
			"mcp.mode.lazy": "延迟加载",
			"mcp.mode.lazy.when": "会话开始时不启动任何服务器；模型调用 mcp_load 时才启动那一台，已经在运行的直接复用。",
			"mcp.mode.lazy.tools": "不注册业务工具；只把 mcp_load 返回的一份文字清单（工具名、描述、需要时的参数格式）放进对话。",
			"mcp.mode.lazy.call": "模型通过 mcp_call 转发调用：参数由模型照清单里的格式填写，发送前不做校验。",
			"mcp.mode.lazy.cache": "业务工具不进工具列表，加载不会打断请求缓存前缀；只有会话首次加载、最后卸载服务器时，dsh 的三个共享资源工具会增减一次。清单文字本身占用少量 token。",
			"mcp.mode.lazy.rules": "生效：清单里和可调用的，都只有规则允许的工具。",
			"mcp.mode.lazy.close": "适用：本地（stdio）服务器按「自动关闭」设置停止，下次调用时重新启动。",
			"mcp.mode.aspect.when": "加载时机",
			"mcp.mode.aspect.tools": "工具怎么交给模型",
			"mcp.mode.aspect.call": "模型怎么调用",
			"mcp.mode.aspect.cache": "对请求缓存的影响",
			"mcp.mode.aspect.rules": "按行设置的工具规则",
			"mcp.mode.aspect.close": "自动关闭",
			"mcp.add": "新增 MCP",
			"mcp.notice.added": "已新增 MCP 服务器",
			"mcp.notice.saved": "已保存 MCP 服务器",
			"mcp.notice.toolsFailed": "已保存，但工具列表没拉到：{reason}",
			"mcp.notice.enabled": "已启用 MCP 服务器",
			"mcp.notice.disabled": "已禁用 MCP 服务器",
			"mcp.removed": "已删除 MCP 服务器",
			"mcp.removeSettingsLeft": "已删除 MCP 服务器，但它原来的描述或规则没有清掉：{reason}",
			"mcp.row.editHint": "点击卡片打开编辑",
			"mcp.row.tools": "{n} 个工具",
			"mcp.row.toolsAtLeast": "{n}+ 个工具",
			"mcp.row.toolsUnread": "工具数未读取",
			"mcp.row.tools.hint": "工具数来自最近一次读取的本地记录（保存配置后后台读取、会话启动或重启、探测连接、打开「工具列表」或手动刷新）。这个列表不会为了计数去启动服务器；「+」表示这台服务器的工具列表翻页翻不到头，实际更多。",
			"mcp.credential.tab": "密钥",
			"mcp.credential.env": "环境变量",
			"mcp.credential.header": "请求头",
			"mcp.credential.empty": "这行配置里还没有密钥。",
			"mcp.credential.unreadable": "JSON 暂时不可用：先到「配置」页把 JSON 改对，密钥才能编辑。",
			"mcp.credential.busy": "正在读取这行的配置……",
			"mcp.enable": "启用",
			"mcp.disable": "禁用",
			"mcp.loading": "正在读取……",
			"mcp.refreshing": "正在刷新列表……",
			"mcp.error.unaddressable": "这一行没有可写入的 Loader id，请刷新设置页后重试。",
			"mcp.error": "读取失败",
			"mcp.retry": "重试",
			"mcp.row.toggleFailed": "这次开关没有生效：",
			"mcp.removeFailed": "这次删除没有生效：",
			"mcp.row.scopeLabel": "{scope} · {name}",
			"mcp.issue.missingCommand": "缺少 command：stdio 行没有启动命令",
			"mcp.issue.missingUrl": "缺少 url：HTTP 行没有服务地址",
			"mcp.issue.unsupportedConfig": "传输方式无法识别，或这行配置解析不出可用的 MCP 配置",
			"mcp.issue.unreachableVariable": "引用的环境变量未设置：{names}",
			"mcp.issue.emptyCredential": "“{name}” 的值为空",
			"mcp.scopeGlobal": "全局",
			"mcp.global.unavailable": "当前组合里没有你自己的可写 Include（只有宿主每次启动都会重写的那个），所以全局平面默认关闭，不能新增或修改全局行。",
			"mcp.global.enable": "启用全局（自动创建）",
			"mcp.global.enabling": "正在创建全局配置……",
			"mcp.global.autoHint": "插件会在首次打开本页时自动创建；自动创建没有完成时可以在这里重试，它会新建一个只属于你的 Include 文件和一行 Include 声明。",
			"mcp.global.created": "已启用全局平面，现在可以新增全局 MCP 了",
			"mcp.global.createdPending": "全局配置已写入，但这次没能立即挂载；重启宿主后生效。",
			"mcp.global.enableFailed": "启用全局平面失败：",
			"mcp.global.selectCreates": "选「全局」会自动创建你自己的 Include 文件。",
			"mcp.readonly.composedRow": "这一行由组合或补丁层声明，不在你可写的 Include 文件里，所以设置页不能开关或编辑它。把这一行移动到你自己的 Include 文件后即可操作。",
			"mcp.readonly.noInclude": "这个组合没有你自己可写的文件型 Include，全局行无法从设置页开关或编辑。先在列表上方「启用全局」创建你自己的 Include，或在自己的组合文件里声明一个 Include 行。",
			"mcp.readonly.severalIncludes": "组合里有多个可写的文件型 Include，定不出这一行属于哪个文件，所以不能从设置页开关或编辑。",
			"mcp.readonly.unreadableInclude": "唯一可写的 Include 文件读不出来，无法确认这一行由它声明，所以不能从设置页开关或编辑。",
			"mcp.form.addTitle": "新增 MCP 服务器",
			"mcp.form.editTitle": "编辑 MCP 服务器",
			"mcp.form.close": "关闭",
			"mcp.form.hint": "粘贴 MCP 服务器的连接 JSON（Claude Code 兼容），保存时会解析校验。",
			"mcp.form.tabs": "编辑器分区",
			"mcp.form.tabConfig": "配置",
			"mcp.form.tabTools": "工具列表",
			"mcp.form.json": "JSON 配置",
			"mcp.form.exampleStdio": "stdio",
			"mcp.form.exampleStreamableHttp": "streamable-http",
			"mcp.form.jsonInvalid": "JSON 格式或字段不合法",
			"mcp.form.pendingConfig": "已保存，但这行配置尚未完整（变量未解析或密钥为空），在补齐前不能开启。",
			"mcp.form.cancel": "取消",
			"mcp.form.save": "保存",
			"mcp.form.saving": "保存中……",
			"mcp.form.saveFailed": "保存失败：",
			"mcp.form.remove": "删除",
			"mcp.form.removing": "正在删除……",
			"mcp.form.required": "请填写必填项",
			"mcp.form.invalidKeyValue": "KEY=VALUE 格式无效",
			"mcp.form.scope": "使用范围",
			"mcp.form.scope.hint": "决定这台服务器给谁用：「全局」对所有模式生效；选了某个模式，只有那个模式的会话会用它。",
			"mcp.form.noTarget": "这个组合里既没有可写入的模式，也没有可写的全局 Include，无法在这里新增 MCP 行。",
			"mcp.form.preset": "预设 ID",
			"mcp.form.entryId": "行 ID",
			"mcp.form.entryIdPlaceholder": "默认为服务器名",
			"mcp.form.serverName": "服务器名",
			"mcp.form.description": "描述（用于工具检索与主动注册匹配，不写进系统提示）",
			"mcp.form.description.lazy": "描述（用于工具检索匹配，不写进系统提示）",
			"mcp.form.toolsHint": "取消勾选则不加载进上下文：当前加载 ≈{n} token，取消 ≈{m} token。",
			"mcp.form.toolsGlobal": "全局服务器不能按行筛选工具，这里只能查看。要筛选工具，请在某个模式下新增这台服务器，再在那里勾选。",
			"mcp.form.toolsEager": "「全部加载」下不能按行筛选工具，这里只能查看；切到「动态插入」或「延迟加载」后可以勾选。",
			"mcp.form.toolsTruncated": "只列出了前 {n} 个工具：这台服务器的工具列表翻页翻不到头，后面的没有读取。",
			"mcp.form.toolTokens": "≈{n}",
			"mcp.form.toolsLoading": "连接中……",
			"mcp.form.toolsRefresh": "刷新",
			"mcp.form.toolsCached": "工具列表来自上次读取的缓存，没有连接这台服务器。点「刷新」重新读取。",
			"mcp.form.toolsFailed": "读取工具列表失败：{reason}。可点「刷新」重试。",
			"mcp.form.toolsAll": "全选",
			"mcp.form.toolsNone": "全不选",
			"mcp.form.toolsEmpty": "这台服务器没有提供任何工具。",
			"mcp.form.toolsNeedsName": "先填写服务器名，才能读取工具列表。",
			"mcp.form.probe": "探测连接",
			"mcp.form.probeHint": "可先探测连接，也可直接保存；探测不会保存 MCP 配置。",
			"mcp.form.probePending": "正在探测连接并读取工具目录……",
			"mcp.form.probeSuccessLocal": "连接成功：{n} 个工具。工具目录已写入本地数据库，重启后可复用，后续服务器启动或重启时会更新；MCP 配置尚未保存。",
			"mcp.form.probeSuccessRemote": "连接成功：{n} 个工具。云端工具目录已写入本地数据库，重启后可复用；按服务器声明的 ttlMs 过期，否则在服务器启动或手动刷新时更新。MCP 配置尚未保存。",
			"mcp.form.probeTruncated": "只读取到前 {n} 个工具（这台服务器的工具列表翻页翻不到头）。",
			"mcp.form.probeFailed": "连接探测失败：{reason}。可重试，或直接保存配置。",
			"mcp.form.transport": "传输方式",
			"mcp.form.stdio": "stdio（本地进程）",
			"mcp.form.streamableHttp": "Streamable HTTP",
			"mcp.form.http": "HTTP",
			"mcp.form.sse": "SSE",
			"mcp.form.command": "命令",
			"mcp.form.args": "参数（每行一个）",
			"mcp.form.argsPlaceholder": "--arg\n--flag",
			"mcp.form.env": "环境变量（每行 KEY=VALUE）",
			"mcp.form.keyValuePlaceholder": "KEY=VALUE",
			"mcp.form.cwd": "工作目录",
			"mcp.form.url": "URL",
			"mcp.form.headers": "请求头（每行 KEY=VALUE）",
			"mcp.form.lifecycle": "自动关闭",
			"mcp.form.lifecycle.hint": "决定这台本地服务器没人在用时怎么关，随这一行一起保存。关闭方式在「设置」页修改。",
			"mcp.form.lifecycle.inherit": "跟随默认",
			"mcp.status.disabled": "已禁用",
			"mcp.status.unconfigured": "未配置",
			"mcp.status.conditional": "条件启用",
			"mcp.status.configured": "已配置",
			"mcp.status.loading": "加载中",
			"mcp.status.starting": "启动中",
			"mcp.status.stopping": "停止中",
			"mcp.status.active": "运行中",
			"mcp.status.failed": "加载失败",
			"mcp.status.unloading": "卸载中",
			"opt.group.search": "工具检索",
			"opt.group.search.hint": "不加载整台服务器也能按用途找到工具。",
			"opt.search": "工具检索（mcp_search）",
			"opt.search.desc": "注册 mcp_search，让模型用关键词在已发现的全部 MCP 工具里查找，只返回命中的工具名与一行描述，不把参数 schema 带进上下文。关闭后模型只能自己猜该加载哪台服务器。",
			"opt.searchIndex": "检索时索引未缓存的服务器",
			"opt.searchIndex.desc": "打开后，检索会为还没有工具目录的服务器临时连一次（最多同时 3 台、单台 8 秒），结果写入缓存。关闭时检索只回答已缓存的服务器，并把未能查看的服务器名列出来，让模型先加载它们。",
			"opt.pageSize": "每次列出条数",
			"opt.pageSize.desc": "mcp_load / mcp_search 一次最多列出多少条工具；更长时结果会带 nextCursor，模型可以继续翻页，不必一次把整台服务器的工具倒进上下文。",
			"opt.pageSize.desc.proactive": "「主动注册」每一步最多挑多少条工具，也按这个数。",
			"opt.proactive": "主动注册",
			"opt.proactive.desc": "每一步按最近的对话，在本地从已缓存的工具里挑出用得上的，不必等模型自己来查。不联网，也不启动服务器。",
			"opt.proactive.off": "关闭",
			"opt.proactive.off.desc": "不挑也不提示。要用哪个工具，由模型自己找、自己加载。",
			"opt.proactive.hint": "只给线索",
			"opt.proactive.hint.desc": "把挑中的工具名和一句说明写进上下文，但不注册；模型觉得用得上，再自己加载。",
			"opt.proactive.auto": "直接注册",
			"opt.proactive.auto.desc": "默认。把挑中的工具直接注册给当前会话，模型马上能调用；服务器等到第一次真正调用时才启动。注册过的工具不会自动撤掉。",
			"opt.group.load": "加载与列出",
			"opt.group.load.hint": "一次调用把多少内容放进上下文。",
			"opt.namesOnly": "默认只列工具名与描述",
			"opt.namesOnly.desc": "开启后 mcp_load 默认不返回参数 schema；模型确定要调用某个工具时，再用 mcp_load 的 tool 参数按名字取那一个的完整参数。关闭则每次列出都带完整参数。",
			"opt.group.catalog": "工具目录缓存",
			"opt.group.catalog.hint": "全部工具目录存入本地 SQLite 数据库，重启后可复用。保存配置后若无同配置缓存会后台读取一次；服务器在会话中启动或重启时也会同步更新这一台的目录。「刷新」会重新连接所有服务器，本地服务器只在这一刻临时启动一次；HTTP/SSE 目录还会按服务器声明的 ttlMs 自行过期，未声明时靠启动刷新或手动刷新。",
			"opt.catalog.title": "目录状态",
			"opt.catalog.summary": "已缓存 {servers} 台服务器 / {tools} 个工具",
			"opt.catalog.empty": "还没有缓存任何服务器目录。保存配置后、模型加载或检索过一台服务器，或手动刷新后，这里才会出现记录。",
			"opt.catalog.refresh": "刷新",
			"opt.catalog.refreshing": "正在连接全部服务器并刷新目录（本地服务器会临时启动一次）……",
			"opt.catalog.refreshed": "已刷新 {n} 台服务器目录",
			"opt.catalog.refreshPartial": "已刷新 {refreshed} 台，{failed} 台刷新失败；失败服务器保留上次目录。",
			"opt.catalog.refreshFailed": "目录刷新未完成：{reason}。仍显示上次成功读取的数据，可重试刷新。",
			"opt.catalog.readFailed": "目录状态读取失败：{reason}。可重试刷新。",
			"opt.catalog.clear": "清空缓存",
			"opt.catalog.clearing": "正在清空全部目录缓存……",
			"opt.catalog.clearFailed": "清空未完成：{reason}。仍显示上次读取的数据，可重试。",
			"opt.catalog.cleared": "已清空 {n} 条缓存",
			"opt.group.annotations": "工具注解与安全",
			"opt.group.annotations.hint": "MCP 注解是服务器的自我声明，规范要求客户端按不可信处理，所以这里只作为提示展示。",
			"opt.annotations": "列出时带工具注解",
			"opt.annotations.desc": "在工具列表里附带服务器声明的 read-only / destructive / idempotent / open-world 提示，让模型在调用前就知道哪些操作会改数据。",
			"opt.hideDestructive": "隐藏声明为破坏性的工具",
			"opt.hideDestructive.desc": "把 annotations.destructiveHint 为 true 的工具从本次会话的可见集合里去掉：既不注册也不能调用。只认显式声明，没有注解的工具不受影响；对已经加载的服务器不追溯，下一次加载生效。",
			"opt.group.lifecycle": "本地服务器自动关闭",
			"opt.group.lifecycle.hint": "用命令启动的本地 MCP 服务器（比如 npx …），没人在用的时候可以自动关掉，省内存；下次用到时会重新启动。远程（HTTP）服务器不是在本机启动的，不受影响。",
			"opt.lifecycle.default": "关闭方式",
			"opt.lifecycle.default.desc": "stdio 运行的 MCP 服务的关闭方式。",
			"opt.lifecycle.idle": "空闲超时",
			"opt.lifecycle.perCall": "即用即停",
			"opt.lifecycle.keepAlive": "常驻",
			"opt.lifecycle.idle.desc": "上一次调用结束 {n} 秒后关闭；下次调用时重新启动，所以停止后的第一次调用会慢一些。",
			"opt.lifecycle.perCall.desc": "每次调用结束就关闭；下一次调用重新启动服务器，所以每次调用都要等待启动。",
			"opt.lifecycle.keepAlive.desc": "从不自动关闭；只在最后一个会话不再使用它时停止。",
			"opt.lifecycle.timeout": "空闲多久后关闭（秒）",
			"opt.lifecycle.timeout.desc": "从上一次调用结束（或服务器启动）开始计时；有调用正在进行时不会关闭。",
			"opt.lifecycle.timeout.inherited": "这是「设置」页的默认秒数，这台跟随它；要改请去「设置」页修改。",
			"opt.state.saving": "保存中",
			"opt.state.failed": "保存失败",
			"opt.save.notWritable": "MCP 设置文档当前不可写，未能保存。",
			"opt.save.failed": "保存失败：",
			"unavailable": "设置当前不可用"
		};
		const en = {
			"nav": "MCP Management",
			"mcp.position.title": "MCP location",
			"mcp.position.sidebar": "Sidebar",
			"mcp.position.settings": "Settings",
			"mcp.position.both": "Open MCP from the left sidebar or manage it here in Settings.",
			"mcp.position.only": "Manage MCP in Settings only.",
			"mcp.page.title": "MCP",
			"mcp.page.intro": "Manage the available MCP servers, when they enter the context, and how much of a tool list one call hands to the model.",
			"mcp.tabs.label": "MCP settings sections",
			"mcp.tab.servers": "Servers",
			"mcp.tab.settings": "Settings",
			"mcp.list.title": "Server list",
			"mcp.count.rows": "{n} row(s) · {m} enabled",
			"mcp.count.filtered": "{n} of {m} row(s) match",
			"mcp.search.label": "Filter servers by name or description",
			"mcp.search.label.name": "Filter servers by name",
			"mcp.search.placeholder": "Filter by name or description",
			"mcp.search.placeholder.name": "Filter by name",
			"mcp.filter.label": "Filter by agent preset; global rows are listed too",
			"mcp.filter.option": "{name}",
			"mcp.filter.scope": "This filter only decides which servers the list shows; it changes no setting. A server is either “Global” (it applies to every agent preset) or belongs to one agent preset (only that preset's sessions carry it). Picking one shows the global servers plus its own.",
			"mcp.empty.row": "No MCP server under this filter yet",
			"mcp.noMatch": "No server matches",
			"mcp.noMatch.hint": "Try another term, or clear the filter box.",
			"mcp.description.add": "Add a description",
			"mcp.description.count": "{n}/{m}",
			"mcp.mode.title": "MCP loading",
			"mcp.mode.eager": "Load all",
			"mcp.mode.eager.when": "At session start the Host starts and connects every enabled server. The Host owns these connections; this plugin does not take them over.",
			"mcp.mode.eager.tools": "Every tool of every server is registered in the system tool list at session start with its real argument schema, and is sent to the model with every request.",
			"mcp.mode.eager.call": "The model calls a tool by its name directly; arguments are validated against the schema before they are sent to the server.",
			"mcp.mode.eager.cache": "The tool list never changes during the session, so the request cache prefix stays stable; the cost is that every request carries every tool definition.",
			"mcp.mode.eager.rules": "Not applied: these connections do not pass through this plugin, so a single tool cannot be hidden. Choose one of the other two modes to filter tools.",
			"mcp.mode.eager.close": "Not applicable: the Host owns the connections, so the auto-close setting does nothing to them.",
			"mcp.mode.dynamic": "Dynamic insert",
			"mcp.mode.dynamic.when": "No server starts at session start. One starts when the model calls mcp_load, and one that is already running is reused.",
			"mcp.mode.dynamic.tools": "Only the tools the row's rules allow are registered in this session's tool list, with their real argument schemas.",
			"mcp.mode.dynamic.call": "The model calls a tool by its name directly (of the form mcp__server__tool); arguments are validated against the schema before they are sent.",
			"mcp.mode.dynamic.cache": "Every load changes the tool list, which invalidates the cached request prefix from the tool list on, once; later requests are stable again.",
			"mcp.mode.dynamic.rules": "Applied: a tool that is not checked is neither registered nor callable.",
			"mcp.mode.dynamic.close": "Applies: a local (stdio) server stops as the auto-close setting says, and the next call starts it again.",
			"mcp.mode.lazy": "Lazy",
			"mcp.mode.lazy.when": "No server starts at session start. One starts when the model calls mcp_load, and one that is already running is reused.",
			"mcp.mode.lazy.tools": "No business tool is registered. Only the text listing mcp_load returns (tool names, descriptions, and argument schemas when asked for) enters the conversation.",
			"mcp.mode.lazy.call": "The model calls through mcp_call: it writes the arguments from the listing's schema itself, and they are sent without validation.",
			"mcp.mode.lazy.cache": "Business tools stay out of the tool list, so a load does not break the request cache prefix; only when the session loads its first server and unloads its last do dsh's three shared resource tools come and go. The listing text itself costs a few tokens.",
			"mcp.mode.lazy.rules": "Applied: the listing and the callable set contain only the tools the rules allow.",
			"mcp.mode.lazy.close": "Applies: a local (stdio) server stops as the auto-close setting says, and the next call starts it again.",
			"mcp.mode.aspect.when": "When a server starts",
			"mcp.mode.aspect.tools": "How tools reach the model",
			"mcp.mode.aspect.call": "How the model calls one",
			"mcp.mode.aspect.cache": "Effect on the request cache",
			"mcp.mode.aspect.rules": "Per-row tool rules",
			"mcp.mode.aspect.close": "Auto-close",
			"mcp.add": "Add MCP",
			"mcp.notice.added": "MCP server added",
			"mcp.notice.saved": "MCP server saved",
			"mcp.notice.toolsFailed": "Saved, but the tool list could not be read: {reason}",
			"mcp.notice.enabled": "MCP server enabled",
			"mcp.notice.disabled": "MCP server disabled",
			"mcp.removed": "MCP server deleted",
			"mcp.removeSettingsLeft": "The MCP server was deleted, but its description or rules could not be cleared: {reason}",
			"mcp.row.editHint": "Click the card to edit",
			"mcp.row.tools": "{n} tool(s)",
			"mcp.row.toolsAtLeast": "{n}+ tool(s)",
			"mcp.row.toolsUnread": "Tool count not read",
			"mcp.row.tools.hint": "The tool count comes from the latest recorded listing (background read after saving, a server start or restart, a connection test, opening its tool list, or manual refresh). This list never starts a server to get it; “+” means the server kept paging its tool list without reaching the end, and it publishes more.",
			"mcp.credential.tab": "Credentials",
			"mcp.credential.env": "Environment",
			"mcp.credential.header": "Headers",
			"mcp.credential.empty": "This row carries no credentials yet.",
			"mcp.credential.unreadable": "The JSON is not readable right now: fix it on the Config tab before editing credentials.",
			"mcp.credential.busy": "Reading this row's configuration…",
			"mcp.enable": "Enable",
			"mcp.disable": "Disable",
			"mcp.loading": "Loading…",
			"mcp.refreshing": "Refreshing the list…",
			"mcp.error.unaddressable": "This row has no Loader id to write; refresh the settings page and try again.",
			"mcp.error": "Failed to read",
			"mcp.retry": "Retry",
			"mcp.row.toggleFailed": "The switch did not take effect:",
			"mcp.removeFailed": "The deletion did not take effect:",
			"mcp.row.scopeLabel": "{scope} · {name}",
			"mcp.issue.missingCommand": "Missing command: a stdio row has no start command",
			"mcp.issue.missingUrl": "Missing url: an HTTP row has no server address",
			"mcp.issue.unsupportedConfig": "The transport is unrecognized, or this row parses to no usable MCP config",
			"mcp.issue.unreachableVariable": "Referenced environment variable(s) are not set: {names}",
			"mcp.issue.emptyCredential": "\"{name}\" is empty",
			"mcp.scopeGlobal": "Global",
			"mcp.global.unavailable": "This composition mounts no writable Include of your own (only the host one whose file is rewritten on every start), so the global plane is closed and global rows cannot be added or changed.",
			"mcp.global.enable": "Enable global (create it)",
			"mcp.global.enabling": "Creating the global configuration…",
			"mcp.global.autoHint": "The plugin creates it automatically on the first visit; if that did not finish, retry here — it creates a file-backed Include of your own plus the patch row that mounts it.",
			"mcp.global.created": "Global plane enabled; global MCP servers can be added now",
			"mcp.global.createdPending": "The global configuration was written but not mounted this time; restart the host for it to take effect.",
			"mcp.global.enableFailed": "Enabling the global plane failed: ",
			"mcp.global.selectCreates": "Choosing Global creates your own Include file automatically.",
			"mcp.readonly.composedRow": "The composition or a patch layer declares this row, not your own Include file, so the settings page cannot switch or edit it. Move the row into your own Include file to change it here.",
			"mcp.readonly.noInclude": "This composition mounts no file-backed Include of your own, so global rows cannot be switched or edited from the settings page. Use \"Enable global\" above the list to create one, or declare an Include row in your own composition file.",
			"mcp.readonly.severalIncludes": "Several writable file-backed Includes are mounted, so it is unclear which file owns this row; the settings page cannot switch or edit it.",
			"mcp.readonly.unreadableInclude": "The one writable Include file could not be read, so this row cannot be confirmed as one of its rows; the settings page cannot switch or edit it.",
			"mcp.form.addTitle": "Add MCP server",
			"mcp.form.editTitle": "Edit MCP server",
			"mcp.form.close": "Close",
			"mcp.form.hint": "Paste the MCP connection JSON (Claude Code compatible); it is parsed and validated on save.",
			"mcp.form.tabs": "Editor sections",
			"mcp.form.tabConfig": "Config",
			"mcp.form.tabTools": "Tools",
			"mcp.form.json": "JSON config",
			"mcp.form.exampleStdio": "stdio",
			"mcp.form.exampleStreamableHttp": "streamable-http",
			"mcp.form.jsonInvalid": "Invalid JSON format or fields",
			"mcp.form.pendingConfig": "Saved, but this row is not fully configured yet (an unresolved variable or an empty credential). It cannot be switched on until that is fixed.",
			"mcp.form.cancel": "Cancel",
			"mcp.form.save": "Save",
			"mcp.form.saving": "Saving…",
			"mcp.form.saveFailed": "Save failed:",
			"mcp.form.remove": "Delete",
			"mcp.form.removing": "Deleting…",
			"mcp.form.required": "Required fields are missing",
			"mcp.form.invalidKeyValue": "Invalid KEY=VALUE line",
			"mcp.form.scope": "Who uses it",
			"mcp.form.scope.hint": "Decides which sessions get this row: “Global” applies to the sessions of every Agent; a row that belongs to an Agent is carried only by sessions that run with it.",
			"mcp.form.noTarget": "This composition mounts neither a writable agent preset nor a writable global Include, so no MCP row can be added here.",
			"mcp.form.preset": "Preset ID",
			"mcp.form.entryId": "Row ID",
			"mcp.form.entryIdPlaceholder": "Defaults to the server name",
			"mcp.form.serverName": "Server name",
			"mcp.form.description": "Description (used for tool search and proactive matching, not written into the system prompt)",
			"mcp.form.description.lazy": "Description (used for tool search, not written into the system prompt)",
			"mcp.form.toolsHint": "An unchecked tool is not loaded into context: ≈{n} tokens loaded, ≈{m} tokens dropped.",
			"mcp.form.toolsGlobal": "A global server cannot have its tools filtered per row, so this pane is view-only. To filter tools, add this server under a mode and check them there.",
			"mcp.form.toolsEager": "Under “Load all” tools cannot be filtered per row, so this pane is view-only; switch to “Dynamic insert” or “Lazy” to check tools.",
			"mcp.form.toolsTruncated": "Only the first {n} tool(s) are listed: the server kept paging its tool list without reaching the end, and the rest were not read.",
			"mcp.form.toolTokens": "≈{n}",
			"mcp.form.toolsLoading": "Connecting…",
			"mcp.form.toolsRefresh": "Refresh",
			"mcp.form.toolsCached": "This listing comes from the last recorded read; no server was connected. Refresh reads it again.",
			"mcp.form.toolsFailed": "Could not read the tool list: {reason}. Refresh retries it.",
			"mcp.form.toolsAll": "All",
			"mcp.form.toolsNone": "None",
			"mcp.form.toolsEmpty": "This server publishes no tools.",
			"mcp.form.toolsNeedsName": "Fill in the server name before tools can be listed.",
			"mcp.form.probe": "Test connection",
			"mcp.form.probeHint": "Test the connection first or save directly. Testing does not save the MCP configuration.",
			"mcp.form.probePending": "Testing the connection and reading its tool catalogue…",
			"mcp.form.probeSuccessLocal": "Connected: {n} tool(s). The tool catalogue is stored in the local database for reuse after a restart and updated when the server starts or restarts; the MCP configuration has not been saved.",
			"mcp.form.probeSuccessRemote": "Connected: {n} tool(s). The remote tool catalogue is stored in the local database for reuse after a restart. It expires by the server-declared ttlMs, and otherwise updates when the server starts or restarts or on manual refresh. The MCP configuration has not been saved.",
			"mcp.form.probeTruncated": "Only the first {n} tool(s) were read (the server kept paging its tool list without reaching the end).",
			"mcp.form.probeFailed": "Connection test failed: {reason}. Retry, or save the configuration directly.",
			"mcp.form.transport": "Transport",
			"mcp.form.stdio": "stdio (local process)",
			"mcp.form.streamableHttp": "Streamable HTTP",
			"mcp.form.http": "HTTP",
			"mcp.form.sse": "SSE",
			"mcp.form.command": "Command",
			"mcp.form.args": "Arguments (one per line)",
			"mcp.form.argsPlaceholder": "--arg\n--flag",
			"mcp.form.env": "Environment (one per line: KEY=VALUE)",
			"mcp.form.keyValuePlaceholder": "KEY=VALUE",
			"mcp.form.cwd": "Working directory",
			"mcp.form.url": "URL",
			"mcp.form.headers": "Headers (one KEY=VALUE per line)",
			"mcp.form.lifecycle": "Auto-close",
			"mcp.form.lifecycle.hint": "Decides how this local server is closed when nobody is using it; saved with this row. “When to close” is changed on the Settings tab.",
			"mcp.form.lifecycle.inherit": "Use the default",
			"mcp.status.disabled": "Disabled",
			"mcp.status.unconfigured": "Not configured",
			"mcp.status.conditional": "Conditional",
			"mcp.status.configured": "Configured",
			"mcp.status.loading": "Loading",
			"mcp.status.starting": "Starting",
			"mcp.status.stopping": "Stopping",
			"mcp.status.active": "Running",
			"mcp.status.failed": "Failed to load",
			"mcp.status.unloading": "Unloading",
			"opt.group.search": "Tool search",
			"opt.group.search.hint": "Find tools by what they do without loading a server.",
			"opt.search": "Tool search (mcp_search)",
			"opt.search.desc": "Registers mcp_search, which matches keywords against every discovered MCP tool and returns only the matching names with a one-line description — no argument schemas in the context. Without it the model has to guess which server to load.",
			"opt.searchIndex": "Index uncached servers while searching",
			"opt.searchIndex.desc": "A search may connect to servers it has no tool list for (at most 3 at a time, 8 seconds each) and record the result. With this off, a search only answers for already-cached servers and names the ones it could not look inside, so the model loads those first.",
			"opt.pageSize": "Items per listing",
			"opt.pageSize.desc": "How many tools mcp_load and mcp_search list at once. A longer listing carries a nextCursor, so the model can page through a large server instead of pulling every tool into the context at once.",
			"opt.pageSize.desc.proactive": " Proactive registration also picks at most this many tools per step.",
			"opt.proactive": "Proactive registration",
			"opt.proactive.desc": "On each step, picks the cached tools that fit the recent conversation locally, before the model goes looking. No network request, and no server is started.",
			"opt.proactive.off": "Off",
			"opt.proactive.off.desc": "Nothing is picked or suggested. The model finds a tool itself and loads it.",
			"opt.proactive.hint": "Hints only",
			"opt.proactive.hint.desc": "The matched tools are named in the context with a one-line description, but not registered; the model loads the ones it wants.",
			"opt.proactive.auto": "Auto-register",
			"opt.proactive.auto.desc": "The default. The matched tools are registered for this session at once and can be called right away; the server starts on the first real call. Registered tools are not removed automatically.",
			"opt.group.load": "Loading and listing",
			"opt.group.load.hint": "How much one call puts into the context.",
			"opt.namesOnly": "List names and descriptions only",
			"opt.namesOnly.desc": "With this on, mcp_load omits argument schemas by default; when the model decides to call one tool it fetches that tool's full arguments with mcp_load's `tool` parameter. Off, every listing carries the full schemas.",
			"opt.group.catalog": "Tool catalogue cache",
			"opt.group.catalog.hint": "All tool catalogues are stored in a local SQLite database for reuse after a restart. Saving a new or changed connection reads its tools in the background when uncached, and starting or restarting a server updates that server's catalogue. Refresh reconnects every server, local ones included — a local process runs only for that listing. HTTP/SSE catalogues also expire by their server-declared ttlMs.",
			"opt.catalog.title": "Catalogue state",
			"opt.catalog.summary": "{servers} server(s) cached / {tools} tool(s)",
			"opt.catalog.empty": "No server catalogue yet. A record appears after saving a server configuration, when a server is loaded or searched, or after a manual refresh.",
			"opt.catalog.refresh": "Refresh",
			"opt.catalog.refreshing": "Connecting to every server and refreshing its catalogue (a local server starts once for this)…",
			"opt.catalog.refreshed": "Refreshed {n} server catalogue(s)",
			"opt.catalog.refreshPartial": "Refreshed {refreshed}; {failed} server(s) failed. Failed servers retain their previous catalogues.",
			"opt.catalog.refreshFailed": "Catalogue refresh did not complete: {reason}. The last successfully read data is still shown; retry Refresh.",
			"opt.catalog.readFailed": "Could not read catalogue state: {reason}. Retry Refresh.",
			"opt.catalog.clear": "Clear cache",
			"opt.catalog.clearing": "Clearing all cached catalogues…",
			"opt.catalog.clearFailed": "Clearing did not complete: {reason}. The last read data is still shown; retry.",
			"opt.catalog.cleared": "Cleared {n} record(s)",
			"opt.group.annotations": "Annotations and safety",
			"opt.group.annotations.hint": "MCP annotations are server claims, and the spec requires clients to treat them as untrusted, so they are shown as hints only.",
			"opt.annotations": "Show tool annotations",
			"opt.annotations.desc": "Carry the server's read-only / destructive / idempotent / open-world hints in a listing, so the model can tell which operations change data before it calls one.",
			"opt.hideDestructive": "Hide tools declared destructive",
			"opt.hideDestructive.desc": "Removes tools whose annotations.destructiveHint is true from the session's visible set: neither registered nor callable. Only an explicit declaration counts, tools without annotations are unaffected, and an already-loaded server is not changed retroactively — the next load applies it.",
			"opt.group.lifecycle": "Local server auto-close",
			"opt.group.lifecycle.hint": "A local MCP server started by a command (for example npx …) can be closed automatically when nobody is using it, to save memory; it starts again on next use. Remote (HTTP) servers are not started on this machine and are not affected.",
			"opt.lifecycle.default": "When to close",
			"opt.lifecycle.default.desc": "How MCP servers run over stdio are closed.",
			"opt.lifecycle.idle": "Idle timeout",
			"opt.lifecycle.perCall": "After each call",
			"opt.lifecycle.keepAlive": "Keep running",
			"opt.lifecycle.idle.desc": "Closes {n} seconds after the last call completes; the next call starts it again, so the first call after a stop is slower.",
			"opt.lifecycle.perCall.desc": "Closes as soon as each call completes; the next call starts the server again, so every call waits for a start.",
			"opt.lifecycle.keepAlive.desc": "Never closes on its own; it stops only when the last session using it lets go.",
			"opt.lifecycle.timeout": "Close after this many idle seconds",
			"opt.lifecycle.timeout.desc": "Counted from the moment the last call completed (or the server started); a server is never closed while a call is running.",
			"opt.lifecycle.timeout.inherited": "This is the default number of seconds from the Settings tab, and this server follows it; change it there.",
			"opt.state.saving": "Saving",
			"opt.state.failed": "Save failed",
			"opt.save.notWritable": "The MCP settings document is not writable; nothing was saved.",
			"opt.save.failed": "Save failed:",
			"unavailable": "Setting currently unavailable"
		};
		/**
		* The reason one read-only row reports, as a locale key.
		*
		* Both the row's tooltip and its editor's notice read this one map, so the two
		* surfaces cannot explain the same refusal differently.
		*/
		const MCP_READ_ONLY_REASON = {
			"composed-row": "mcp.readonly.composedRow",
			"no-writable-include": "mcp.readonly.noInclude",
			"several-writable-includes": "mcp.readonly.severalIncludes",
			"unreadable-include": "mcp.readonly.unreadableInclude"
		};
		//#endregion
		//#region src/client/mcp-row-state.ts
		/**
		* The local Loader row id from a loader-qualified id. A global mcp-client row
		* is addressed as `<includePath>:<id>`; the leaf is what every row key and the
		* Host's own `mcpRowKey` are built from.
		* @param qualified - loader-qualified entry id.
		* @returns the id segment after the last `:` separator.
		*/
		function localEntryId(qualified) {
			const separator = qualified.lastIndexOf(":");
			return separator < 0 ? qualified : qualified.slice(separator + 1);
		}
		/**
		* Spell one row's settings key, the way the Host spells it.
		* @param scope - the plane the row lives in.
		* @param presetId - the preset id for a preset row.
		* @param rowId - the row's local Loader entry id.
		* @returns the key every per-row setting is stored under.
		*/
		function mcpRowKeyOf(scope, presetId, rowId) {
			return scope === "preset" ? `preset:${presetId ?? ""}:${rowId}` : `${scope}:${rowId}`;
		}
		/**
		* Stable key for one MCP row, built from its entry id and never from the name
		* it is shown under: renaming a server leaves its description and tool rules
		* where they are.
		* @param row - the row being keyed.
		* @returns the key, matching the Host's `mcpRowKey`.
		*/
		function mcpRowKey(row) {
			return mcpRowKeyOf(row.scope, row.presetId, localEntryId(row.entryId ?? row.serverName));
		}
		/**
		* Whether one row's switch reads as on.
		*
		* The Host's answer wins whenever it is explicit: `enabled: false` is the user
		* disabling the row, and no gate bookkeeping may turn it back on. `suppressed`
		* is only a fallback for a page talking to a Host that reports no declared
		* enablement at all (an older bundle, where a held row also reported `false`);
		* it must never override an explicit `false`.
		* @param enabled - the Host's declared enablement for the row.
		* @param suppressed - whether the preload gate holds the row back.
		* @returns whether the row is allowed, which is what its switch shows.
		*/
		function rowAllowed(enabled, suppressed) {
			if (enabled === false) return false;
			return enabled === true || enabled === "conditional" || suppressed;
		}
		//#endregion
		//#region src/client/McpEditor.tsx
		/**
		* The composition a save addresses: an edited row keeps its own plane, and a new
		* row goes to the home its picker names. Undefined when the edited row has no
		* addressable entry.
		* @param mode - whether the dialog creates a row or replaces one.
		* @param server - the row being edited, when there is one.
		* @param choice - a new row's home: `''` for the global plane, else a preset id.
		* @returns the target to write, or undefined when there is none.
		*/
		function editorTarget(mode, server, choice) {
			if (mode === "edit") {
				if (server === void 0 || server.entryId === null) return void 0;
				return server.scope === "global" ? { scope: "global" } : {
					scope: "preset",
					agentPreset: server.presetId ?? ""
				};
			}
			return choice === "" ? { scope: "global" } : {
				scope: "preset",
				agentPreset: choice
			};
		}
		/** The connection-spec JSON prefilled in the box (no scope/title — those are fields). */
		function specJson(describe) {
			const spec = describe?.spec ?? {
				type: "stdio",
				command: "",
				args: [],
				env: {}
			};
			return JSON.stringify(flattenSpec(spec), null, 2);
		}
		/** Complete, empty connection documents for the two transports the editor stores. */
		const SPEC_EXAMPLES = {
			stdio: JSON.stringify({
				type: "stdio",
				command: "",
				args: [],
				env: {},
				cwd: ""
			}, null, 2),
			"streamable-http": JSON.stringify({
				type: "streamable-http",
				url: "",
				headers: {}
			}, null, 2)
		};
		/**
		* Canonical in-memory comparison key for a normalized connection config.
		*
		* Uses nested arrays rather than flat concatenation so field boundaries
		* (such as `args` vs `cwd`) cannot collide, and sorts `env`/`headers` entries
		* by key so key order differences are ignored. Kept strictly in memory and
		* never logged.
		*/
		function normalizedConnectionKey(config) {
			if (config.transport === "stdio") return JSON.stringify([
				"stdio",
				config.serverName,
				config.command,
				config.args,
				config.cwd,
				Object.entries(config.env).sort(([a], [b]) => a.localeCompare(b))
			]);
			return JSON.stringify([
				"streamable-http",
				config.serverName,
				config.url,
				Object.entries(config.headers).sort(([a], [b]) => a.localeCompare(b))
			]);
		}
		/**
		* Whether two auto-close policies say the same thing, two absent ones included.
		* @param a - one policy, or undefined for "follow the default".
		* @param b - the other policy, or undefined for "follow the default".
		* @returns whether a save would store nothing new.
		*/
		function sameLifecycle(a, b) {
			return a === b || a !== void 0 && b !== void 0 && a.mode === b.mode && a.idleTimeoutSec === b.idleTimeoutSec;
		}
		/**
		* The credentials pane: the row's `env` (stdio) or `headers` (HTTP) as fields,
		* read from and written back to the JSON on the config pane.
		*
		* One datum with two views, rather than a second copy of it: a pasted spec, a
		* fixed command and a credential all end in the same save, so the JSON box has
		* to stay the thing that is written.
		* @param props.json - the JSON box's current text.
		* @param props.kind - the map this transport carries.
		* @param props.baseline - the values the pane opened with, for the changed-only merge.
		* @param props.disabled - whether the row's actions are closed.
		* @param props.onPush - apply one field's edit to the JSON box.
		* @param props.t - the section's translator.
		* @returns the credential fields, or why they cannot be shown.
		*/
		function McpCredentialsPane({ json, kind, baseline, disabled, onPush, t }) {
			const values = credentialValues(json, kind);
			if (values === void 0) return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
				className: McpSection_module_css_default.fieldHint,
				role: "status",
				children: t("mcp.credential.unreadable")
			});
			const label = kind === "env" ? t("mcp.credential.env") : t("mcp.credential.header");
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: McpSection_module_css_default.formField,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: McpSection_module_css_default.formLabel,
						children: label
					}),
					values.entries.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: McpSection_module_css_default.fieldHint,
						children: t("mcp.credential.empty")
					}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: McpSection_module_css_default.credentialFields,
						children: values.entries.map(([key, value]) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: McpSection_module_css_default.credentialField,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: McpSection_module_css_default.credentialKey,
								children: key
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Input, {
								value,
								disabled: disabled || !values.editable,
								"aria-label": key,
								spellCheck: false,
								onChange: (event) => {
									onPush(kind, key, event.currentTarget.value);
								}
							})]
						}, key))
					}),
					values.editable ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: McpSection_module_css_default.descOver,
						children: t("mcp.credential.unreadable")
					})
				]
			});
		}
		/** Modal editor split into a pane for the row's fields and a pane for its tools. */
		function McpEditor({ open, standalone = false, mode, server, disabled, busy, error, describeMcp, listMcpTools, readMcpToolsCache, presets, presetName, plane, tab: openTab, globalWritable, globalCreatable, onEnableGlobal, preset, descriptionInitial, onUpdateDescription, toolRulesInitial, onUpdateTools, lifecycleDefault, lifecycleOverride, loading, onUpdateLifecycle, t, onClose, onRemove, onSubmit, onSaved }) {
			const [tab, setTab] = (0, react.useState)(openTab);
			const tabId = (0, react.useId)();
			/**
			* A new row's home, as this dialog's own field: the empty value is the global
			* plane, any other value a preset id. An edited row's home is never this field
			* — it keeps its own plane — so the value only decides an add.
			*/
			const [choice, setChoice] = (0, react.useState)(initialTarget(plane, preset));
			/**
			* Whether this dialog's own creation call opened the global plane. The section
			* re-reads the roster afterwards, but the answer has to hold in this form even
			* before that read lands, so the dialog keeps it too.
			*/
			const [globalEnabled, setGlobalEnabled] = (0, react.useState)(false);
			const [enablingGlobal, setEnablingGlobal] = (0, react.useState)(false);
			const [presetOptions, setPresetOptions] = (0, react.useState)([]);
			/** Whether the preset read answered, so an empty list can be told from a pending one. */
			const [presetLoaded, setPresetLoaded] = (0, react.useState)(false);
			const [title, setTitle] = (0, react.useState)(server?.serverName ?? "");
			const [description, setDescription] = (0, react.useState)(descriptionInitial);
			/**
			* The row's auto-close choice as this form holds it. Like the description
			* and the tool rules, it is written on Save, once the row exists.
			*/
			const [lifecycleChoice, setLifecycleChoice] = (0, react.useState)(lifecycleOverride);
			const [json, setJson] = (0, react.useState)("");
			/**
			* The JSON box as it stood when the credentials pane opened, so a save only
			* writes back the values the user actually changed: a later spec load, or a
			* value left as the box spelled it, must survive untouched.
			*/
			const [credentialBase, setCredentialBase] = (0, react.useState)("");
			/**
			* The box's current text, for a merge that runs from a click rather than from
			* a render. A `setJson` is not visible to a handler that started in the same
			* tick, and the pane's own writes all land here too.
			*/
			const jsonBox = (0, react.useRef)("");
			/**
			* Whether the user has named the row themselves.
			*
			* The name is derivable from the spec (`@scope/pkg` → `pkg`), so a new row is
			* named as soon as its JSON says what it is. Typing in the field takes the name
			* back: from then on the JSON never touches it again.
			*/
			const nameTouched = (0, react.useRef)(false);
			const [localError, setLocalError] = (0, react.useState)(null);
			/**
			* Have the Host create the global plane's file, for a write that names the
			* global plane and has no file to land in yet.
			*
			* Choosing that plane is what asks for the file — the call is the fix for the
			* closed plane, so the picker does not have to send the user to a second
			* control — and a new row starts on that plane, so opening its dialog asks
			* just the same.
			* @returns whether the global plane is writable now.
			*/
			const ensureGlobal = async () => {
				if (globalWritable || globalEnabled) return true;
				if (!globalCreatable || enablingGlobal) return false;
				setEnablingGlobal(true);
				try {
					const outcome = await onEnableGlobal();
					if (outcome === "ready") {
						setGlobalEnabled(true);
						return true;
					}
					if (outcome === "pending") setLocalError(t("mcp.global.createdPending"));
					return false;
				} finally {
					setEnablingGlobal(false);
				}
			};
			/**
			* What is wrong with the JSON box, if anything, shown under the box itself.
			*
			* A document that cannot be read is the one failure the user can fix right
			* there, so its reason sits beside the field rather than on the form's shared
			* error line at the bottom of the dialog.
			*/
			const [jsonError, setJsonError] = (0, react.useState)(null);
			const [configNotice, setConfigNotice] = (0, react.useState)(null);
			const [probe, setProbe] = (0, react.useState)(null);
			/** Only the current form's request may publish feedback; also guards same-tick clicks. */
			const probeRun = (0, react.useRef)(null);
			const resetProbe = () => {
				probeRun.current = null;
				setProbe(null);
			};
			/** Replace the JSON document with one of the complete transport examples. */
			const applySpecExample = (text) => {
				resetProbe();
				jsonBox.current = text;
				setJson(text);
				setJsonError(null);
				setLocalError(null);
				syncName(text);
			};
			const close = () => {
				resetProbe();
				onClose();
			};
			/** Whether the deletion is in flight; the footer's other actions wait for it. */
			const [removing, setRemoving] = (0, react.useState)(false);
			/**
			* Why the last deletion was refused, on the dialog's own error line.
			*
			* The save's `error` arrives from the section with a "save failed" prefix
			* already framing it, so a deletion's reason has to be framed here.
			*/
			const [removeError, setRemoveError] = (0, react.useState)(null);
			const [probing, setProbing] = (0, react.useState)(false);
			/**
			* What the rendered listing was taken for, so opening the pane again after the
			* form changed lists again instead of showing a listing that no longer
			* describes the row.
			*/
			const listedFor = (0, react.useRef)(null);
			/**
			* Normalized connection identity read when editing an existing row. Null in
			* add mode or whenever the stored row could not be read or parsed on open,
			* so saving treats the connection as changed and triggers a background read.
			*/
			const openedKey = (0, react.useRef)(null);
			/**
			* Which tool listing is the one on screen. A response that answers an older
			* request — the user moved to another row while one was in flight — must not
			* write that row's tools here, so every writer checks its run against this.
			*/
			const toolsRun = (0, react.useRef)(0);
			const [tools, setTools] = (0, react.useState)(null);
			/**
			* Where the rendered listing came from: a recording this pane did not connect
			* for, or the connection the pane's refresh opened. The pane says which,
			* because a recorded list is not evidence the server answers right now.
			*/
			const [toolsSource, setToolsSource] = (0, react.useState)(null);
			/**
			* Whether the rendered listing may be only the start of the server's list:
			* the walk could not reach its end, so the count on screen is a floor.
			*/
			const [toolsTruncated, setToolsTruncated] = (0, react.useState)(false);
			const [hiddenTools, setHiddenTools] = (0, react.useState)(() => /* @__PURE__ */ new Set());
			const [toolsBusy, setToolsBusy] = (0, react.useState)(false);
			const [toolsError, setToolsError] = (0, react.useState)(null);
			const editKey = `${server?.scope ?? ""}:${server?.presetId ?? ""}:${server?.entryId ?? ""}`;
			/** The transport the JSON box describes, or undefined while the box cannot be read. */
			const specType = (() => {
				try {
					return parseSpecText(json, t("mcp.form.jsonInvalid")).spec.type;
				} catch {
					return;
				}
			})();
			/** The credential map this row's transport carries; `env` until the transport is known. */
			const credentialKind = specType === void 0 || specType === "stdio" ? "env" : "headers";
			const specIsStdio = specType === "stdio";
			/**
			* Name a new row from the spec it describes, while the user has not named it.
			*
			* The name is the one field of this form the JSON already answers — a spec's
			* `args`/`url` imply it — so asking for it before the paste is asking for
			* something the dialog can fill in. An edited row keeps its own name: renaming
			* it is a deliberate act, not a side effect of touching the JSON.
			* @param text - the JSON box's current text.
			*/
			const syncName = (text) => {
				if (mode !== "add" || nameTouched.current) return;
				try {
					const parsed = parseSpecText(text, t("mcp.form.jsonInvalid"));
					const suggested = parsed.serverName ?? serverNameFromSpec(parsed.spec);
					if (suggested !== "") setTitle(suggested);
				} catch {}
			};
			/**
			* Apply one credential field to the JSON box, which is the document the save
			* reads. A box this pane cannot parse or write leaves the field as it was: the
			* config pane is where a broken document gets fixed.
			*/
			const pushCredential = (kind, key, value) => {
				const next = credentialText(jsonBox.current, kind, key, value);
				if (next === void 0) return;
				resetProbe();
				jsonBox.current = next;
				setJson(next);
				syncName(next);
			};
			/**
			* Fold the credential fields the user changed into the form's JSON.
			*
			* Only the changed ones: the pane edits the box the user also edits by hand,
			* and a value it never showed must not be replaced by the version it read
			* when it opened.
			* @param text - the JSON box's current text.
			* @returns the text to save, or the input unchanged when nothing was edited.
			*/
			const mergeCredentials = (text) => mergeCredentialEdits(text, credentialBase);
			/**
			* Connect once and list what the server publishes.
			* @param spec - transport to connect with.
			* @param serverName - namespace for diagnostics; required by the Host.
			* @param fromRules - seed the checkboxes from the row's stored rules (the
			*   dialog's first listing); a later listing of the same row keeps the user's
			*   own choices and treats tools it has not seen before as enabled.
			*/
			/**
			* Which of a listing's tools start out hidden.
			* @param previous - the set on screen now, which a later listing keeps.
			* @param rows - the listing just read.
			* @param fromRules - seed from the row's stored rules (the pane's first listing).
			* @returns the set to render.
			*/
			const hiddenAfter = (previous, rows, fromRules) => {
				const filter = parseMcpToolFilter(toolRulesInitial);
				const next = /* @__PURE__ */ new Set();
				for (const row of rows) if (fromRules ? !admits(filter, row.name) : previous.has(row.name)) next.add(row.name);
				return next;
			};
			const loadTools = (spec, serverName, fromRules) => {
				if (serverName.trim() === "") {
					setToolsError(t("mcp.form.toolsNeedsName"));
					return;
				}
				const run = ++toolsRun.current;
				setToolsBusy(true);
				setToolsError(null);
				listMcpTools({
					spec,
					serverName
				}).then((result) => {
					if (toolsRun.current !== run) return;
					setTools(result.tools);
					setToolsTruncated(result.truncated === true);
					listedFor.current = listingKey(serverName, spec);
					setToolsSource("live");
					setHiddenTools((previous) => hiddenAfter(previous, result.tools, fromRules));
					setToolsBusy(false);
				}, (cause) => {
					if (toolsRun.current !== run) return;
					setToolsError(t("mcp.form.toolsFailed").replace("{reason}", failureReason(cause)));
					setToolsBusy(false);
				});
			};
			/**
			* The identity of one listing: the namespace and the spec it was taken for.
			* @param serverName - namespace the listing used.
			* @param spec - transport the listing connected with.
			* @returns the key two listings are compared by.
			*/
			const listingKey = (serverName, spec) => `${serverName}\u0000${JSON.stringify(spec)}`;
			/**
			* The reason the JSON box cannot be used, or null when it describes a usable
			* connection.
			*
			* The two levels the save checks, and nothing else: whether the document
			* parses, and whether the transport it describes is structurally complete. A
			* missing server name is not this box's business, and what only the Host can
			* answer (whether a `${...}` reference resolves) stays with the roster.
			* @param text - the JSON box's current text.
			* @returns the localized reason, or null when the box is usable.
			*/
			const jsonProblem = (text) => {
				try {
					const blocking = diagnoseMcpSpec(parseSpecText(text, t("mcp.form.jsonInvalid")).spec, {}).filter(isBlockingConfigIssue);
					return blocking.length === 0 ? null : formatMcpConfigIssues(blocking, t);
				} catch (cause) {
					return cause instanceof Error ? cause.message : t("mcp.form.jsonInvalid");
				}
			};
			/** Probe the unsaved connection without admitting tools or saving the MCP row. */
			const probeConnection = async () => {
				if (!open || mode !== "add" || formDisabled || probing || probeRun.current !== null) return;
				resetProbe();
				setLocalError(null);
				const problem = jsonProblem(jsonBox.current);
				setJsonError(problem);
				if (problem !== null) return;
				const parsed = parseSpecText(jsonBox.current, t("mcp.form.jsonInvalid"));
				const serverName = (title.trim() !== "" ? title.trim() : parsed.serverName ?? "").trim();
				if (serverName === "") {
					setLocalError(t("mcp.form.required"));
					return;
				}
				const run = {};
				probeRun.current = run;
				setProbe({ status: "pending" });
				try {
					const result = await listMcpTools({
						spec: parsed.spec,
						serverName
					});
					if (probeRun.current !== run) return;
					setProbe({
						status: "success",
						count: result.tools.length,
						local: parsed.spec.type === "stdio",
						truncated: result.truncated === true
					});
				} catch (cause) {
					if (probeRun.current !== run) return;
					setProbe({
						status: "failed",
						reason: failureReason(cause)
					});
				} finally {
					if (probeRun.current === run) probeRun.current = null;
				}
			};
			/**
			* The spec and namespace the form currently describes, or null when there is
			* nothing to list.
			*
			* A box that cannot be read is reported beside itself and the pane holding it
			* comes back into view — a connection error about a spec that was never
			* readable would name the wrong thing. A row with no name yet says so in this
			* pane, because the name is the pane's own requirement.
			* @returns what a listing would connect with, or null when it cannot start.
			*/
			const listingTarget = () => {
				const problem = jsonProblem(json);
				if (problem !== null) {
					setJsonError(problem);
					setTab("config");
					return null;
				}
				const parsed = parseSpecText(json, t("mcp.form.jsonInvalid"));
				const serverName = (title.trim() !== "" ? title.trim() : parsed.serverName ?? "").trim();
				if (serverName === "") {
					setToolsError(t("mcp.form.toolsNeedsName"));
					return null;
				}
				return {
					spec: parsed.spec,
					serverName
				};
			};
			/**
			* List the tools of the spec the form currently shows. The JSON box is the
			* source, so an edited command or url is listed as edited.
			* @param fromRules - seed the checkboxes from the row's stored rules.
			*/
			const loadToolsFromForm = (fromRules) => {
				const target = listingTarget();
				if (target === null) return;
				loadTools(target.spec, target.serverName, fromRules);
			};
			/**
			* Show what a previous discovery recorded, when it recorded this exact spec.
			*
			* Re-opening a row's pane is the common case, and its recording is the whole
			* answer for it: the pane's own refresh is what connects. An edited form has a
			* different identity, so it finds nothing and lists once, as it always did.
			* @param spec - transport the form describes.
			* @param serverName - namespace the connection uses.
			* @param fromRules - seed the checkboxes from the row's stored rules.
			*/
			const loadCachedTools = (spec, serverName, fromRules) => {
				if (serverName.trim() === "") {
					setToolsError(t("mcp.form.toolsNeedsName"));
					return;
				}
				const run = ++toolsRun.current;
				readMcpToolsCache({
					spec,
					serverName
				}).then((result) => {
					if (toolsRun.current !== run) return;
					if (!result.cached) {
						loadTools(spec, serverName, fromRules);
						return;
					}
					setTools(result.tools);
					setToolsTruncated(result.truncated === true);
					setToolsSource("cache");
					listedFor.current = listingKey(serverName, spec);
					setHiddenTools((previous) => hiddenAfter(previous, result.tools, fromRules));
					setToolsError(null);
				}, () => {
					loadTools(spec, serverName, fromRules);
				});
			};
			/** Read the recording for the spec the form currently shows. */
			const loadCachedToolsFromForm = (fromRules) => {
				const target = listingTarget();
				if (target === null) return;
				loadCachedTools(target.spec, target.serverName, fromRules);
			};
			/**
			* Opening the tools pane fills it from what the Host already recorded, and
			* connects only when nothing is recorded for the spec on screen.
			*
			* Connecting spawns a child process for stdio rows, so the pane does it for a
			* row that has no recording yet, and the pane's refresh button is what
			* connects after that. A listing of the same spec stays as it is: the pane
			* opens on the answer it already has instead of asking for it again.
			* `tools` stays null until a listing was actually shown, which is what keeps
			* the save from rewriting the stored rules with an empty set.
			*
			* A row that cannot carry rules (a global row) is listed as well: seeing what
			* a server publishes, and what each definition costs, is the pane's other
			* half, and it needs no rule to be useful. Its controls stay disabled.
			*/
			const pickTab = (next) => {
				setTab(next);
				if (next !== "tools" || probing || toolsBusy) return;
				if (tools === null) {
					loadCachedToolsFromForm(true);
					return;
				}
				if (jsonProblem(json) !== null) return;
				const parsed = parseSpecText(json, t("mcp.form.jsonInvalid"));
				const serverName = (title.trim() !== "" ? title.trim() : parsed.serverName ?? "").trim();
				if (listedFor.current === listingKey(serverName, parsed.spec)) return;
				loadCachedTools(parsed.spec, serverName, false);
			};
			(0, react.useEffect)(() => {
				resetProbe();
				if (!open) return;
				let current = true;
				setLocalError(null);
				setJsonError(null);
				setConfigNotice(null);
				setTab(openTab);
				setChoice(initialTarget(plane, preset));
				setGlobalEnabled(false);
				setEnablingGlobal(false);
				setPresetLoaded(false);
				nameTouched.current = false;
				setTitle(server?.serverName ?? "");
				setDescription(descriptionInitial);
				setLifecycleChoice(lifecycleOverride);
				setTools(null);
				setToolsSource(null);
				setToolsTruncated(false);
				listedFor.current = null;
				openedKey.current = null;
				toolsRun.current += 1;
				setHiddenTools(/* @__PURE__ */ new Set());
				setToolsError(null);
				setToolsBusy(false);
				setProbing(false);
				setRemoving(false);
				setRemoveError(null);
				presets().then((list) => {
					if (!current) return;
					setPresetOptions(list);
					setPresetLoaded(true);
					setChoice((previous) => {
						if (previous !== "" || mode !== "add") return previous;
						return plane === "global" && (globalWritable || globalCreatable) ? previous : list[0]?.id ?? previous;
					});
					if (mode === "add" && plane === "global" && !globalWritable && globalCreatable) ensureGlobal().then((ready) => {
						if (!current || ready) return;
						setChoice((previous) => previous === "" ? list[0]?.id ?? previous : previous);
					});
				}, () => {
					if (current) {
						setPresetOptions([]);
						setPresetLoaded(true);
					}
				});
				if (mode === "edit" && server?.entryId) {
					setProbing(true);
					describeMcp({
						target: server.scope === "global" ? { scope: "global" } : {
							scope: "preset",
							agentPreset: server.presetId ?? ""
						},
						entryId: server.entryId
					}).then((described) => {
						if (!current) return;
						const text = specJson(described);
						const initialName = (described.serverName || server.serverName).trim();
						try {
							const parsed = parseSpecText(text, "");
							openedKey.current = normalizedConnectionKey(mcpEntryConfig(parsed.spec, initialName));
						} catch {
							openedKey.current = null;
						}
						jsonBox.current = text;
						setJson(text);
						setCredentialBase(text);
						setProbing(false);
					}, () => {
						if (!current) return;
						const text = specJson(void 0);
						jsonBox.current = text;
						setJson(text);
						setCredentialBase(text);
						setProbing(false);
					});
				} else {
					const text = specJson(void 0);
					jsonBox.current = text;
					setJson(text);
					setCredentialBase(text);
				}
				return () => {
					current = false;
					probeRun.current = null;
				};
			}, [
				editKey,
				mode,
				open,
				openTab,
				server,
				descriptionInitial,
				presets
			]);
			const submit = async () => {
				try {
					const parsed = parseSpecText(mergeCredentials(json), t("mcp.form.jsonInvalid"));
					const serverName = (title.trim() !== "" ? title.trim() : parsed.serverName ?? "").trim();
					if (serverName === "") throw new Error(t("mcp.form.required"));
					const spec = parsed.spec;
					const entryConfig = mcpEntryConfig(spec, serverName);
					const configIssue = diagnoseMcpSpec(spec, {});
					const blocking = configIssue.filter(isBlockingConfigIssue);
					if (blocking.length > 0) throw new Error(formatMcpConfigIssues(blocking, t));
					setConfigNotice(configIssue.length === 0 ? null : t("mcp.form.pendingConfig"));
					const target = editorTarget(mode, server, choice);
					if (target === void 0) throw new Error(noTargetReason);
					const entryId = mode === "edit" ? server?.entryId ?? "" : void 0;
					if (mode === "edit" && entryId === "") throw new Error(t("mcp.form.required"));
					const request = {
						target,
						serverName,
						spec,
						...entryId === void 0 ? {} : { entryId }
					};
					try {
						await onSubmit(request);
					} catch {
						return;
					}
					const key = server === void 0 ? mcpRowKeyOf(target.scope === "global" ? "global" : "preset", target.scope === "global" ? void 0 : target.agentPreset, serverName) : mcpRowKey(server);
					if (description.trim() !== descriptionInitial.trim()) await onUpdateDescription(key, description.trim());
					if (tools !== null && !toolsReadOnly) await onUpdateTools(key, tools.filter((tool) => hiddenTools.has(tool.name)).map((tool) => `!${tool.name}`));
					if (spec.type === "stdio" && !sameLifecycle(lifecycleChoice, lifecycleOverride)) await onUpdateLifecycle(key, lifecycleChoice);
					if (mode === "add" || openedKey.current === null || normalizedConnectionKey(entryConfig) !== openedKey.current) onSaved({
						spec,
						serverName
					});
					else onSaved();
				} catch (cause) {
					setTab("config");
					const fromJson = jsonProblem(mergeCredentials(json));
					if (fromJson === null) setLocalError(cause instanceof Error ? cause.message : t("mcp.form.jsonInvalid"));
					else {
						setJsonError(fromJson);
						setLocalError(null);
					}
				}
			};
			/**
			* Delete the row this dialog edits, on the click: there is no confirmation
			* step and no retry.
			*
			* The section reports the outcome. It closes this dialog once the row is
			* gone; when the Host refused, the rejection is caught here and its reason
			* shown on the dialog's error line, so the row that is still there stays on
			* screen with the reason beside it. Whether to try again is the reader's
			* call, made with that reason in view.
			*/
			const remove = async () => {
				if (onRemove === void 0) return;
				setRemoving(true);
				setLocalError(null);
				setRemoveError(null);
				try {
					await onRemove();
				} catch (cause) {
					setRemoveError(failureReason(cause));
				} finally {
					setRemoving(false);
				}
			};
			const toggleTool = (name) => {
				setHiddenTools((previous) => {
					const next = new Set(previous);
					if (next.has(name)) next.delete(name);
					else next.add(name);
					return next;
				});
			};
			const readOnlyRow = mode === "edit" && server !== void 0 && !server.writable;
			const formDisabled = disabled || busy || readOnlyRow;
			const removable = mode === "edit" && server !== void 0 && server.entryId !== null && onRemove !== void 0;
			const enabledCount = tools === null ? 0 : tools.length - tools.filter((tool) => hiddenTools.has(tool.name)).length;
			/**
			* What the current checkboxes cost a request: the definitions that stay in it,
			* and the ones the rules would keep out. Both are the same local estimate the
			* per-tool numbers use, summed.
			*/
			const loadedTokens = tools === null ? 0 : tools.reduce((sum, tool) => sum + (hiddenTools.has(tool.name) ? 0 : tool.tokens), 0);
			const droppedTokens = tools === null ? 0 : tools.reduce((sum, tool) => sum + (hiddenTools.has(tool.name) ? tool.tokens : 0), 0);
			const titleText = mode === "add" ? t("mcp.form.addTitle") : t("mcp.form.editTitle");
			const rulesNowhere = loading === "eager";
			const globalTarget = mode === "edit" ? server?.scope === "global" : choice === "";
			const toolsReadOnly = globalTarget || rulesNowhere;
			/** The global plane after this dialog's own creation call, before the roster re-read lands. */
			const globalWritableNow = globalWritable || globalEnabled;
			/**
			* Whether the picker may name the global plane.
			*
			* The Host can create the missing file only when the profile mounts no
			* writable Include of its own (`globalCreatable`); a composition with several
			* Includes or an unreadable one stays closed. Choosing the global entry is what
			* triggers the creation, so the entry is offered when the Host can act on it.
			*/
			const globalSelectable = globalWritableNow || globalCreatable;
			const noTarget = mode === "add" && choice === "" && !globalWritableNow;
			const noTargetReason = presetLoaded && presetOptions.length === 0 ? t("mcp.form.noTarget") : t("mcp.global.unavailable");
			/**
			* Switch a new row's home. The global plane is asked for its file first when
			* it has none, and a plane that stays closed leaves the home as it was.
			* @param next - the chosen home; the empty value is the global plane.
			*/
			const pickTarget = async (next) => {
				setLocalError(null);
				if (next === "" && !await ensureGlobal()) return;
				setChoice(next);
			};
			/** The plane this row is written to, as the dialog states it for an edited row. */
			const scopeLabel = mode === "edit" ? server?.scope === "global" ? t("mcp.scopeGlobal") : presetName(presetOptions.find((preset) => preset.id === server?.presetId) ?? { id: server?.presetId ?? "" }) : void 0;
			const dialogClassName = [McpSection_module_css_default.mcpEditorDialog, standalone ? McpSection_module_css_default.mcpEditorDialogStandalone : ""].filter(Boolean).join(" ");
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Modal, {
				open,
				onClose: close,
				title: titleText,
				closeLabel: t("mcp.form.close"),
				description: t("mcp.form.hint"),
				className: dialogClassName,
				contentClassName: McpSection_module_css_default.mcpEditorContent ?? "",
				footer: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: McpSection_module_css_default.formActions,
					children: [
						removable ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							variant: "outline",
							size: "sm",
							className: McpSection_module_css_default.removeButton,
							onClick: () => {
								remove();
							},
							disabled: formDisabled || removing,
							children: removing ? t("mcp.form.removing") : t("mcp.form.remove")
						}) : null,
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							variant: "outline",
							size: "sm",
							onClick: close,
							disabled: busy || removing,
							children: t("mcp.form.cancel")
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							variant: "primary",
							size: "sm",
							onClick: () => {
								submit();
							},
							disabled: formDisabled || noTarget || removing,
							children: busy && !removing ? t("mcp.form.saving") : t("mcp.form.save")
						})
					]
				}),
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: McpSection_module_css_default.mcpForm,
					children: [
						readOnlyRow ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: McpSection_module_css_default.fieldHint,
							role: "status",
							children: t(MCP_READ_ONLY_REASON[server.readOnly ?? "composed-row"])
						}) : null,
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.SegmentedTabs, {
							className: McpSection_module_css_default.editorTabs,
							label: t("mcp.form.tabs"),
							value: tab,
							onChange: pickTab,
							items: [
								{
									value: "config",
									label: t("mcp.form.tabConfig"),
									id: `${tabId}-config-tab`,
									panelId: `${tabId}-config-panel`
								},
								{
									value: "credentials",
									label: t("mcp.credential.tab"),
									id: `${tabId}-credentials-tab`,
									panelId: `${tabId}-credentials-panel`
								},
								{
									value: "tools",
									label: t("mcp.form.tabTools"),
									id: `${tabId}-tools-tab`,
									panelId: `${tabId}-tools-panel`
								}
							]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							id: `${tabId}-config-panel`,
							role: "tabpanel",
							"aria-labelledby": `${tabId}-config-tab`,
							className: McpSection_module_css_default.editorPanel,
							hidden: tab !== "config",
							children: [
								mode === "add" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
									className: McpSection_module_css_default.formField,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(McpTargetSelect, {
										label: t("mcp.form.scope"),
										value: choice,
										presets: presetOptions,
										presetName,
										globalSelectable,
										disabled: formDisabled || enablingGlobal,
										onChange: (next) => {
											pickTarget(next);
										},
										t
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: McpSection_module_css_default.fieldHint,
										children: t("mcp.form.scope.hint")
									})]
								}), globalWritableNow ? null : globalCreatable ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: McpSection_module_css_default.fieldHint,
									children: enablingGlobal ? t("mcp.global.enabling") : t("mcp.global.selectCreates")
								}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: McpSection_module_css_default.fieldHint,
									children: noTargetReason
								})] }) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
									className: McpSection_module_css_default.formField,
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: McpSection_module_css_default.formLabel,
											children: t("mcp.form.scope")
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: McpSection_module_css_default.fieldHint,
											children: scopeLabel
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: McpSection_module_css_default.fieldHint,
											children: t("mcp.form.scope.hint")
										})
									]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: McpSection_module_css_default.formField,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
										className: McpSection_module_css_default.formLabel,
										children: [t("mcp.form.serverName"), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: McpSection_module_css_default.requiredMark,
											"aria-hidden": "true",
											children: "*"
										})]
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Input, {
										value: title,
										disabled: formDisabled,
										"aria-label": t("mcp.form.serverName"),
										"aria-required": "true",
										onChange: (event) => {
											nameTouched.current = true;
											resetProbe();
											setTitle(event.currentTarget.value);
											setLocalError(null);
										}
									})]
								}),
								loading === "eager" ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
									className: McpSection_module_css_default.formField,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: McpSection_module_css_default.formLabel,
										children: t(loading === "lazy" ? "mcp.form.description.lazy" : "mcp.form.description")
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Input, {
										value: description,
										disabled: formDisabled,
										"aria-label": t(loading === "lazy" ? "mcp.form.description.lazy" : "mcp.form.description"),
										onChange: (event) => {
											setDescription(event.currentTarget.value);
											setLocalError(null);
										}
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: McpSection_module_css_default.formField,
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: McpSection_module_css_default.formLabel,
											children: [
												t("mcp.form.json"),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: McpSection_module_css_default.requiredMark,
													"aria-hidden": "true",
													children: "*"
												}),
												jsonError === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: McpSection_module_css_default.fieldError,
													role: "alert",
													children: jsonError
												})
											]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: McpSection_module_css_default.jsonExamples,
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
												variant: "outline",
												size: "sm",
												disabled: formDisabled,
												onClick: () => {
													applySpecExample(SPEC_EXAMPLES.stdio);
												},
												children: t("mcp.form.exampleStdio")
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
												variant: "outline",
												size: "sm",
												disabled: formDisabled,
												onClick: () => {
													applySpecExample(SPEC_EXAMPLES["streamable-http"]);
												},
												children: t("mcp.form.exampleStreamableHttp")
											})]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("textarea", {
											className: McpSection_module_css_default.formJson,
											value: json,
											disabled: formDisabled,
											spellCheck: false,
											"aria-label": t("mcp.form.json"),
											"aria-required": "true",
											"aria-invalid": jsonError !== null,
											onChange: (event) => {
												resetProbe();
												jsonBox.current = event.currentTarget.value;
												setJson(event.currentTarget.value);
												syncName(event.currentTarget.value);
												setJsonError(null);
												setLocalError(null);
											},
											onBlur: () => {
												setJsonError(jsonProblem(jsonBox.current));
											}
										})
									]
								}),
								specIsStdio && loading !== "eager" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: McpSection_module_css_default.formField,
									"data-lifecycle-override": "",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: McpSection_module_css_default.formLabel,
											children: t("mcp.form.lifecycle")
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)(McpLifecycleControl, {
											value: lifecycleChoice,
											defaultPolicy: lifecycleDefault,
											allowDefault: true,
											disabled: formDisabled,
											onChange: setLifecycleChoice,
											label: t("mcp.form.lifecycle"),
											t
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: McpSection_module_css_default.fieldHint,
											children: t("mcp.form.lifecycle.hint")
										})
									]
								}) : null,
								mode === "add" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: McpSection_module_css_default.formField,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", { children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
										variant: "outline",
										size: "sm",
										disabled: formDisabled || probing || probe?.status === "pending",
										onClick: () => {
											probeConnection();
										},
										children: t("mcp.form.probe")
									}) }), probe === null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: McpSection_module_css_default.fieldHint,
										children: t("mcp.form.probeHint")
									}) : probe.status === "pending" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: McpSection_module_css_default.fieldHint,
										role: "status",
										children: t("mcp.form.probePending")
									}) : probe.status === "success" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
										className: McpSection_module_css_default.fieldHint,
										role: "status",
										children: [t(probe.local ? "mcp.form.probeSuccessLocal" : "mcp.form.probeSuccessRemote").replace("{n}", probe.count.toLocaleString()), probe.truncated ? ` ${t("mcp.form.probeTruncated").replace("{n}", probe.count.toLocaleString())}` : ""]
									}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: McpSection_module_css_default.formError,
										role: "alert",
										children: t("mcp.form.probeFailed").replace("{reason}", probe.reason)
									})]
								}) : null,
								probing ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
									className: McpSection_module_css_default.mcpStatus,
									children: t("mcp.loading")
								}) : null
							]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							id: `${tabId}-credentials-panel`,
							role: "tabpanel",
							"aria-labelledby": `${tabId}-credentials-tab`,
							className: McpSection_module_css_default.editorPanel,
							hidden: tab !== "credentials",
							children: probing ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: McpSection_module_css_default.mcpStatus,
								children: t("mcp.credential.busy")
							}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(McpCredentialsPane, {
								json,
								kind: credentialKind,
								baseline: credentialBase,
								disabled: formDisabled,
								onPush: pushCredential,
								t
							})
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							id: `${tabId}-tools-panel`,
							role: "tabpanel",
							"aria-labelledby": `${tabId}-tools-tab`,
							className: McpSection_module_css_default.editorPanel,
							hidden: tab !== "tools",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: McpSection_module_css_default.toolsHead,
									children: [tools !== null && !toolsReadOnly ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: McpSection_module_css_default.toolsCount,
										children: `${enabledCount}/${tools.length}`
									}) : null, /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
										className: McpSection_module_css_default.toolsActions,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
											variant: "outline",
											size: "sm",
											disabled: formDisabled || toolsBusy,
											onClick: () => {
												loadToolsFromForm(tools === null);
											},
											children: t("mcp.form.toolsRefresh")
										}), tools !== null && tools.length > 0 && !toolsReadOnly ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
											variant: "ghost",
											size: "sm",
											disabled: formDisabled,
											onClick: () => {
												setHiddenTools(/* @__PURE__ */ new Set());
											},
											children: t("mcp.form.toolsAll")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
											variant: "ghost",
											size: "sm",
											disabled: formDisabled,
											onClick: () => {
												setHiddenTools(new Set(tools.map((tool) => tool.name)));
											},
											children: t("mcp.form.toolsNone")
										})] }) : null]
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: McpSection_module_css_default.fieldHint,
									children: toolsReadOnly ? t(globalTarget ? "mcp.form.toolsGlobal" : "mcp.form.toolsEager") : t("mcp.form.toolsHint").replace("{n}", loadedTokens.toLocaleString()).replace("{m}", droppedTokens.toLocaleString())
								}),
								toolsSource === "cache" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
									className: McpSection_module_css_default.mcpStatus,
									role: "status",
									children: t("mcp.form.toolsCached")
								}) : null,
								tools !== null && toolsTruncated ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
									className: McpSection_module_css_default.toolsNotice,
									role: "status",
									children: t("mcp.form.toolsTruncated").replace("{n}", tools.length.toLocaleString())
								}) : null,
								toolsError !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
									className: McpSection_module_css_default.formError,
									role: "alert",
									children: toolsError
								}) : null,
								tools !== null && tools.length === 0 && !toolsBusy ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
									className: McpSection_module_css_default.mcpStatus,
									children: t("mcp.form.toolsEmpty")
								}) : null,
								tools !== null && tools.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: McpSection_module_css_default.toolsList,
									children: tools.map((tool) => toolsReadOnly ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: `${McpSection_module_css_default.toolRow} ${McpSection_module_css_default.toolRowStatic}`,
										title: tool.description,
										children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: McpSection_module_css_default.toolName,
												children: tool.name
											}),
											tool.description === "" ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: McpSection_module_css_default.toolDesc,
												children: tool.description
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: McpSection_module_css_default.toolTokens,
												children: t("mcp.form.toolTokens").replace("{n}", tool.tokens.toLocaleString())
											})
										]
									}, tool.name) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
										className: McpSection_module_css_default.toolRow,
										title: tool.description,
										children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
												type: "checkbox",
												checked: !hiddenTools.has(tool.name),
												disabled: formDisabled,
												"aria-label": tool.name,
												onChange: () => {
													toggleTool(tool.name);
												}
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: McpSection_module_css_default.toolName,
												children: tool.name
											}),
											tool.description === "" ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: McpSection_module_css_default.toolDesc,
												children: tool.description
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: McpSection_module_css_default.toolTokens,
												children: t("mcp.form.toolTokens").replace("{n}", tool.tokens.toLocaleString())
											})
										]
									}, tool.name))
								}) : null,
								toolsBusy ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
									className: McpSection_module_css_default.toolsLoading,
									role: "status",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: McpSection_module_css_default.spinner,
										"aria-hidden": "true"
									}), t("mcp.form.toolsLoading")]
								}) : null
							]
						}),
						localError !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: McpSection_module_css_default.formError,
							role: "alert",
							children: localError
						}) : null,
						removeError !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: McpSection_module_css_default.formError,
							role: "alert",
							children: `${t("mcp.removeFailed")} ${removeError}`
						}) : null,
						configNotice !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: McpSection_module_css_default.mcpNotice,
							role: "status",
							children: configNotice
						}) : null,
						error !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: McpSection_module_css_default.formError,
							role: "alert",
							children: `${t("mcp.form.saveFailed")} ${error}`
						}) : null
					]
				})
			});
		}
		//#endregion
		//#region src/mcp-optimize.ts
		/** Every value {@link McpOptimizeFlags.proactive} accepts, in display order. */
		const MCP_PROACTIVE_MODES = Object.freeze([
			"off",
			"hint",
			"auto"
		]);
		/** The policy a deployment runs when its settings document says nothing. */
		const MCP_OPTIMIZE_DEFAULTS = Object.freeze({
			search: true,
			searchIndex: false,
			pageSize: 10,
			namesOnly: true,
			annotations: true,
			hideDestructive: false,
			proactive: "auto"
		});
		/** Accepted range of {@link McpOptimizeFlags.pageSize}. */
		const MCP_PAGE_SIZE_RANGE = Object.freeze({
			min: 1,
			max: 50
		});
		/**
		* Read one stored boolean, converging anything else to its default.
		* @param value - the stored value of any shape.
		* @param fallback - the default to use when the value is not a boolean.
		* @returns the stored boolean or the default.
		*/
		function readFlag(value, fallback) {
			return typeof value === "boolean" ? value : fallback;
		}
		/**
		* Read one stored number, clamping it into `range`.
		*
		* A settings document is hand-edited, so a value that is not a finite number in
		* range converges to the default rather than failing the namespace commit.
		* @param value - the stored value of any shape.
		* @param fallback - the default to use when the value is unusable.
		* @param range - inclusive bounds.
		* @returns the stored number, clamped, or the default.
		*/
		function readNumber(value, fallback, range) {
			if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
			return Math.min(range.max, Math.max(range.min, Math.round(value)));
		}
		/**
		* Read one stored proactive mode, converging anything else to its default.
		* @param value - the stored value of any shape.
		* @param fallback - the default to use when the value is not an accepted mode.
		* @returns the stored mode or the default.
		*/
		function readProactiveMode(value, fallback) {
			return MCP_PROACTIVE_MODES.includes(value) ? value : fallback;
		}
		/**
		* Converge one stored `optimize` value into the policy the Host runs under.
		* @param value - the stored value, of any shape; a non-object reads as "no settings".
		* @returns every field, taking the default for anything absent or malformed.
		*/
		function parseMcpOptimizeFlags(value) {
			const record = value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
			return {
				search: readFlag(record.search, MCP_OPTIMIZE_DEFAULTS.search),
				searchIndex: readFlag(record.searchIndex, MCP_OPTIMIZE_DEFAULTS.searchIndex),
				pageSize: readNumber(record.pageSize, MCP_OPTIMIZE_DEFAULTS.pageSize, MCP_PAGE_SIZE_RANGE),
				namesOnly: readFlag(record.namesOnly, MCP_OPTIMIZE_DEFAULTS.namesOnly),
				annotations: readFlag(record.annotations, MCP_OPTIMIZE_DEFAULTS.annotations),
				hideDestructive: readFlag(record.hideDestructive, MCP_OPTIMIZE_DEFAULTS.hideDestructive),
				proactive: readProactiveMode(record.proactive, MCP_OPTIMIZE_DEFAULTS.proactive)
			};
		}
		//#endregion
		//#region \0dsh-css:/Users/huangruijie/Workspace/dsh-plugins/dsh-mcp-manager/src/client/McpOptimizeSection.module.css.mjs
		const css = "._3ZkSq_section{box-sizing:border-box;flex-direction:column;gap:22px;width:100%;display:flex}._3ZkSq_unavailable{font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-tertiary);margin:0}._3ZkSq_group{flex-direction:column;display:flex}._3ZkSq_groupTitle{font:var(--dsw-font-s-14);color:var(--dsw-alias-label-primary);margin:0 0 2px;font-weight:600}._3ZkSq_groupHint{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary);margin:0 0 6px}._3ZkSq_row{border-bottom:.5px solid var(--dsw-alias-border-l2);justify-content:space-between;align-items:center;gap:16px;padding:14px 0;display:flex}._3ZkSq_rowStack{flex-direction:column;align-items:stretch;gap:8px}._3ZkSq_rowHead{flex-wrap:var(--mcp-row-head-wrap,nowrap);justify-content:space-between;align-items:center;gap:16px;display:flex}._3ZkSq_group>._3ZkSq_row:last-child{border-bottom:none;padding-bottom:2px}._3ZkSq_rowText{flex-direction:column;gap:3px;min-width:0;padding-right:24px;display:flex}._3ZkSq_rowLabel{font:var(--dsw-font-s-14);color:var(--dsw-alias-label-primary)}._3ZkSq_rowDesc{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary)}._3ZkSq_segmentPanel{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary)}._3ZkSq_rowControl{flex-wrap:wrap;flex:none;justify-content:flex-end;align-items:center;gap:8px;max-width:100%;display:inline-flex}._3ZkSq_rowState{min-width:42px;font:var(--dsw-font-xxs-12);text-align:right;color:var(--dsw-alias-label-tertiary)}._3ZkSq_rowState[data-state=saving]{color:var(--dsw-alias-label-secondary)}._3ZkSq_rowState[data-state=failed]{color:var(--dsw-alias-state-error-primary)}._3ZkSq_numberInput{width:88px}._3ZkSq_numberInput input{box-sizing:border-box;width:100%;height:32px;font:var(--dsw-font-xs-13);text-align:right;padding:0 10px}._3ZkSq_rowFill>*{flex:1;min-width:0}._3ZkSq_status{flex-direction:column;gap:8px;padding:14px 0;display:flex}._3ZkSq_statusHead{flex-wrap:wrap;align-items:center;gap:10px;display:flex}._3ZkSq_catalogSummary{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}._3ZkSq_statusActions{align-items:center;gap:6px;margin-left:auto;display:inline-flex}._3ZkSq_catalogEmpty{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary);margin:0}._3ZkSq_catalogFeedback{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}._3ZkSq_catalogFeedback p{margin:0}._3ZkSq_catalogFeedback ul{margin:4px 0 0;padding-left:20px}._3ZkSq_catalogFeedback[data-tone=success]{color:var(--dsw-alias-state-success-primary)}._3ZkSq_catalogFeedback[data-tone=warning]{color:var(--dsw-alias-state-warn-label)}._3ZkSq_catalogFeedback[data-tone=error]{color:var(--dsw-alias-state-error-primary)}._3ZkSq_failure{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-state-error-primary);margin:0}@media (pointer:coarse){._3ZkSq_row{min-height:44px}}";
		const tagId = "dsh-mcp-manager/McpOptimizeSection.module.css@ab9e14987141";
		const fileTag = "dsh-mcp-manager/McpOptimizeSection.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId) + "]") === null) {
			const stale = [...document.querySelectorAll("style[data-plugin-css]")].filter((el) => {
				const id = el.dataset.pluginCss;
				return id === fileTag || id.startsWith(fileTag + "@");
			});
			const tag = document.createElement("style");
			tag.dataset.pluginCss = tagId;
			tag.textContent = css;
			if (stale.length === 0) document.head.appendChild(tag);
			else {
				stale[0].before(tag);
				for (const el of stale) el.remove();
			}
		}
		var McpOptimizeSection_module_css_default = {
			"catalogEmpty": "_3ZkSq_catalogEmpty",
			"catalogFeedback": "_3ZkSq_catalogFeedback",
			"catalogSummary": "_3ZkSq_catalogSummary",
			"failure": "_3ZkSq_failure",
			"group": "_3ZkSq_group",
			"groupHint": "_3ZkSq_groupHint",
			"groupTitle": "_3ZkSq_groupTitle",
			"numberInput": "_3ZkSq_numberInput",
			"row": "_3ZkSq_row",
			"rowControl": "_3ZkSq_rowControl",
			"rowDesc": "_3ZkSq_rowDesc",
			"rowFill": "_3ZkSq_rowFill",
			"rowHead": "_3ZkSq_rowHead",
			"rowLabel": "_3ZkSq_rowLabel",
			"rowStack": "_3ZkSq_rowStack",
			"rowState": "_3ZkSq_rowState",
			"rowText": "_3ZkSq_rowText",
			"section": "_3ZkSq_section",
			"segmentPanel": "_3ZkSq_segmentPanel",
			"status": "_3ZkSq_status",
			"statusActions": "_3ZkSq_statusActions",
			"statusHead": "_3ZkSq_statusHead",
			"unavailable": "_3ZkSq_unavailable"
		};
		//#endregion
		//#region src/client/McpOptimizeSection.tsx
		/**
		* MCP context-budget panel: how much of a tool list enters the context.
		*
		* The second tab of the MCP settings page. The roster answers "which servers
		* exist and when may a session load one"; this panel answers the orthogonal
		* question the MCP client best-practices guide calls progressive discovery —
		* whether the model can search before loading or is offered tools before it
		* asks, whether a listing is paged,
		* whether argument schemas are deferred to the moment they are needed, and how
		* long a discovery result may be reused instead of reconnecting.
		*
		* Every control writes one field of the `mcp-manager` namespace's `optimize`
		* map through the shared controller, so the same document the Host reads is the
		* one this panel edits, and each row shows its own save state.
		*
		* Policy rows use host-style preferences. Persisted discovery state and its
		* remote-refresh / clear actions live inside the tool catalogue cache group.
		* @module dsh-mcp-manager/client/McpOptimizeSection
		*/
		/** The localized text for one row's save state. */
		function stateText$1(state, t) {
			if (state === "saving") return t("opt.state.saving");
			if (state === "failed") return t("opt.state.failed");
			return "";
		}
		/**
		* The localized headline for one failed save.
		* @param cause - the rejection the write failed with.
		* @param t - the section's translator.
		* @returns a localized line, with the raw reason kept as technical detail.
		*/
		function saveFailureMessage(cause, t) {
			const code = cause?.code;
			const detail = cause instanceof Error ? cause.message : String(cause);
			return code === "not-writable" ? t("opt.save.notWritable") : `${t("opt.save.failed")} ${detail}`;
		}
		/**
		* Render one boolean setting row.
		* @param props.field - the policy field the switch writes.
		* @param props.label - the localized row label, also the switch's accessible name.
		* @param props.desc - the localized one-line explanation under the label.
		* @param props.value - the committed value.
		* @param props.disabled - whether the document is writable.
		* @param props.state - this row's save state.
		* @param props.onWrite - called with the value the user asked for.
		* @param props.t - the section's translator.
		* @returns the row.
		*/
		function SwitchRow({ field, label, desc, value, disabled, state, onWrite, t }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: McpOptimizeSection_module_css_default.row,
				"data-optimize-field": field,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: McpOptimizeSection_module_css_default.rowText,
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: McpOptimizeSection_module_css_default.rowLabel,
						children: label
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: McpOptimizeSection_module_css_default.rowDesc,
						children: desc
					})]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: McpOptimizeSection_module_css_default.rowControl,
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: McpOptimizeSection_module_css_default.rowState,
						"data-state": state,
						role: "status",
						children: stateText$1(state, t)
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Switch, {
						checked: value,
						onChange: (next) => {
							onWrite(field, next);
						},
						label,
						disabled,
						title: disabled ? t("unavailable") : void 0
					})]
				})]
			});
		}
		/**
		* Render one whole-number setting row.
		*
		* The field keeps a local draft so a half-typed value never reaches the Host;
		* the draft commits on blur or Enter and reverts when it is not a number.
		* @param props.field - the policy field the input writes.
		* @param props.label - the localized row label.
		* @param props.desc - the localized one-line explanation under the label.
		* @param props.value - the committed value, in the field's own unit.
		* @param props.min - smallest accepted value.
		* @param props.max - largest accepted value.
		* @param props.disabled - whether the document is writable.
		* @param props.state - this row's save state.
		* @param props.onWrite - called with the value the user asked for.
		* @param props.t - the section's translator.
		* @returns the row.
		*/
		function NumberRow({ field, label, desc, value, min, max, disabled, state, onWrite, t }) {
			const [draft, setDraft] = (0, react.useState)(String(value));
			(0, react.useEffect)(() => {
				setDraft(String(value));
			}, [value]);
			const commit = () => {
				const parsed = Number(draft);
				if (draft.trim() === "" || !Number.isFinite(parsed)) {
					setDraft(String(value));
					return;
				}
				const clamped = Math.min(max, Math.max(min, Math.round(parsed)));
				setDraft(String(clamped));
				if (clamped !== value) onWrite(field, clamped);
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: McpOptimizeSection_module_css_default.row,
				"data-optimize-field": field,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: McpOptimizeSection_module_css_default.rowText,
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: McpOptimizeSection_module_css_default.rowLabel,
						children: label
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: McpOptimizeSection_module_css_default.rowDesc,
						children: desc
					})]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: McpOptimizeSection_module_css_default.rowControl,
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: McpOptimizeSection_module_css_default.rowState,
						"data-state": state,
						role: "status",
						children: stateText$1(state, t)
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Input, {
						className: McpOptimizeSection_module_css_default.numberInput ?? "",
						type: "number",
						inputMode: "numeric",
						value: draft,
						min,
						max,
						"aria-label": label,
						disabled,
						onChange: (event) => {
							setDraft(event.currentTarget.value);
						},
						onBlur: commit,
						onKeyDown: (event) => {
							if (event.key === "Enter") event.currentTarget.blur();
						}
					})]
				})]
			});
		}
		/** The locale entry that names each proactive choice. */
		const PROACTIVE_LABEL = {
			off: "opt.proactive.off",
			hint: "opt.proactive.hint",
			auto: "opt.proactive.auto"
		};
		/** The locale entry that says what each proactive choice does. */
		const PROACTIVE_DESC = {
			off: "opt.proactive.off.desc",
			hint: "opt.proactive.hint.desc",
			auto: "opt.proactive.auto.desc"
		};
		/**
		* Render the proactive registration row: a choice of three, and under it the
		* line that says what the chosen one does.
		*
		* The row has the usual shape — name and explanation at the left, state and
		* control at the right — and stacks, because a segmented control is wider than
		* a switch and each choice needs its own word.
		* @param props.label - the localized row label, also the control's accessible name.
		* @param props.desc - the localized one-line explanation under the label.
		* @param props.value - the committed choice.
		* @param props.disabled - whether the document is writable.
		* @param props.state - this row's save state.
		* @param props.onWrite - called with the value the user asked for.
		* @param props.t - the section's translator.
		* @returns the row.
		*/
		function ProactiveRow({ label, desc, value, disabled, state, onWrite, t }) {
			const controlId = (0, react.useId)();
			const options = MCP_PROACTIVE_MODES.map((mode) => ({
				value: mode,
				label: t(PROACTIVE_LABEL[mode])
			}));
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: `${McpOptimizeSection_module_css_default.row} ${McpOptimizeSection_module_css_default.rowStack}`,
				"data-optimize-field": "proactive",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: McpOptimizeSection_module_css_default.rowHead,
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: McpOptimizeSection_module_css_default.rowText,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: McpOptimizeSection_module_css_default.rowLabel,
							children: label
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: McpOptimizeSection_module_css_default.rowDesc,
							children: desc
						})]
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: McpOptimizeSection_module_css_default.rowControl,
						title: disabled ? t("unavailable") : void 0,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: McpOptimizeSection_module_css_default.rowState,
							"data-state": state,
							role: "status",
							children: stateText$1(state, t)
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.SegmentedControl, {
							id: controlId,
							value,
							options,
							onChange: (next) => {
								onWrite("proactive", next);
							},
							label,
							disabled
						})]
					})]
				}), options.map((option) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					id: `${controlId}-${option.value}-panel`,
					role: "tabpanel",
					"aria-labelledby": `${controlId}-${option.value}`,
					className: McpOptimizeSection_module_css_default.segmentPanel,
					hidden: option.value !== value,
					children: t(PROACTIVE_DESC[option.value])
				}, option.value))]
			});
		}
		/** The MCP context-budget panel body. */
		function McpOptimizeSection(props) {
			const { useMcpSettings, setOptimize, catalogState, refreshCatalog, clearCatalog, onCatalogChanged, catalogVersion, t } = props;
			const state = useMcpSettings((snapshot) => snapshot);
			const eager = (props.loading ?? state.loading) === "eager";
			const dynamic = (props.loading ?? state.loading) === "dynamic";
			const policy = parseMcpOptimizeFlags(state.optimize);
			const disabled = !state.available || !state.writable;
			const [rowStates, setRowStates] = (0, react.useState)({});
			const [failure, setFailure] = (0, react.useState)(null);
			const [catalog, setCatalog] = (0, react.useState)({ status: "loading" });
			const [catalogBusy, setCatalogBusy] = (0, react.useState)(null);
			const catalogAction = (0, react.useRef)(null);
			const catalogGeneration = (0, react.useRef)(0);
			const mounted = (0, react.useRef)(true);
			const [catalogFeedback, setCatalogFeedback] = (0, react.useState)(null);
			/**
			* The settled outcome of the last catalog clear, in the host's floating banner:
			* the settings tab scrolls, so a line under the buttons can scroll out of
			* view
			* exactly when the reader wants the answer. `seq` restarts the hold when the
			* same outcome is reported again.
			*/
			const [notice, setNotice] = (0, react.useState)(null);
			const noticeSeq = (0, react.useRef)(0);
			(0, react.useEffect)(() => {
				mounted.current = true;
				return () => {
					mounted.current = false;
					catalogGeneration.current += 1;
				};
			}, []);
			const markRow = (0, react.useCallback)((field, next) => {
				setRowStates((previous) => ({
					...previous,
					[field]: next
				}));
			}, []);
			const write = (0, react.useCallback)((field, value) => {
				markRow(field, "saving");
				setFailure(null);
				setOptimize(field, value).then(() => {
					markRow(field, "idle");
				}, (cause) => {
					markRow(field, "failed");
					setFailure(saveFailureMessage(cause, t));
				});
			}, [
				markRow,
				setOptimize,
				t
			]);
			(0, react.useEffect)(() => {
				if (catalogAction.current !== null) return;
				let current = true;
				const generation = ++catalogGeneration.current;
				catalogState().then((result) => {
					if (!current || generation !== catalogGeneration.current) return;
					setCatalog({
						status: "ready",
						entries: result.entries,
						total: result.total
					});
				}, (cause) => {
					if (!current || generation !== catalogGeneration.current) return;
					setCatalog((previous) => previous.status === "ready" ? previous : { status: "error" });
					setCatalogFeedback({
						tone: "error",
						text: t("opt.catalog.readFailed").replace("{reason}", cause instanceof Error ? cause.message : String(cause))
					});
				});
				return () => {
					current = false;
				};
			}, [
				catalogState,
				catalogVersion,
				t
			]);
			const rowState = (field) => rowStates[field] ?? "idle";
			const rowProps = {
				disabled,
				t,
				onWrite: write
			};
			const entries = catalog.status === "ready" ? catalog.entries : [];
			const toolCount = entries.reduce((total, entry) => total + entry.tools, 0);
			const refresh = async () => {
				if (catalogAction.current !== null) return;
				catalogAction.current = "refresh";
				const generation = ++catalogGeneration.current;
				setCatalogBusy("refresh");
				setNotice(null);
				setCatalogFeedback({
					tone: "pending",
					text: t("opt.catalog.refreshing")
				});
				try {
					const outcome = await refreshCatalog();
					const result = await catalogState();
					if (!mounted.current || generation !== catalogGeneration.current) return;
					setCatalog({
						status: "ready",
						entries: result.entries,
						total: result.total
					});
					onCatalogChanged?.();
					setCatalogFeedback(outcome.failed.length === 0 ? {
						tone: "success",
						text: t("opt.catalog.refreshed").replace("{n}", String(outcome.refreshed))
					} : {
						tone: "warning",
						text: t("opt.catalog.refreshPartial").replace("{refreshed}", String(outcome.refreshed)).replace("{failed}", String(outcome.failed.length)),
						failed: outcome.failed
					});
				} catch (cause) {
					if (!mounted.current || generation !== catalogGeneration.current) return;
					setCatalogFeedback({
						tone: "error",
						text: t("opt.catalog.refreshFailed").replace("{reason}", cause instanceof Error ? cause.message : String(cause))
					});
				} finally {
					catalogAction.current = null;
					if (mounted.current) setCatalogBusy(null);
				}
			};
			const clear = async () => {
				if (catalogAction.current !== null) return;
				catalogAction.current = "clear";
				const generation = ++catalogGeneration.current;
				setCatalogBusy("clear");
				setNotice(null);
				setCatalogFeedback({
					tone: "pending",
					text: t("opt.catalog.clearing")
				});
				try {
					const outcome = await clearCatalog();
					const result = await catalogState();
					if (!mounted.current || generation !== catalogGeneration.current) return;
					setCatalog({
						status: "ready",
						entries: result.entries,
						total: result.total
					});
					onCatalogChanged?.();
					const text = t("opt.catalog.cleared").replace("{n}", String(outcome.cleared));
					setCatalogFeedback({
						tone: "success",
						text
					});
					noticeSeq.current += 1;
					setNotice({
						text,
						seq: noticeSeq.current
					});
				} catch (cause) {
					if (!mounted.current || generation !== catalogGeneration.current) return;
					setCatalogFeedback({
						tone: "error",
						text: t("opt.catalog.clearFailed").replace("{reason}", cause instanceof Error ? cause.message : String(cause))
					});
				} finally {
					catalogAction.current = null;
					if (mounted.current) setCatalogBusy(null);
				}
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: McpOptimizeSection_module_css_default.section,
				children: [
					!state.available ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: McpOptimizeSection_module_css_default.unavailable,
						children: t("unavailable")
					}) : null,
					eager ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
						className: McpOptimizeSection_module_css_default.group,
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
								className: McpOptimizeSection_module_css_default.groupTitle,
								children: t("opt.group.search")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: McpOptimizeSection_module_css_default.groupHint,
								children: t("opt.group.search.hint")
							}),
							dynamic ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ProactiveRow, {
								label: t("opt.proactive"),
								desc: t("opt.proactive.desc"),
								value: policy.proactive,
								state: rowState("proactive"),
								...rowProps
							}) : null,
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(SwitchRow, {
								field: "search",
								label: t("opt.search"),
								desc: t("opt.search.desc"),
								value: policy.search,
								state: rowState("search"),
								...rowProps
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(SwitchRow, {
								field: "searchIndex",
								label: t("opt.searchIndex"),
								desc: t("opt.searchIndex.desc"),
								value: policy.searchIndex,
								state: rowState("searchIndex"),
								...rowProps
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(NumberRow, {
								field: "pageSize",
								label: t("opt.pageSize"),
								desc: dynamic ? `${t("opt.pageSize.desc")}${t("opt.pageSize.desc.proactive")}` : t("opt.pageSize.desc"),
								value: policy.pageSize,
								min: MCP_PAGE_SIZE_RANGE.min,
								max: MCP_PAGE_SIZE_RANGE.max,
								state: rowState("pageSize"),
								...rowProps
							})
						]
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
						className: McpOptimizeSection_module_css_default.group,
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
								className: McpOptimizeSection_module_css_default.groupTitle,
								children: t("opt.group.load")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: McpOptimizeSection_module_css_default.groupHint,
								children: t("opt.group.load.hint")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(SwitchRow, {
								field: "namesOnly",
								label: t("opt.namesOnly"),
								desc: t("opt.namesOnly.desc"),
								value: policy.namesOnly,
								state: rowState("namesOnly"),
								...rowProps
							})
						]
					})] }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
						className: McpOptimizeSection_module_css_default.group,
						"aria-label": t("opt.group.catalog"),
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
								className: McpOptimizeSection_module_css_default.groupTitle,
								children: t("opt.group.catalog")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: McpOptimizeSection_module_css_default.groupHint,
								children: t("opt.group.catalog.hint")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: McpOptimizeSection_module_css_default.status,
								"aria-label": t("opt.catalog.title"),
								"aria-busy": catalogBusy !== null,
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: McpOptimizeSection_module_css_default.statusHead,
										children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: McpOptimizeSection_module_css_default.rowLabel,
												children: t("opt.catalog.title")
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: McpOptimizeSection_module_css_default.catalogSummary,
												children: catalog.status === "ready" ? t("opt.catalog.summary").replace("{servers}", String(catalog.total)).replace("{tools}", String(toolCount)) : catalog.status === "error" ? t("mcp.error") : t("mcp.loading")
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
												className: McpOptimizeSection_module_css_default.statusActions,
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
													variant: "outline",
													size: "sm",
													disabled: catalogBusy !== null,
													onClick: () => {
														refresh();
													},
													children: t("opt.catalog.refresh")
												}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
													variant: "outline",
													size: "sm",
													disabled: catalogBusy !== null || catalog.status !== "ready" || catalog.total === 0,
													onClick: () => {
														clear();
													},
													children: t("opt.catalog.clear")
												})]
											})
										]
									}),
									catalog.status === "ready" && entries.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
										className: McpOptimizeSection_module_css_default.catalogEmpty,
										children: t("opt.catalog.empty")
									}) : null,
									catalogFeedback === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: McpOptimizeSection_module_css_default.catalogFeedback,
										"data-tone": catalogFeedback.tone,
										role: catalogFeedback.tone === "error" || catalogFeedback.tone === "warning" ? "alert" : "status",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: catalogFeedback.text }), catalogFeedback.failed === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", { children: catalogFeedback.failed.map((item, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", { children: [
											item.serverName,
											": ",
											item.reason
										] }, `${item.serverName}:${index}`)) })]
									})
								]
							})
						]
					}),
					eager ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(react_jsx_runtime.Fragment, { children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
						className: McpOptimizeSection_module_css_default.group,
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
								className: McpOptimizeSection_module_css_default.groupTitle,
								children: t("opt.group.annotations")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: McpOptimizeSection_module_css_default.groupHint,
								children: t("opt.group.annotations.hint")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(SwitchRow, {
								field: "annotations",
								label: t("opt.annotations"),
								desc: t("opt.annotations.desc"),
								value: policy.annotations,
								state: rowState("annotations"),
								...rowProps
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(SwitchRow, {
								field: "hideDestructive",
								label: t("opt.hideDestructive"),
								desc: t("opt.hideDestructive.desc"),
								value: policy.hideDestructive,
								state: rowState("hideDestructive"),
								...rowProps
							})
						]
					}) }),
					failure === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: McpOptimizeSection_module_css_default.failure,
						role: "alert",
						children: failure
					}),
					notice === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Toast, {
						text: notice.text,
						tone: "success",
						onDone: () => {
							setNotice((current) => current?.seq === notice.seq ? null : current);
						}
					}, notice.seq)
				]
			});
		}
		//#endregion
		//#region src/client/McpLifecycleSection.tsx
		/**
		* The stdio auto-close group of the settings tab.
		*
		* One preference: the default policy a local (stdio) server stops under. Every
		* row starts from it; a row that should behave otherwise says so in its own
		* editor, which offers this default as the thing it departs from.
		*
		* Under 全部加载 the group is not shown at all: the Host mounts those servers
		* itself, outside the connection pool that stops one, so nothing here reaches a
		* connection. What is stored stays and the group returns with the mode.
		*
		* @module dsh-mcp-manager/client/McpLifecycleSection
		*/
		/** The localized text for the row's save state. */
		function stateText(state, t) {
			if (state === "saving") return t("opt.state.saving");
			if (state === "failed") return t("opt.state.failed");
			return "";
		}
		/** The stdio auto-close group: the default policy, with one server's own choice left to its editor. */
		function McpLifecycleSection({ useMcpSettings, setLifecycleDefault, loading, t }) {
			const state = useMcpSettings((snapshot) => snapshot);
			const defaults = parseMcpLifecycle(state.lifecycle).stdio;
			const disabled = !state.available || !state.writable;
			const [save, setSave] = (0, react.useState)("idle");
			const [failure, setFailure] = (0, react.useState)(null);
			const write = (policy) => {
				setSave("saving");
				setFailure(null);
				setLifecycleDefault(policy).then(() => {
					setSave("idle");
				}, (cause) => {
					setSave("failed");
					setFailure(saveFailureMessage(cause, t));
				});
			};
			if ((loading ?? state.loading) === "eager") return null;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: McpOptimizeSection_module_css_default.group,
				"data-lifecycle-default": "",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
						className: McpOptimizeSection_module_css_default.groupTitle,
						children: t("opt.group.lifecycle")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: McpOptimizeSection_module_css_default.groupHint,
						children: t("opt.group.lifecycle.hint")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: `${McpOptimizeSection_module_css_default.row} ${McpOptimizeSection_module_css_default.rowFill}`,
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(McpLifecycleControl, {
							value: defaults,
							defaultPolicy: defaults,
							disabled,
							onChange: (policy) => {
								if (policy !== void 0) write(policy);
							},
							label: t("opt.lifecycle.default"),
							heading: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: McpOptimizeSection_module_css_default.rowText,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: McpOptimizeSection_module_css_default.rowLabel,
									children: t("opt.lifecycle.default")
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: McpOptimizeSection_module_css_default.rowDesc,
									children: t("opt.lifecycle.default.desc")
								})]
							}),
							status: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: McpOptimizeSection_module_css_default.rowState,
								"data-state": save,
								role: "status",
								children: stateText(save, t)
							}),
							t
						})
					}),
					failure === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: McpOptimizeSection_module_css_default.failure,
						role: "alert",
						children: failure
					})
				]
			});
		}
		//#endregion
		//#region src/client/settings-controller.ts
		/** Settings namespace registered Host-side by dsh-mcp-manager: its Loader row id. */
		const MCP_SETTINGS_NS = "mcp-manager-ui";
		/** The MCP loading modes in display order. */
		const MCP_LOADING_OPTIONS = [
			"eager",
			"dynamic",
			"lazy"
		];
		/**
		* Project the Host roster read onto the rows the section renders, keeping every
		* mcp-client occurrence (global plane plus each preset composition) without
		* deduplicating cross-scope repeats. Descriptions are not read here — they are
		* plugin-owned and merged by the section from the `descriptions` map.
		* @param roster - the roster read from the Host.
		* @returns one row per mcp-client occurrence, tagged with its config scope.
		*/
		function mapMcpServers(roster) {
			const rows = [];
			for (const entry of roster.entries) rows.push({
				entryId: entry.entryId,
				serverName: entry.serverName ?? localEntryId(entry.entryId ?? ""),
				scope: "global",
				presetId: void 0,
				enabled: entry.enabled,
				writable: entry.writable !== false,
				...entry.readOnly === void 0 ? {} : { readOnly: entry.readOnly },
				fiberPhase: entry.fiberPhase,
				secretKeys: entry.secretKeys ?? [],
				...entry.configIssue === void 0 ? {} : { configIssue: entry.configIssue },
				...entry.toolCount === void 0 ? {} : { toolCount: entry.toolCount }
			});
			for (const preset of roster.presets) for (const row of preset.rows) rows.push({
				entryId: row.entryId,
				serverName: row.serverName ?? localEntryId(row.entryId ?? row.moduleName),
				scope: "preset",
				presetId: preset.id,
				enabled: row.enabled,
				writable: row.writable !== false,
				...row.readOnly === void 0 ? {} : { readOnly: row.readOnly },
				fiberPhase: row.fiberPhase,
				secretKeys: row.secretKeys ?? [],
				...row.configIssue === void 0 ? {} : { configIssue: row.configIssue },
				...row.toolCount === void 0 ? {} : { toolCount: row.toolCount }
			});
			return rows;
		}
		/**
		* A save failure carrying a stable code, so the page can show a localized
		* headline instead of raw Host text.
		*/
		var McpSaveError = class extends Error {
			code;
			constructor(code, message) {
				super(message);
				this.code = code;
				this.name = "McpSaveError";
			}
		};
		/** Owner handle over the `mcp-manager` namespace. */
		var McpSettingsController = class {
			scope;
			mcps;
			authoring;
			presets;
			suppressed;
			presetName;
			store;
			unsubscribe;
			/** One namespace write at a time: each queued write reads after the last landed. */
			writeQueue = Promise.resolve();
			/** Optimization fields this controller wrote, ahead of a possibly stale snapshot. */
			optimizeWritten = {};
			/**
			* The loading mode this controller wrote that the snapshot has not shown yet.
			* While it is set, a stored value equal to the mode asked for is not proof
			* that nothing needs writing: that value is the one an earlier pick is about
			* to replace, so the new pick is written all the same.
			*/
			loadingWritten;
			rosterVersion = 0;
			catalogVersion = 0;
			/**
			* @param scope - the `mcp-manager` configuration form.
			* @param mcps - Host-backed MCP roster read.
			* @param authoring - Host-backed MCP mutation callbacks.
			* @param presets - Host-backed agent-preset options loader.
			* @param suppressed - Host-backed reader of the rows the gate holds unmounted.
			* @param presetName - render-time Host Agent name resolver.
			*/
			constructor(scope, mcps, authoring, presets, suppressed, presetName) {
				this.scope = scope;
				this.mcps = mcps;
				this.authoring = authoring;
				this.presets = presets;
				this.suppressed = suppressed;
				this.presetName = presetName;
				this.store = (0, _deepseek_ai_dsh_client_store.createSnapshotStore)(this.projection());
				this.unsubscribe = scope.subscribe(() => this.publish());
			}
			/** Stop observing settings. */
			dispose() {
				this.unsubscribe();
			}
			/** Build the renderer face for this section. */
			inject() {
				return {
					hooks: { mcpSettings: this.store },
					setMcpLoading: (mode) => this.setMcpLoading(mode),
					setMcpPosition: (position) => this.enqueueWrite(async () => {
						const snapshot = this.scope.getSnapshot();
						if (snapshot.status !== "ready" || !snapshot.writable) throw new McpSaveError("not-writable", "the MCP settings document is not writable");
						if (!await this.scope.set("position", position)) throw new McpSaveError("not-writable", "MCP position was not saved");
					}),
					notifyRosterChanged: () => {
						this.rosterVersion += 1;
						this.store.set(this.projection());
					},
					notifyCatalogChanged: () => {
						this.catalogVersion += 1;
						this.store.set(this.projection());
					},
					updateMcpDescription: (key, description) => this.updateMcpDescription(key, description),
					updateMcpTools: (key, patterns) => this.updateMcpTools(key, patterns),
					setOptimize: (field, value) => this.setOptimize(field, value),
					setLifecycleDefault: (policy) => this.setLifecycleDefault(policy),
					setMcpLifecycle: (key, override) => this.setMcpLifecycle(key, override),
					addMcp: this.authoring.addMcp,
					editMcp: this.authoring.editMcp,
					disableMcp: this.authoring.disableMcp,
					removeMcp: this.authoring.removeMcp,
					describeMcp: this.authoring.describeMcp,
					listMcpTools: this.authoring.listMcpTools,
					readMcpToolsCache: this.authoring.readMcpToolsCache,
					catalogState: () => this.authoring.catalogState({}),
					refreshCatalog: () => this.authoring.refreshCatalog({}),
					clearCatalog: () => this.authoring.clearCatalog({}),
					enableGlobalPlane: this.authoring.enableGlobalPlane,
					suppressedMcps: this.suppressed,
					mcps: this.mcps,
					presets: this.presets,
					presetName: this.presetName
				};
			}
			/** Run one write after every write queued before it, failures not poisoning the chain. */
			enqueueWrite(task) {
				const run = this.writeQueue.then(task, task);
				this.writeQueue = run.then(() => void 0, () => void 0);
				return run;
			}
			/**
			* The current value of one settings map, for a read-modify-write.
			* @param field - the namespace field holding the map.
			* @returns the map as the snapshot currently reports it.
			* @throws {@link McpSaveError} when the document cannot be written.
			*/
			async readWritable(field) {
				const snapshot = this.scope.getSnapshot();
				if (snapshot.status !== "ready" || !snapshot.writable) throw new McpSaveError("not-writable", "the MCP settings document is not writable");
				return snapshot.value?.[field] ?? {};
			}
			/**
			* Write one optimization field.
			*
			* The stored policy is one open map, so a field write is a read-modify-write
			* of that map rather than a separate namespace field. The Host converges every
			* field at read time, which is why nothing here validates the value: a bad one
			* falls back to its default instead of failing the namespace commit. Writes
			* are serialized and fold in every field this controller already wrote, so
			* two rows saving at once cannot drop each other's value through a stale
			* snapshot.
			* @param field - the policy field name.
			* @param value - the value to store.
			* @throws {@link McpSaveError} when the document is not writable, or when the
			*   Host rejects the write.
			*/
			setOptimize(field, value) {
				return this.enqueueWrite(async () => {
					const next = {
						...await this.readWritable("optimize"),
						...this.optimizeWritten,
						[field]: value
					};
					await this.scope.set("optimize", next);
					this.optimizeWritten = {
						...this.optimizeWritten,
						[field]: value
					};
				});
			}
			/**
			* Write the default auto-close policy.
			*
			* The field is one open map like `optimize`, so this is a read-modify-write
			* of it: the per-row overrides stored beside the default are carried over.
			* @param policy - the default policy, both of its fields.
			* @throws {@link McpSaveError} when the document is not writable.
			*/
			setLifecycleDefault(policy) {
				return this.enqueueWrite(async () => {
					const next = withLifecycleDefault(await this.readWritable("lifecycle"), policy);
					await this.scope.set("lifecycle", next);
				});
			}
			/**
			* Write one row's own auto-close policy, or clear it.
			* @param key - the row's settings key.
			* @param override - the row's policy, or undefined to follow the default.
			* @throws {@link McpSaveError} when the document is not writable.
			*/
			setMcpLifecycle(key, override) {
				return this.enqueueWrite(async () => {
					const next = withLifecycleOverride(await this.readWritable("lifecycle"), key, override);
					await this.scope.set("lifecycle", next);
				});
			}
			async updateMcpDescription(key, description) {
				await this.enqueueWrite(async () => {
					const next = { ...await this.readWritable("descriptions") };
					if (description === "") Reflect.deleteProperty(next, key);
					else next[key] = description;
					await this.scope.set("descriptions", next);
				});
			}
			async updateMcpTools(key, patterns) {
				await this.enqueueWrite(async () => {
					const next = { ...await this.readWritable("tools") };
					if (patterns.length === 0) Reflect.deleteProperty(next, key);
					else next[key] = [...patterns];
					await this.scope.set("tools", next);
				});
			}
			/**
			* Write the loading mode.
			*
			* Like every other write it queues behind the ones already asked for, so two
			* picks in a row land in pick order and the last pick is the mode that ends
			* up stored.
			* @param mode - the mode a pick asked for.
			*/
			setMcpLoading(mode) {
				return this.enqueueWrite(async () => {
					const snapshot = this.scope.getSnapshot();
					if (snapshot.status !== "ready" || !snapshot.writable) return;
					if (snapshot.value?.loading === mode && this.loadingWritten === void 0) return;
					this.loadingWritten = mode;
					try {
						await this.scope.set("loading", mode);
					} catch (error) {
						if (this.loadingWritten === mode) this.loadingWritten = void 0;
						throw error;
					}
				});
			}
			projection() {
				const snapshot = this.scope.getSnapshot();
				return {
					available: snapshot.status === "ready",
					position: snapshot.value?.position === "sidebar" ? "sidebar" : "settings",
					rosterVersion: this.rosterVersion,
					catalogVersion: this.catalogVersion,
					writable: snapshot.writable,
					loading: snapshot.value?.loading ?? "dynamic",
					descriptions: snapshot.value?.descriptions ?? {},
					tools: snapshot.value?.tools ?? {},
					optimize: snapshot.value?.optimize ?? {},
					lifecycle: snapshot.value?.lifecycle ?? {}
				};
			}
			publish() {
				const snapshot = this.scope.getSnapshot();
				if (snapshot.value?.loading === this.loadingWritten) this.loadingWritten = void 0;
				const stored = snapshot.value?.optimize;
				for (const field of Object.keys(this.optimizeWritten)) if (stored?.[field] === this.optimizeWritten[field]) Reflect.deleteProperty(this.optimizeWritten, field);
				this.store.set(this.projection());
			}
		};
		/**
		* Build the agent plane's filter from one roster read. Only presets that own
		* rows become options: the filter exists to shorten a long list, and an option
		* with nothing behind it would only add another empty view. Heaviest presets
		* come first, because they are what makes the list long.
		* @param rows - every roster row, both planes.
		* @param presets - the presets that same read declared, for display names.
		* @returns one option per preset that owns at least one MCP row.
		*/
		function mcpAgentFilterOptions(rows, presets) {
			const counts = /* @__PURE__ */ new Map();
			for (const row of rows) {
				const id = row.scope === "preset" ? row.presetId ?? "" : "";
				if (id === "") continue;
				counts.set(id, (counts.get(id) ?? 0) + 1);
			}
			const names = new Map(presets.map((preset) => [preset.id, preset.name]));
			return [...counts.entries()].map(([id, count]) => ({
				id,
				name: names.get(id) ?? id,
				count
			})).sort((left, right) => right.count - left.count || left.id.localeCompare(right.id));
		}
		/**
		* The agent rows one filter value shows. Callers pass a value the roster still
		* offers (see {@link mcpAgentFilterOptions}), so an unknown id shows nothing —
		* the section keeps the select and the list on one value instead of guessing.
		* @param rows - every roster row, both planes.
		* @param presetId - the chosen preset, or {@link MCP_ALL_PRESETS} for all of them.
		* @returns the agent-plane rows that value shows.
		*/
		function narrowMcpRows(rows, presetId) {
			const agentRows = rows.filter((row) => row.scope === "preset");
			return presetId === "" ? agentRows : agentRows.filter((row) => row.presetId === presetId);
		}
		//#endregion
		//#region src/client/McpSection.tsx
		/**
		* MCP management settings section: one settings page carrying both faces of the
		* plugin, the server roster and the context-budget policy.
		*
		* One list carries both planes, and no control chooses between them. The agent
		* picker narrows the list to one preset's rows plus every global row, and the
		* global rows keep their own "Global" tag: a session carries its global rows
		* whatever preset it runs, so a view that named a preset and then dropped them
		* would misstate what that session mounts. Which plane a *new* row goes to is
		* the creating dialog's own choice — the section cannot infer it: deriving the
		* target from the row the user last edited left the global plane unreachable in
		* a composition with no global row yet.
		*
		* A row is edited by clicking the card itself, which opens the pane the row
		* needs: credentials for a row that carries them, its configuration otherwise.
		*
		* The two faces are in-page tabs rather than two `settings.section`
		* registrations: the shell's nav is a flat, order-sorted list, so a second
		* registration reads as a second plugin.
		* @module dsh-mcp-manager/client/McpSection
		*/
		/**
		* Whether one row's actions are closed, and why.
		*
		* A row the Host's roster marks read-only has nowhere to write: a global row
		* only exists in the user's Include file when that file declares it. The
		* plane-level answer stays the fallback for a Host that reports no per-row flag
		* or that mounts no addressable file at all.
		* @param server - the rendered row.
		* @param busy - whether another authoring action is in flight.
		* @param planeUnavailable - whether the global plane has no addressable file.
		* @param planeReason - the plane-level reason, already localized.
		* @param t - the section's translator.
		* @returns the row's disabled flag and its tooltip reason.
		*/
		function rowActionState(server, busy, planeUnavailable, planeReason, t) {
			if (!server.writable) return {
				actionsDisabled: true,
				actionsReason: server.readOnly === void 0 ? planeReason : t(MCP_READ_ONLY_REASON[server.readOnly])
			};
			return planeUnavailable && server.scope === "global" ? {
				actionsDisabled: true,
				actionsReason: planeReason
			} : { actionsDisabled: busy };
		}
		/** Non-empty fiber-phase → localized status key. */
		const PHASE_LABEL = {
			loading: "mcp.status.loading",
			active: "mcp.status.active",
			failed: "mcp.status.failed",
			unloading: "mcp.status.unloading"
		};
		/** Non-empty fiber-phase → state-dot semantic. */
		const PHASE_DOT = {
			loading: "ongoing",
			active: "done",
			failed: "error",
			unloading: "ongoing"
		};
		/** MCP loading mode → localized option name. */
		const MODE_LABEL = {
			eager: "mcp.mode.eager",
			dynamic: "mcp.mode.dynamic",
			lazy: "mcp.mode.lazy"
		};
		/** The points every loading mode is explained by, in reading order. */
		const MODE_ASPECTS = [
			"when",
			"tools",
			"call",
			"cache",
			"rules",
			"close"
		];
		/** Loading mode × point → localized explanation of how the mode works there. */
		const MODE_FACTS = {
			eager: {
				when: "mcp.mode.eager.when",
				tools: "mcp.mode.eager.tools",
				call: "mcp.mode.eager.call",
				cache: "mcp.mode.eager.cache",
				rules: "mcp.mode.eager.rules",
				close: "mcp.mode.eager.close"
			},
			dynamic: {
				when: "mcp.mode.dynamic.when",
				tools: "mcp.mode.dynamic.tools",
				call: "mcp.mode.dynamic.call",
				cache: "mcp.mode.dynamic.cache",
				rules: "mcp.mode.dynamic.rules",
				close: "mcp.mode.dynamic.close"
			},
			lazy: {
				when: "mcp.mode.lazy.when",
				tools: "mcp.mode.lazy.tools",
				call: "mcp.mode.lazy.call",
				cache: "mcp.mode.lazy.cache",
				rules: "mcp.mode.lazy.rules",
				close: "mcp.mode.lazy.close"
			}
		};
		/** One thrown value as the line a reader can act on. */
		function failureText(cause) {
			return cause instanceof Error ? cause.message : String(cause);
		}
		/**
		* The stored loading mode, narrowed to a value the picker offers. The Host
		* narrows unknown stored values itself; this keeps the control's own value
		* inside its option set.
		* @param value - the mode the settings snapshot carries.
		* @returns an offered mode, defaulting the way the Host does.
		*/
		function loadingMode(value) {
			return value === "eager" || value === "lazy" ? value : "dynamic";
		}
		/**
		* Resolve one MCP row's displayed status label and dot, or undefined when the
		* row has nothing to report.
		*
		* An allowed row that the loading mode keeps unmounted is NOT a state: under
		* `dynamic`/`lazy` that is simply what every allowed row looks like, so
		* reporting it would put a badge on the whole list and mean nothing. What the
		* list still has to show is the one condition that stops a row from starting —
		* an incomplete connection config — and the life-cycle phases a user can act on.
		*
		* A row that renders a switch states its own on/off position, so a row the user
		* turned off needs no second label saying so; one the Host reports as off with
		* no switch to show it (a read-only row, or a row whose entry has no Loader id)
		* still does.
		* @param server - the rendered row.
		* @param hasSwitch - whether this row renders its own switch.
		* @param t - the section's translator.
		* @returns the label and dot to show, or undefined for a resting row.
		*/
		function statusOf(server, hasSwitch, t) {
			if ((server.configIssue ?? []).length > 0) return {
				label: t("mcp.status.unconfigured"),
				dot: "warning"
			};
			if (server.enabled === false) return hasSwitch ? void 0 : {
				label: t("mcp.status.disabled"),
				dot: "idle"
			};
			if (server.enabled === "conditional") return {
				label: t("mcp.status.conditional"),
				dot: "warning"
			};
			const phase = server.fiberPhase;
			if (phase === null || phase === "pending" || phase === "held") return void 0;
			return {
				label: t(PHASE_LABEL[phase]),
				dot: PHASE_DOT[phase]
			};
		}
		/**
		* The MCP loading mode picker: one settings row with the name on the left and
		* the shared three-way segmented control on the right, and what belongs to the
		* mode on screen — how it works, point by point — hanging under that row.
		*
		* Picking a segment is the write, the way every other row's control is, and the
		* control shows the mode that was picked from the click on. The write runs
		* behind the page: the control stays usable and nothing reports how the write
		* stands.
		* @param props.shown - the mode the control shows: the one in effect, or the
		*   one a pick asked for.
		* @param props.disabled - whether the settings document is writable.
		* @param props.onPick - make this mode the one in effect.
		* @param props.t - the section's translator.
		* @returns the row with its explanation.
		*/
		function McpLoadingPicker({ shown, disabled, onPick, t }) {
			const pickerId = (0, react.useId)();
			const options = MCP_LOADING_OPTIONS.map((mode) => ({
				value: mode,
				label: t(MODE_LABEL[mode]),
				...disabled ? {
					disabled: true,
					title: t("unavailable")
				} : {}
			}));
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: McpSection_module_css_default.modeRow,
				"data-mode-picker": "",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: McpSection_module_css_default.modeHead,
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: McpSection_module_css_default.modeLabel,
						id: `${pickerId}-label`,
						children: t("mcp.mode.title")
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.SegmentedControl, {
						id: pickerId,
						className: McpSection_module_css_default.modeControl,
						value: shown,
						options,
						onChange: onPick,
						label: t("mcp.mode.title"),
						disabled
					})]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: McpSection_module_css_default.modeSub,
					children: MCP_LOADING_OPTIONS.map((mode) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						id: `${pickerId}-${mode}-panel`,
						role: "tabpanel",
						"aria-labelledby": `${pickerId}-${mode}`,
						hidden: mode !== shown,
						children: mode === shown ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("dl", {
							className: McpSection_module_css_default.modeFacts,
							children: MODE_ASPECTS.map((aspect) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: McpSection_module_css_default.modeFact,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dt", {
									className: McpSection_module_css_default.modeTerm,
									children: t(`mcp.mode.aspect.${aspect}`)
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("dd", {
									className: McpSection_module_css_default.modeDetail,
									children: t(MODE_FACTS[mode][aspect])
								})]
							}, aspect))
						}) : null
					}, mode))
				})]
			});
		}
		/** One rendered MCP server row: name, plugin-owned description, scope, status, and row actions. */
		function McpRow({ server, presetLabel, description, describes, suppressed, action, onEdit, onToggleDisabled, onRetry, actionsDisabled, actionsReason, t }) {
			const configIssue = server.configIssue ?? [];
			const unconfigured = configIssue.length > 0;
			const pending = action !== null && action.phase !== "failed" ? action.phase : null;
			const failure = action !== null && action.phase === "failed" ? action : null;
			const hasSwitch = server.entryId !== null;
			const status = pending === "enabling" ? {
				label: t("mcp.status.starting"),
				dot: "warning"
			} : pending === "disabling" ? {
				label: t("mcp.status.stopping"),
				dot: "warning"
			} : statusOf(server, hasSwitch, t);
			const allowed = rowAllowed(server.enabled, suppressed);
			const checked = pending === "enabling" ? true : pending === "disabling" ? false : allowed;
			const disabledNow = !allowed;
			const cannotEnable = unconfigured && !checked && pending === null;
			const editorTab = server.secretKeys.length > 0 ? "credentials" : "config";
			/** The plane marker's text: the global plane's own name, or the preset's id. */
			const planeLabel = server.scope === "global" ? t("mcp.scopeGlobal") : presetLabel;
			const toolCountText = server.toolCount === void 0 ? t("mcp.row.toolsUnread") : t(server.toolCount.truncated ? "mcp.row.toolsAtLeast" : "mcp.row.tools").replace("{n}", server.toolCount.count.toLocaleString());
			const openEditor = () => {
				onEdit(editorTab);
			};
			const clickable = !actionsDisabled;
			const fromRowControl = (target) => target instanceof HTMLElement && target.closest("button, input, select, textarea, a, label") !== null;
			const clickProps = clickable ? {
				onClick: (event) => {
					if (fromRowControl(event.target)) return;
					openEditor();
				},
				tabIndex: 0,
				onKeyDown: (event) => {
					if (fromRowControl(event.target)) return;
					if (event.key !== "Enter" && event.key !== " ") return;
					event.preventDefault();
					openEditor();
				},
				title: actionsReason === void 0 ? t("mcp.row.editHint") : void 0
			} : {};
			const switchTitle = actionsReason !== void 0 ? actionsReason : cannotEnable ? `${t("mcp.status.unconfigured")}: ${formatMcpConfigIssues(configIssue, t)}` : checked ? t("mcp.disable") : t("mcp.enable");
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: McpSection_module_css_default.mcpRow,
				"data-mcp-scope": server.scope,
				"data-mcp-name": server.serverName,
				"data-clickable": clickable ? "true" : void 0,
				...clickProps,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: McpSection_module_css_default.mcpMain,
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: McpSection_module_css_default.mcpTitle,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: McpSection_module_css_default.mcpName,
								children: server.serverName
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: McpSection_module_css_default.toolCount,
								"data-mcp-tools": "",
								title: t("mcp.row.tools.hint"),
								children: toolCountText
							})]
						}),
						describes ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: McpSection_module_css_default.descText,
							"data-empty": description === "",
							children: description === "" ? t("mcp.description.add") : description
						}) : null,
						failure === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: McpSection_module_css_default.rowFailure,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								role: "alert",
								children: `${t("mcp.row.toggleFailed")} ${failure.message}`
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
								variant: "outline",
								size: "sm",
								disabled: actionsDisabled,
								onClick: () => {
									onRetry(failure.target);
								},
								children: t("mcp.retry")
							})]
						})
					]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: McpSection_module_css_default.mcpRight,
					children: [
						status === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
							className: McpSection_module_css_default.status,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.StateDot, { state: status.dot }), status.label]
						}),
						planeLabel === "" ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: McpSection_module_css_default.rowScope,
							children: planeLabel
						}),
						hasSwitch ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Switch, {
							checked,
							onChange: onToggleDisabled,
							label: disabledNow ? t("mcp.enable") : t("mcp.disable"),
							disabled: actionsDisabled || pending !== null || cannotEnable,
							title: switchTitle
						}) : null
					]
				})]
			});
		}
		/**
		* First-paint placeholder shaped like the roster cards it replaces, so the
		* section does not reflow when the read answers.
		*/
		function McpRosterSkeleton({ label }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
				className: McpSection_module_css_default.visuallyHidden,
				role: "status",
				children: label
			}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: McpSection_module_css_default.skeletonList,
				"aria-hidden": "true",
				children: [
					0,
					1,
					2
				].map((index) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: McpSection_module_css_default.skeletonRow,
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { className: McpSection_module_css_default.skeletonBar }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { className: McpSection_module_css_default.skeletonBar })]
				}, index))
			})] });
		}
		function McpPanelIcon({ size }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
				width: size,
				height: size,
				viewBox: "0 0 24 24",
				fill: "none",
				stroke: "currentColor",
				strokeWidth: "1.7",
				strokeLinecap: "round",
				"aria-hidden": "true",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("rect", {
						x: "3",
						y: "3.5",
						width: "18",
						height: "7",
						rx: "2.5"
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("rect", {
						x: "3",
						y: "13.5",
						width: "18",
						height: "7",
						rx: "2.5"
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M7 7h.5M7 17h.5M14 7h3m-3 10h3" })
				]
			});
		}
		function McpPanel(props) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(McpSection, {
				...props,
				standalone: true
			});
		}
		function PositionPicker({ value, disabled, save, t }) {
			const id = (0, react.useId)();
			const [status, setStatus] = (0, react.useState)("idle");
			(0, react.useEffect)(() => {
				setStatus("idle");
			}, [value]);
			const options = [{
				value: "sidebar",
				label: t("mcp.position.sidebar")
			}, {
				value: "settings",
				label: t("mcp.position.settings")
			}];
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: McpSection_module_css_default.modeRow,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: McpSection_module_css_default.modeHead,
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: McpSection_module_css_default.modeLabel,
						children: t("mcp.position.title")
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.SegmentedControl, {
						id,
						label: t("mcp.position.title"),
						className: McpSection_module_css_default.modeControl,
						options,
						disabled: disabled || status === "saving",
						value,
						onChange: (next) => {
							setStatus("saving");
							save(next).then(() => setStatus("idle"), () => setStatus("failed"));
						}
					})]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: McpSection_module_css_default.modeSub,
					children: [
						options.map((option) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							id: `${id}-${option.value}-panel`,
							role: "tabpanel",
							"aria-labelledby": `${id}-${option.value}`,
							hidden: value !== option.value,
							className: McpSection_module_css_default.modeDetail,
							children: t(option.value === "sidebar" ? "mcp.position.both" : "mcp.position.only")
						}, option.value)),
						status === "saving" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							role: "status",
							className: McpSection_module_css_default.mcpStatus,
							children: t("opt.state.saving")
						}) : null,
						status === "failed" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							role: "alert",
							className: McpSection_module_css_default.positionError,
							children: t("opt.state.failed")
						}) : null
					]
				})]
			});
		}
		/** MCP management with fixed page chrome and an independently scrolling roster. */
		function McpSection(props) {
			const { useMcpSettings, t, setMcpLoading, addMcp, editMcp, disableMcp, describeMcp, listMcpTools, readMcpToolsCache, removeMcp, suppressedMcps, mcps, presets, presetName, updateMcpDescription, updateMcpTools, enableGlobalPlane, setMcpLifecycle, notifyRosterChanged, notifyCatalogChanged } = props;
			const state = useMcpSettings((snapshot) => snapshot);
			const sharedRosterVersion = state.rosterVersion ?? 0;
			const sharedCatalogVersion = state.catalogVersion ?? 0;
			const [tab, setTab] = (0, react.useState)("servers");
			const tabsId = (0, react.useId)();
			const [mcpView, setMcpView] = (0, react.useState)({ status: "loading" });
			const [mcpRequest, setMcpRequest] = (0, react.useState)(0);
			/** Bumped after saves and background tool listings so the mounted Settings tab refreshes catalogue totals. */
			const [catalogVersion, setCatalogVersion] = (0, react.useState)(0);
			/** Mount guard so background post-save listings never update state or call listMcpTools after unmount. */
			const mounted = (0, react.useRef)(true);
			/** Token for the latest save; earlier saves' late failures are dropped while their successes still refresh counts. */
			const saveListingRun = (0, react.useRef)(0);
			(0, react.useEffect)(() => {
				mounted.current = true;
				return () => {
					mounted.current = false;
				};
			}, []);
			const [editor, setEditor] = (0, react.useState)({
				mode: "add",
				server: void 0,
				open: false
			});
			/**
			* The pane the editor opens on. Held beside {@link editor} so opening the same
			* row's credentials twice re-states the request instead of leaving the dialog
			* on whatever pane the user left it.
			*/
			const [openedTab, setOpenedTab] = (0, react.useState)("config");
			/**
			* The plane a new row's dialog starts on; the dialog owns the choice from
			* there. A new row starts on the global plane: it is the home that reaches
			* every session, and a narrower one is the pick to make.
			*/
			const [openedPlane, setOpenedPlane] = (0, react.useState)("global");
			const [editorBusy, setEditorBusy] = (0, react.useState)(false);
			const [editorError, setEditorError] = (0, react.useState)(null);
			/**
			* The settled outcome of the last row edit, toggle or mode change, reported in
			* the host's floating banner: the roster can be long, so a line under it
			* scrolls out of view exactly when the reader wants the answer. `seq` restarts
			* the hold when the same outcome is reported again. A failure keeps its own
			* longer hold and names what the Host refused.
			*/
			const [notice, setNotice] = (0, react.useState)(null);
			const noticeSeq = (0, react.useRef)(0);
			const reportNotice = (text) => {
				noticeSeq.current += 1;
				setNotice({
					text,
					seq: noticeSeq.current
				});
				setMcpActionError(null);
			};
			const reportRefusal = (text) => {
				noticeSeq.current += 1;
				setNotice(null);
				setMcpActionError({
					text,
					seq: noticeSeq.current
				});
			};
			const [rowAction, setRowAction] = (0, react.useState)({});
			/**
			* The mode a pick asked for, which the page shows from that click on. Like a
			* row's switch, the control shows the target at once; the write behind it is
			* not waited for and nothing is said about it. It stops being the picked one
			* once the stored mode is that one. A write that fails leaves it: the page
			* stays on the mode that was picked, and a reload shows the stored one.
			*/
			const [savingMode, setSavingMode] = (0, react.useState)(null);
			/** Writes this page has started and not yet seen settle. */
			const [pendingWrites, setPendingWrites] = (0, react.useState)(0);
			const committedMode = loadingMode(state.loading);
			/** The mode the page is showing: the one being saved, else the one in effect. */
			const shownMode = savingMode ?? committedMode;
			/**
			* Whether rows carry their description. Only 动态插入 and 延迟加载 use
			* row descriptions (for tool search and proactive matching); the page
			* follows the mode it is showing, so the moment 全部加载 is picked the rows
			* are already the ones that mode has. What is stored stays.
			*/
			const describes = shownMode !== "eager";
			(0, react.useEffect)(() => {
				if (savingMode === null || savingMode !== committedMode || pendingWrites > 0) return;
				setSavingMode(null);
			}, [
				savingMode,
				committedMode,
				pendingWrites
			]);
			/** A global-plane enablement in flight: the plane has no file until it lands. */
			const [enablingGlobal, setEnablingGlobal] = (0, react.useState)(false);
			const [search, setSearch] = (0, react.useState)("");
			/**
			* A failure no single row can carry.
			*
			* A row whose entry has no Loader id renders no switch at all, so the click
			* that reaches the toggle came from a roster that moved underneath it; there
			* is no row left to hold the reason, and the page states it instead.
			*/
			const [mcpActionError, setMcpActionError] = (0, react.useState)(null);
			const [agentFilter, setAgentFilter] = (0, react.useState)("");
			const [presetMenuOpen, setPresetMenuOpen] = (0, react.useState)(false);
			const disabled = !state.available || !state.writable;
			/** The stdio auto-close policies: the default, and the rows that differ from it. */
			const lifecycle = parseMcpLifecycle(state.lifecycle);
			const servers = mcpView.status === "ready" ? mcpView.servers : [];
			const presetNames = mcpView.status === "ready" ? mcpView.presets : [];
			const globalServers = servers.filter((server) => server.scope === "global");
			const presetChoices = (() => {
				const merged = /* @__PURE__ */ new Map();
				for (const preset of presetNames) merged.set(preset.id, {
					id: preset.id,
					name: presetName(preset),
					count: 0
				});
				for (const option of mcpAgentFilterOptions(servers, presetNames.map((preset) => ({
					id: preset.id,
					name: presetName(preset)
				})))) {
					const source = presetNames.find((preset) => preset.id === option.id) ?? { id: option.id };
					merged.set(option.id, {
						id: option.id,
						name: presetName(source),
						count: option.count
					});
				}
				return [...merged.values()];
			})();
			const activePreset = presetChoices.some((option) => option.id === agentFilter) ? agentFilter : presetChoices[0]?.id ?? "";
			const activePresetName = presetChoices.find((option) => option.id === activePreset)?.name ?? "";
			const presetServers = narrowMcpRows(servers, activePreset);
			const listedServers = [...globalServers, ...presetServers];
			const descriptionOf = (server) => server.description ?? state.descriptions[mcpRowKey(server)] ?? "";
			const needle = search.trim().toLowerCase();
			const matches = (server) => needle === "" || server.serverName.toLowerCase().includes(needle) || describes && descriptionOf(server).toLowerCase().includes(needle);
			const visibleGlobal = globalServers.filter(matches);
			const visiblePreset = presetServers.filter(matches);
			const visibleCount = visibleGlobal.length + visiblePreset.length;
			const enabledCount = listedServers.filter((server) => server.enabled !== false).length;
			const globalUnavailable = mcpView.status === "ready" && !mcpView.globalWritable;
			/**
			* Whether the Host can create the missing global file.
			*
			* Only `no-writable-include` leaves a file to create: several mounted
			* Includes or an unreadable one cannot be resolved by writing a new file, so
			* those stay closed and the notice only explains why.
			*/
			const globalCreatable = mcpView.status === "ready" && mcpView.globalReason === "no-writable-include";
			const unavailableReason = t("mcp.global.unavailable");
			(0, react.useEffect)(() => {
				let current = true;
				setMcpView((previous) => previous.status === "ready" ? {
					...previous,
					refreshing: true
				} : { status: "loading" });
				Promise.resolve().then(suppressedMcps).catch((error) => {
					console.error("[mcp-manager] MCP gate read failed", error);
					return [];
				}).then(async (suppressed) => ({
					suppressed,
					roster: await mcps()
				})).then(({ roster, suppressed }) => {
					if (!current) return;
					setMcpView({
						status: "ready",
						servers: roster.servers,
						presets: roster.presets,
						suppressed: new Set(suppressed),
						globalWritable: roster.globalWritable,
						...roster.globalReason === void 0 ? {} : { globalReason: roster.globalReason },
						refreshing: false
					});
				}, () => {
					if (current) setMcpView((previous) => previous.status === "ready" ? {
						...previous,
						refreshing: false
					} : { status: "error" });
				});
				return () => {
					current = false;
				};
			}, [
				mcps,
				suppressedMcps,
				mcpRequest,
				sharedRosterVersion
			]);
			/**
			* Picking a mode is the write. The page shows the picked mode from the click
			* on and does not wait for the write: the control stays usable, so a second
			* pick can follow before the first has landed, and the writes queue in pick
			* order — the last pick is the one that ends up stored. Nothing reports how
			* the write stands, a failure included.
			*
			* The stored mode decides which rows are mounted, so the roster is re-read
			* once the Host has applied it: the gate read resolves only after every
			* composed row reached its new state. A failing gate read after a committed
			* write is not a failed save, so the roster is refreshed from whatever the
			* read can answer.
			*/
			const pickMode = (mode) => {
				if (mode === shownMode) return;
				setSavingMode(mode);
				setPendingWrites((count) => count + 1);
				(async () => {
					let written = true;
					try {
						await setMcpLoading(mode);
					} catch {
						written = false;
					} finally {
						setPendingWrites((count) => count - 1);
					}
					if (!written) return;
					await suppressedMcps().catch(() => []);
					refreshMcps();
				})();
			};
			const openAdd = () => {
				setOpenedPlane("global");
				setOpenedTab("config");
				setEditor({
					mode: "add",
					server: void 0,
					open: true
				});
				setEditorError(null);
				setNotice(null);
				setMcpActionError(null);
			};
			const openEdit = (server, tab = "config") => {
				setOpenedTab(tab);
				setEditor({
					mode: "edit",
					server,
					open: true
				});
				setEditorError(null);
				setNotice(null);
				setMcpActionError(null);
			};
			const closeEditor = () => {
				if (editorBusy) return;
				setEditor((previous) => ({
					...previous,
					open: false
				}));
				setEditorError(null);
				refreshMcps();
			};
			const refreshMcps = () => {
				if (notifyRosterChanged !== void 0) notifyRosterChanged();
				else setMcpRequest((value) => value + 1);
			};
			const bumpCatalog = () => {
				if (notifyCatalogChanged !== void 0) notifyCatalogChanged();
				else setCatalogVersion((value) => value + 1);
			};
			/**
			* Let the Host create the user's own global Include, then re-read the roster.
			*
			* The plane has no writable file in a fresh profile, so this is the one action
			* that opens it; the roster read behind it is what turns every control from
			* "closed" to usable. A host that wrote the file but could not mount it still
			* gets an answer, and the notice says a restart is what applies it.
			* @returns `ready` when the plane is writable now, `pending` when the file was
			*   written but is not mounted, and `failed` when nothing usable was written.
			*/
			const enableGlobal = async () => {
				if (enablingGlobal) return "failed";
				setEnablingGlobal(true);
				setMcpActionError(null);
				try {
					const result = await enableGlobalPlane();
					refreshMcps();
					reportNotice(result.mounted ? t("mcp.global.created") : t("mcp.global.createdPending"));
					return result.mounted ? "ready" : "pending";
				} catch (cause) {
					reportRefusal(`${t("mcp.global.enableFailed")}${failureText(cause)}`);
					return "failed";
				} finally {
					setEnablingGlobal(false);
				}
			};
			/**
			* Write the row the editor describes, then let the editor continue.
			*
			* A refusal is reported here AND rethrown: the editor writes the row's
			* description and tool rules after this call, and those belong under a row
			* that exists. Swallowing the failure here let it write them for a row the
			* Host never created.
			*
			* The dialog stays open here on purpose: the editor still owes the row its
			* description, its tool rules, and its auto-close policy, and closing now
			* would turn a failure in any of them into a save the user never saw
			* misreport. {@link finishEditor} runs once the editor's own writes resolved.
			*/
			const submitEditor = async (request) => {
				setEditorBusy(true);
				setEditorError(null);
				try {
					if (editor.mode === "add") await addMcp(request);
					else await editMcp(request);
				} catch (cause) {
					setEditorError(failureText(cause));
					throw cause;
				} finally {
					setEditorBusy(false);
				}
			};
			/**
			* Close the editor out after the save's every write resolved, and if the
			* connection is new or changed, read its tool listing in the background when
			* no valid cache already exists.
			*/
			const finishEditor = (listing) => {
				const mode = editor.mode;
				const run = ++saveListingRun.current;
				setEditor({
					mode,
					server: void 0,
					open: false
				});
				reportNotice(mode === "add" ? t("mcp.notice.added") : t("mcp.notice.saved"));
				refreshMcps();
				bumpCatalog();
				if (listing === void 0) return;
				(async () => {
					const cached = await readMcpToolsCache(listing).catch(() => ({
						cached: false,
						recent: false,
						tools: []
					}));
					if (!mounted.current || cached.cached && cached.recent) return;
					try {
						await listMcpTools(listing);
						if (!mounted.current) return;
						refreshMcps();
						bumpCatalog();
					} catch (cause) {
						if (!mounted.current || saveListingRun.current !== run) return;
						reportRefusal(t("mcp.notice.toolsFailed").replace("{reason}", failureReason(cause)));
					}
				})();
			};
			/**
			* Delete the row the editor shows, then clear what was stored for it.
			*
			* The row goes first, and only once the Host has dropped it are the
			* description, the tool rules and the auto-close policy cleared: they are
			* keyed by the row's entry id, and a row added later under the same id must
			* not inherit them. A refusal of the deletion is rethrown for the dialog to
			* show — the dialog stays open on the row that is still there, and nothing
			* is retried. A settings write that fails afterwards is reported in the
			* banner: the row is already gone, so there is nothing left to delete again.
			*/
			const removeEditor = async () => {
				const server = editor.server;
				const entryId = server?.entryId ?? null;
				if (server === void 0 || entryId === null) throw new Error(t("mcp.error.unaddressable"));
				const key = mcpRowKey(server);
				const target = server.scope === "global" ? { scope: "global" } : {
					scope: "preset",
					agentPreset: server.presetId ?? ""
				};
				setEditorBusy(true);
				setEditorError(null);
				try {
					await removeMcp({
						target,
						entryId
					});
				} catch (cause) {
					setEditorBusy(false);
					throw cause;
				}
				setEditor({
					mode: "edit",
					server: void 0,
					open: false
				});
				setEditorBusy(false);
				reportNotice(t("mcp.removed"));
				refreshMcps();
				bumpCatalog();
				try {
					await updateMcpDescription(key, "");
					await updateMcpTools(key, []);
					await setMcpLifecycle(key, void 0);
				} catch (cause) {
					reportRefusal(t("mcp.removeSettingsLeft").replace("{reason}", failureReason(cause)));
				}
			};
			/**
			* Flip one row's enablement without blocking the list. The row immediately
			* shows its target state and a transient starting/stopping label; the Host
			* call (which starts or stops the child MCP process) runs in the background
			* and the list refreshes with the real state when it settles. A failed call
			* leaves the roster as it was and keeps the reason and a retry in that row.
			*/
			const toggleDisabled = (server, enabled) => {
				const entryId = server.entryId;
				setMcpActionError(null);
				if (entryId === null) {
					reportRefusal(t("mcp.error.unaddressable"));
					return;
				}
				const key = mcpRowKey(server);
				const target = server.scope === "global" ? { scope: "global" } : {
					scope: "preset",
					agentPreset: server.presetId ?? ""
				};
				setNotice(null);
				setRowAction((previous) => ({
					...previous,
					[key]: { phase: enabled ? "enabling" : "disabling" }
				}));
				(async () => {
					try {
						await disableMcp({
							target,
							entryId,
							disabled: !enabled
						});
						reportNotice(enabled ? t("mcp.notice.enabled") : t("mcp.notice.disabled"));
						setRowAction((previous) => {
							const next = { ...previous };
							delete next[key];
							return next;
						});
					} catch (cause) {
						setRowAction((previous) => ({
							...previous,
							[key]: {
								phase: "failed",
								message: failureText(cause),
								target: enabled
							}
						}));
					} finally {
						refreshMcps();
					}
				})();
			};
			const rowFor = (server) => {
				const key = mcpRowKey(server);
				return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(McpRow, {
					server,
					presetLabel: server.presetId === void 0 ? "" : presetName(presetNames.find((preset) => preset.id === server.presetId) ?? { id: server.presetId }),
					description: descriptionOf(server),
					describes,
					suppressed: mcpView.status === "ready" && mcpView.suppressed.has(key),
					action: rowAction[key] ?? null,
					onEdit: (tab) => {
						openEdit(server, tab);
					},
					onToggleDisabled: (enabled) => {
						toggleDisabled(server, enabled);
					},
					onRetry: (enabled) => {
						toggleDisabled(server, enabled);
					},
					...rowActionState(server, editorBusy, globalUnavailable, unavailableReason, t),
					t
				}, key);
			};
			/**
			* What the list says when the current view renders no row.
			*
			* Two different nothings: a search that matched nothing (the roster itself is
			* not what is wrong), and a view whose preset and global planes are both
			* empty. Neither offers a way out any more: creating a row belongs to the
			* list's own 新增 MCP button, and the preset branch used to repeat that as a
			* second, plane-specific button under a sentence explaining which rows the
			* filter shows. The count and the preset picker above already say that, so the
			* empty block is only the statement that this view holds nothing.
			* @returns the empty-state block, or null when the list has rows.
			*/
			const emptyList = () => {
				if (mcpView.status !== "ready" || visibleGlobal.length + visiblePreset.length > 0) return null;
				const searching = needle !== "";
				return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: McpSection_module_css_default.emptyBlock,
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: McpSection_module_css_default.empty,
						children: searching ? t("mcp.noMatch") : t("mcp.empty.row")
					}), searching ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: McpSection_module_css_default.emptyHint,
						children: t("mcp.noMatch.hint")
					}) : null]
				});
			};
			/**
			* The loading mode lives on the settings tab: it is one of the two inputs that
			* govern the roster (the row switch is the other), but it is a page-level
			* preference, not a property of the list it sits beside. It is one settings
			* row — the name is the row's own label, so the block has no heading.
			*/
			const loadingSection = /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: McpSection_module_css_default.block,
				children: [
					!state.available ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: McpSection_module_css_default.unavailable,
						children: t("unavailable")
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(PositionPicker, {
						value: state.position,
						disabled,
						save: props.setMcpPosition,
						t
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(McpLoadingPicker, {
						shown: shownMode,
						disabled,
						onPick: pickMode,
						t
					})
				]
			});
			const rosterPanel = /* @__PURE__ */ (0, react_jsx_runtime.jsx)(react_jsx_runtime.Fragment, { children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: McpSection_module_css_default.rosterBlock,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: McpSection_module_css_default.listHead,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: McpSection_module_css_default.listHeadText,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
								className: McpSection_module_css_default.blockTitle,
								children: t("mcp.list.title")
							}), mcpView.status === "ready" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: McpSection_module_css_default.count,
								children: needle === "" ? t("mcp.count.rows").replace("{n}", String(listedServers.length)).replace("{m}", String(enabledCount)) : t("mcp.count.filtered").replace("{n}", String(visibleCount)).replace("{m}", String(listedServers.length))
							}) : null]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: McpSection_module_css_default.listActions,
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
								variant: "primary",
								size: "sm",
								onClick: () => {
									openAdd();
								},
								disabled: disabled || editorBusy,
								title: disabled ? t("unavailable") : void 0,
								children: t("mcp.add")
							})
						})]
					}),
					globalUnavailable ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: McpSection_module_css_default.globalCallout,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: McpSection_module_css_default.globalCalloutText,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: unavailableReason }), globalCreatable ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: McpSection_module_css_default.globalCalloutHint,
								children: t("mcp.global.autoHint")
							}) : null]
						}), globalCreatable ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							variant: "outline",
							size: "sm",
							onClick: () => {
								enableGlobal();
							},
							disabled: disabled || enablingGlobal,
							children: enablingGlobal ? t("mcp.global.enabling") : t("mcp.global.enable")
						}) : null]
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: McpSection_module_css_default.listFilters,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							type: "search",
							className: McpSection_module_css_default.rosterSearch,
							value: search,
							placeholder: t(describes ? "mcp.search.placeholder" : "mcp.search.placeholder.name"),
							"aria-label": t(describes ? "mcp.search.label" : "mcp.search.label.name"),
							onChange: (event) => {
								setSearch(event.currentTarget.value);
							}
						}), presetChoices.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Menu, {
							open: presetMenuOpen,
							portal: true,
							className: McpSection_module_css_default.mcpFilterMenu,
							selectedId: activePreset,
							items: presetChoices.map((option) => ({
								id: option.id,
								label: t("mcp.filter.option").replace("{name}", option.name)
							})),
							onClose: () => setPresetMenuOpen(false),
							onSelect: (id) => {
								setAgentFilter(id);
								setPresetMenuOpen(false);
							},
							anchor: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(_deepseek_ai_dsh_client_ui_primitives.Button, {
								variant: "outline",
								className: McpSection_module_css_default.mcpFilterSelect,
								"aria-label": t("mcp.filter.label"),
								"aria-haspopup": "menu",
								"aria-expanded": presetMenuOpen,
								onClick: () => setPresetMenuOpen((value) => !value),
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: McpSection_module_css_default.mcpFilterName,
									children: t("mcp.filter.option").replace("{name}", activePresetName)
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconChevronDownOutlineRegular, { size: 16 })]
							})
						}) : null]
					}),
					presetChoices.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: McpSection_module_css_default.filterScope,
						children: t("mcp.filter.scope")
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: McpSection_module_css_default.rosterBody,
						role: "region",
						"aria-label": t("mcp.list.title"),
						tabIndex: 0,
						children: [
							mcpView.status === "loading" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(McpRosterSkeleton, { label: t("mcp.loading") }) : null,
							mcpView.status === "error" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: McpSection_module_css_default.mcpFailure,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
									role: "alert",
									children: t("mcp.error")
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
									variant: "outline",
									size: "sm",
									onClick: refreshMcps,
									children: t("mcp.retry")
								})]
							}) : null,
							mcpView.status === "ready" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: McpSection_module_css_default.mcpList,
								children: [
									visibleGlobal.map((server) => rowFor(server)),
									visiblePreset.map((server) => rowFor(server)),
									emptyList()
								]
							}) : null,
							mcpView.status === "ready" && mcpView.refreshing ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: McpSection_module_css_default.mcpStatus,
								role: "status",
								children: t("mcp.refreshing")
							}) : null
						]
					}),
					mcpActionError !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Toast, {
						text: mcpActionError.text,
						holdMs: 6e3,
						onDone: () => {
							setMcpActionError((current) => current?.seq === mcpActionError.seq ? null : current);
						}
					}, `refusal-${String(mcpActionError.seq)}`) : null,
					notice !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Toast, {
						text: notice.text,
						tone: "success",
						onDone: () => {
							setNotice((current) => current?.seq === notice.seq ? null : current);
						}
					}, `notice-${String(notice.seq)}`) : null
				]
			}) });
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				"data-standalone": props.standalone || void 0,
				className: McpSection_module_css_default.section,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: McpSection_module_css_default.topBar,
						"data-window-drag": props.standalone ? "" : void 0,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("header", {
							className: McpSection_module_css_default.pageHead,
							children: [props.standalone ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("h1", {
								className: McpSection_module_css_default.pageTitle,
								children: t("nav")
							}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", {
								className: McpSection_module_css_default.pageTitle,
								children: t("mcp.page.title")
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: McpSection_module_css_default.pageIntro,
								children: t("mcp.page.intro")
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.SegmentedTabs, {
							className: McpSection_module_css_default.tabs,
							label: t("mcp.tabs.label"),
							value: tab,
							onChange: setTab,
							items: [{
								value: "servers",
								label: t("mcp.tab.servers"),
								id: `${tabsId}-servers-tab`,
								panelId: `${tabsId}-servers-panel`
							}, {
								value: "settings",
								label: t("mcp.tab.settings"),
								id: `${tabsId}-settings-tab`,
								panelId: `${tabsId}-settings-panel`
							}]
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						id: `${tabsId}-servers-panel`,
						role: "tabpanel",
						"aria-labelledby": `${tabsId}-servers-tab`,
						className: McpSection_module_css_default.tabPanel,
						hidden: tab !== "servers",
						children: rosterPanel
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						id: `${tabsId}-settings-panel`,
						role: "tabpanel",
						"aria-labelledby": `${tabsId}-settings-tab`,
						className: McpSection_module_css_default.tabPanel,
						"data-scroll": "settings",
						hidden: tab !== "settings",
						children: [
							loadingSection,
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(McpLifecycleSection, {
								...props,
								loading: shownMode
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(McpOptimizeSection, {
								...props,
								loading: shownMode,
								catalogVersion: catalogVersion + sharedCatalogVersion,
								onCatalogChanged: () => {
									refreshMcps();
									bumpCatalog();
								}
							})
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(McpEditor, {
						open: editor.open,
						standalone: props.standalone === true,
						mode: editor.mode,
						server: editor.server,
						disabled: false,
						busy: editorBusy,
						error: editorError,
						describeMcp,
						listMcpTools,
						readMcpToolsCache,
						presets,
						presetName,
						plane: openedPlane,
						tab: openedTab,
						globalWritable: mcpView.status === "ready" && mcpView.globalWritable,
						globalCreatable,
						onEnableGlobal: enableGlobal,
						...activePreset === "" ? {} : { preset: activePreset },
						descriptionInitial: editor.server === void 0 ? "" : descriptionOf(editor.server),
						onUpdateDescription: updateMcpDescription,
						toolRulesInitial: editor.server === void 0 ? [] : toolRuleEntries(state.tools[mcpRowKey(editor.server)] ?? []),
						onUpdateTools: updateMcpTools,
						lifecycleDefault: lifecycle.stdio,
						lifecycleOverride: editor.server === void 0 ? void 0 : lifecycle.overrides[mcpRowKey(editor.server)],
						loading: shownMode,
						onUpdateLifecycle: setMcpLifecycle,
						t,
						onClose: closeEditor,
						onRemove: removeEditor,
						onSubmit: submitEditor,
						onSaved: finishEditor
					})
				]
			});
		}
		//#endregion
		//#region src/remote.ts
		/** Wire namespace and Cordis service key of the MCP authoring owner. */
		const REMOTE_NAMESPACE = "mcpUiManager";
		/** Permissive strict codec: accepts any value, returns it unchanged. */
		const passthrough = { parse: (value) => value };
		/**
		* One strict codec over {@link passthrough}.
		*
		* Both schema seats carry the same parse contract because the Host's Typert
		* registry changed the strict codec shape: Hosts up to
		* `perf(typert): materialize generated schemas on first use` validate
		* `schema.parse`, later ones require a `create()` factory and call it when a
		* boundary first uses the codec (`validateCodec` rejects a strict codec
		* without it). The published `@deepseek-ai/dsh-typert-protocol` release this
		* package dev-depends on still declares `schema` alone, so the literal cannot
		* satisfy those types while carrying `create`; drop the assertion once a
		* published protocol version declares `create`.
		* @param typeSymbol - generated-style type symbol naming this codec.
		* @returns the strict codec handed to `ctx.remote.$mount`.
		*/
		function codec(typeSymbol) {
			return {
				mode: "strict",
				typeSymbol,
				schema: passthrough,
				create: () => passthrough
			};
		}
		function descriptor(method) {
			const owner = `dsh-mcp-manager#${`${REMOTE_NAMESPACE}/${method}`}`;
			return {
				id: owner,
				service: REMOTE_NAMESPACE,
				namespace: REMOTE_NAMESPACE,
				method,
				invocation: { kind: "direct" },
				parameters: [{
					name: "request",
					wire: "request",
					source: "json",
					codec: codec(`${owner}:request`)
				}],
				result: codec(`${owner}:result`)
			};
		}
		/** Contribution mounted by the browser half to reach the MCP authoring owner. */
		const TYPERT_REMOTE = {
			package: "dsh-mcp-manager",
			descriptors: [
				descriptor("addMcp"),
				descriptor("editMcp"),
				descriptor("disableMcp"),
				descriptor("removeMcp"),
				descriptor("describeMcp"),
				descriptor("listMcps"),
				descriptor("enableGlobalPlane"),
				descriptor("listMcpTools"),
				descriptor("readMcpToolsCache"),
				descriptor("gateState"),
				descriptor("catalogState"),
				descriptor("refreshCatalog"),
				descriptor("clearCatalog")
			]
		};
		//#endregion
		//#region src/client/index.ts
		/** Required services (cordis fiber inject). */
		const inject = [
			"slots",
			"locale",
			"configForms",
			"remote"
		];
		/**
		* Unwrap a Typert `RemoteResult` or surface the Host failure.
		*
		* The Host's typed details often carry the one thing that says what actually
		* went wrong — `spawn uvx ENOENT`, a refused connection, a database that would
		* not open — while its message stays a generic sentence. They survive the wire,
		* so the thrown error carries the reason along and the page shows it beside its
		* own localized line instead of a sentence with no cause in it.
		*/
		async function unwrapRemote(call) {
			const result = await call();
			if (result.ok) return result.value;
			const reason = result.error.details?.reason;
			const failure = new Error(result.error.message);
			throw typeof reason === "string" && reason !== "" ? Object.assign(failure, { reason }) : failure;
		}
		/**
		* Register the dictionaries and the MCP management settings section.
		* @param ctx - client root context.
		*/
		async function apply(ctx) {
			const disposeMount = await ctx.remote.$mount(TYPERT_REMOTE);
			ctx.effect(() => () => disposeMount(), "mcp-manager: remote mount");
			ctx.effect(() => ctx.locale.register(NS, {
				zh,
				en
			}), "ui-mcp-manager: dictionaries");
			const t = ctx.locale.bind(NS);
			const agentPresetCopy = ctx.locale.bind("settings.agentPreset");
			const presetName = (preset) => mcpPresetName(preset, agentPresetCopy);
			const mcpMgr = () => {
				const namespace = ctx.get(`remote.${REMOTE_NAMESPACE}`);
				if (namespace === void 0) throw new Error(`${REMOTE_NAMESPACE} namespace service is not mounted`);
				return namespace;
			};
			const readRoster = () => unwrapRemote(() => mcpMgr().listMcps({}));
			const mcps = async () => {
				const roster = await readRoster();
				return {
					servers: mapMcpServers(roster),
					presets: roster.presets.map(({ id, name }) => ({
						id,
						...name === void 0 ? {} : { name }
					})),
					globalWritable: roster.globalWritable,
					...roster.globalReason === void 0 ? {} : { globalReason: roster.globalReason }
				};
			};
			const authoring = {
				addMcp: (request) => unwrapRemote(() => mcpMgr().addMcp(request)),
				editMcp: (request) => unwrapRemote(() => mcpMgr().editMcp(request)),
				disableMcp: (request) => unwrapRemote(() => mcpMgr().disableMcp(request)),
				removeMcp: (request) => unwrapRemote(() => mcpMgr().removeMcp(request)),
				enableGlobalPlane: () => unwrapRemote(() => mcpMgr().enableGlobalPlane({})),
				describeMcp: (request) => unwrapRemote(() => mcpMgr().describeMcp(request)),
				listMcpTools: (request) => unwrapRemote(() => mcpMgr().listMcpTools(request)),
				readMcpToolsCache: (request) => unwrapRemote(() => mcpMgr().readMcpToolsCache(request)),
				catalogState: (request) => unwrapRemote(() => mcpMgr().catalogState(request)),
				refreshCatalog: (request) => unwrapRemote(() => mcpMgr().refreshCatalog(request)),
				clearCatalog: (request) => unwrapRemote(() => mcpMgr().clearCatalog(request))
			};
			const presets = async () => {
				return (await readRoster()).presets.map(({ id, name }) => ({
					id,
					...name === void 0 ? {} : { name }
				}));
			};
			const suppressedMcps = async () => unwrapRemote(() => mcpMgr().gateState({})).then((state) => state.suppressed);
			const controller = new McpSettingsController(ctx.configForms.get(MCP_SETTINGS_NS), mcps, authoring, presets, suppressedMcps, presetName);
			ctx.effect(() => () => {
				controller.dispose();
			}, "ui-mcp-manager: settings form");
			const face = controller.inject();
			const store = face.hooks.mcpSettings;
			const label = () => t("nav");
			ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: MCP_SETTINGS_NS,
				order: 14,
				label,
				locale: NS,
				inject: () => face
			}, McpSection));
			ctx.slots.inject("main", () => {
				let remove;
				const sync = () => {
					if (store.getSnapshot().position !== "sidebar") {
						const dispose = remove;
						remove = void 0;
						dispose?.();
						return;
					}
					if (remove) return;
					const panel = ctx.slots.register({
						name: "main",
						key: MCP_SETTINGS_NS,
						locale: NS,
						inject: () => face
					}, McpPanel);
					let row;
					try {
						row = ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
							name: "sidebar.panellist",
							id: MCP_SETTINGS_NS,
							order: 3,
							label
						}, McpPanelIcon));
					} catch (error) {
						panel();
						throw error;
					}
					remove = () => {
						const layout = ctx.get("layout");
						if (layout?.panelInfo.getSnapshot().activePanelId === "mcp-manager-ui") layout.selectPanel(null);
						row();
						panel();
					};
				};
				sync();
				const unsubscribe = store.subscribe(sync);
				return () => {
					unsubscribe();
					const dispose = remove;
					remove = void 0;
					dispose?.();
				};
			});
		}
		//#endregion
		exports.NS = NS;
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
