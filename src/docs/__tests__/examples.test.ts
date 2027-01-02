import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { loadCases } from "../../cases/cases.js";
import { CHECKS } from "../../checks/index.js";
import { plantEvals } from "../../testing/evals-file.js";
import { TOOL } from "../../testing/mcp.js";
import type { Sandbox } from "../../testing/sandbox.js";
import { sandbox } from "../../testing/sandbox.js";

const root = path.resolve(import.meta.dirname, "../../..");
const HELLO = "Say hello.\n";
const CASE_JSON = "case.json";
const REPO_EXAMPLE =
  /https:\/\/github\.com\/PhillipChaffee\/skill-evals\/(blob|tree)\/main\/(examples\/skills\/[^/]+\/evals(?:\/[^)\s#]+)?)/g;
const sources = [
  path.join(root, "README.md"),
  ...fs
    .globSync("**/*.md", { cwd: path.join(root, "docs/src/content/docs") })
    .map((file) => path.join(root, "docs/src/content/docs", file)),
];

/** One fenced `json` block of a document, parsed. */
interface Example {
  /** The document and the block's place in it, for a failure message. */
  where: string;
  value: Record<string, unknown>;
}

const examples: Example[] = sources.flatMap((file) =>
  [...fs.readFileSync(file, "utf8").matchAll(/^```json\n(.*?)^```$/gms)].map(
    (block, index) => ({
      where: `${path.relative(root, file)} block ${String(index + 1)}`,
      value: JSON.parse(block[1] ?? "") as Record<string, unknown>,
    }),
  ),
);
const isCheck = ({ value }: Example): boolean => "type" in value;
const isCase = ({ value }: Example): boolean => "checks" in value;
const isTool = ({ value }: Example): boolean => "inputSchema" in value;
const isEvals = ({ value }: Example): boolean => "evals" in value;
const cases = examples.filter((example) => isCheck(example) || isCase(example));
const configs = examples.filter(
  (example) =>
    !isCheck(example) &&
    !isCase(example) &&
    !isTool(example) &&
    !isEvals(example),
);

/**
 * Counts leading `..` path segments so relative MCP server references stay inside `cases/evals/`.
 * @param ref - A POSIX-style relative server directory reference.
 * @returns The number of leading parent-directory hops.
 */
function leadingParents(ref: string): number {
  let count = 0;
  for (const part of ref.split("/")) {
    if (part === "..") count += 1;
    else break;
  }
  return count;
}

/**
 * Plants schema-only tool files for any MCP server directories a documented case example selects.
 * @param box - The sandbox receiving the case.
 * @param caseDir - The case directory relative to the sandbox root.
 * @param caseFile - The parsed case file object.
 */
function plantMcpRefs(
  box: Sandbox,
  caseDir: string,
  caseFile: Record<string, unknown>,
): void {
  const refs = Array.isArray(caseFile["mcp"])
    ? (caseFile["mcp"] as string[])
    : [];
  const replies =
    caseFile["mcpResponses"] !== null &&
    typeof caseFile["mcpResponses"] === "object"
      ? Object.keys(caseFile["mcpResponses"])
      : [];
  for (const ref of refs) {
    const server = path.posix.basename(ref);
    const dir = path.posix.normalize(`${caseDir}/${ref}`);
    const tools = replies
      .filter((key) => key.startsWith(`${server}.`))
      .map((key) => key.slice(server.length + 1));
    for (const tool of tools.length > 0 ? tools : ["tool"]) {
      box.write(`${dir}/${tool}.json`, TOOL);
    }
  }
}

test("the docs and the README hold case and config examples", () => {
  expect(cases.length).toBeGreaterThan(1);
  expect(configs.length).toBeGreaterThan(0);
});

test("the documented pipeline tool matches the definition shared by both cases", () => {
  const tool = fs.readFileSync(
    path.join(
      root,
      "examples/skills/pipeline-status/evals/_shared/mcp/gitlab-user/get_pipeline.json",
    ),
    "utf8",
  );
  expect(examples.filter(isTool).map(({ value }) => value)).toContainEqual(
    JSON.parse(tool) as unknown,
  );
});

test.each(cases)(
  "the case validation accepts the example in $where",
  (example) => {
    const box = sandbox();
    const caseFile = isCheck(example)
      ? { checks: [example.value] }
      : example.value;
    const refs = Array.isArray(caseFile["mcp"])
      ? (caseFile["mcp"] as string[])
      : [];
    const depth = Math.max(0, ...refs.map(leadingParents));
    const caseDir =
      depth <= 1
        ? "cases/evals/documented"
        : `cases/evals/${"nested/".repeat(depth - 1)}documented`;
    // A case with turns names its prompt files, and has no `prompt.md`.
    const turns = Array.isArray(caseFile["turns"])
      ? (caseFile["turns"] as { prompt?: string; reply?: { prompt: string } }[])
      : [];
    const files =
      turns.length === 0
        ? ["prompt.md"]
        : turns.flatMap(({ prompt, reply }) => prompt ?? reply?.prompt ?? []);
    for (const file of files) box.write(`${caseDir}/${file}`, HELLO);
    plantMcpRefs(box, caseDir, caseFile);
    box.write(`${caseDir}/${CASE_JSON}`, caseFile);
    const [loaded] = loadCases(path.join(box.root, "cases", "evals"));
    expect(loaded?.checks.length).toBeGreaterThan(0);
  },
);

test("the documented evals.json loads, and its file goes where the guide says", () => {
  const documented = examples.filter(isEvals);
  expect(documented.length).toBeGreaterThan(0);
  for (const { value } of documented) {
    const { evals, ...more } = value;
    const [one] = loadCases(plantEvals(sandbox(), evals as unknown[], more));
    expect(one?.inputs?.map((input) => input.path)).toEqual([
      "data/sales_2025.csv",
    ]);
    expect(one?.checks).toHaveLength(2);
  }
});

test.each(configs)(
  "the config file in $where is accepted",
  async ({ value }) => {
    const box = sandbox();
    box.write("skill-evals.config.json", value);
    const listed = await box.cli(["list"]);
    expect(listed.status, listed.stderr).toBe(0);
  },
);

test("an example the tool would reject fails the same validation", () => {
  const box = sandbox();
  box.write("cases/evals/documented/prompt.md", HELLO);
  box.write(`cases/evals/documented/${CASE_JSON}`, {
    checks: [{ type: "skill_loaded" }],
  });
  expect(() => loadCases(path.join(box.root, "cases", "evals"))).toThrow(
    /skill_loaded needs a string "skill"/,
  );
});

// A case that shows a feature and not one check type: it may have any name. A new one is added here on purpose.
const FEATURE_EXAMPLES = [
  "by-agent",
  "history",
  "judge-transcript",
  "mcp-mocks",
  "preconditions",
  "requires",
  "routing",
  "sandbox",
  "setup-git",
  "setup-home",
  "sessions",
  "shared-fixture",
  "turns",
  "variants",
];
const examplesDir = path.join(root, "examples/skills/demo/evals");

test("every feature example exists, so that the list cannot go stale", () => {
  for (const name of FEATURE_EXAMPLES) {
    expect(
      fs.existsSync(path.join(examplesDir, name, CASE_JSON)) ||
        fs.readdirSync(path.join(examplesDir, name)).length > 0,
      name,
    ).toBe(true);
  }
});

test("every linked example file and case directory in the docs exists and loads", () => {
  const links = sources.flatMap((file) =>
    [...fs.readFileSync(file, "utf8").matchAll(REPO_EXAMPLE)].map((match) => ({
      kind: match[1] ?? "",
      rel: (match[2] ?? "").replace(/\/$/, ""),
    })),
  );
  const unique = [
    ...new Map(links.map((one) => [`${one.kind}:${one.rel}`, one])).values(),
  ];
  const files = unique.filter(({ kind }) => kind === "blob");
  const dirs = unique.filter(({ kind }) => kind === "tree");
  for (const { rel } of files) {
    expect(fs.statSync(path.join(root, rel)).isFile(), rel).toBe(true);
  }
  for (const { rel } of dirs) {
    expect(fs.statSync(path.join(root, rel)).isDirectory(), rel).toBe(true);
  }
  const rels = new Set(unique.map(({ rel }) => rel));
  for (const expected of [
    "examples/skills/demo/evals/mcp-mocks",
    "examples/skills/pipeline-status/evals/_shared/mcp/gitlab-user/get_pipeline.json",
    "examples/skills/pipeline-status/evals/poll/case.json",
    "examples/skills/pipeline-status/evals/failed/case.json",
  ]) {
    expect(rels.has(expected), expected).toBe(true);
  }
  for (const { kind, rel } of unique) {
    const [base, below] = rel.split("/evals/");
    if (!base || !below || below.startsWith("_")) continue;
    if (kind === "blob" && !below.endsWith(`/${CASE_JSON}`)) continue;
    const id = kind === "tree" ? below : path.posix.dirname(below);
    expect(
      loadCases(path.join(root, base, "evals"), id).length,
      rel,
    ).toBeGreaterThan(0);
  }
});

test("one example per check type", async () => {
  // A later task that adds a check type to CHECKS must add examples/skills/demo/evals/<check type>/ with it: this test fails until
  // it does, and fails again when a check type is removed and its example is not.
  const directories = fs
    .readdirSync(examplesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("_"))
    .map((entry) => entry.name)
    .filter((name) => name !== "hello" && !FEATURE_EXAMPLES.includes(name))
    .sort();
  expect(directories).toEqual(Object.keys(CHECKS).sort());
  for (const type of Object.keys(CHECKS)) {
    const loaded = loadCases(examplesDir, type);
    expect(
      loaded.some(({ checks }) => checks.some((check) => check.type === type)),
      `${type} is not used by its own example`,
    ).toBe(true);
  }
  const box = sandbox();
  const validated = await box.cli([
    ...["validate", "--cases", examplesDir, "--subject", "none"],
  ]);
  expect(validated.stdout).toMatch(/, 0 problems, /);
  expect(validated.status, validated.stdout).toBe(0);
});
