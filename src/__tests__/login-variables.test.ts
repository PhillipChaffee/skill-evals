import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ranBy } from "../testing/harness-run.js";
import { sandbox } from "../testing/sandbox.js";

const CLAUDE = "claude-code";
const KEY = "OPENROUTER_API_KEY";
const OPENCODE = "opencode";
const NO_KEY = 'echo "No API key found for openrouter." >&2; exit 1';
const PI_STARTED = 'echo \'{"type":"session","id":"s"}\'';
const SHOW_CLOUD = "env | grep -E '^AWS_|^CLAUDE_CODE_USE' | sort >&2; exit 1";

beforeEach(() => {
  for (const name of Object.keys(process.env)) {
    if (/^AWS_|_API_KEY$|^CLAUDE_CODE_USE_/.test(name)) {
      vi.stubEnv(name, undefined);
    }
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/**
 * Makes an empty home the user's own for the rest of the test.
 * @returns Its path.
 */
function userHome(): string {
  const home = sandbox().root;
  vi.stubEnv("HOME", home);
  return home;
}

/**
 * Sets a shell that is logged in to AWS.
 */
function awsShell(): void {
  vi.stubEnv("AWS_ACCESS_KEY_ID", "id");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "secret");
  vi.stubEnv("AWS_PROFILE", "prod");
}

test.each([CLAUDE, "pi", OPENCODE, "codex"])(
  "%s gets no AWS variable that nobody passed on",
  async (id) => {
    awsShell();
    const { error } = await ranBy(id, SHOW_CLOUD);
    expect(error).toMatch(/^exit 1/);
    expect(error).not.toMatch(/AWS_\w+=/);
  },
);

test.each([
  ["1", true],
  ["true", true],
  ["0", false],
  ["", false],
])(
  "CLAUDE_CODE_USE_BEDROCK=%s gives Claude Code the AWS login: %s",
  async (on, gets) => {
    awsShell();
    vi.stubEnv("CLAUDE_CODE_USE_BEDROCK", on);
    const { error } = await ranBy(CLAUDE, SHOW_CLOUD);
    expect(error?.includes("AWS_SECRET_ACCESS_KEY=secret")).toBe(gets);
  },
);

test("the switch of Claude Code gives no other harness the AWS login, and `env` does", async () => {
  awsShell();
  vi.stubEnv("CLAUDE_CODE_USE_BEDROCK", "1");
  const shown = async (pass: string[]) =>
    (await ranBy("pi", SHOW_CLOUD, { pass })).error;
  expect(await shown([])).not.toContain("secret");
  expect(await shown(["AWS_SECRET_ACCESS_KEY"])).toContain(
    "AWS_SECRET_ACCESS_KEY=secret",
  );
});

test("a run that fails for want of a key names the key that was left out, and `env`", async () => {
  vi.stubEnv(KEY, "k");
  vi.stubEnv("GEMINI_API_KEY", "k");
  const script = `${PI_STARTED}; ${NO_KEY}`;
  const { error } = await ranBy("pi", script);
  expect(error).toBe(
    `exit 1: No API key found for openrouter. (no turn_end event)\npi did not get ${KEY} from your shell. If it needs one, add its name to "env" in skill-evals.config.json.`,
  );
  const passed = await ranBy("pi", script, { pass: [KEY] });
  expect(passed.error).not.toContain("did not get OPENROUTER");
  const withheld = await ranBy("pi", script, { withhold: [KEY] });
  expect(withheld.error).not.toContain(KEY);
});

test("the model names the provider where the error does not", async () => {
  vi.stubEnv(KEY, "k");
  const script = "echo boom >&2; exit 1";
  const model = "openrouter/some/model";
  const { error } = await ranBy(OPENCODE, script, { model });
  expect(error).toContain(KEY);
  const other = await ranBy(OPENCODE, script, { model: "other/model" });
  expect(other.error).toBe("exit 1: boom");
});

test("a login error that names no provider lists every key that was left out", async () => {
  vi.stubEnv(KEY, "k");
  vi.stubEnv("GEMINI_API_KEY", "k");
  const { error } = await ranBy("codex", "echo 'Not logged in.' >&2; exit 1");
  expect(error).toContain(KEY);
  expect(error).toContain("GEMINI_API_KEY");
});

test("nothing is said of keys once the agent has done something", async () => {
  vi.stubEnv(KEY, "k");
  const message = {
    role: "assistant",
    content: [{ type: "text", text: "on it" }],
    stopReason: "stop",
  };
  const { error } = await ranBy(
    "pi",
    `echo '${JSON.stringify({ type: "message_end", message })}'; ${NO_KEY}`,
  );
  expect(error).toContain("No API key found");
  expect(error).not.toContain(KEY);
});

test("a login error says that the harness's own config file is not used", async () => {
  const home = userHome();
  const script = "echo 'Not logged in.' >&2; exit 1";
  expect((await ranBy("codex", script)).error).toBe("exit 1: Not logged in.");
  fs.mkdirSync(path.join(home, ".codex"));
  fs.writeFileSync(path.join(home, ".codex/config.toml"), "");
  const { error } = await ranBy("codex", script);
  expect(error).toContain("Your ~/.codex/config.toml is not used in a run.");
});

test("Codex gets CODEX_API_KEY, and not the OpenAI variables that it does not read", async () => {
  vi.stubEnv("CODEX_API_KEY", "k1");
  vi.stubEnv("OPENAI_API_KEY", "k2");
  const { error } = await ranBy("codex", "env | grep _API_KEY= >&2; exit 1");
  expect(error).toContain("CODEX_API_KEY=k1");
  expect(error).not.toContain("OPENAI_API_KEY=k2");
});

test("Pi runs with its own retries off and the user's default model, and no other setting of the user", async () => {
  const home = userHome();
  const script = 'cat "$PI_CODING_AGENT_DIR/settings.json" >&2; exit 1';
  const retry = { enabled: false };
  const settings = async (): Promise<unknown> =>
    JSON.parse(
      (await ranBy("pi", script)).error?.slice("exit 1: ".length) ?? "",
    );
  expect(await settings()).toEqual({ retry });
  fs.mkdirSync(path.join(home, ".pi/agent"), { recursive: true });
  const own = { defaultProvider: "openrouter", defaultModel: "a/b" };
  fs.writeFileSync(
    path.join(home, ".pi/agent/settings.json"),
    JSON.stringify({ ...own, theme: "dark", retry: { enabled: true } }),
  );
  expect(await settings()).toEqual({ ...own, retry });
});

test("AWS keys in the shell are brought up only when the error or the model is about that service", async () => {
  awsShell();
  const failed = (text: string, model?: string) =>
    ranBy(CLAUDE, `echo '${text}' >&2; exit 1`, model ? { model } : {});
  const login = await failed("Invalid API key. Please run /login");
  expect(login.error).not.toContain("AWS_");
  const bedrock = await failed("Bedrock: no credentials");
  expect(bedrock.error).toContain("AWS_SECRET_ACCESS_KEY");
});
