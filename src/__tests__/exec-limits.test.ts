import path from "node:path";
import { expect, test } from "vitest";
import { exec } from "../exec.js";
import { EXIT } from "../exit-codes.js";
import { HARNESSES } from "../harnesses/index.js";
import { SCORE_ONE, judgedWith } from "../testing/judged.js";
import { readResults } from "../testing/sandbox.js";
import { tempDir } from "../scope.js";

const LONG = "Say hello. ".repeat(20_000);

test("a judge prompt and a case prompt over what one argument may hold reach the harness whole", async () => {
  const { ran, prompts, out } = await judgedWith(
    { rubric: `${LONG}THE END OF THE RUBRIC` },
    [SCORE_ONE],
    {
      plant: (box) => {
        box.write("cases/evals/restate/prompt.md", `${LONG}THE END\n`);
      },
    },
  );
  expect(ran.status, ran.stderr).toBe(EXIT.ok);
  expect(prompts[0]).toContain("THE END OF THE RUBRIC");
  expect(prompts[0]).toContain("THE END\n</task>");
  expect(readResults(out).records[0]?.score).toBe(1);
});

test.each(["claude-code", "codex"])(
  "%s gets a long prompt on standard input and a short one as its last argument",
  (id) => {
    const home = tempDir("home-");
    const invoke = (prompt: string) =>
      HARNESSES.find((one) => one.id === id)?.invocation({
        subject: null,
        home: home.dir,
        workspace: path.join(home.dir, "w"),
        prompt,
        turn: { event: "prompt" },
      } as never);
    try {
      expect(invoke("hi")?.args.slice(-2)).toEqual(["--", "hi"]);
      expect(invoke("hi")?.stdin).toBeUndefined();
      expect(invoke(LONG)?.stdin).toBe(LONG);
      expect(invoke(LONG)?.args).not.toContain("--");
    } finally {
      home.dispose();
    }
  },
);

const run = (script: string, args: string[] = [], timeoutSeconds = 60) =>
  exec(process.execPath, ["-e", script, "--", ...args], {
    cwd: process.cwd(),
    env: process.env,
    timeoutSeconds,
  });

test("a command that cannot start because an argument is too long says so in words", async () => {
  const { failure, kind } = await run("", [LONG]);
  expect(kind).toBe("spawn");
  expect(failure).toMatch(/E2BIG: the prompt is longer than the system allows/);
});

test("a command that writes more than is kept fails with the reason, and everything it is watched with still works", async () => {
  const MB = 1_048_576;
  const { failure, truncated, stdout, exit } = await run(
    `const mb = "a".repeat(${String(MB)}); let n = 0;
     const more = () => { while (n++ < 130) if (!process.stdout.write(mb)) return process.stdout.once("drain", more); };
     more();`,
  );
  expect(exit).toBe(0);
  expect(truncated).toBe(true);
  expect(stdout).toHaveLength(128 * MB);
  expect(failure).toMatch(/more than 128 MB of output/);
});

test("a time limit longer than any timer takes is a long one, not none", async () => {
  const month = 2_592_000;
  const { failure, stdout } = await run('console.log("done")', [], month);
  expect(failure).toBeNull();
  expect(stdout).toBe("done\n");
});
