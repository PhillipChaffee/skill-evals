import path from "node:path";
import { writeMcpConfig } from "../../mcp/stdio.js";
import { awaitedCalls } from "../../question.js";
import { callsOf, numbered } from "../../transcript.js";
import type { MessageEvent } from "./stream.js";
import { agentTokens, countTurns, modelOf, transcriptParts } from "./stream.js";
import type { Harness, Tokens, ToolKind, TranscriptEvent } from "../shared.js";
import {
  sumTokens,
  ANTHROPIC_ENV,
  jsonLines,
  opt,
  placeSkills,
  pluginDir,
  promptInput,
  stringArg,
} from "../shared.js";
import { mcpArgs, mcpEnv, statusOfServers } from "./mcp.js";
import { installClaudeHistory, installClaudeSessions } from "./history.js";
import { foreignOfClaude, lastSegment } from "./foreign.js";
import { claudeCanaries } from "./canaries.js";
import { claudeLogin, claudePreflight } from "./login.js";
import { claudeQuestionText } from "./question.js";
import { strayskills } from "./strays.js";
import { stripClaudeCode } from "./strip.js";
import { looksRateLimited } from "../rate-limit.js";
import { placeRules } from "../rules.js";
import type { RulesFile, RulesTarget } from "../rules.js";

const KINDS: Record<string, ToolKind> = {
  Bash: "shell",
  Read: "read",
  Write: "write",
  Edit: "edit",
  NotebookEdit: "edit",
  Grep: "search",
  Glob: "search",
  WebFetch: "web",
  WebSearch: "web",
  Skill: "skill",
  // Confirmed from the CLI binary's strings: the tool is named `AskUserQuestion`, and its input holds `questions`.
  AskUserQuestion: "question",
  Agent: "subagent",
  Task: "subagent",
};

/** The events of `--output-format stream-json` that the adapter reads. */
type Event =
  | {
      type: "system";
      subtype: string;
      model?: string;
      claude_code_version?: string;
      plugins?: { name: string; path: string; source?: string }[];
      skills?: string[];
      agents?: string[];
      mcp_servers?: { name: string; status?: string }[];
    }
  | { type: "assistant" | "user" }
  | {
      type: "result";
      session_id?: string;
      subtype: string;
      result?: string;
      is_error?: boolean;
      total_cost_usd?: number;
      /** The tool calls that a `-p` process could not carry out; an `AskUserQuestion` among them is the agent asking. */
      permission_denials?: { tool_name?: string; tool_use_id?: string }[];
      usage?: {
        input_tokens: number;
        output_tokens: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
      };
    };

// Never --bare: it switches off the hooks a plugin ships.
// `user` is the throwaway home, which holds only what the run seeds, and it is the one source that loads
// CLAUDE_CONFIG_DIR/skills, where a skills subject is placed. Project and local stay off, so the workspace's own
// `.claude/` is not read.
const ISOLATION: NonNullable<Harness["isolation"]> = {
  args: ["--setting-sources", "user", "--strict-mcp-config"],
  env: {
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    // Both are read by the compiled CLI: the first skips the managed policy skills directory, the second the sync of
    // organization memory.
    CLAUDE_CODE_DISABLE_POLICY_SKILLS: "1",
    CLAUDE_CODE_DISABLE_ORG_MEMORY: "1",
  },
  proves:
    "Every plugin directory, plugin-prefixed skill and agent, and MCP server in the init event is the subject's. The report must list plugins and skills, or the run is invalid.",
  notProven:
    "Managed policy settings (hooks, environment, permissions), a managed CLAUDE.md file, rules and hooks, and the organization's managed agents, which the init event does not tell from built-in agents.",
  notes: [
    "- `--setting-sources user`: the CLI loads `CLAUDE_CONFIG_DIR/skills`, the user's settings and the user's plugins only for the `user` source, and the workspace's `.claude/` skills and settings only for `project` and `local`. User level is the throwaway home plus anything the account syncs into it: the run puts only its own skills there, and a skills subject needs the `user` source to load. An empty list (`\"\"`) is accepted by the parser, but it would leave a skills subject unloaded.",
    "- Skills and plugins that a claude.ai login syncs into the home are loaded under the `user` source, and no switch turns that off. They are detected from the files they leave: every skill directory under `<config dir>/skills` and `<config dir>/synced` that the run did not place is outside the subject (`account skill <name>`), and a synced plugin is a reported plugin path that is not the subject's copy. The exact location of the synced root was read from a minified binary and is searched under both roots.",
    "- `--model`: the `user` source also lets the organization's default model apply when `--model` is not given. Pass `--model` in CI.",
    "- `--strict-mcp-config`: only the servers of `--mcp-config`. The CLI has a check that refuses it with the message \"You cannot use --strict-mcp-config when an enterprise MCP config is present\". Where it exits the process was not confirmed, so the foreign-server rule covers the case where the run starts anyway. A plugin's own MCP server is named `plugin:<plugin>:<server>` in the init event; every other server is outside the subject. Whether the flag also drops a plugin's own servers was not confirmed.",
    "- `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, `CLAUDE_CODE_DISABLE_POLICY_SKILLS=1` and `CLAUDE_CODE_DISABLE_ORG_MEMORY=1` switch off auto memory, the organization's managed policy skills, and the sync of organization memory. All three names are read by the compiled CLI.",
    "- Never `--bare`: it also switches off the subject plugin's own hooks.",
    "- A bare skill name that is not one of the subject's own counts as a Claude Code built-in, which is not outside the subject. Policy skills are switched off, so no managed skill appears as one. A real 2.1.335 capture lists the built-in skills as bare names (`test/fixtures/claude-code-2.1.335.stream.jsonl`). A bare agent name is not judged, because the init event does not tell a built-in agent from a managed one. A plugin directory, a `plugin:`-prefixed skill or agent of another plugin, and an MCP server that is not the subject's are outside the subject.",
    "- Organization-managed plugins load under every flag. The init event lists them, so the run is invalid.",
    "- Not proven by the record: managed policy settings (hooks, environment, permissions), a managed `CLAUDE.md` file, rules, hooks, and managed agents. The report does not list them.",
  ].join("\n"),
};

type ResultEvent = Extract<Event, { type: "result" }>;

/**
 * Adds up what the results of one process used. A background subagent that ends after the answer starts another turn,
 * with a result of its own, and each result's usage covers only its own turn.
 * @param results - The result events.
 * @returns The totals, cached input included; null when no result states any.
 */
const tokensOf = (results: ResultEvent[]): Tokens | null =>
  sumTokens(
    results.flatMap(({ usage }) =>
      usage
        ? {
            input:
              usage.input_tokens +
              (usage.cache_read_input_tokens ?? 0) +
              (usage.cache_creation_input_tokens ?? 0),
            output: usage.output_tokens,
          }
        : [],
    ),
  );

/**
 * Tells whether a result's cost covers the whole session, earlier processes included.
 * @param version - The CLI's version, as the init event states it.
 * @returns True from 2.1.277 on. Before it, a resumed session started its totals at zero
 *   (https://code.claude.com/docs/en/headless).
 */
const statesSessionCost = (version: string | undefined): boolean =>
  version !== undefined &&
  version.localeCompare("2.1.277", "en", { numeric: true }) >= 0;

/**
 * Tells whether the harness refused the question call that the run ended on.
 * @param denials - The result's `permission_denials`.
 * @param transcript - The run's events.
 * @returns True when a denied `AskUserQuestion` has the id of a question call that is among the main agent's last events,
 *   with nothing after it but its result.
 */
function stoppedOn(
  denials: { tool_name?: string; tool_use_id?: string }[] | undefined,
  transcript: TranscriptEvent[],
): boolean {
  const awaited = awaitedCalls(transcript).map((event) => event.callId);
  return (denials ?? []).some(
    (denied) =>
      denied.tool_name === "AskUserQuestion" &&
      awaited.includes(denied.tool_use_id),
  );
}

/**
 * Says where Claude Code reads a subject's rules: the rules directory goes to `<config dir>/rules`, in the run's home,
 * and the instruction file is its user memory file, `<config dir>/CLAUDE.md`. The home is where a run's `user` setting
 * source lives, so the rules load with and without `--isolated`, and the workspace holds no extra file.
 * @param files - The rule files and the instruction file.
 * @returns One place for each file.
 */
function rulesTargets(files: RulesFile[]): RulesTarget[] {
  return files.map((file) =>
    file.role === "instruction"
      ? { root: "home", path: ".claude/CLAUDE.md" }
      : {
          root: "home",
          path: `.claude/rules/${file.relative}`,
          area: ".claude/rules",
        },
  );
}

// The revision of the command line this adapter builds: 2 added `--include-hook-events`.
const ARGV_REVISION = 2;

const claudeCode: Harness = {
  id: "claude-code",
  bin: "claude",
  // Claude Code's Read tool takes `file_path` (seen in test/fixtures/claude-code-tools.stream.jsonl).
  pathOf: (call) => stringArg(call, ["file_path"]),
  // Claude Code's Skill tool takes `skill`, as `plugin:skill` for a plugin's skill.
  skillOf: (call) => stringArg(call, ["skill"]),
  questionText: claudeQuestionText,
  authFiles: [".claude/.credentials.json"],
  login: claudeLogin,
  preflight: claudePreflight,
  canaries: claudeCanaries,
  // `CLAUDE_CODE_OAUTH_TOKEN` (made by `claude setup-token`; the name is in the binary) carries a subscription login in
  // the environment, for a machine whose login is not a file the run copies, such as CI. Only Claude Code reads it, so
  // it is not in `ANTHROPIC_ENV`, which Pi and OpenCode also take.
  // The rest choose and sign in to Vertex AI and Bedrock
  // (https://code.claude.com/docs/en/google-vertex-ai, https://code.claude.com/docs/en/amazon-bedrock).
  authEnv: [
    ...ANTHROPIC_ENV,
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLOUD_ML_REGION",
    "ANTHROPIC_VERTEX_PROJECT_ID",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "AWS_BEARER_TOKEN_BEDROCK",
  ],
  // https://code.claude.com/docs/en/authentication: in non-interactive mode (`-p`) the key is always used when present.
  keyOverLogin: { key: "ANTHROPIC_API_KEY", login: "CLAUDE_CODE_OAUTH_TOKEN" },
  capabilities: new Set([
    "subagents",
    "turnGrouping",
    "childCalls",
    "childText",
    "loadedReport",
    "skillListing",
    "isolated",
    "toolOutputs",
    "assistantText",
    // The runner writes the history as a block in front of the first prompt, so every adapter has it.
    "history",
    // Not declared: `askUser`. In a real 2.1.335 `-p` run, `AskUserQuestion` was not among the init event's tools and
    // `ToolSearch` did not find it; asked to use it, the model asked in plain text, which no parser tells from an answer.
    // Confirmed from `claude --help` (2.1.330): `-r, --resume [value]` "Resume a conversation by session ID or name"
    // continues a session in a new `-p` process, and a `-p` process without it starts a new conversation.
    "multiTurn",
    "resume",
    "clear",
    // Confirmed from the CLI binary (2.1.330), not from a run: `claude --help` has `--include-hook-events` ("Include all
    // hook lifecycle events in the output stream", stream-json only), and the binary's stream schema has the system
    // events `hook_started`, `hook_progress` and `hook_response` (`hook_event`, `stdout`, `exit_code`, `outcome`).
    "hooks",
    // Confirmed from the binary's strings, not from a run: the user's rules directory is `<config dir>/rules` and the
    // user memory file is `<config dir>/CLAUDE.md`, both read under the `user` setting source, which `--isolated`
    // keeps. The project's `.claude/rules` is read only under the `project` source, which `--isolated` turns off. The
    // stream reports no loaded rule, so `reportedLoaded` is always null for this adapter.
    "rules",
    // Confirmed with a real model on 2.1.335: `--mcp-config` with the mock server's `{ "mcpServers": { <name>: { command,
    // args, env } } }` file; the init event lists each server as `connected`, and the call `mcp__<server>__<tool>`
    // parses as the kind `mcp`.
    "mcp",
    // Confirmed with a real model on 2.1.335: a `/greet` prompt in a `-p` process expanded the skill, and `/notes v2.1`
    // on a skill with `disable-model-invocation: true` expanded with `$ARGUMENTS` set to `v2.1`. The stream shows no
    // `Skill` call for it; the expansion is only in the session file.
    "userInvoke",
    // Confirmed with a real model on 2.1.335: `/compact` sent to a resumed session gives a `compact_boundary` system
    // event (`trigger: "manual"`) and a result with `num_turns: 0` and `local_command: "compact"`.
    "compact",
    // Confirmed with a real model on 2.1.335: a history written by `installClaudeHistory`, with a tool call and its
    // output, resumed with `--resume <id>`, and the model knew both the user text and the tool output.
    "historyNative",
    // Confirmed with a real model on 2.1.335: a session written by `installClaudeSessions` resumes by its id.
    "sessionStore",
  ]),
  argvRevision: ARGV_REVISION,
  status: "real-model",
  reportsCost: true,
  isRateLimit: looksRateLimited,
  noTools: true,
  // Claude Code names its project directory after this variable when it is set, so a planted session would not be where
  // the run looks for it.
  scrubEnv: ["CLAUDE_CODE_PROJECT_DIR_NAME"],

  invocation({
    subject,
    home,
    prompt,
    model,
    maxTurns,
    isolated,
    session,
    mcpDir,
    noTools,
    turn,
  }) {
    const configDir = path.join(home, ".claude");
    const placed = placeSkills(subject, path.join(configDir, "skills"));
    // A compact turn is the `/compact` command, which a resumed `-p` session answers with a `compact_boundary` event.
    const { args: prompted, ...typed } = promptInput(
      turn.event === "compact" ? "/compact" : prompt,
    );
    return {
      placed,
      ...typed,
      args: [
        "-p",
        ...opt("--plugin-dir", pluginDir(subject)),
        ...(isolated ? ISOLATION.args : []),
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-hook-events",
        "--permission-mode",
        "bypassPermissions",
        ...opt("--model", model),
        ...opt("--max-turns", maxTurns),
        // `claude --help`: `--tools <tools...>`, "Built-in tools to make available: \"\" for none".
        ...(noTools === true ? ["--tools", ""] : []),
        ...opt("--resume", session),
        // `--mcp-config` takes a list, so it comes before another flag and never last before `--`.
        ...mcpArgs(mcpDir),
        ...prompted,
      ],
      env: {
        CLAUDE_CONFIG_DIR: configDir,
        ...(isolated && ISOLATION.env),
        // The binary names this variable as one way to turn off the loading of claude.ai connectors, which a logged-in
        // headless run would otherwise sync; a mock case must reach no real service.
        ...mcpEnv(mcpDir),
      },
    };
  },

  // The syntax a real model expanded on 2.1.335: `/skill` or `/skill args`.
  userInvocation: ({ skill, args }) =>
    args === undefined || args === "" ? `/${skill}` : `/${skill} ${args}`,
  installHistory: installClaudeHistory,
  installSessions: installClaudeSessions,

  registerMcp: writeMcpConfig,

  rulesTargets,
  installRules: (files, input) => placeRules(files, rulesTargets(files), input),
  strip: stripClaudeCode,

  countTurns,

  parse(stdout) {
    const raw = jsonLines(stdout);
    const events = raw as Event[];
    const transcript = numbered(transcriptParts(raw as MessageEvent[], KINDS));
    const init = events
      .filter((e) => e.type === "system")
      .find((e) => e.subtype === "init");
    // Seen in 2.1.335: the CLI ships plugins of its own, listed with `path: "builtin"` and a `@builtin` source. They
    // are part of the harness, as built-in skills are, so they are neither the subject nor foreign.
    const plugins = init?.plugins?.filter(
      (plugin) =>
        !(plugin.path === "builtin" && plugin.source?.endsWith("@builtin")),
    );
    const results = events.filter((e) => e.type === "result");
    const result = results.at(-1);
    // The CLI's own turn limit is a stop the case asked for, not a failure.
    const hitMaxTurns = result?.subtype === "error_max_turns";
    const failure =
      result?.is_error && !hitMaxTurns ? result.result || result.subtype : null;
    return {
      // An error result's text is the error, never an answer.
      finalText: result?.is_error && !hitMaxTurns ? "" : (result?.result ?? ""),
      toolCalls: callsOf(transcript),
      transcript,
      sessionId:
        (raw as MessageEvent[]).find((e) => e.session_id)?.session_id ?? null,
      model: modelOf(raw as MessageEvent[], init?.model),
      tokens: tokensOf(results),
      agentTokens: agentTokens(raw as MessageEvent[]),
      // Unconfirmed against a real run: a `-p` process refuses the question tool, and its result lists the refusal as
      // `{ tool_name, tool_use_id, tool_input }`. Only a refusal of the question that the run ended on counts: the agent
      // goes on after a refused question, and a subagent's question is not the user's to answer for this run.
      askedUser: result
        ? stoppedOn(result.permission_denials, transcript)
        : null,
      costUsd: result?.total_cost_usd ?? null,
      costOfSession: statesSessionCost(init?.claude_code_version),
      loaded: {
        paths: plugins ? plugins.map((plugin) => plugin.path) : null,
        // A plugin's skill is listed as `plugin:skill`.
        skills: init?.skills ? init.skills.map(lastSegment) : null,
        rawSkills: init?.skills ?? null,
        plugins: plugins
          ? plugins.map(({ name, path: dir }) => ({ name, path: dir }))
          : null,
        agents: init?.agents ?? null,
        rules: null,
        hooks: null,
        mcpServers: init?.mcp_servers
          ? init.mcp_servers.map((server) => server.name)
          : null,
      },
      mcpStatus: statusOfServers(init?.mcp_servers),
      error: result ? failure : "no result event",
      unfinished: !result,
      hitMaxTurns,
    };
  },

  // A bare skill name is a built-in, because policy skills are switched off; a bare agent name may also be managed.
  foreign: foreignOfClaude,
  strays: strayskills,
  isolation: ISOLATION,
};

export default claudeCode;
