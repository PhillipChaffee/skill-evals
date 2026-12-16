import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const OWN =
  /https:\/\/github\.com\/PhillipChaffee\/skill-evals\/(blob|tree)\/main\/([^\s)#"'`>]+)/g;

/**
 * Lists the committed Markdown files.
 * @returns Their paths, relative to the repository root.
 */
function markdownFiles(): string[] {
  return execFileSync("git", ["ls-files", "*.md"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\n")
    .filter((file) => file !== "");
}

// Lychee skips links into this repository's own main branch (lychee.toml): a pull request adds the files they name, so
// they answer 404 until it merges. This test checks them against the checkout instead.
test("every link into this repository's main branch names a file or folder that is in the checkout", () => {
  const missing: string[] = [];
  let seen = 0;
  for (const file of markdownFiles()) {
    const text = fs.readFileSync(path.join(ROOT, file), "utf8");
    for (const [, kind, target] of text.matchAll(OWN)) {
      seen += 1;
      const at = path.join(ROOT, decodeURIComponent(target ?? ""));
      const ok =
        fs.existsSync(at) &&
        (kind === "tree"
          ? fs.statSync(at).isDirectory()
          : fs.statSync(at).isFile());
      if (!ok) missing.push(`${file}: ${String(kind)}/main/${String(target)}`);
    }
  }
  expect(seen).toBeGreaterThan(0);
  expect(missing).toEqual([]);
});
