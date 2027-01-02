import { requireApproved } from "../approval.js";
import type { Case } from "../cases/cases.js";
import { allChecks } from "../cases/case-checks.js";
import { isDecision, isJudged } from "../checks/index.js";
import { exposureLines } from "../exposure.js";
import type { withConfig } from "../project.js";
import type { Options } from "../usage.js";
import type { Plan } from "./rejudge-plan.js";
import type { Source } from "./rejudge-source.js";

/**
 * Lists the cases whose commands `rejudge` will run.
 * @param source - The earlier command's directory and results.
 * @param plan - What to do with each run.
 * @returns The cases with a command check and a run that is scored again from its workspace archive. Without an archive
 *   a command check keeps its old score, and its command does not run.
 */
function commandCases(source: Source, plan: Plan): Case[] {
  const archived = new Set(
    source.results.records.flatMap((record, at) =>
      plan.verdicts[at]?.kind === "rescore" && record.workspaceArchive?.path
        ? [record.caseId]
        : [],
    ),
  );
  return [...plan.live.values()].filter(
    (one) =>
      archived.has(one.id) &&
      allChecks(one).some(({ type }) => type === "command"),
  );
}

/**
 * Makes sure that someone has agreed to what `rejudge` runs as the user, and to where it sends a secret. It asks
 * nothing when it does neither: the rules read saved files, and a judge harness starts with no tools, in a home of its
 * own.
 * @param source - The earlier command's directory and results.
 * @param plan - What to do with each run.
 * @param where - The command's settings.
 * @param where.casesDirs - Every directory that holds cases.
 * @param where.configFile - The project's config file.
 * @param where.options - The options after the config file was applied.
 */
export async function approveScoring(
  source: Source,
  plan: Plan,
  where: {
    casesDirs: string[];
    configFile: string;
    options: ReturnType<typeof withConfig<Options>>;
  },
): Promise<void> {
  const { options, ...folders } = where;
  const judged = [...plan.live.values()].filter((one) =>
    allChecks(one).some((check) => isJudged(check) || isDecision(check)),
  );
  const exposes = judged.length > 0 ? exposureLines(options) : [];
  const commands = commandCases(source, plan);
  if (commands.length === 0 && exposes.length === 0) return;
  await requireApproved(
    {
      ...folders,
      cases: commands.length > 0 ? commands : judged,
      runs: commands.length > 0 ? "command checks" : "judged checks",
      exposes,
    },
    { yes: options.yes, automatic: options.casesFrom !== "flag" },
  );
}
