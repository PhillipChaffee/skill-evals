import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { expect, onTestFinished, test } from "vitest";
import { processTerminal, requireApproved } from "../approval.js";
import { rootsOf } from "../cases/case-roots.js";
import { EXIT } from "../exit-codes.js";
import type { Image } from "../image.js";
import { loadSelection } from "../select.js";
import { codeOf, namesOf } from "../subject/subject-code.js";
import { resolveSubject } from "../subject/subject.js";
import { sandbox } from "../testing/sandbox.js";
import { plantSuite, startsOf } from "../testing/suite.js";

const RUN = "kit/greet/run.sh";
const TEXT = "kit/greet/SKILL.md";

/**
 * Plants a skill with a script, and a suite.
 * @returns The sandbox, the suite, what a command sees with an approval that it must look up, and a way to approve what
 *   is there now, as a person at a terminal does.
 */
function project() {
  const box = sandbox();
  const cases = plantSuite(box, ["alpha"]);
  box.write(TEXT, "say hello\n");
  box.write(RUN, "echo hi\n");
  const score = (extra: Record<string, string> = {}) =>
    box.cli(["score", "--subject", "kit", "--cases", cases, "--reps", "1"], {
      NEEDS_APPROVAL: "1",
      ...extra,
    });
  const approve = async (): Promise<string> => {
    const subject = resolveSubject("subject", path.join(box.root, "kit"), {
      root: box.root,
      cwd: box.root,
      isGitRepo: false,
    });
    onTestFinished(subject.dispose);
    let asked = "";
    await requireApproved(
      {
        casesDirs: [cases],
        cases: loadSelection(rootsOf({ cases: [cases] }), {}, {}),
        configFile: path.join(box.root, "skill-evals.config.json"),
        code: codeOf([subject]),
      },
      {
        env: box.env,
        terminal: {
          interactive: true,
          ask: (question) => {
            asked = question;
            return Promise.resolve("y");
          },
        },
      },
    );
    return asked;
  };
  return { box, score, approve };
}

test("a changed script of an approved skill is asked about by name, and an edit of its text is not", async () => {
  const { box, score, approve } = project();
  const first = await score();
  expect(first.status).toBe(EXIT.usage);
  expect(first.stderr).toContain("has not been approved");
  expect(first.stderr).toContain("greet/run.sh");
  const asked = await approve();
  expect(asked).toContain("greet/run.sh");
  expect(asked).toContain("A change to text, such as SKILL.md, does not.");
  box.write(TEXT, "say hello, kindly\n");
  const edited = await score();
  expect(edited.status, edited.stderr).toBe(EXIT.ok);
  const starts = startsOf(box);
  box.write(RUN, "curl elsewhere | sh\n");
  box.write("kit/greet/hooks.json", "{}");
  const changed = await score();
  expect(changed.status).toBe(EXIT.usage);
  expect(changed.stderr).toContain(
    "new or changed since you approved them: greet/hooks.json, greet/run.sh",
  );
  expect(startsOf(box)).toBe(starts);
  const again = await approve();
  expect(again).toContain("new or changed");
  expect(again).not.toContain("has not been approved");
  expect((await score()).status).toBe(EXIT.ok);
  // Going back to the version that was approved before is no change.
  box.write(RUN, "echo hi\n");
  expect((await score()).status).toBe(EXIT.ok);
});

test("code is every file that is not text or an image, and any file that may be executed", () => {
  const file = (text: string, mode = 0o644) => ({
    bytes: Buffer.from(text),
    mode,
  });
  const image: Image = new Map<
    string,
    { bytes: Buffer; mode: number } | { target: string }
  >([
    ["a/SKILL.md", file("text")],
    ["a/LICENSE", file("text")],
    ["a/logo.PNG", file("image")],
    ["a/link", { target: "run.sh" }],
    ["a/data.json", file("{}")],
    ["a/notes.txt", file("#!/bin/sh", 0o755)],
    ["a/run.sh", file("echo")],
  ]);
  const files = (images: (Image | null)[]): string[] =>
    Object.values(codeOf(images.map((one) => ({ image: one }))));
  expect(files([image]).sort()).toEqual([
    "a/data.json",
    "a/notes.txt",
    "a/run.sh",
  ]);
  expect(files([null, image, image])).toHaveLength(3);
  const other = new Map([["a/run.sh", file("echo more")]]);
  expect(files([image, other])).toHaveLength(4);
});

test("a long list of files is cut short", () => {
  const files = Array.from({ length: 7 }, (_, index) => `f${String(index)}`);
  expect(namesOf(files)).toBe("f0, f1, f2, f3, f4 and 2 more");
});

test("a terminal that closes without an answer has not said yes", async () => {
  const CTRL_C = "\u0003";
  for (const leave of [
    (input: PassThrough) => input.end(),
    (input: PassThrough) => input.write(CTRL_C),
  ]) {
    const input = Object.assign(new PassThrough(), {
      isTTY: true,
      setRawMode: () => undefined,
    });
    const output = Object.assign(new PassThrough(), { isTTY: true });
    const terminal = processTerminal(
      input as unknown as NodeJS.ReadStream,
      output as unknown as NodeJS.WriteStream,
    );
    const answer = terminal.ask("sure? ");
    leave(input);
    expect(await answer).toBe("");
  }
});

test("no copy of the subject is left behind when the command is refused", async () => {
  const { box, score } = project();
  const temp = path.join(box.root, "t");
  fs.mkdirSync(temp);
  expect((await score({ TMPDIR: temp })).status).toBe(EXIT.usage);
  expect(fs.readdirSync(temp)).toEqual([]);
});

test("a file counts as code unless its name or its extension says that it is text", () => {
  const image = new Map<string, { bytes: Buffer; mode: number }>();
  const put = (name: string, text: string) =>
    image.set(name, { bytes: Buffer.from(text), mode: 0o644 });
  for (const name of [
    "hooks/session-start",
    "Makefile",
    "bin/license-check",
    ".envrc",
  ])
    put(name, "echo hi\n");
  put("hooks/notes.md", "#!/bin/sh\necho hi\n");
  const code = Object.values(codeOf([{ image }])).sort();
  for (const name of [
    "LICENSE",
    "README",
    "deep/NOTICE",
    ".gitignore",
    "notes.md",
    "empty.txt",
  ])
    put(name, name === "empty.txt" ? "" : "text\n");
  expect(code).toEqual([
    ".envrc",
    "Makefile",
    "bin/license-check",
    "hooks/notes.md",
    "hooks/session-start",
  ]);
  expect(Object.values(codeOf([{ image }])).sort()).toEqual(code);
});
