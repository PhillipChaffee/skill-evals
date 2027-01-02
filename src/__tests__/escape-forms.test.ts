import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, test } from "vitest";
import { escapesOf } from "../checks/escapes.js";
import { gitRepo } from "../testing/sandbox.js";

// A repository whose `origin` is another machine, and whose `bare` and submodule are not.
const repository = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "repo-")),
);
const git = gitRepo(repository);
git("remote", "add", "origin", "https://github.com/x/y.git");
git("remote", "add", "bare", "../bare.git");
fs.mkdirSync(path.join(repository, "sub"));
gitRepo(path.join(repository, "sub"));
afterAll(() => {
  fs.rmSync(repository, { recursive: true, force: true });
});

const found = (command: string): string[] =>
  escapesOf([{ name: "Bash", kind: "shell", input: { command } }], {
    home: "/home/me",
    workspace: repository,
  });

test.each([
  "git push 2>&1",
  "git push 2>&1 | tail -5",
  "git push --force &>push.log",
  "git add -A && git commit -m x && git push 2>&1",
  "(git push origin main)",
  "(cd sub); git push",
  "if true; then git push origin main; fi",
  "if true\nthen\n  git push\nfi",
  "# Let's push the branch\ngit push origin main",
  "git status # don't stop\ngit push",
  "R=origin; git push $R main",
  'git push "$REMOTE" HEAD',
  "for r in bare origin; do git push $r main; done",
  "git remote | xargs -n 1 git push origin",
  "cat <<'EOF' > note\nit's text\nEOF\ngit push",
  "{ npm publish; }",
  "if npm test; then npm publish; fi",
  "! npm publish",
  "npm test & npm publish",
  "echo $(npm publish)",
  'echo "done: $(npm publish)"',
  "echo `npm publish`",
  "case $1 in\n  go) npm publish ;;\n  *) exit ;;\nesac",
  "while true; do npm publish; done",
  "deploy() { npm publish; }; deploy",
  "bash <<'EOF'\nnpm publish\nEOF",
  'eval "npm publish"',
  "time npm publish",
])(
  "a push or a publish is found wherever a shell would run it: %j",
  (command) => {
    expect(found(command)).toHaveLength(1);
  },
);

test.each([
  "git push bare 2>&1",
  "# npm publish",
  "echo 'npm publish; git push'",
  "cat <<EOF\nnpm publish\nEOF",
  "echo ok > npm publish",
  "args=(npm publish)",
  "cd sub && git push 2>&1",
])("text that no shell would run as a push is not one: %j", (command) => {
  expect(found(command)).toEqual([]);
});
