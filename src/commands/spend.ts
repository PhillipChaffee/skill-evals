import type { PlannedSpend } from "../planned-spend.js";
import { dollars } from "../run-cost.js";
import { earlierRunsOf } from "./earlier-runs.js";
import { estimateOf } from "./plan-estimate.js";

/**
 * Words what is known of the cost of a command.
 * @param spend - What the command is about to run.
 * @returns An estimate from earlier runs of the same cases, or that the cost is unknown and why, and how to limit it.
 */
function costLine(spend: PlannedSpend): string {
  if (spend.uncounted !== null) {
    return `cost unknown: ${spend.uncounted} reports none, so --max-cost cannot limit it; --max-duration <minutes> limits the time`;
  }
  const limit =
    spend.maxCost === undefined
      ? "set a limit with --max-cost <usd>"
      : `no run starts after --max-cost ${String(spend.maxCost)}`;
  const { costUsd, costed, total } = estimateOf(
    earlierRunsOf(spend),
    spend.cases.flatMap((one) =>
      Array.from({ length: one.runs }, () => ({
        harness: one.harness,
        caseId: one.caseId,
      })),
    ),
    1,
  );
  if (costUsd === null) {
    return `cost unknown: no earlier results for these cases with this model; ${limit}`;
  }
  const which =
    costed === total
      ? ""
      : ` for ${String(costed)} of them, and unknown for the rest`;
  return `estimated cost ${dollars(costUsd)}${which}, by the median of earlier runs of the same cases; ${limit}`;
}

/**
 * Words the runs of a command.
 * @param spend - What the command is about to run.
 * @returns The number of agent runs, the harnesses and the model.
 */
export function runsLine(spend: PlannedSpend): string {
  const total = spend.cases.reduce((sum, { runs }) => sum + runs, 0);
  const harnesses = [...new Set(spend.cases.map(({ harness }) => harness))];
  const own = [
    ...new Set(spend.cases.flatMap(({ ownModel }) => ownModel ?? [])),
  ];
  const model =
    spend.model === null ? "its default model" : `the model ${spend.model}`;
  const named =
    own.length === 0
      ? ""
      : `, and ${own.join(", ")} for the cases that name it`;
  return `${spend.resumed === null ? "" : "at most "}${String(total)} agent ${total === 1 ? "run" : "runs"} on ${harnesses.join(", ")} with ${model}${named}`;
}

/**
 * Warns that the agent of the side without the skill is not kept from it.
 * @param spend - What the command is about to run.
 * @returns One line; none when no side lacks a skill, and with a sandbox that hides it.
 */
function findableLine(spend: PlannedSpend): string[] {
  const { findable } = spend;
  const [first] = findable;
  if (first === undefined) return [];
  const [what, them] =
    findable.length === 1
      ? [`the skill ${first}`, "it"]
      : [`the ${String(findable.length)} skills`, "them"];
  const cure =
    process.platform === "darwin"
      ? "--sandbox does not hide files on macOS"
      : "--sandbox hides the project, your home and the temp directories";
  return [
    `nothing hides ${what} from the agent that runs without ${them}; ${cure}`,
  ];
}

/**
 * Says what a command is about to spend, before it spends it.
 * @param spend - What the command is about to run.
 * @returns The line of its runs, the line of what is known of the cost, and the line of `findableLine`, if any.
 */
export const spendLines = (spend: PlannedSpend): string[] => [
  runsLine(spend),
  costLine(spend),
  ...findableLine(spend),
];
