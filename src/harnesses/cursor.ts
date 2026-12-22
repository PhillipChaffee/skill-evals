import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeMcpConfig } from "../mcp/stdio.js";
import { cursorRulesTargets, installCursorRules } from "./cursor-rules.js";
import { countCursorTurns, parseCursor } from "./cursor-stream.js";
import type { CursorRequest } from "./cursor-worker.js";
import { looksRateLimited } from "./rate-limit.js";
import type { Harness } from "./shared.js";
import { placeSkills, stringArg } from "./shared.js";

const worker = fileURLToPath(new URL("./cursor-worker.js", import.meta.url));

const cursor: Harness = {
  id: "cursor",
  bin: "node",
  pathOf: (call) => stringArg(call, ["path"]),
  authFiles: [],
  protectedAuthPaths: [
    ".cursor/auth.json",
    ".config/cursor/auth.json",
    ".cursor/sdk/auth.json",
  ],
  authEnv: ["CURSOR_API_KEY"],
  capabilities: new Set([
    "subagents",
    "history",
    "assistantText",
    "turnGrouping",
    "mcp",
    "multiTurn",
    "resume",
    "clear",
    "compact",
    "rules",
  ]),
  argvRevision: 3,
  status: "real-model",
  reportsCost: false,
  noTools: true,
  isRateLimit: looksRateLimited,
  parse: parseCursor,
  countTurns: countCursorTurns,
  registerMcp: writeMcpConfig,
  mcpDiscovery: "journal",
  rulesTargets: cursorRulesTargets,
  installRules: installCursorRules,

  invocation({
    subject,
    home,
    prompt,
    model,
    turn,
    maxTurns,
    mcpDir,
    session,
    noTools = false,
    projectRules = false,
  }) {
    const config = path.join(home, ".cursor");
    const request: CursorRequest = {
      v: 1,
      model: model ?? "",
      prompt,
      turnIndex: turn.index,
      maxSteps: maxTurns ?? null,
      mcpDir: mcpDir ?? null,
      sessionId: session,
      compact: turn.event === "compact",
      noTools,
      projectRules: !noTools && projectRules,
    };
    return {
      ...(!noTools &&
        turn.index === 0 && {
          placed: placeSkills(subject, path.join(config, "skills")),
        }),
      args: [worker],
      stdin: JSON.stringify(request),
      env: { CURSOR_CONFIG_DIR: config },
    };
  },
};

export default cursor;
