import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { loadCatalog } from "../mcp/mocks.js";
import type { McpCatalog, McpContract, QueuedTool } from "../mcp/types.js";
import { sandbox } from "../testing/sandbox.js";
import type { Sandbox } from "../testing/sandbox.js";

const SERVER = "gitlab-user";
const PIPELINE_TOOL = "get_pipeline";
const JOB_TOOL = "get_job";
const PIPELINE_KEY = `${SERVER}.${PIPELINE_TOOL}`;
const LOCAL_REF = `./mcp/${SERVER}`;
const SHARED_REF = `../_shared/mcp/${SERVER}`;

const PIPELINE_CONTRACT: McpContract = {
  description: "Get details of a specific GitLab CI pipeline.",
  inputSchema: {
    type: "object",
    properties: {
      project_id: { type: "string" },
      pipeline_id: { type: "string" },
    },
    required: ["project_id", "pipeline_id"],
  },
};

const JOB_CONTRACT: McpContract = {
  description: "Get details of a GitLab CI job.",
  inputSchema: { type: "object", properties: { job_id: { type: "string" } } },
};

/**
 * Plants a minimal case directory and returns its `loadCatalog` location.
 * @param box - The sandbox holding the cases tree.
 * @param casePath - Case path below `cases/evals/`.
 * @returns The `{ dir, file, root }` triple for `loadCatalog`.
 */
function whereOf(box: Sandbox, casePath = "poll") {
  const root = path.join(box.root, "cases", "evals");
  const dir = path.join(root, casePath);
  box.write(`cases/evals/${casePath}/prompt.md`, "check pipeline\n");
  const file = box.write(`cases/evals/${casePath}/case.json`, {
    checks: [{ type: "output_contains", text: "done" }],
  });
  return { dir, file, root };
}

/**
 * Plants the two standard GitLab contracts under a directory relative to `cases/evals/`.
 * @param box - The sandbox.
 * @param under - Directory path below `cases/evals/`, such as `poll/mcp/gitlab-user`.
 */
function plantGitlabServer(box: Sandbox, under: string): void {
  box.write(`cases/evals/${under}/${PIPELINE_TOOL}.json`, PIPELINE_CONTRACT);
  box.write(`cases/evals/${under}/${JOB_TOOL}.json`, JOB_CONTRACT);
}

test("moving a contract changes only its source path and returns a deeply frozen snapshot", () => {
  const box = sandbox();
  const poll = whereOf(box, "poll");
  const failed = whereOf(box, "failed");
  plantGitlabServer(box, `poll/mcp/${SERVER}`);
  plantGitlabServer(box, `_shared/mcp/${SERVER}`);

  const pollReplies = {
    [PIPELINE_KEY]: [
      { when: { pipeline_id: "^9201$" }, text: "running" },
      { text: "success" },
    ],
  };
  const local = loadCatalog(poll, [LOCAL_REF], pollReplies) as McpCatalog;
  const shared = loadCatalog(poll, [SHARED_REF], pollReplies) as McpCatalog;
  const other = loadCatalog(failed, [SHARED_REF], {
    [PIPELINE_KEY]: [{ text: "failed", isError: true }],
  }) as McpCatalog;

  expect(local.servers).toEqual([SERVER]);
  expect(shared.servers).toEqual([SERVER]);
  expect(local.directories).toEqual({ [SERVER]: `poll/mcp/${SERVER}` });
  expect(shared.directories).toEqual({ [SERVER]: `_shared/mcp/${SERVER}` });
  expect(local.tools).toEqual(shared.tools);
  const pipeline: QueuedTool | undefined =
    shared.tools[SERVER]?.[PIPELINE_TOOL];
  expect(pipeline?.sequence).toEqual(pollReplies[PIPELINE_KEY]);
  expect(other.tools[SERVER]?.[PIPELINE_TOOL]?.sequence).toEqual([
    { text: "failed", isError: true },
  ]);
  expect(local.tools[SERVER]?.[JOB_TOOL]?.sequence).toEqual([]);

  for (const frozen of [
    shared,
    shared.servers,
    shared.directories,
    shared.tools,
    pipeline,
    pipeline?.inputSchema,
    pipeline?.inputSchema["properties"],
    pipeline?.sequence,
    pipeline?.sequence[0],
    pipeline?.sequence[0]?.when,
  ]) {
    expect(Object.isFrozen(frozen)).toBe(true);
  }
});

test("combines local and shared servers, skips unselected _shared siblings, and handles nested cases", () => {
  const box = sandbox();
  const nested = whereOf(box, "pipeline-status/poll");
  plantGitlabServer(box, `_shared/mcp/${SERVER}`);
  box.write("cases/evals/_shared/mcp/broken/bad.json", "{");
  fs.mkdirSync(path.join(box.root, "cases/evals/_shared/mcp/empty"), {
    recursive: true,
  });
  box.write("cases/evals/pipeline-status/poll/mcp/tracker/get_issue.json", {
    description: "Read issue.",
    inputSchema: { type: "object" },
  });

  const sharedRef = `../../_shared/mcp/${SERVER}`;
  const catalog = loadCatalog(nested, ["./mcp/tracker", sharedRef], {
    [PIPELINE_KEY]: [{ when: { pipeline_id: "^9201$" }, text: "ok" }],
    "tracker.get_issue": [],
  }) as McpCatalog;

  expect(catalog.servers).toEqual([SERVER, "tracker"]);
  expect(catalog.directories).toEqual({
    [SERVER]: `_shared/mcp/${SERVER}`,
    tracker: "pipeline-status/poll/mcp/tracker",
  });
  expect(catalog.tools["tracker"]?.["get_issue"]?.sequence).toEqual([]);
  expect(
    loadCatalog(nested, [sharedRef], undefined)?.tools[SERVER]?.[PIPELINE_TOOL]
      ?.sequence,
  ).toEqual([]);
});

test("allows a symlink above the cases root and uses own-key lookups", () => {
  const box = sandbox();
  const where = whereOf(box, "poll");
  plantGitlabServer(box, `_shared/mcp/${SERVER}`);
  box.write(
    "cases/evals/_shared/mcp/constructor/constructor.json",
    PIPELINE_CONTRACT,
  );

  const aliasRoot = path.join(box.root, "cases-alias");
  fs.symlinkSync(where.root, aliasRoot);
  const aliased = loadCatalog(
    {
      root: aliasRoot,
      dir: path.join(aliasRoot, "poll"),
      file: path.join(aliasRoot, "poll/case.json"),
    },
    [SHARED_REF],
    undefined,
  );
  expect(aliased?.directories).toEqual({ [SERVER]: `_shared/mcp/${SERVER}` });

  const ownKey = loadCatalog(where, ["../_shared/mcp/constructor"], {
    "constructor.constructor": [{ text: "own" }],
  });
  expect(ownKey?.tools["constructor"]?.["constructor"]?.sequence).toEqual([
    { text: "own" },
  ]);
  expect(() =>
    loadCatalog(where, [SHARED_REF], { "constructor.get_pipeline": [] }),
  ).toThrow(/unknown server "constructor"/);
  expect(() =>
    loadCatalog(where, [SHARED_REF], { [`${SERVER}.constructor`]: [] }),
  ).toThrow(/has no tool "constructor"/);
});

test("rejects empty, absolute, missing, root, outside-root, non-directory, and duplicate references", () => {
  const box = sandbox();
  const where = whereOf(box, "poll");
  for (const d of [
    `poll/mcp/${SERVER}`,
    `_shared/mcp/${SERVER}`,
    `_shared/alt/${SERVER}`,
  ]) {
    plantGitlabServer(box, d);
  }
  box.write(`outside/${SERVER}/${PIPELINE_TOOL}.json`, PIPELINE_CONTRACT);
  box.write("cases/evals/_shared/file.json", "{}");

  const cases: [readonly string[], RegExp][] = [
    [[], /non-empty list/],
    [[""], /non-empty/],
    [["   "], /non-empty/],
    [[path.join(box.root, "cases/evals/_shared/mcp", SERVER)], /relative path/],
    [["/tmp/elsewhere"], /relative path/],
    [["../_shared/mcp/none"], /does not exist/],
    [["../_shared/file.json"], /is not a directory/],
    [[".."], /outside the cases directory/],
    [[`../../outside/${SERVER}`], /outside the cases directory/],
    [[LOCAL_REF, SHARED_REF], /duplicate server name "gitlab-user"/],
    [[SHARED_REF, `../_shared/alt/${SERVER}`], /duplicate server name/],
  ];
  for (const [refs, expected] of cases) {
    expect(() => loadCatalog(where, refs, undefined), refs.join(",")).toThrow(
      expected,
    );
  }
});

test("rejects symlink components below the cases root and held-out case directories", () => {
  const box = sandbox();
  const where = whereOf(box, "poll");
  whereOf(box, "other");
  for (const dir of [
    `_shared/mcp/${SERVER}`,
    `poll/mcp/${SERVER}`,
    `poll/grader/${SERVER}`,
    `poll/fixture/${SERVER}`,
    `other/grader/${SERVER}`,
    `other/fixture/${SERVER}`,
  ]) {
    plantGitlabServer(box, dir);
  }
  box.write("cases/evals/groups/shop/nested/case.json", "{}");
  box.write(`outside/${SERVER}/${PIPELINE_TOOL}.json`, PIPELINE_CONTRACT);

  const sharedMcp = path.join(where.root, "_shared/mcp");
  const link = (target: string, at: string) => {
    fs.symlinkSync(target, at);
  };
  link(path.join(sharedMcp, SERVER), path.join(sharedMcp, "linked"));
  link(sharedMcp, path.join(where.root, "_shared/linked-parent"));
  link(path.join(box.root, `outside/${SERVER}`), path.join(sharedMcp, "out"));
  link(path.join(sharedMcp, "missing"), path.join(sharedMcp, "dangling"));
  link(path.join(sharedMcp, SERVER), path.join(where.dir, "mcp/bounce"));

  for (const ref of [
    "../_shared/mcp/linked",
    `../_shared/linked-parent/${SERVER}`,
    "../_shared/mcp/out",
    "../_shared/mcp/dangling",
    `./mcp/bounce/../${SERVER}`,
  ]) {
    expect(() => loadCatalog(where, [ref], undefined), ref).toThrow(/link/i);
  }

  for (const ref of [
    ".",
    "./grader",
    `./grader/${SERVER}`,
    "./fixture",
    `./fixture/${SERVER}`,
    "../other",
    `../other/grader/${SERVER}`,
    `../other/fixture/${SERVER}`,
    "../groups/shop",
  ]) {
    expect(() => loadCatalog(where, [ref], undefined), ref).toThrow(
      /case folder, or a grader\/ or fixture\/ folder/,
    );
  }
});

test("rejects unknown reply targets, invalid shapes or regexes, and unsupported times", () => {
  const box = sandbox();
  const where = whereOf(box, "poll");
  plantGitlabServer(box, `_shared/mcp/${SERVER}`);
  const cases: [unknown, RegExp][] = [
    [null, /"mcpResponses" must be an object/],
    [[], /"mcpResponses" must be an object/],
    [{ [SERVER]: [] }, /<server>\.<tool>/],
    [{ "a.b.c": [] }, /<server>\.<tool>/],
    [{ "other.get_pipeline": [] }, /unknown server "other"/],
    [{ [`${SERVER}.missing`]: [] }, /has no tool "missing"/],
    [{ [PIPELINE_KEY]: { text: "ok" } }, /must be a list of responses/],
    [{ [PIPELINE_KEY]: [1] }, /a response must be an object/],
    [{ [PIPELINE_KEY]: [{}] }, /"text" must be a string/],
    [{ [PIPELINE_KEY]: [{ text: "ok", isError: "yes" }] }, /true or false/],
    [{ [PIPELINE_KEY]: [{ text: "ok", times: 2 }] }, /unknown key "times"/],
    [
      { [PIPELINE_KEY]: [{ text: "ok", when: [] }] },
      /"when" must be an object/,
    ],
    [{ [PIPELINE_KEY]: [{ text: "ok", when: { id: 1 } }] }, /as a string/],
    [{ [PIPELINE_KEY]: [{ text: "ok", when: { id: "(" } }] }, /not a regular/],
  ];
  for (const [replies, expected] of cases) {
    expect(() => loadCatalog(where, [SHARED_REF], replies)).toThrow(expected);
  }
});

test("inline responses error names the tool file and destination key for local and shared paths", () => {
  const box = sandbox();
  const where = whereOf(box, "poll");
  const legacy = { ...PIPELINE_CONTRACT, responses: [{ text: "running" }] };
  box.write(`cases/evals/poll/mcp/${SERVER}/${PIPELINE_TOOL}.json`, legacy);
  box.write(`cases/evals/_shared/mcp/${SERVER}/${PIPELINE_TOOL}.json`, legacy);

  const expectedKey = `mcpResponses["${PIPELINE_KEY}"]`;
  for (const [ref, filePart] of [
    [LOCAL_REF, `poll/mcp/${SERVER}/${PIPELINE_TOOL}.json`],
    [SHARED_REF, `_shared/mcp/${SERVER}/${PIPELINE_TOOL}.json`],
  ] as const) {
    let caught = "";
    try {
      loadCatalog(where, [ref], undefined);
    } catch (error) {
      caught = (error as Error).message;
    }
    expect(caught, ref).toContain(filePart);
    expect(caught, ref).toContain(expectedKey);
  }
});

test("with no refs: ordinary case returns undefined, replies fail, and legacy mcp entries give a migration diagnostic", () => {
  const plain = whereOf(sandbox(), "plain");
  expect(loadCatalog(plain, undefined, undefined)).toBeUndefined();
  expect(() => loadCatalog(plain, undefined, {})).toThrow(
    /"mcpResponses" requires "mcp"/,
  );

  const legacyDir = sandbox();
  const dirWhere = whereOf(legacyDir, "legacy");
  legacyDir.write(
    `cases/evals/legacy/mcp/${SERVER}/${PIPELINE_TOOL}.json`,
    PIPELINE_CONTRACT,
  );
  expect(() => loadCatalog(dirWhere, undefined, undefined)).toThrow(
    /\.\/mcp\/gitlab-user/,
  );

  const emptyWhere = whereOf(sandbox(), "empty");
  fs.mkdirSync(path.join(emptyWhere.dir, "mcp"));
  expect(() => loadCatalog(emptyWhere, undefined, undefined)).toThrow(/"mcp"/);

  const fileWhere = whereOf(sandbox(), "file");
  fs.writeFileSync(path.join(fileWhere.dir, "mcp"), "x");
  expect(() => loadCatalog(fileWhere, undefined, undefined)).toThrow(/"mcp"/);

  const linkWhere = whereOf(sandbox(), "link");
  fs.symlinkSync("nonexistent", path.join(linkWhere.dir, "mcp"));
  expect(() => loadCatalog(linkWhere, undefined, undefined)).toThrow(/"mcp"/);
});
