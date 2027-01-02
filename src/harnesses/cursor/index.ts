import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeMcpConfig } from "../../mcp/stdio.js";
import type { Confinement } from "../../os-sandbox.js";
import { leaves } from "../../paths.js";
import type { HarnessRuntime } from "../override.js";
import { overrideVar } from "../override.js";
import type { Harness } from "../shared.js";
import { placeSkills, stringArg } from "../shared.js";
import type { CursorRequest } from "./protocol.js";
import { isCursorRateLimit } from "./protocol.js";
import { cursorRulesTargets, installCursorRules } from "./rules.js";
import {
  CURSOR_JUDGE_MODEL_ERROR,
  CURSOR_MODEL_ERROR,
  CURSOR_PLUGIN_ERROR,
  CURSOR_REQUIREMENTS,
  cursorIdentity,
  cursorJudgeIdentity,
  cursorRuntime,
} from "./runtime.js";
import { countCursorTurns, parseCursor } from "./stream.js";

const worker = fileURLToPath(new URL("./worker.js", import.meta.url));

const API_KEY = "CURSOR_API_KEY";

const within = (child: string, parent: string): boolean =>
  !leaves(path.relative(parent, child));

/**
 * Resolves a worker path or its nearest real parent so source-mode checks still match sandbox masks.
 * @param target - The worker path passed to Node.
 * @returns The real path when readable, or the real parent joined with the basename.
 */
function realWorkerPath(target: string): string {
  try {
    return fs.realpathSync.native(target);
  } catch {
    try {
      return path.join(
        fs.realpathSync.native(path.dirname(target)),
        path.basename(target),
      );
    } catch {
      return path.resolve(target);
    }
  }
}

/**
 * Checks whether a worker path is hidden by bubblewrap masks and not bound back.
 * @param target - The worker file passed to Node.
 * @param sandbox - The active confinement.
 * @returns Whether bubblewrap hides the worker file from the sandboxed Node process.
 */
function hiddenInBwrap(target: string, sandbox: Confinement): boolean {
  if (sandbox.backend !== "bwrap") return false;
  const real = realWorkerPath(target);
  return (
    (sandbox.masked ?? []).some((dir) => within(real, dir)) &&
    !(sandbox.exposed ?? []).some((dir) => within(real, dir))
  );
}

/** Internal runtime descriptor registered in `src/harnesses/runtime.ts`. */
export const cursorRuntimeDescriptor: HarnessRuntime = {
  locate: (override, resolveBin) => {
    if (!cursorRuntime()) return null;
    return override ? resolveBin(override) : process.execPath;
  },
  installation: (harness) =>
    `requires ${CURSOR_REQUIREMENTS}; ${overrideVar(harness)} overrides the Node launcher only`,
  version: () => cursorRuntime()?.version ?? null,
  actorIdentity: () => cursorIdentity("cursor"),
  judgeIdentity: (harness) => cursorJudgeIdentity(harness),
  modelError: CURSOR_MODEL_ERROR,
  judgeModelError: CURSOR_JUDGE_MODEL_ERROR,
  diagnoseSandboxFailure: (args, sandbox, stderr) => {
    const entry = args[0] ?? "";
    if (!entry || sandbox.backend !== "bwrap") return null;
    return hiddenInBwrap(entry, sandbox) ||
      stderr.includes(`Cannot find module '${entry}'`)
      ? `Cursor SDK worker installation is not visible inside --sandbox; requires ${CURSOR_REQUIREMENTS}`
      : null;
  },
};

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
  authEnv: [API_KEY],
  requiredEnv: [API_KEY],
  pluginFault: () => CURSOR_PLUGIN_ERROR,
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
  isRateLimit: isCursorRateLimit,
  parse: parseCursor,
  countTurns: countCursorTurns,
  registerMcp: writeMcpConfig,
  mcpEvidence: "complete",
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
    rulesInstalled,
  }) {
    const config = path.join(home, ".cursor");
    const projectRules =
      !noTools &&
      (rulesInstalled ?? []).some((one) => one.startsWith("workspace/"));
    const request: CursorRequest = noTools
      ? { v: 1, mode: "judge", model: model ?? "", prompt }
      : turn.event === "compact"
        ? {
            v: 1,
            mode: "compact",
            model: model ?? "",
            sessionId: session ?? "",
          }
        : {
            v: 1,
            mode: "prompt",
            model: model ?? "",
            prompt,
            turnIndex: turn.index,
            maxSteps: maxTurns ?? null,
            mcpDir: mcpDir ?? null,
            sessionId: session,
            projectRules,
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
