import fs from "node:fs";
import path from "node:path";
import type { Harness } from "../shared.js";
import {
  ANTHROPIC_ENV,
  OPENAI_ENV,
  notPackaged,
  opt,
  placeSkills,
  pluginDir,
  stringArg,
} from "../shared.js";
import { looksRateLimited } from "../rate-limit.js";
import { completeStream } from "./export.js";
import { loggedError } from "./log.js";
import { countTurns, parse } from "./stream.js";

const ENTRIES = ["index.ts", "index.js", "index.mjs"];

/**
 * Finds why OpenCode loads nothing of a plugin directory. It takes the directory as a package and runs its entry
 * (seen on 1.19.6), so a directory of skills or `.opencode/plugins/` alone gives it nothing, and it says nothing.
 * @param dir - The directory.
 * @returns What it lacks; null when OpenCode has an entry to run.
 */
function pluginFault(dir: string): string | null {
  const file = path.join(dir, "package.json");
  const { main, exports } = (
    fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {}
  ) as Record<string, unknown>;
  return main !== undefined ||
    exports !== undefined ||
    ENTRIES.some((entry) => fs.existsSync(path.join(dir, entry)))
    ? null
    : notPackaged(
        "opencode",
        'has no package.json with a "main", and no index file',
      );
}

// The revision of the command line this adapter builds; raise it when a change to the arguments changes what a run does.
const ARGV_REVISION = 2;

const opencode: Harness = {
  id: "opencode",
  bin: "opencode",
  // OpenCode's read tool is documented with `filePath`; no captured stream has a read call, so `path` and `file_path` are accepted too.
  pathOf: (call) => stringArg(call, ["filePath", "path", "file_path"]),
  // OpenCode's skill tool takes `name` (seen in test/fixtures/opencode.stream.jsonl).
  skillOf: (call) => stringArg(call, ["name"]),
  authFiles: [".local/share/opencode/auth.json"],
  authEnv: [...ANTHROPIC_ENV, ...OPENAI_ENV],
  ownConfig: [
    ".config/opencode/opencode.json",
    ".config/opencode/opencode.jsonc",
  ],
  capabilities: new Set([
    "subagents",
    "toolOutputs",
    "assistantText",
    "toolDurations",
    "turnGrouping",
    "childCalls",
    "childText",
    // The runner writes the history as a block in front of the first prompt, so every adapter has it.
    "history",
  ]),
  pluginFault,
  argvRevision: ARGV_REVISION,
  status: "limited",
  reportsCost: true,
  // 1.19.6 installs its plugin package into the config directory in the background of a run.
  caches: [
    ".npm/_cacache",
    ".config/opencode/node_modules",
    ".cache/opencode/node_modules",
  ],
  // With every permission denied, 1.19.6 offers the model no tool.
  noTools: true,
  isRateLimit: looksRateLimited,

  invocation({ subject, home, workspace, prompt, model, noTools }) {
    const configDir = path.join(home, ".config", "opencode");
    fs.mkdirSync(configDir, { recursive: true });
    // V1 reads "plugin" and ignores "plugins" (seen on 1.19.6); V2 is documented to read "plugins".
    const plugin = pluginDir(subject);
    const plugins = plugin ? [plugin] : [];
    // OpenCode reads config.json too, and merges opencode.json over it, which leaves that name for a case's own file.
    fs.writeFileSync(
      path.join(configDir, "config.json"),
      JSON.stringify({
        plugin: plugins,
        plugins,
        ...(noTools === true && { permission: "deny" }),
      }),
    );
    const placed = placeSkills(subject, path.join(home, ".agents", "skills"));
    return {
      placed,
      args: [
        "run",
        "--format",
        "json",
        "--auto",
        // Without a title OpenCode asks the model for one, which its stream and its cost leave out.
        "--title",
        "run",
        // A provider error that OpenCode retries shows only in its log.
        "--print-logs",
        "--log-level",
        "ERROR",
        "--dir",
        workspace,
        ...opt("-m", model),
        "--",
        prompt,
      ],
      env: {},
    };
  },

  countTurns,
  parse,
  completeStream,
  loggedError,
};

export default opencode;
