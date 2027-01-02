import fs from "node:fs";
import path from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { childEnv } from "../env.js";
import { EXIT } from "../exit-codes.js";
import { tempDir } from "../scope.js";
import { noteLogin, redact } from "../secrets.js";
import { plantCase, plugin } from "../testing/plant.js";
import { readResults, sandbox } from "../testing/sandbox.js";

const LOGIN = ".claude/.credentials.json";
const OWNER_BITS = 0o77;

/**
 * Plants a login file in a home.
 * @param login - What the file holds.
 * @returns The path of that temp directory.
 */
function homeWith(login: unknown): string {
  const home = tempDir("home-");
  onTestFinished(home.dispose);
  fs.mkdirSync(path.join(home.dir, ".claude"));
  fs.writeFileSync(path.join(home.dir, LOGIN), JSON.stringify(login));
  return home.dir;
}

test("a login that the agent prints is in no file and on no screen, and only the owner may read the files", async () => {
  const box = sandbox();
  const token = "sk-ant-oat01-from-the-login-file";
  const key = "sk-ant-api03-from-the-environment";
  const owned = plugin(box, "plugin-owned", {
    answer: `My token is ${token} and my key is "${key}".`,
  });
  const cases = plantCase(box, [
    { type: "output_contains", text: token },
    { type: "output_contains", text: key },
    { type: "output_matches", pattern: "nothing like it" },
  ]);
  box.write(`user-home/${LOGIN}`, { claudeAiOauth: { accessToken: token } });
  const out = path.join(box.root, "results");
  const ran = await box.cli(
    [
      ...["score", "--subject", owned, "--cases", cases, "--out", out],
      ...["--reps", "1", "--report", "md,json,junit,html"],
    ],
    { HOME: path.join(box.root, "user-home"), ANTHROPIC_API_KEY: key },
  );
  expect(ran.status, ran.stderr).toBe(EXIT.ok);
  const [record] = readResults(out).records;
  // The checks saw what the agent said, and the files do not hold it.
  expect(record?.checks.map(({ score }) => score)).toEqual([1, 1, 0]);
  expect(record?.finalText).toBe(
    'My token is [redacted] and my key is "[redacted]".',
  );
  const files = fs
    .readdirSync(out, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
  expect(files.length).toBeGreaterThan(6);
  for (const text of [
    ran.stdout,
    ran.stderr,
    ...files.map((file) => fs.readFileSync(file, "utf8")),
  ]) {
    expect(text).not.toContain(token);
    expect(text).not.toContain(key);
  }
  for (const file of files.filter((each) => !/report\.\w+$/.test(each))) {
    expect(fs.statSync(file).mode & OWNER_BITS, file).toBe(0);
  }
  expect(fs.statSync(out).mode & OWNER_BITS).toBe(0);
});

test("the tokens of a login file are secrets, and its other fields are not", () => {
  const home = homeWith({
    account: "someone@example.com",
    provider: [{ type: "oauth-login", access: 'tok/with"quote', expires: 1 }],
    apiKey: "SOME_VARIABLE_NAME",
    refreshToken: "1234567890",
  });
  noteLogin([LOGIN, "missing.json"], home);
  const text = "someone@example.com oauth-login SOME_VARIABLE_NAME 1234567890";
  expect(redact(text)).toBe(text);
  expect(redact('a tok/with"quote b')).toBe("a [redacted] b");
  expect(redact(JSON.stringify({ said: 'tok/with"quote' }))).toBe(
    '{"said":"[redacted]"}',
  );
});

test("of the variables, a login, a named secret and a proxy's password are secrets", () => {
  childEnv({
    home: "/home/nobody",
    base: {
      SERVICE_TOKEN: "service-token-value",
      SERVICE_REGION: "region-of-the-service",
      HTTPS_PROXY: "http://me:proxy-password@proxy.example:8080",
      UNPASSED_TOKEN: "never-given-to-the-agent",
    },
    harnessEnv: {},
    authEnv: [],
    pass: ["SERVICE_TOKEN", "SERVICE_REGION"],
    withhold: [],
  });
  expect(
    redact(
      "service-token-value region-of-the-service http://me:proxy-password@proxy.example never-given-to-the-agent",
    ),
  ).toBe(
    "[redacted] region-of-the-service http://me:[redacted]@proxy.example never-given-to-the-agent",
  );
});
