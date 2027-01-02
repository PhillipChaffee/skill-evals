import path from "node:path";
import { expect, test } from "vitest";
import { EXIT } from "../exit-codes.js";
import { sandbox } from "../testing/sandbox.js";

test("with no harness installed, score names the ones it looked for, and where to get one", async () => {
  const box = sandbox();
  const flags = [
    "--subject",
    "none",
    "--cases",
    path.join(box.root, "cases/evals"),
  ];
  box.write("cases/evals/restate/case.json", {
    checks: [{ type: "output_contains", text: "x" }],
  });
  const none = await box.cli(["score", ...flags], {
    SKILL_EVALS_BIN_CLAUDE_CODE: "",
  });
  expect(none.status).toBe(EXIT.usage);
  expect(none.stderr).toBe(
    `skill-evals: found no agent program on PATH; looked for claude-code, cursor, pi, opencode, codex
Install Claude Code first: https://code.claude.com/docs/en/setup
The others work too: https://phillipchaffee.github.io/skill-evals/docs/agents/harnesses/
`,
  );
  const named = await box.cli(["score", "--harness", "claude-code", ...flags], {
    SKILL_EVALS_BIN_CLAUDE_CODE: "",
  });
  expect(named.stderr).toContain(
    'no "claude" on PATH; install it from https://code.claude.com/docs/en/setup or set SKILL_EVALS_BIN_CLAUDE_CODE',
  );
});
