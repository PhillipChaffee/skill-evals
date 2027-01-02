import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { loadCases } from "../cases/cases.js";
import { sandbox } from "../testing/sandbox.js";

test.each(["prompt.md", "case.json", "workspace"])(
  "a case whose %s is a link out of the cases directory is refused, because no approval covers what it leads to",
  (name) => {
    const box = sandbox();
    const files: Record<string, string> = {
      "prompt.md": "say hello\n",
      "case.json": '{"checks":[{"type":"output_matches","pattern":"hello"}]}',
      "workspace/notes.txt": "notes\n",
    };
    for (const [file, text] of Object.entries(files)) {
      box.write(
        `${file.startsWith(name) ? "shared" : "cases/one"}/${file}`,
        text,
      );
    }
    fs.symlinkSync(
      `../../shared/${name}`,
      path.join(box.root, "cases/one", name),
    );
    expect(() => loadCases(path.join(box.root, "cases"))).toThrow(
      `case one: ${name}: must stay inside the cases directory, which is all that your approval covers, and it is a link to ../../shared/${name}`,
    );
  },
);

test("a link to another place in the cases directory is fine", () => {
  const box = sandbox();
  box.write("cases/_shared/words.md", "say hello\n");
  box.write("cases/one/case.json", {
    checks: [{ type: "output_matches", pattern: "hello" }],
  });
  fs.symlinkSync(
    "../_shared/words.md",
    path.join(box.root, "cases/one/prompt.md"),
  );
  expect(loadCases(path.join(box.root, "cases"))[0]?.prompt).toBe("say hello");
});
