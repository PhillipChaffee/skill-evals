import path from "node:path";
import type { Case } from "./cases/cases.js";
import { allChecks } from "./cases/case-checks.js";
import { renderPreamble } from "./history/history.js";
import { stepCommand } from "./setup-steps.js";
import { leaves } from "./paths.js";
import { clean } from "./show-text.js";
import { namesOf } from "./subject/subject-code.js";
import { describeTurn } from "./turns/turn-spec.js";
import { walkTree } from "./walk.js";

/**
 * What a part of a case is for: to prepare the workspace, for the agent, to score what the agent left, or to ask a model
 * about it. "every" is for all of them.
 */
type Stage = "setup" | "agent" | "score" | "judge" | "every";

/** One thing that a case sends or runs, or the files that what it runs may use. */
export interface Part {
  stage: Stage;
  /** What the text is, such as "command check". */
  label: string;
  text: string;
  /** True for a text that only a model reads. Nothing on this machine runs it, so it may be shortened. */
  prose: boolean;
}

const runs = (stage: Stage, label: string, text: string): Part => ({
  stage,
  label,
  text,
  prose: false,
});

const reads = (stage: Stage, label: string, text: string): Part => ({
  ...runs(stage, label, text),
  prose: true,
});

/**
 * Names the files of a directory, which a command or the agent can run.
 * @param dir - A directory of the case, or null for a case without it.
 * @param stage - What uses the files first.
 * @returns One part with the directory's path, from the working directory when it is inside it, and its first files;
 *   none for no directory or an empty one.
 */
function filesIn(dir: string | null, stage: Stage): Part[] {
  if (dir === null) return [];
  const files: string[] = [];
  walkTree(dir, {
    visit: ({ relative, dirent }) => {
      if (!dirent.isDirectory()) files.push(relative);
      return undefined;
    },
  });
  if (files.length === 0) return [];
  const near = path.relative(process.cwd(), dir);
  const where = leaves(near) ? dir : near;
  return [runs(stage, "files", `${where}/ (${namesOf(files.sort())})`)];
}

/**
 * Lists what a case sends the agent.
 * @param caseDef - A loaded case.
 * @returns A part for the one prompt or each turn, then the history preamble.
 */
function promptParts(caseDef: Case): Part[] {
  const { turns, history } = caseDef;
  return [
    ...(turns
      ? turns.map((turn, at) =>
          reads("agent", `turn ${String(at + 1)}`, describeTurn(turn)),
        )
      : [reads("agent", "prompt", caseDef.prompt)]),
    ...(history
      ? [
          reads(
            "agent",
            `history: a preamble of ${String(history.length)} messages is added in front of the first prompt (the default mode; native mode resumes a seeded session instead)`,
            renderPreamble(history),
          ),
        ]
      : []),
  ];
}

/**
 * Lists what scores a case besides its rules.
 * @param caseDef - A loaded case.
 * @returns A part for each command check, which runs on this machine, and for what a judge or a decision model is asked.
 */
const checkParts = (caseDef: Case): Part[] =>
  allChecks(caseDef).flatMap((check): Part[] => {
    if (check.type === "command" && check.run !== undefined) {
      return [runs("score", "command check", check.run)];
    }
    if (check.type === "decision") {
      return [reads("judge", "decision check", check.question)];
    }
    if (check.type !== "judge") return [];
    const { rubric } = check;
    const text =
      typeof rubric === "string"
        ? rubric
        : `pass: ${rubric.pass}\nfail: ${rubric.fail}`;
    return [reads("judge", "judge check", text)];
  });

/**
 * Lists what a case sends and runs, in the order it happens.
 * @param caseDef - A loaded case.
 * @returns The variables that the case sets and the folders it brings, each setup step as the shell text that runs it,
 *   the mock servers, each prompt, the folder of the command checks with the checks, and what a model is asked to judge.
 */
export function partsOf(caseDef: Case): Part[] {
  const { env, setup, mcp, workspaceDir, fixtureDir, homeDir } = caseDef;
  const variables = Object.entries(env).map(
    ([name, value]) => `${name}=${value}`,
  );
  const servers = Object.entries(mcp?.tools ?? {}).map(
    ([name, tools]) => `${name} (${Object.keys(tools).join(", ")})`,
  );
  const first = setup.length > 0 ? "setup" : "agent";
  const scored = checkParts(caseDef);
  return [
    ...(variables.length > 0
      ? [runs("every", "variables", variables.join("\n"))]
      : []),
    ...[...caseDef.fixtureDirs, workspaceDir, homeDir].flatMap((dir) =>
      filesIn(dir, first),
    ),
    ...(setup.length > 0 ? filesIn(fixtureDir, "setup") : []),
    ...setup.map((step) => runs("setup", "setup", stepCommand(step))),
    ...(servers.length > 0
      ? [runs("agent", "mock MCP servers", servers.join(", "))]
      : []),
    ...promptParts(caseDef),
    ...(scored.some(({ stage }) => stage === "score")
      ? filesIn(caseDef.graderDir, "score")
      : []),
    ...scored,
  ];
}

/**
 * Indents a text under a label.
 * @param label - What the text is.
 * @param text - The text, which may have several lines.
 * @returns The lines, each indented, with the label on the first. A character that a terminal would act on or not draw
 *   is written out, so that the lines show all of the text.
 */
export const block = (label: string, text: string): string[] =>
  text
    .trimEnd()
    .split("\n")
    .map((line, at) =>
      at === 0 ? `    ${label}: ${clean(line)}` : `      ${clean(line)}`,
    );

/**
 * Lists in full what a case sends the agent, and what it runs, for a person who is about to approve it.
 * @param caseDef - A loaded case.
 * @returns A block for each of `partsOf`, and a line that says so when no history preamble is added.
 */
export const promptLines = (caseDef: Case): string[] => [
  ...partsOf(caseDef).flatMap(({ label, text }) => block(label, text)),
  ...(caseDef.history ? [] : ["    history: no preamble is added"]),
];
