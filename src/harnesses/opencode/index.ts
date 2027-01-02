import fs from "node:fs";
import path from "node:path";
import type { Harness } from "../shared.js";
import {
  ANTHROPIC_ENV,
  OPENAI_ENV,
  opt,
  placeSkills,
  pluginDir,
  stringArg,
} from "../shared.js";
import { looksRateLimited } from "../rate-limit.js";
import { completeStream } from "./export.js";
import { loggedError } from "./log.js";
import { countTurns, parse } from "./stream.js";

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
  argvRevision: ARGV_REVISION,
  status: "scripted",
  reportsCost: true,
  isRateLimit: looksRateLimited,

  invocation({ subject, home, workspace, prompt, model }) {
    const configDir = path.join(home, ".config", "opencode");
    fs.mkdirSync(configDir, { recursive: true });
    // V1 reads "plugin" and ignores "plugins" (seen on 1.19.6); V2 is documented to read "plugins".
    const plugin = pluginDir(subject);
    const plugins = plugin ? [plugin] : [];
    fs.writeFileSync(
      path.join(configDir, "opencode.json"),
      JSON.stringify({ plugin: plugins, plugins }),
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
