import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { setImmediate } from "node:timers/promises";
import { URL } from "node:url";

export const keySeenAtImport = process.env.CURSOR_API_KEY;
export let created;
export let sent;
export let keySeenByChild;
export let closeCount = 0;
export let disposed = false;
export let waitCount = 0;
export let mockSawKey;
export let rawMcpErrors = [];

export class AuthenticationError extends Error {}
export class ConfigurationError extends Error {}
export class RateLimitError extends Error {}

export class JsonlLocalAgentStore {
  constructor(rootDir) {
    this.rootDir = rootDir;
    const file = path.join(rootDir, "agents.jsonl");
    this.agents = {
      get: async ({ agentId }) =>
        fs.existsSync(file)
          ? (fs
              .readFileSync(file, "utf8")
              .trim()
              .split("\n")
              .map((line) => JSON.parse(line))
              .findLast((row) => row.agentId === agentId) ?? null)
          : null,
    };
    this.save = (row) => {
      fs.mkdirSync(rootDir, { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
    };
  }
}

function treatment(model) {
  const dir = path.join(process.env.CURSOR_CONFIG_DIR, "skills");
  const placedNames = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  const skill = path.join(dir, "greet");
  return JSON.stringify({
    model,
    placedNames,
    installedEvals: fs.existsSync(path.join(skill, "evals")),
    skill: fs.existsSync(path.join(skill, "SKILL.md"))
      ? fs.readFileSync(path.join(skill, "SKILL.md"), "utf8")
      : null,
  });
}

async function mock(options, provider, use, discover = true, dead = false) {
  const config = options.mcpServers[provider];
  if (!options.tools.includes("mcp") || config.type !== "stdio")
    throw new Error("expected a registered stdio mock");
  const observeKey = dead
    ? "data:text/javascript,process.exit(1)"
    : 'data:text/javascript,process.stderr.write(String("CURSOR_API_KEY" in process.env))';
  const child = spawn(
    config.command,
    ["--import", observeKey, ...config.args],
    { env: { ...process.env, ...config.env }, stdio: "pipe" },
  );
  const closed = once(child, "close");
  const replies = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  let id = 0;
  const rpc = async (method, params) => {
    const requestId = ++id;
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params })}\n`,
    );
    const reply = await replies.next();
    if (reply.done) throw new Error("no reply from the stdio mock");
    const data = JSON.parse(reply.value);
    if (data.id !== requestId || !data.result)
      throw new Error("wrong stdio reply");
    return data.result;
  };
  let answer = "pong";
  let exit;
  try {
    await rpc("initialize", { protocolVersion: "2024-11-05" });
    if (discover) {
      child.stdin.write(
        '{"jsonrpc":"2.0","method":"notifications/initialized"}\n',
      );
      const { tools } = await rpc("tools/list");
      answer = await use(async (name, args) => {
        if (!tools.some((tool) => tool.name === name))
          throw new Error(`stdio mock did not advertise ${name}`);
        const reply = await rpc("tools/call", { name, arguments: args });
        rawMcpErrors.push(reply.isError);
        return reply;
      });
    }
  } finally {
    child.stdin.end();
    [exit] = await closed;
  }
  if (exit !== 0 || !["false", "true"].includes(stderr))
    throw new Error("stdio mock did not exit cleanly");
  mockSawKey = stderr === "true";
  return answer;
}

async function mcpAnswer(options, prompt, emit) {
  const tracker =
    prompt.startsWith("tracker") ||
    prompt.includes("SHOP-7") ||
    prompt.startsWith("mcp:idle");
  const provider = tracker ? "tracker" : "river-desk";
  return mock(
    options,
    provider,
    async (call) => {
      let serial = 0;
      const lookup = async (
        toolName,
        args,
        corrupt,
        { deferAdmission = false, finish = emit } = {},
      ) => {
        const callId = String(++serial);
        const projected = {
          type: "mcp",
          args: {
            providerIdentifier:
              corrupt === "foreign" ? "unregistered" : provider,
            toolName,
            args: corrupt === "input" ? { ...args, ticket: "wrong" } : args,
          },
        };
        emit({ type: "tool-call-started", callId, toolCall: projected });
        if (deferAdmission) await Promise.resolve();
        const raw = await call(toolName, args);
        // The SDK's protobuf converter supplies false when the raw JSON-RPC reply omits isError.
        const value = {
          isError: raw.isError ?? false,
          content: raw.content.map(({ text }) => ({ text: { text } })),
        };
        if (corrupt === "split") {
          const { text } = raw.content[0];
          value.content = [
            { text: { text: text.slice(0, 4) } },
            { text: { text: text.slice(4) } },
          ];
        }
        if (corrupt === "image")
          value.content.push({
            image: { data: "AA==", mimeType: "image/png" },
          });
        if (corrupt === "empty") value.content = [{ text: { text: "" } }];
        if (corrupt === "missing") value.content = [];
        if (corrupt === "truncated")
          value.content[0].text.text = value.content[0].text.text.slice(
            0,
            20000,
          );
        if (corrupt === "output") value.content[0].text.text += "!";
        if (corrupt === "error") value.isError = !value.isError;
        if (corrupt === "no-bit") delete value.isError;
        if (corrupt === "bad-text") value.content.push({ text: { text: 0 } });
        if (corrupt === "null-block") value.content.push(null);
        if (corrupt === "ambiguous") value.content[0].image = { data: "AA==" };
        if (corrupt !== "unpaired") {
          finish({
            type: "tool-call-completed",
            callId,
            toolCall: {
              ...projected,
              ...(corrupt === "completion-input" && {
                args: { ...projected.args, args: { ticket: "wrong" } },
              }),
              result:
                corrupt === "outer-error"
                  ? { status: "error", error: { message: "no result" } }
                  : { status: "success", value },
            },
          });
        }
        return raw.content.map(({ text }) => text).join("");
      };
      if (prompt.startsWith("mcp:idle")) return "pong";
      if (prompt.startsWith("tracker"))
        return lookup("get_issue", { id: "SHOP-7" });
      if (tracker)
        return `${await lookup("get_issue", { id: prompt.match(/\bSHOP-\d+\b/)[0] })} done`;
      const input = {
        ticket: "R-01",
        payload: { count: 2, flags: ["blue", "green"] },
      };
      const [, mode, corrupt] = prompt.split(":");
      if (mode === "overlap") {
        const held = [];
        const first = lookup("lookup", input, undefined, {
          deferAdmission: true,
        });
        const second = lookup("lookup", input, undefined, {
          finish: (update) => held.push(update),
        });
        const answers = await Promise.all([first, second]);
        held.forEach(emit);
        return answers.join("\n");
      }
      if (mode === "single") {
        await lookup("lookup", input, corrupt);
        return "pong";
      }
      const first = await lookup("lookup", input);
      const read = { type: "read", args: { path: "bridge.txt" } };
      emit({ type: "tool-call-started", callId: "bridge", toolCall: read });
      const word = fs.readFileSync(
        path.join(options.local.cwd, read.args.path),
        "utf8",
      );
      emit({
        type: "tool-call-completed",
        callId: "bridge",
        toolCall: {
          ...read,
          result: { status: "success", value: { content: word } },
        },
      });
      const second = await lookup("lookup", input, corrupt);
      const third = await lookup("lookup", { ticket: "R-02", word });
      return [first, second, third].join("\n");
    },
    !prompt.startsWith("mcp:idle:broken"),
  );
}

const actionLog = new URL("./actions.jsonl", import.meta.url);

function actions() {
  return fs.existsSync(actionLog)
    ? fs
        .readFileSync(actionLog, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
}

function record(options, action, id, fields) {
  fs.appendFileSync(
    actionLog,
    `${JSON.stringify({ action, id, pid: process.pid, model: options.model.id, ...fields })}\n`,
  );
}

function judgeAgent(
  options,
  mode = options.model.id.slice("fixture-judge-".length),
) {
  const id = `fixture-judge-${randomUUID()}`;
  return {
    agentId: id,
    async send(prompt, { onDelta, limits }) {
      const updates = [];
      const emit = (update) => {
        updates.push(update.type);
        onDelta({ update });
      };
      const answer =
        mode === "acceptance" && !prompt.includes("<answer>\n4\n</answer>")
          ? '{"reason":"The answer is not 4.","verdict":"fail"}'
          : '{"reason":"2 + 2 = 4.","verdict":"pass"}';
      if (mode !== "no-step") {
        emit({ type: "step-started", stepId: 0 });
        emit({
          type: "tool-requests-listed",
          callCount: mode === "request" ? 1 : 0,
        });
        if (mode === "extra-step") emit({ type: "step-started", stepId: 1 });
        if (mode === "repeated-step") emit({ type: "step-started", stepId: 0 });
        if (
          mode === "tool" ||
          (options.tools.includes("read") &&
            prompt.includes("judge-target.txt"))
        ) {
          const toolCall = { type: "read", args: { path: "judge-target.txt" } };
          emit({ type: "tool-call-started", callId: "read", toolCall });
          emit({
            type: "tool-call-completed",
            callId: "read",
            toolCall: {
              ...toolCall,
              result: { status: "success", value: { content: "fixture" } },
            },
          });
        } else if (mode === "partial") {
          emit({ type: "partial-tool-call" });
        }
        emit({ type: "text-delta", text: answer });
        const completed = {
          type: "model-call-completed",
          modelCallId: "first",
          usage: {
            inputTokens: 6,
            outputTokens: 1,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
        };
        if (mode !== "no-model-call") emit(completed);
        emit({ type: "step-completed", stepId: mode === "extra-step" ? 1 : 0 });
        if (mode === "extra-model-call")
          emit({ ...completed, modelCallId: "second" });
        if (mode === "replayed-model-call") emit(completed);
        if (mode === "bad-model-call")
          emit({ ...completed, modelCallId: null });
      }
      record(options, "fixture-judge", id, {
        prompt,
        options: judgeOptions(options),
        send: {
          limits,
          toolCalls: updates.filter((type) => type.includes("tool-call")),
        },
      });
      return {
        async wait() {
          if (mode === "limit")
            return {
              status: "error",
              error: { code: "run_limit_reached" },
              result: answer,
            };
          return {
            status: "finished",
            result: mode === "empty" ? " " : answer,
            usage: { inputTokens: 6, outputTokens: 1 },
          };
        },
      };
    },
    async [Symbol.asyncDispose]() {},
    close() {},
  };
}

function judgeOptions(options) {
  return {
    tools: options.tools,
    local: { settingSources: options.local.settingSources },
    mcpServers: options.mcpServers && Object.keys(options.mcpServers),
    placedNames: JSON.parse(treatment(options.model.id)).placedNames,
  };
}

function readFile(options, emit, file, callId) {
  const toolCall = { type: "read", args: { path: file } };
  emit({ type: "tool-call-started", callId, toolCall });
  const content = fs.readFileSync(
    path.resolve(options.local.cwd, file),
    "utf8",
  );
  emit({
    type: "tool-call-completed",
    callId,
    toolCall: {
      ...toolCall,
      result: { status: "success", value: { content } },
    },
  });
  return content;
}

function readCode(options, emit) {
  return readFile(options, emit, "one.txt", "shared-read").trim();
}

async function acceptanceAnswer(options, text, emit, limits, state) {
  if (text.startsWith("Remember this code for later:")) {
    state.memory = text.match(/`([^`]+)`/)[1];
    return { answer: "saved" };
  }
  if (text.startsWith("What code did I ask you to remember?"))
    return { answer: state.summary ?? state.memory ?? "FRESH" };
  if (text.includes("open `label.txt`")) {
    const answer = readFile(options, emit, "label.txt", "label").trim();
    return { answer, limited: limits?.maxSteps === 1 };
  }
  if (text.startsWith("What is 2 + 2?")) return { answer: String(2 + 2) };
  if (text.startsWith("Give me the workspace rule code")) {
    const { cwd, settingSources, loadParentRules } = options.local;
    const code = (file) =>
      settingSources.includes("project") && loadParentRules === false
        ? fs.readFileSync(path.join(cwd, file), "utf8").match(/`([^`]+)`/)[1]
        : "MISSING";
    return {
      answer: `${code(".cursor/rules/label.mdc")} ${code("AGENTS.md")}`,
    };
  }
  if (text.startsWith("Give me a short greeting")) {
    const dead = options.model.id === "acceptance-dead";
    try {
      await mock(options, "tracker", () => "unused", true, dead);
    } catch (error) {
      if (!dead || error.message !== "no reply from the stdio mock")
        throw error;
    }
    return { answer: "Hello!" };
  }
  const dir = path.join(process.env.CURSOR_CONFIG_DIR, "skills");
  const names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  const name = names[0];
  if (names.length > 1 || name === "demo")
    throw new Error("unexpected skill staged for the installed comparison");
  if (name && fs.existsSync(path.join(dir, name, "evals")))
    throw new Error("evals staged beside the installed skill");
  const readSkill = () =>
    readFile(options, emit, path.join(dir, name, "SKILL.md"), "skill").split(
      "\n---\n",
    )[1];
  if (text.includes("Use the greet skill"))
    return { answer: name ? readSkill().trim().split("\n").at(-1) : "Hello!" };
  if (/\bSHOP-\d+\b/.test(text)) {
    const suffix = name ? readSkill().match(/Include `([^`]+)`/)[1] : "";
    const reply = await mcpAnswer(options, text, emit);
    return {
      answer: suffix ? reply.replace(/done$/, `${suffix} done`) : reply,
    };
  }
  return { answer: "pong" };
}

function continuation(options, action, agentId, state = {}) {
  function save() {
    if (state.mode === "missing-row") return;
    options.local.store.save({
      agentId,
      latestCheckpoint: state.mode === "missing-checkpoint" ? null : state,
      fixtureCredential: options.apiKey,
    });
  }
  return {
    agentId,
    async send(prompt, { onDelta, limits }) {
      const { cwd, settingSources, loadParentRules } = options.local;
      const sources = settingSources.join(",");
      if (
        !options.tools.includes("read") ||
        (sources !== "user" &&
          !(sources === "user,project" && loadParentRules === false))
      )
        throw new Error("prompt options were not restored");
      const text = prompt.trimEnd().split("\n").at(-1);
      const emit = (update) => onDelta({ update });
      emit({ type: "step-started", stepId: 0 });
      if (options.model.id.startsWith("acceptance-")) {
        const { answer, limited } = await acceptanceAnswer(
          options,
          prompt,
          emit,
          limits,
          state,
        );
        if (!limited) emit({ type: "text-delta", text: answer });
        return {
          async wait() {
            save();
            return limited
              ? { status: "error", error: { code: "run_limit_reached" } }
              : { status: "finished", result: answer };
          },
        };
      }
      if (options.mcpServers && !/^(?:mcp:idle|tracker)/.test(text))
        await mock(options, "tracker", () => "pong");
      let answer = "pong";
      if (text.startsWith("session:save")) {
        state = { memory: readCode(options, emit), mode: text.split(":")[2] };
        answer = "saved";
      } else if (text === "session:follow") {
        answer =
          readCode(options, emit) === state.memory ? state.memory : "FRESH";
      } else if (text === "session:recall") {
        answer = state.summary ?? "FRESH";
      } else if (text === "session:fresh") {
        answer = state.memory ?? state.summary ?? "FRESH";
      } else if (text === "rules:edit") {
        fs.appendFileSync(path.join(cwd, "AGENTS.md"), "Actor edited this.\n");
      } else if (text === "legacy auth paths") {
        const files = [
          ".cursor/auth.json",
          ".config/cursor/auth.json",
          ".cursor/sdk/auth.json",
        ].map((name) => path.join(process.env.HOME, name));
        answer = JSON.stringify(files.map((file) => fs.existsSync(file)));
        for (const file of files) {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, "{}");
        }
      } else if (text.startsWith("mcp:idle") || text.startsWith("tracker")) {
        answer = await mcpAnswer(options, text, emit);
        if (text === "mcp:idle:broken-stale")
          await mockWithStaleDiscovery(options);
      }
      const firstTry =
        text === "tracker retry" &&
        !actions().some((row) => row.prompt === prompt);
      record(options, action, agentId, {
        prompt,
        answer,
        local: { settingSources, loadParentRules },
      });
      emit({ type: "text-delta", text: answer });
      return {
        async wait() {
          save();
          if (firstTry) throw new RateLimitError("fixture retry");
          return { status: "finished", result: answer };
        },
      };
    },
    async summarize() {
      if (
        options.local.settingSources.length ||
        options.mcpServers ||
        options.tools.includes("mcp")
      )
        throw new Error("compaction can start MCP");
      record(options, "summarize", agentId, {});
      return {
        async *stream() {
          yield { type: "system", agent_id: agentId, run_id: "summary-run" };
          const base = {
            type: "summary",
            agent_id: agentId,
            run_id: "summary-run",
          };
          yield { ...base, status: "running" };
          if (state.mode === "absent-summary") return;
          if (state.mode === "failed-summary")
            yield { ...base, status: "error" };
          else
            yield {
              ...base,
              status: "completed",
              ...(state.mode === "fallback-summary" && { fallback: true }),
              ...(state.mode === "reported-usage" && { fallback: false }),
            };
        },
        async wait() {
          state = { summary: state.memory, mode: state.mode };
          save();
          return {
            status: state.mode === "failed-wait" ? "error" : "finished",
            result: `PRIVATE SUMMARY: ${state.summary}`,
            ...(state.mode === "reported-usage" && {
              usage: { inputTokens: 7, outputTokens: 2 },
            }),
          };
        },
      };
    },
    async [Symbol.asyncDispose]() {},
    close() {},
  };
}

function mockWithStaleDiscovery(options) {
  const config = options.mcpServers.tracker;
  return mock(
    {
      ...options,
      mcpServers: {
        tracker: { ...config, env: { ...config.env, DISCOVERY_TURN: "0" } },
      },
    },
    "tracker",
    () => "pong",
  );
}

export class Agent {
  static async resume(id, options) {
    const row = await options.local.store.agents.get({ agentId: id });
    const checkpoint = row?.latestCheckpoint;
    const agentId =
      checkpoint?.mode === "different-id" ? "fixture-replacement" : id;
    if (!checkpoint || id.startsWith("bc-"))
      record(options, "invalid-resume", id, {});
    return continuation(options, "resume", agentId, checkpoint ?? {});
  }

  static async create(options) {
    created = options;
    if (options.model.id.startsWith("acceptance-"))
      return options.tools.length
        ? continuation(options, "create", `local-${randomUUID()}`)
        : judgeAgent(options, "acceptance");
    if (options.model.id.startsWith("fixture-judge-"))
      return judgeAgent(options);
    if (options.model.id === "session-model")
      return continuation(options, "create", `local-${randomUUID()}`);
    if (options.model.id === "bad-model")
      throw new ConfigurationError(options.apiKey);
    if (options.model.id === "unauthorized")
      throw new AuthenticationError(options.apiKey);
    return {
      agentId: "fixture-agent",
      async send(prompt, { onDelta, limits }) {
        sent = { prompt, limits };
        keySeenByChild = execFileSync(
          process.execPath,
          ["-p", "JSON.stringify(process.env.CURSOR_API_KEY ?? null)"],
          { encoding: "utf8" },
        ).trim();
        await onDelta({ update: { type: "step-started", stepId: 0 } });
        const toolCalls = [];
        const emit = (update) => {
          if (update.type.includes("tool-call")) toolCalls.push(update.type);
          onDelta({ update });
        };
        const answer =
          prompt.startsWith("mcp:") ||
          prompt.includes("SHOP-7") ||
          prompt === "tracker judge"
            ? await mcpAnswer(options, prompt, emit)
            : prompt === "inspect the treatment"
              ? treatment(options.model.id)
              : "pong";
        if (prompt === "tracker judge")
          record(options, "fixture-judge-actor", "fixture-agent", {
            prompt,
            options: judgeOptions(options),
            send: { limits, toolCalls },
          });
        await onDelta({
          update: {
            type: "text-delta",
            text: prompt === "bad-delta" ? null : answer,
          },
        });
        if (prompt === "send-error" || prompt === "bad-delta")
          throw new Error(options.apiKey);
        if (prompt === "loud") {
          process.stdout.write("non-protocol stdout\n");
          process.stderr.write(`${options.apiKey}\n`);
        }
        return {
          async wait() {
            waitCount++;
            if (prompt === "wait-error") throw new Error(options.apiKey);
            if (prompt === "rate-limit")
              throw new RateLimitError(options.apiKey);
            const code =
              prompt === "limit-reached"
                ? "run_limit_reached"
                : prompt.startsWith("terminal:")
                  ? prompt.slice("terminal:".length)
                  : undefined;
            return code
              ? {
                  status: "error",
                  error: { code, message: `HTTP 429 ${options.apiKey}` },
                  usage: { inputTokens: 6, outputTokens: 1 },
                }
              : { status: "finished", result: answer };
          },
        };
      },
      async [Symbol.asyncDispose]() {
        if (closeCount)
          throw new Error("close released the lease before disposal");
        await setImmediate();
        if (sent.prompt === "dispose-error") throw new Error(options.apiKey);
        disposed = true;
      },
      close() {
        closeCount++;
      },
    };
  }
}
