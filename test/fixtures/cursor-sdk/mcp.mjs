import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";

export function createMcpClient({ onMockSawKey, onRawMcpError }) {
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
          onRawMcpError(reply.isError);
          return reply;
        });
      }
    } finally {
      child.stdin.end();
      [exit] = await closed;
    }
    if (exit !== 0 || !["false", "true"].includes(stderr))
      throw new Error("stdio mock did not exit cleanly");
    onMockSawKey(stderr === "true");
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
          if (corrupt === "ambiguous")
            value.content[0].image = { data: "AA==" };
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

  return { mock, mcpAnswer, mockWithStaleDiscovery };
}
