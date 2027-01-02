import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { EXIT } from "../exit-codes.js";
import claudeCode from "../harnesses/claude-code/index.js";
import codex from "../harnesses/codex/index.js";
import type { Preflight } from "../harnesses/harness.js";
import { scoreArgs, scriptedCase } from "../testing/budget.js";
import { readResults, sandbox } from "../testing/sandbox.js";
import type { Sandbox } from "../testing/sandbox.js";

const LOGIN = ".claude/.credentials.json";
const OUT = "results";
const HOUR_MS = 3_600_000;

const credentials = (accessToken: string, expiresAt: number) => ({
  claudeAiOauth: { accessToken, refreshToken: "spent-once", expiresAt },
  mcpOAuth: { linear: { accessToken: "connector-secret" } },
});

/**
 * Puts a stand-in for Claude Code in a sandbox that answers `auth status`, notes the login each run gets, and then plays
 * the fake harness.
 * @param box - The sandbox.
 * @param onStatus - JavaScript that `auth status` runs first, with `config` as its login directory.
 * @returns What makes the command line use it, and a reader of the logins that runs got.
 */
function askable(box: Sandbox, onStatus = "") {
  const seen = path.join(path.dirname(box.started), "logins.log");
  const bin = box.write(
    "bin/askable.mjs",
    `#!/usr/bin/env node
import fs from "node:fs";
const config = process.env.CLAUDE_CONFIG_DIR ?? process.env.HOME + "/.claude";
const file = config + "/.credentials.json";
if (process.argv[2] === "auth") {
  ${onStatus}
  console.log(JSON.stringify({ loggedIn: fs.existsSync(file) || Boolean(process.env.CLAUDE_CODE_OAUTH_TOKEN) }));
  process.exit(0);
}
if (process.argv[2] !== "--version") fs.appendFileSync(${JSON.stringify(seen)}, (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "none") + "\\n");
await import(${JSON.stringify(box.env["SKILL_EVALS_BIN_CLAUDE_CODE"])});
`,
  );
  fs.chmodSync(bin, 0o755);
  return {
    env: { SKILL_EVALS_BIN_CLAUDE_CODE: bin, ...unrooted },
    logins: (): string[] =>
      fs.existsSync(seen)
        ? fs.readFileSync(seen, "utf8").trim().split("\n")
        : [],
  };
}
// The tests may run as root, which is a stop of its own.
const unrooted = { IS_SANDBOX: "1" };

/**
 * Scores one scripted case in a sandbox.
 * @param onStatus - What `auth status` runs first, as in `askable`.
 * @returns The sandbox, and a way to run the command with a stand-in that answers for the login.
 */
function scored(onStatus?: string) {
  const box = sandbox();
  scriptedCase(box, "alpha");
  box.write("skill-evals.config.json", { env: ["IS_SANDBOX"] });
  const agent = askable(box, onStatus);
  const score = (env: Record<string, string> = {}) =>
    box.cli(scoreArgs(box, OUT), { ...agent.env, ...env });
  return { box, score, logins: agent.logins };
}

test("with no login, the command stops before a run, an output directory or a cost", async () => {
  const { box, score, logins } = scored();
  const ran = await score();
  expect(ran.status).toBe(EXIT.usage);
  expect(ran.stderr).toContain("claude setup-token");
  expect(ran.stderr).toContain("ANTHROPIC_API_KEY");
  expect(logins()).toEqual([]);
  expect(fs.existsSync(path.join(box.root, OUT))).toBe(false);
});

test("a token in the environment is a login", async () => {
  const { score } = scored();
  const ran = await score({ CLAUDE_CODE_OAUTH_TOKEN: "t" });
  expect(ran.status, ran.stderr).toBe(EXIT.ok);
});

test("check reports the missing login as the harness's own row", async () => {
  const { box } = scored();
  const agent = askable(box);
  const ran = await box.cli(
    ["check", "--harness", "claude-code", "--subject", "none"],
    agent.env,
  );
  expect(ran.status).toBe(EXIT.bar);
  expect(ran.stdout).toContain("NO: no Claude Code login reaches a run");
  expect(agent.logins()).toEqual([]);
});

test("a run gets the login without the refresh token and the user's connector tokens", async () => {
  const { box, score, logins } = scored();
  const mine = credentials("mine", Date.now() + HOUR_MS);
  box.write(LOGIN, mine);
  const ran = await score();
  expect(ran.status, ran.stderr).toBe(EXIT.ok);
  expect(logins()[0]).toContain('"accessToken":"mine"');
  expect(logins().join("")).not.toMatch(/spent-once|connector-secret/);
  expect(
    JSON.parse(fs.readFileSync(path.join(box.root, LOGIN), "utf8")),
  ).toEqual(mine);
});

test("a login that is about to end is renewed once, in the user's own home", async () => {
  const renewed = JSON.stringify(credentials("renewed", Date.now() + HOUR_MS));
  const { box, score, logins } = scored(
    `fs.appendFileSync(process.env.HOME + "/asked.log", "asked\\n"); if (fs.existsSync(file)) fs.writeFileSync(file, ${JSON.stringify(renewed)});`,
  );
  box.write(LOGIN, credentials("old", Date.now() + 1000));
  const ran = await score();
  expect(ran.status, ran.stderr).toBe(EXIT.ok);
  expect(logins()[0]).toContain('"accessToken":"renewed"');
  expect(fs.readFileSync(path.join(box.root, "asked.log"), "utf8")).toBe(
    "asked\n",
  );
});

test("a login that has ended and is not renewed stops the command, and says how to sign in again", async () => {
  const { box, score, logins } = scored();
  box.write(LOGIN, credentials("old", Date.now() - 1000));
  const ran = await score();
  expect(ran.status).toBe(EXIT.usage);
  expect(ran.stderr).toContain("has ended");
  expect(logins()).toEqual([]);
  // A login in the environment wins over the file, so the file does not matter.
  const keyed = await score({ ANTHROPIC_API_KEY: "k" });
  expect(keyed.status, keyed.stderr).toBe(EXIT.ok);
});

test("CLAUDE_CONFIG_DIR names the login that runs get, and the default directory is never used in its place", async () => {
  const { box, score, logins } = scored();
  box.write(LOGIN, credentials("default", Date.now() + HOUR_MS));
  const empty = path.join(box.root, "elsewhere");
  const stopped = await score({ CLAUDE_CONFIG_DIR: empty });
  expect(stopped.status).toBe(EXIT.usage);
  expect(stopped.stderr).toContain(empty);
  box.write(
    "elsewhere/.credentials.json",
    credentials("moved", Date.now() + HOUR_MS),
  );
  const ran = await score({ CLAUDE_CONFIG_DIR: empty });
  expect(ran.status, ran.stderr).toBe(EXIT.ok);
  expect(logins()[0]).toContain('"accessToken":"moved"');
  expect(readResults(path.join(box.root, OUT)).records[0]?.error).toBeNull();
});

test("CODEX_HOME without a login file is named before a run starts", async () => {
  const box = sandbox();
  scriptedCase(box, "alpha");
  const ran = await box.cli(
    [...scoreArgs(box, OUT), "--harness", "codex", "--model", "m"],
    {
      SKILL_EVALS_BIN_CODEX: box.env["SKILL_EVALS_BIN_CLAUDE_CODE"] ?? "",
      CODEX_HOME: path.join(box.root, "moved"),
    },
  );
  expect(ran.status).toBe(EXIT.usage);
  expect(ran.stderr).toContain("CODEX_HOME is set");
});

const asked = (more: Partial<Preflight>): Preflight => ({
  env: {},
  sources: ["/home/me/.claude/.credentials.json"],
  homes: [],
  platform: "linux",
  uid: 1000,
  ask: () => Promise.resolve('{ "loggedIn": false }'),
  ...more,
});

test("macOS is told of the Keychain, and Linux of the missing file", async () => {
  const mac = await claudeCode.preflight?.(asked({ platform: "darwin" }));
  expect(mac).toContain("Keychain");
  expect(mac).toContain("CLAUDE_CODE_OAUTH_TOKEN");
  const linux = await claudeCode.preflight?.(asked({}));
  expect(linux).not.toContain("Keychain");
  expect(linux).toContain("/home/me/.claude/.credentials.json");
});

test("root is stopped only where the real Claude Code answers and IS_SANDBOX does not reach it", async () => {
  const check = (more: Partial<Preflight>) =>
    claudeCode.preflight?.(
      asked({
        uid: 0,
        ask: () => Promise.resolve('{ "loggedIn": true }'),
        ...more,
      }),
    );
  expect(await check({})).toContain("IS_SANDBOX=1");
  expect(await check({ env: { IS_SANDBOX: "1" } })).toBeNull();
  expect(await check({ uid: 1000 })).toBeNull();
  expect(await check({ ask: () => Promise.resolve("usage: x") })).toBeNull();
});

test("Codex's copy keeps the access token, its end and an API key, and never the refresh token", () => {
  const token = `e30.${Buffer.from('{"exp":1900000000}').toString("base64url")}.x`;
  const chat = { tokens: { access_token: token, refresh_token: "once" } };
  const copied = codex.login?.copy(JSON.stringify(chat));
  expect(JSON.parse(copied?.text ?? "")).toEqual({
    tokens: { access_token: token, refresh_token: "" },
  });
  expect(copied?.expiresAt).toBe(1_900_000_000_000);
  const opaque = codex.login?.copy('{"tokens":{"access_token":"a.b.c"}}');
  expect(opaque?.expiresAt).toBeNull();
  for (const kept of ['{"OPENAI_API_KEY":"k","tokens":null}', "not json"]) {
    expect(codex.login?.copy(kept)).toEqual({ text: kept, expiresAt: null });
  }
});

test("a credentials file that holds only connector tokens gives a run nothing", () => {
  expect(claudeCode.login?.copy('{"mcpOAuth":{"a":1}}')).toEqual({
    text: null,
    expiresAt: null,
  });
});
