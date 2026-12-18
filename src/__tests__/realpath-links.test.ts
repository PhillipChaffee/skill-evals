import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { loadCases } from "../cases/cases.js";
import { sandbox } from "../testing/sandbox.js";
import { broKit, loads, plantRoot } from "../testing/roots.js";

const USAGE_ERROR = 2;

/**
 * Makes a link that reaches a directory only when the operating system follows a link inside the link's own target:
 * `<at>/lnk -> other/../<name>`, where `<at>/other` is a link to a sibling of the directory. A resolver that drops the
 * `..` before it follows `other` looks for `<at>/<name>`, which does not exist.
 * @param at - The directory that gets the two links; not the directory's parent.
 * @param target - An existing directory.
 * @returns The path of the link.
 */
function climbingLink(at: string, target: string): string {
  const step = path.join(path.dirname(target), "step");
  fs.mkdirSync(step, { recursive: true });
  fs.mkdirSync(at, { recursive: true });
  fs.symlinkSync(step, path.join(at, "other"));
  const link = path.join(at, "lnk");
  // Joined by hand: path.join would collapse the `..` and point past the inner link.
  fs.symlinkSync(["other", "..", path.basename(target)].join(path.sep), link);
  return link;
}

test("an evals folder named again below a link that climbs out of another link is listed twice", async () => {
  const box = sandbox();
  const dev = plantRoot(box, "outer", { a: { checks: loads("bro") } });
  const skill = climbingLink(path.join(box.root, "links"), path.dirname(dev));
  const again = path.join(skill, "evals");
  const ran = await box.cli(["list", "--cases", dev, "--cases", again]);
  expect(ran.status).toBe(USAGE_ERROR);
  expect(ran.stderr).toContain(
    `the evals folder ${dev} is listed twice, also as ${again}`,
  );
});

test("a fixture named through a link that climbs out of another link loads", () => {
  const box = sandbox();
  box.write("cases/_shared/shop/a.txt", "a");
  box.write("cases/c/prompt.md", "p\n");
  const link = climbingLink(
    path.join(box.root, "cases", "links"),
    path.join(box.root, "cases", "_shared", "shop"),
  );
  box.write("cases/c/case.json", {
    checks: [{ type: "output_contains", text: "done" }],
    fixtures: ["../links/lnk"],
  });
  const [loaded] = loadCases(path.join(box.root, "cases"));
  expect(loaded?.fixtureDirs).toEqual([link]);
});

test("a subject directory named through a link that climbs out of another link is planned", async () => {
  const box = sandbox();
  const dev = plantRoot(box, "dev", { a: { checks: loads("bro") } });
  const link = climbingLink(path.join(box.root, "links"), broKit(box));
  const ran = await box.cli(["plan", "--subject", link, "--cases", dev]);
  expect(ran.status, ran.stderr).toBe(0);
  expect(ran.stdout).toContain("Cases: 1 loaded");
});
