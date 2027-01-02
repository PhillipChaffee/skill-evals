import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { script } from "../../testing/plant.js";
import { sandbox, tableRow } from "../../testing/sandbox.js";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
const DOCS = "docs/src/content/docs";
const ROW = "greet/morning";

const quickStart = readme.split("\n## Quick start\n")[1]?.split("\n## ")[0];
const [files = "", ...steps] = [
  ...(quickStart ?? "").matchAll(/^```sh\n([\s\S]*?)^```$/gm),
].map((block) => block[1] ?? "");

/**
 * Gives the id that the docs site makes for a heading.
 * @param heading - The heading's text.
 * @returns The id.
 */
const slug = (heading: string): string =>
  heading
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N} _-]/gu, "")
    .trim()
    .replaceAll(" ", "-");

test("the README quick start works when typed top to bottom in an empty Git repository", async () => {
  const box = sandbox();
  const sh = (text: string): void => {
    execFileSync("bash", ["-e", "-c", text], { cwd: box.root });
  };
  const identity = "git config user.name t && git config user.email t@t.test";
  sh(`git init -q && ${identity}`);
  sh(files);
  script(box, "greet", {
    match: { prompt: "Use the greet skill" },
    turns: [[{ final: "Good morning, and welcome to the day." }]],
  });
  const outputs: string[] = [];
  for (const line of steps.join("").trim().split("\n")) {
    const args = /^npx skill-evals (.+)$/.exec(line)?.[1]?.split(" ");
    if (!args) {
      sh(line);
      continue;
    }
    const run = await box.cli(args);
    expect(run.status, `${line}\n${run.stderr}`).toBe(0);
    outputs.push(tableRow(run.stdout, ROW));
  }
  expect(outputs).toHaveLength(3);
  expect(outputs[0]).toContain("1.00 (1 of 1 runs)");
  for (const compared of outputs.slice(1)) {
    expect(compared).toContain("A 5 of 5 runs, B 5 of 5 runs");
  }
});

test("every link to the docs site from the files at the top names a page and a heading in the checkout", () => {
  const files = fs.readdirSync(ROOT).filter((file) => file.endsWith(".md"));
  const text = files
    .map((file) => fs.readFileSync(path.join(ROOT, file), "utf8"))
    .join("\n");
  const links = [
    ...text.matchAll(
      /https:\/\/phillipchaffee\.github\.io\/skill-evals\/docs\/([^)\s#]*)(?:#([^)\s]+))?/g,
    ),
  ];
  expect(links.length).toBeGreaterThan(0);
  for (const [url, page = "", heading] of links) {
    expect(page === "" || page.endsWith("/"), url).toBe(true);
    const file = path.join(
      ROOT,
      DOCS,
      `${page.replace(/\/$/, "") || "index"}.md`,
    );
    expect(fs.existsSync(file), url).toBe(true);
    if (heading === undefined) continue;
    const ids = [...fs.readFileSync(file, "utf8").matchAll(/^#+ (.+)$/gm)].map(
      (match) => slug(match[1] ?? ""),
    );
    expect(ids, url).toContain(heading);
  }
});
