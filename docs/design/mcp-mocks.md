# Mock MCP servers

All cases use the same mock format. Local and shared are locations, not kinds of mock. Each case selects the servers it needs and scripts their replies in order.

<details>
<summary>How mock servers work in the released version, before this migration</summary>

- **Layout.** A case may have `mcp/<server>/<tool>.json`. Each file is `{ description, inputSchema, responses: [{ when?, text, isError? }] }`. The loader is strict: an unknown key, a file that is not a regular `<tool>.json`, a link, an empty server or an empty `mcp/` is a load error. A server name and a tool name match `^[a-z][a-z0-9_-]*$`, and a server name may not hold `__` (Claude Code splits `mcp__<server>__<tool>` at the first `__` after the server). Every `when` pattern is compiled at load time. The patterns have no flags: use a character class such as `[Cc]heckout` for a case-blind match.
- **Responses.** The first response whose `when` fits wins. A `when` maps an argument name to a regular expression that the argument's text must match; an absent argument never matches. If none fits, the result is an error with the text `no response matches`. `{{argument}}` in `text` is filled from the call's arguments (numbers and booleans as `String` writes them, objects as JSON). A placeholder whose argument the call did not give makes the result an error that names it: `missing argument "who"`.
- **The server.** `skill-evals-mcp-mock <server> <directory>` (the `bin` entry `dist/mcp/mock-server.js`) is one zero-dependency file. It speaks JSON-RPC 2.0, one message per line on standard input and output, and handles `initialize`, `notifications/initialized`, `tools/list`, `tools/call` and `ping`. A request for any other method gets error -32601, an unknown tool -32602, a line that is not JSON -32700 and a message that is not a request -32600. A notification gets no reply. `initialize` answers the protocol version the client asked for when the mock knows it, else the mock's latest, `2025-11-25`. Each answered call is appended to `$CALLS_LOG` as `{ server, tool, input, response: { text, isError }, at }`.
- **Isolation.** For each run the specs are copied into a temporary directory that is neither inside the workspace nor inside the home, and the servers start from there, so no path the agent can see names the cases directory. `CALLS_LOG` lives in that directory and is set in the server's own environment, in the harness's MCP config, and never in the agent's. After the run the log is read, and a copy is kept as `<label><rep>.mock-log.jsonl` beside the transcript.
- **Registration.** `Harness.registerMcp(servers, input)` writes what the harness reads into the run's mock directory, and `invocation` then names it. Claude Code gets `--mcp-config <dir>/mcp-config.json`. The capability `mcp` is declared only for an adapter that has `registerMcp`. A case with an `mcp/` directory needs `mcp`, so on any other harness it is not applicable.
- **`--isolated`.** The registered mock servers are part of the subject and never count as unexpected. Any other MCP server that the harness reports is still foreign, so the run is invalid. The run record's `loaded.mcpServers` still lists the mock servers as the harness reported them.
- **The kind.** Tool kind `mcp`. Claude Code maps `mcp__<server>__<tool>` to kind `mcp` and the name `<server>.<tool>`. For 0.0.1 compatibility a check with `kind: "other"` and no `name` also matches an `mcp` call, as it matched an MCP tool before the kind existed; with a `name` it does not, because the name changed shape.
- **The log is a cross-check.** For an adapter whose stream shows MCP calls (`Harness.mcpCalls` unset or `stream`, Claude Code), the mock log is never merged into the transcript. The calls per `<server>.<tool>` in the log are compared with the `mcp` calls of the stream to the registered servers; any difference (an extra, missing or forged line) makes the run invalid with `the mock log and the stream disagree: ...`. This closes the forgery of a log line by an agent that finds the file.
- **No MCP calls in the stream.** Only an adapter that declares `mcpCalls: "log"` has the log merged: a `tool_call` and a `tool_result` for each logged call, marked `source: "mock-log"`, placed by time among events that state one (`at`) and last when none does. None declares it today. The agent of a merged call has the type `unknown` at depth -1, so it fits neither `main` nor `subagent`, only `by: { agent: "unknown" }`. Any other `by` on a tool check scores 0 with `mock-log calls have no known agent`, and `tool_order`, `first_tool`, a check scoped to a user turn, and `first` or `sameTurn` on a tool check are unscored with `cannot be determined`, which makes the run invalid.
- **Names.** A `name` pattern fits an `mcp` call when its mapped name (`server.tool`) or its native name (`mcp__server__tool`) matches; a negative pattern must rule out both. A matcher of kind `other` fits an `mcp` call with no `name`, or with a `name` that fits the native name (what a 0.0.1 check wrote). With no `name` it also fits a `question` call: Claude Code's `AskUserQuestion` had kind `other` in 0.0.1 too.
- **Trust.** A run with mock servers is invalid when a registered server is missing from the harness's report or its reported status is not `connected` (Claude Code's init event states `status`), and when the harness reports an MCP server that is neither a mock nor one of the subject plugin's own (`plugin:<plugin>:<server>`), with or without `--isolated`.
- **Neutral staging.** The server script goes into the run's directory as `server.mts` or `server.mjs`, written without its shebang, comments and blank lines, so that nothing in it names this package or says what it is for. The directory is `svc-*`, the log `calls.log`, the config `servers.json`, the servers' environment key `CALLS_LOG`, and `serverInfo.name` the bare server name. This is neutrality of names, not secrecy: the agent can still find the directory and read the tool files, which hold the answers. What keeps a score honest is the seal: a hash of every file in the directory but the log (script, tool files, config) is taken once the servers are registered and again after the harness exits, and a difference makes the run invalid with `the mock servers' files were changed during the run`. An agent that edits the script before the harness starts the server cannot slip past it, because the seal is taken before the harness starts.
- **Hashes.** The `mcp/` directory is hashed by content in `caseHash` and in `inputHash`, only for a case that has one, so the hashes of every other case are what they were. The run key does not change: the command line gains a flag only for a case that has `mcp/`.
- **Scope.** A case has its own `mcp/` directory. A suite-wide `mcp/` shared by every case was not built: it would make every case need `mcp` and change every hash.

</details>

<a id="proposed-reuse-a-tool-definition-script-the-replies-in-each-case"></a>

## Reuse a tool definition, script the replies in each case

Fifty cases that call `gitlab-user.get_pipeline` can share **one definition**. A tool used in just one case can live beside that case. Either way, whether pipeline `9201` is running, successful or failed is a fact of the case, not of the tool.

### What the author writes

Define `skills/pipeline-status/evals/_shared/mcp/gitlab-user/get_pipeline.json` once. The directory names the server; the filename names the tool. Every definition has exactly `description` and `inputSchema`, never `responses` or a default outcome.

```json
{
  "description": "Get details of a specific GitLab CI pipeline.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "project_id": { "type": "string" },
      "pipeline_id": { "type": "string" }
    },
    "required": ["project_id", "pipeline_id"]
  }
}
```

In `skills/pipeline-status/evals/poll/case.json`, select the server and give the replies in the order that **this tool** should return them. Two identical calls with `pipeline_id: "9201"` get `running`, then `success`; another case can reference the same directory and script a single failure instead.

```json
{
  "mcp": ["../_shared/mcp/gitlab-user"],
  "mcpResponses": {
    "gitlab-user.get_pipeline": [
      { "text": "{\"id\":9201,\"status\":\"running\"}" },
      { "text": "{\"id\":9201,\"status\":\"success\"}" }
    ]
  },
  "checks": [
    { "type": "tool_called", "name": "^gitlab-user\\.get_pipeline$", "min": 2 }
  ]
}
```

For a **local** version, put the identical definition at `skills/pipeline-status/evals/poll/mcp/gitlab-user/get_pipeline.json` and change only the reference to `"mcp": ["./mcp/gitlab-user"]`. The `mcpResponses` block, tool list and answers are identical. To share it later, move the file and update the reference; don't touch the replies.

`mcp` is a nonempty list of server directories relative to `case.json`. No server is automatically attached, even one next to the case. A case may reference both local and shared directories for **different** servers. A duplicate server name is a load error, not an override. Every tool of a selected server appears in `tools/list`, including those the case doesn't script.

### How calls consume replies

- Each `server.tool` has its own queue for **one run attempt**. Each matching `tools/call` takes the next reply once; calls to other tools, initialization, listing, notifications and unknown tools do not advance it. The order is not per argument, per turn or global across servers.
- A reply has `text`, optional `isError` and optional `when` using the existing argument regex rules. `when` checks **only the next reply**: a mismatch returns the tool error `no response matches`, leaves that reply in place and never searches ahead. A matched reply is consumed even if `isError` is true or `{{argument}}` interpolation reports a missing argument. No `times`, `once`, `after` or repeat-last setting.
- An omitted queue, `[]`, or an exhausted queue returns `no response matches` with `isError: true` on every subsequent call. There is no success fallback. Unused replies do not fail a run: use checks to assert that a tool was called or that polling continued.
- Progress survives fresh stdio processes and turns within the same attempt. Concurrent calls check the head in admission order, not client request ID order; if both calls match, they take distinct successive replies. Another case, variant run, repetition, parallel job or retry starts from the first reply.

### Loading, compatibility and observability

- Paths resolve inside the **individual cases root**, using the same lexical, realpath and held-out-file guards as shared workspace fixtures. The loader accepts only real server directories with valid names and at least one regular `<tool>.json` file. It rejects absolute paths, links along the referenced path below the root, and linked tools. A diagnostic names the case, reference and offending tool or reply index.
- Read all referenced directories with **one** contract reader. `mcpResponses` is an optional object keyed by exact `server.tool` in those directories; it requires `mcp`. Reject undeclared targets, unknown fields, invalid patterns and wrong types. All variants inherit the case declarations.
- Join contracts and case replies into one immutable `Case.mcp` catalog. Use the same snapshot to register and stage the servers, scan visible names, descriptions, schemas and reply texts for blinding, derive the `mcp` capability and hash effective inputs **including reply order**. Paths are provenance for `explain`, not dispatch instructions. Moving an unchanged contract between local and shared keeps `inputHash` equal; `caseHash` still includes the case's own files, so editing `case.json` or moving files out of the case can change it.
- The standalone command uses the same files: `skill-evals-mcp-mock <server> <directory> [case-json]`. Pass the schema-only server directory and the case whose `mcpResponses` it should play; omit the case to advertise tools with no replies. For an eval, the runner stages only the selected schemas and `mcpResponses`, not the original case file or its checks.
- Keep the staged definitions, server script and config sealed; keep `calls.log` the only writable file inside the staged directory. The run log is a cross-check, not a trusted counter. A read-count-then-append race can issue the same reply twice. Serialize admission across processes, detect interrupted or inconsistent reservations, and retain the existing stream cross-check and exported `.mock-log.jsonl` shape. No wider sandbox mount, network service or new runtime dependency is needed.
- The stream cross-check compares call inputs and any full replies it exposes. When [Claude Code saves a large reply to disk](https://code.claude.com/docs/en/agent-sdk/mcp#tool-output-exceeds-maximum-allowed-tokens), the stream shows a notice instead of the full text. The runner still checks the call and replays the journal against the script.

### Migrating existing mocks

This is a breaking change for mock authors, not an opt-in playback mode. For an existing `mcp/tracker/get_issue.json`:

1. List `"./mcp/tracker"` in the case's `mcp` array. The tool file need not move.
2. Keep `description` and `inputSchema` in the tool file. Write the case's actual sequence in `case.json` under `mcpResponses["tracker.get_issue"]`.
3. If two calls should return the same answer, list it twice. An old list of alternative argument matchers is **not** a sequence: choose the replies the scenario needs in call order.

An old case with an `mcp/` directory but no `mcp` references gets a migration error, not a run with its servers silently missing. A referenced tool that still embeds `responses` gets an error naming the file and its destination key. Neither error becomes a warning under `--lenient`.

The shipped `examples/skills/demo/evals/mcp-mocks` case keeps its local definitions. The two external-source target cases share nine `chat`, `tracker` and `wiki` tool contracts while keeping their own success or authentication-error replies. Both use the same loader and playback as the packaged stdio executable.

Old reports and exported call logs remain readable. A versioned ordered-playback fingerprint prevents `--resume` or `rejudge` from treating a prior first-match run as the same input; rerun those MCP cases instead. Cases without mocks keep their existing hash inputs.

**Implementation and acceptance tests:** [Reusable MCP mocks implementation plan](../superpowers/plans/2026-12-08-reusable-mcp-mocks.md). The design targets the existing Node.js `>=22` package and its standalone stdio server; it does not add another harness adapter.

## Evidence

Read from the installed binary, `claude` 2.1.330 (`/opt/claude-code/bin/claude`), with `--help` and `grep -a`. There is no network here, so the MCP specification was not read: the protocol was taken from the client code inside the binary. No model was run.

### Claude Code: confirmed from the binary

- `claude --help`: `--mcp-config <configs...>` "Load MCP servers from JSON files or strings (space-separated)"; `--strict-mcp-config` "Only use MCP servers from --mcp-config, ignoring all other MCP configurations". The flag takes a list, so the adapter puts it before another flag and never last before `--`. `--isolated` already passes `--strict-mcp-config`; a run without it is not strict, so that a subject plugin's own servers keep loading.
- The client's protocol versions: `["2025-11-25","2025-06-18","2025-03-26","2024-11-05","2024-10-07"]`, latest first, in two places (`wZn` and `FXt`, with `Jt = "2025-11-25"` the latest). The mock lists the same five and answers the requested one when it is among them.
- The message shapes, from the zod definitions: an `initialize` request has `params: { protocolVersion, capabilities, clientInfo }`; its result has `{ protocolVersion, capabilities, serverInfo, instructions? }`; `notifications/initialized` and `ping` exist; a tool is `{ name, description, inputSchema: { type: "object", ... } }`; a call result is `{ content: [...], structuredContent?, isError? }`.
- The method list that the client's own bridge treats as the server methods: `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`.
- The unknown-method error: `-32601: '<method>' wasn't found` in the binary's own JSON-RPC code.
- Tool naming: the binary has `p = "mcp__"` and splits a name with `e.split("__")`, taking the server as part 1 and the tool as the rest joined with `__`; a name with fewer than three parts is not an MCP name. Server names are normalised with `replace(/[^a-zA-Z0-9_-]/g, "_")`, which a name matching `^[a-z][a-z0-9_-]*$` passes through unchanged.
- The config file: the binary's schema for it is `{ mcpServers: { <name>: <server> } }`, and a stdio server is `{ type: "stdio", command, args, env }`.
- The init event lists `mcp_servers` (the adapter already read `{ name }` from it).

- `--strict-mcp-config` drops a subject plugin's servers: the binary's message for a plugin server it did not connect says `This session runs with --strict-mcp-config, which connects no plugin servers.` (the same for `--bare`, safe mode and a remote client). So under `--isolated` the subject plugin's own MCP servers do not load.
- Headless runs sync claude.ai connectors: the binary has `headlessSyncsClaudeAiConnectors`, and says that `Automatic loading of claude.ai connectors is disabled in this Claude Code session (disableClaudeAiConnectors setting or ENABLE_CLAUDEAI_MCP_SERVERS env var)`. A logged-in, non-isolated run could therefore call real connectors. Not read: the value the variable must have. The adapter sets `ENABLE_CLAUDEAI_MCP_SERVERS=false` for a mock case, and the rule that a reported foreign MCP server invalidates the run is the backstop.

### Claude Code: not confirmed

- That a real model run starts the mock servers from `--mcp-config`, sees `mcp__<server>__<tool>` in its stream, and passes a tool's arguments as `input`. Task 29 confirms it. The fake harness plays the same flow: it reads the config file, starts each server from the command in it, speaks the handshake and the call, and states the call as `mcp__<server>__<tool>`.
- That the status in the init event's `mcp_servers` is `connected` for a stdio server that answers `initialize`: a run whose status is anything else is invalid, so a different word for a healthy server would invalidate every run.
- That `ENABLE_CLAUDEAI_MCP_SERVERS=false` is the value that turns the connectors off.
- The MCP specification text. Nothing here was checked against it, only against what the client in the binary sends and accepts.

### Other harnesses

None declares `mcp`. Codex, Cursor, OpenCode and Pi were not looked at for a registration mechanism in this task; a case that selects mock servers with `mcp` is not applicable to them.
