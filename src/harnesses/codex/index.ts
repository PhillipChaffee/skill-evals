import fs from "node:fs";
import path from "node:path";
import type { Harness, RunInput } from "../shared.js";
import {
  notPackaged,
  opt,
  placeSkills,
  pluginDir,
  promptInput,
} from "../shared.js";
import { looksRateLimited } from "../rate-limit.js";
import { codexLogin } from "./login.js";
import { completeStream } from "./rollout.js";
import { parse } from "./stream.js";

const MARKETPLACE = ".agents/plugins/marketplace.json";

/**
 * Reads the marketplace file of a Codex plugin directory.
 * @param dir - A plugin directory with a Codex marketplace file.
 * @returns The marketplace's name and the name of its first plugin.
 */
function marketplaceOf(dir: string): { market: string; plugin: string } {
  const marketplace = JSON.parse(
    fs.readFileSync(path.join(dir, MARKETPLACE), "utf8"),
  ) as { name: string; plugins: [{ name: string }] };
  return { market: marketplace.name, plugin: marketplace.plugins[0].name };
}

/**
 * Finds why Codex cannot load a plugin directory.
 * @param dir - The directory.
 * @returns What it lacks; null when it can be installed.
 */
const pluginFault = (dir: string): string | null =>
  fs.existsSync(path.join(dir, MARKETPLACE))
    ? null
    : notPackaged("codex", `has no ${MARKETPLACE}`);

/**
 * Codex has no flag that loads a plugin directory for one run, so the plugin is installed into the throwaway home first.
 * @param dir - A plugin directory with a Codex marketplace file.
 * @returns The `codex` argument vectors that register the marketplace and add its first plugin.
 */
function installPlugin(dir: string): string[][] {
  const { market, plugin } = marketplaceOf(dir);
  return [
    ["plugin", "marketplace", "add", dir],
    ["plugin", "add", `${plugin}@${market}`],
  ];
}

/**
 * Finds the skill directories of the plugin that `installPlugin` put in Codex's plugin cache, which is where the agent
 * reads the plugin's skills: `$CODEX_HOME/plugins/cache/<marketplace>/<plugin>/<version>/skills/<name>`.
 * @param input - The run's input.
 * @returns Skill name to its directory in the cache; the newest version in name order wins. A plugin that is not
 *   there, or a subject with no plugin, gives none.
 */
function installedSkills(input: RunInput): Record<string, string> {
  const dir = pluginDir(input.subject);
  if (!dir) return {};
  try {
    const { market, plugin } = marketplaceOf(dir);
    const base = path.join(input.home, ".codex/plugins/cache", market, plugin);
    return Object.fromEntries(
      fs
        .readdirSync(base)
        .sort()
        .flatMap((version) =>
          fs
            .readdirSync(path.join(base, version, "skills"), {
              withFileTypes: true,
            })
            .filter((entry) => entry.isDirectory())
            .map((entry) => [
              entry.name,
              path.join(base, version, "skills", entry.name),
            ]),
        ),
    );
  } catch {
    return {};
  }
}

// The revision of the command line this adapter builds; raise it when a change to the arguments changes what a run does.
const ARGV_REVISION = 2;

const codex: Harness = {
  id: "codex",
  bin: "codex",
  // Codex has no read kind: it reads files through shell commands, which `shell_read` covers.
  pathOf: () => null,
  placedAfterSetup: installedSkills,
  authFiles: [".codex/auth.json"],
  login: codexLogin,
  // Codex 0.171.0 and 0.180.0 read no login from OPENAI_API_KEY, and take no address from OPENAI_BASE_URL.
  authEnv: ["CODEX_API_KEY"],
  ownConfig: [".codex/config.toml"],
  capabilities: new Set([
    "subagents",
    "toolOutputs",
    "assistantText",
    "childCalls",
    "childText",
    // The runner writes the history as a block in front of the first prompt, so every adapter has it.
    "history",
  ]),
  pluginFault,
  argvRevision: ARGV_REVISION,
  status: "limited",
  reportsCost: false,
  isRateLimit: looksRateLimited,

  invocation({ subject, home, workspace, prompt, model }) {
    const codexHome = path.join(home, ".codex");
    fs.mkdirSync(codexHome, { recursive: true });
    const placed = placeSkills(subject, path.join(home, ".agents", "skills"));
    const plugin = pluginDir(subject);
    const { args: prompted, ...typed } = promptInput(prompt);
    return {
      placed,
      ...typed,
      setup: plugin ? installPlugin(plugin) : [],
      args: [
        "exec",
        "--json",
        "--skip-git-repo-check",
        "--dangerously-bypass-approvals-and-sandbox",
        // Codex 0.180.0 lists skills by name alone unless this is off, and a description could then not trigger one.
        "-c",
        "features.omit_skill_descriptions=false",
        "-C",
        workspace,
        ...opt("-m", model),
        ...prompted,
      ],
      env: { CODEX_HOME: codexHome },
    };
  },

  completeStream,
  parse,
};

export default codex;
