import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { skillEvents, skillsLoaded } from "../skill-events.js";

const FRONT = "---\nname: foo\ndescription: Writes release notes.\n---\n";
const LONG = `${FRONT}\n${Array.from(
  { length: 30 },
  (_, line) => `${String(line)}. Do step ${String(line)} with care.\n`,
).join("\n")}`;
const SHORT = `${FRONT}\nSay pong.\n`;
const numbered = (text: string): string =>
  text
    .split("\n")
    .map((line, at) => `${String(at + 1)}:${line}`)
    .join("\n");

/**
 * Lists the skills that one shell call loaded.
 * @param text - The SKILL.md of the skill `foo`; `bar` lies beside it and holds something else.
 * @param call - What the agent ran and got.
 * @param call.command - Its command; `$F` is the SKILL.md.
 * @param call.output - What it printed; absent when the harness does not say.
 * @param call.failed - Whether it ended with an error.
 * @returns The names.
 */
function loaded(
  text: string,
  call: { command: string; output?: string; failed?: boolean },
): string[] {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ev-")));
  onTestFinished(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });
  const put = (skill: string, body: string): string => {
    fs.mkdirSync(path.join(base, skill));
    fs.writeFileSync(path.join(base, skill, "SKILL.md"), body);
    return path.join(base, skill);
  };
  const foo = put("foo", text);
  const bar = put("bar", "---\nname: bar\ndescription: Other.\n---\n\nBar.\n");
  const command = call.command.replaceAll("$F", `${foo}/SKILL.md`);
  return skillsLoaded(
    skillEvents(
      [{ name: "Bash", kind: "shell", input: { command } }],
      // The same skill in a second place is still one skill.
      { skillDirs: { foo, bar }, placed: { foo } },
      {
        home: base,
        workspace: base,
        pathOf: () => null,
        failed: new Set(call.failed === true ? [0] : []),
        outputs: new Map(call.output === undefined ? [] : [[0, call.output]]),
      },
    ),
  );
}

test.each([
  ["cat $F && npm test", `${LONG}\nnpm error missing script: test`, true],
  ["cat $F; ls missing", `${LONG}ls: cannot access 'missing'`, true],
  ["sed -n '20,24p' $F; exit 1", "7. Do step 7 with care.\n", true],
  ["find . -name SKILL.md | xargs cat", `first\n${LONG}`, false],
  ["find . -name SKILL.md -exec cat {} +", LONG, false],
  ["find . -name SKILL.md -exec head -20 {} ;", LONG.slice(0, 400), false],
  ["python3 -c 'print(open(x).read())'", LONG.replaceAll("\n", "\r\n"), true],
  ['grep -n "" $F', numbered(LONG), false],
  ["bat --color=always $F", `\u001B[38;5;81m  1\u001B[0m ${LONG}`, false],
  ["cat $F", LONG, false],
  ["cat $F", undefined, false],
])("%s gives the skill when its output shows it", (command, output, failed) => {
  expect(
    loaded(LONG, {
      command,
      failed,
      ...(output === undefined ? {} : { output }),
    }),
  ).toEqual(["foo"]);
});

test.each([
  ["cat $F > copy.md", "", false],
  ["test -d x && cat $F", "", false],
  ["cat $F | wc -l", "34\n", false],
  ["cat $F", "cat: foo/SKILL.md: Permission denied", true],
  ["cat $F", undefined, true],
  ["grep -rn step .", "foo/SKILL.md:12:3. Do step 3 with care.\n", false],
  ["grep -rn -C1 'step [5-9]' .", numbered(LONG).slice(260, 500), false],
  [
    "find . -name SKILL.md -exec head -4 {} +",
    `==> foo/SKILL.md <==\n${FRONT}`,
    false,
  ],
  ["head -4 $F", FRONT, false],
  ["ls -R; rg --files", "foo/SKILL.md\nbar/SKILL.md\n", false],
])(
  "%s does not when its output does not show it",
  (command, output, failed) => {
    expect(
      loaded(LONG, {
        command,
        failed,
        ...(output === undefined ? {} : { output }),
      }),
    ).toEqual([]);
  },
);

test("a skill of one line is given by its whole text and not by a search that hits the line", () => {
  const find = "find . -name SKILL.md | xargs cat";
  expect(loaded(SHORT, { command: find, output: SHORT })).toEqual(["foo"]);
  const grep = { command: "grep -r pong .", output: "foo/SKILL.md:Say pong." };
  expect(loaded(SHORT, grep)).toEqual([]);
  expect(loaded("Say pong.\n", grep)).toEqual([]);
});

test("a SKILL.md with no text counts when its read did not fail", () => {
  const command = "cat $F";
  expect(loaded("---\n", { command, output: "---\n" })).toEqual(["foo"]);
  expect(loaded("---\n", { command, output: "x", failed: true })).toEqual([]);
});
