import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { EXIT } from "../exit-codes.js";
import { matchChecks } from "../check-match.js";
import { noteSecretVariables, redact } from "../secrets.js";
import { script } from "../testing/plant.js";
import type { Sandbox } from "../testing/sandbox.js";
import { readResults, sandbox } from "../testing/sandbox.js";
import { terminal } from "../testing/terminal.js";

const RUNS = 2;
const SECRET = 'pa"ss/w<ö>rd&42';

const CASE = "postgres/migrate";

/**
 * Lists the files of a directory and of those below it.
 * @param dir - Where to look.
 * @returns Their absolute paths.
 */
const filesIn = (dir: string): string[] =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));

/**
 * Plants a project with a skill called postgres, whose agent repeats that word wherever it can.
 * @param box - Where to write it.
 */
function plantPostgres(box: Sandbox): void {
  box.write("project/skill-evals.config.json", { env: ["PGPASSWORD"] });
  const skill = "project/skills/postgres";
  box.write(`${skill}/SKILL.md`, "---\nname: postgres\n---\nx\n");
  box.write(`${skill}/evals/migrate/prompt.md`, "migrate\n");
  box.write(`${skill}/evals/migrate/case.json`, {
    checks: [
      { type: "skill_loaded", skill: "postgres" },
      { type: "output_contains", text: "password" },
    ],
  });
  script(box, "run", {
    turns: [
      [
        {
          call: {
            name: "Read",
            input: { file_path: "$CONFIG_DIR/skills/postgres/SKILL.md" },
          },
        },
        {
          call: {
            name: "Bash",
            input: { command: "echo postgres", postgres: 1 },
            output: '{"said":"postgres"}',
          },
        },
        { final: "the password is postgres" },
      ],
    ],
  });
}

test("a password that is also the name of a skill goes out of what the agent wrote, and every later command still finds the runs", async () => {
  const box = sandbox();
  plantPostgres(box);
  const env = { PGPASSWORD: "postgres" };
  const cwd = path.join(box.root, "project");
  const out = path.join(box.root, "out");
  const score = ["score", "--subject", "./skills", "--yes", "--reps", "2"];
  const first = await box.cli(
    [...score, "--out", out, "--report", "md,json,junit,html"],
    env,
    cwd,
  );
  expect(first.status, first.stderr).toBe(EXIT.ok);
  expect(first.stderr).toContain("postgres/migrate subject1: score 1.00");
  const { records } = readResults(out);
  expect(records.map(({ caseId }) => caseId)).toEqual([CASE, CASE]);
  expect(records[0]?.finalText).toBe("the password is [redacted]");
  expect(records[0]?.toolCalls[1]?.input).toEqual({
    command: "echo [redacted]",
    "[redacted]": 1,
  });
  const transcript = fs.readFileSync(
    path.join(out, String(records[0]?.transcriptFile)),
    "utf8",
  );
  expect(transcript).toContain('{\\"said\\":\\"[redacted]\\"}');
  expect(transcript).not.toContain("echo postgres");
  for (const report of ["report.json", "report.xml", "report.html"]) {
    const file = filesIn(out).find((each) => each.endsWith(report));
    expect(fs.readFileSync(String(file), "utf8")).toContain(CASE);
  }
  expect(first.stdout).toContain(CASE);

  const again = await box.cli([...score, "--resume", out], env, cwd);
  expect(again.status, again.stderr).toBe(EXIT.ok);
  expect(again.stderr.match(/\(reused\)/g)).toHaveLength(RUNS);
  const rescored = await box.cli(["rejudge", out, "--yes"], env, cwd);
  expect(rescored.stderr.match(/score 1\.00 \(re-scored\)/g)).toHaveLength(
    RUNS,
  );
  const shown = await box.cli(["show", out, CASE], env, cwd);
  expect(shown.status, shown.stderr).toBe(EXIT.ok);
  expect(shown.stdout).toContain("2. output_contains");
});

test("a secret is found however JSON, a page or a URL writes it, and in the lines of a key", () => {
  const line = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7";
  noteSecretVariables(
    {
      DB_PASS: `${SECRET}\n`,
      SSH_KEY: `-----BEGIN KEY-----\n${line}\n-----END KEY-----`,
      DATABASE_URL: "postgresql+psycopg://me:p%40ss%2Fword@db.example/app",
    },
    ["DB_PASS", "SSH_KEY"],
  );
  const once = JSON.stringify(SECRET);
  const forms = [
    SECRET,
    once.slice(1, -1),
    JSON.stringify(JSON.stringify(once)),
    String.raw`pa\"ss\/w\u003c\u00F6\u003erd\u002642`,
    "pa&quot;ss/w&lt;&#246;&gt;rd&amp;42",
    encodeURIComponent(SECRET),
    `     3\t${line}`,
    "p%40ss%2Fword",
    "p@ss/word",
  ];
  for (const form of forms) {
    const kept = redact(`<${form}>`);
    expect(kept).toContain("[redacted]");
    expect(kept).not.toMatch(/42|MIIE|word/);
  }
});

test("a secret with a backslash is found as it is, and as JSON writes it once and twice", () => {
  const secret = String.raw`DOMAIN\ada:lovelace`;
  noteSecretVariables({ SOME_PASSWORD: secret }, ["SOME_PASSWORD"]);
  const once = JSON.stringify(secret);
  for (const text of [secret, once, JSON.stringify(once)]) {
    expect(redact(text)).toContain("[redacted]");
    expect(redact(text)).not.toContain("lovelace");
  }
});

test("a cut that an agent's text goes through leaves no half of a secret", async () => {
  const box = sandbox();
  const token = `tok-${"0".repeat(100)}-end`;
  box.write("project/skill-evals.config.json", { env: ["SOME_TOKEN"] });
  box.write("project/skills/one/SKILL.md", "---\nname: one\n---\nx\n");
  box.write("project/skills/one/evals/a/prompt.md", "go\n");
  box.write("project/skills/one/evals/a/case.json", {
    checks: [
      { type: "output_matches", pattern: "never" },
      { type: "tool_not_called", name: "Bash" },
      {
        type: "command",
        run: `printf 'tok-%0100d-end' 0; printf '%1950s' ''; exit 1`,
      },
    ],
  });
  script(box, "run", {
    turns: [
      [
        { call: { name: "Bash", input: { command: token } } },
        { final: `${" ".repeat(150)}${token}` },
      ],
    ],
  });
  const out = path.join(box.root, "out");
  const ran = await box.cli(
    ["score", "--subject", "./skills", "--yes", "--reps", "1", "--out", out],
    { SOME_TOKEN: token },
    path.join(box.root, "project"),
  );
  const held = [ran.stdout, ran.stderr].concat(
    filesIn(out).map((file) => fs.readFileSync(file, "utf8")),
  );
  for (const text of held) expect(text).not.toMatch(/0{8}|tok-0/);
});

test("a stored check matches the one of the case file although a secret was taken out of it", () => {
  const check = (text: string) =>
    ({ type: "output_contains", weight: 1, text }) as const;
  expect(
    matchChecks(
      [check("say [redacted] to me"), check("other")],
      [check("say hello to me"), check("other"), check("say hello to you")],
    ),
  ).toEqual([0, 1, null]);
});

test("the short report of a terminal keeps the name of the case, and not the password that a check looks for", async () => {
  const box = sandbox();
  plantPostgres(box);
  box.write("project/skills/postgres/evals/migrate/case.json", {
    checks: [{ type: "output_contains", text: "key postgres" }],
  });
  terminal(80);
  const env = { PGPASSWORD: "postgres" };
  const cwd = path.join(box.root, "project");
  const command = ["score", "--subject", "./skills", "--yes", "--reps", "1"];
  const ran = await box.cli(command, env, cwd);
  expect(ran.stdout).toContain(`  ${CASE}`);
  expect(ran.stdout).toContain('output_contains "key [redacted]"');
  expect(ran.stdout).toMatch(/^See why: .* postgres\/migrate$/m);
});
