import fs from "node:fs";
import path from "node:path";
import type { LoginCopy, Preflight } from "../harness.js";
import type { Harness } from "../shared.js";
import { isObject } from "../../scope.js";

// Each carries a whole login in the environment, and wins over the login of `/login`
// (https://code.claude.com/docs/en/authentication#authentication-precedence).
const LOGIN_VARIABLES = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
];

/**
 * Keeps the model login of a credentials file. The file also holds the tokens of the user's MCP connectors, which no run
 * needs, and the refresh token, which works once.
 * @param text - The user's `.credentials.json`.
 * @returns The login without its refresh token. Text that is not JSON is kept: no token can be found in it to remove.
 */
function copyOf(text: string): LoginCopy {
  let all: unknown;
  try {
    all = JSON.parse(text);
  } catch {
    return { text, expiresAt: null };
  }
  const login = isObject(all) ? all["claudeAiOauth"] : null;
  if (!isObject(login)) return { text: null, expiresAt: null };
  const { expiresAt } = login;
  return {
    text: JSON.stringify({ claudeAiOauth: { ...login, refreshToken: null } }),
    expiresAt: typeof expiresAt === "number" ? expiresAt : null,
  };
}

export const claudeLogin: NonNullable<Harness["login"]> = {
  dir: { variable: "CLAUDE_CONFIG_DIR", path: ".claude" },
  copy: copyOf,
  // Seen on 2.1.358: it renews a login that is about to end, and asks no model.
  renew: ["auth", "status"],
  variables: LOGIN_VARIABLES,
};

/**
 * Reads the answer of `claude auth status`.
 * @param stdout - What it printed.
 * @returns Whether it found a login; null when this is no such answer, as from a CLI that has no such command.
 */
function loggedIn(stdout: string): boolean | null {
  try {
    const answer: unknown = JSON.parse(stdout);
    const said = isObject(answer) ? answer["loggedIn"] : null;
    return typeof said === "boolean" ? said : null;
  } catch {
    return null;
  }
}

const ROOT =
  'Claude Code refuses to run as root with the permissions a run needs. Run skill-evals as another user. Or, if this machine is a container or a sandbox made for it, `export IS_SANDBOX=1`, which tells Claude Code so, and pass it on in skill-evals.config.json: `"env": ["IS_SANDBOX"]`';

const WHERE_KEYCHAIN =
  "On macOS, Claude Code keeps its login in the Keychain, which skill-evals does not read.";

const REMEDY = [
  "Do one of these, then repeat the command:",
  "  claude setup-token                       # then: export CLAUDE_CODE_OAUTH_TOKEN=<the token it prints>",
  "  export ANTHROPIC_API_KEY=<your key>      # from the Claude Console",
  "The token uses your Claude subscription (Pro, Max, Team or Enterprise); the key bills each run to your Claude Console account, by token.",
].join("\n");

/**
 * Finds what would stop every run of Claude Code.
 * @param asked - The run's environment and machine, and a way to ask the CLI.
 * @returns What is wrong and what to do, or null.
 */
export async function claudePreflight(
  asked: Preflight,
): Promise<string | null> {
  const { env, homes } = asked;
  const root = asked.uid === 0 && env["IS_SANDBOX"] !== "1";
  const settled =
    LOGIN_VARIABLES.some((name) => env[name]) ||
    // A case's own settings may name an `apiKeyHelper`.
    homes.some((home) =>
      fs.existsSync(path.join(home, ".claude", "settings.json")),
    );
  if (!root && settled) return null;
  const answer = loggedIn(await asked.ask(["auth", "status"]));
  if (answer === null) return null;
  if (root) return ROOT;
  if (settled || answer) return null;
  return [
    "no Claude Code login reaches a run, which has a home directory of its own.",
    ...(asked.platform === "darwin" ? [WHERE_KEYCHAIN] : []),
    `There is no usable login in ${asked.sources.join(", ")}.`,
    REMEDY,
  ].join("\n");
}
