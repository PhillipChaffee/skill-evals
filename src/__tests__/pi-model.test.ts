import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { EXIT } from "../exit-codes.js";
import { plantCase } from "../testing/plant.js";
import { readResults, sandbox } from "../testing/sandbox.js";

const EXECUTABLE = 0o755;
const MODEL = "openrouter/z-ai/glm-5.3";

test.each([
  ["with no --model", [], `- Model: the harness default (${MODEL})`],
  ["with --model", ["--model", "sonnet"], `- Model: sonnet (${MODEL})`],
])("a run of Pi %s records the model that answered", async (_, flags, line) => {
  const box = sandbox();
  const message = {
    role: "assistant",
    provider: "openrouter",
    model: "z-ai/glm-5.3",
    content: [{ type: "text", text: "hi" }],
    usage: { input: 1, output: 1, cost: { total: 0 } },
    stopReason: "stop",
  };
  const bin = box.write(
    "pi",
    [
      "#!/bin/bash",
      ...[
        { type: "session", id: "s" },
        { type: "turn_start" },
        { type: "message_end", message },
        { type: "turn_end", message, toolResults: [] },
      ].map((event) => `echo '${JSON.stringify(event)}'`),
    ].join("\n"),
  );
  fs.chmodSync(bin, EXECUTABLE);
  const cases = plantCase(box, [{ type: "output_contains", text: "hi" }]);
  const out = path.join(box.root, "out");
  const ran = await box.cli(
    [
      ...["score", "--subject", "none", "--cases", cases, "--reps", "1"],
      ...["--harness", "pi", "--out", out, ...flags],
    ],
    { SKILL_EVALS_BIN_PI: bin },
  );
  expect(ran.status, ran.stderr).toBe(EXIT.ok);
  expect(readResults(out).records[0]?.model).toBe(MODEL);
  expect(ran.stdout).toContain(`${line}\n`);
});
