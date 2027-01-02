import { allChecks } from "../cases/case-checks.js";
import fs from "node:fs";
import { UsageError } from "../scope.js";
import { dirsOf, rootsOf } from "../cases/case-roots.js";
import { unreadableEvals } from "../discover.js";
import { HARNESSES, findBin, installationOf } from "../harnesses/index.js";
import type { Project } from "../project.js";
import { withConfig } from "../project.js";
import { renderCoverage } from "../report/markdown.js";
import { NO_CASES, coverageOf, loadSelection, selectionOf } from "../select.js";
import type { Options } from "../usage.js";
import { exposureLines } from "../exposure.js";
import { clean } from "../show-text.js";
import { promptLines } from "../case-parts.js";

/**
 * Prints the harnesses in default-preference order, each with where it is installed, and the cases.
 * @param given - The options of the command line.
 * @param project - Where the config file is and where the search for cases starts.
 * @returns The exit code, always 0: a missing evals folder is a line of the listing.
 */
export function list(given: Options, project: Project): number {
  const options = withConfig(project, given);
  const installed = HARNESSES.map((harness) => ({
    harness,
    bin: findBin(harness),
  }));
  const first = installed.find((entry) => entry.bin);
  const roots = rootsOf(options);
  const missing = roots.filter(({ dir }) => !fs.existsSync(dir));
  const chosen =
    missing.length === roots.length
      ? null
      : loadSelection(roots, selectionOf(options), {
          lenient: options.lenient ?? false,
          // An evals folder that is not there is a line of the listing; any other fault still ends the command.
          onError: (caseId, message) => {
            if (!missing.some(({ dir }) => dir === caseId)) {
              throw new UsageError(message);
            }
          },
        });
  const exposes = options.showPrompts
    ? exposureLines(options).map((line) => `- ${line}`)
    : [];
  const unread = missing.map(
    ({ dir }) => `- ${unreadableEvals(dir, "ENOENT")}`,
  );
  const cases = chosen
    ? [
        ...unread,
        ...chosen.flatMap((caseDef) => [
          `- ${clean(caseDef.id)}: ${String(allChecks(caseDef).length)} checks`,
          ...(options.showPrompts ? promptLines(caseDef) : []),
        ]),
        "",
        `${String(chosen.length)} cases selected`,
        ...(options.targets ? ["", ...renderCoverage(coverageOf(chosen))] : []),
      ]
    : unread;
  console.log(
    [
      "Harnesses, in default-preference order:",
      ...installed.map(
        ({ harness, bin }) =>
          `- ${harness.id}: ${bin ? `installed (${bin})` : `not installed (${installationOf(harness)})`}`,
      ),
      `Default harness: ${first ? first.harness.id : "none installed"}`,
      "",
      ...(exposes.length > 0 ? ["Options:", ...exposes, ""] : []),
      ...(roots.length
        ? [`Cases in ${dirsOf(roots).join(", ")}:`, ...cases]
        : [NO_CASES]),
    ].join("\n"),
  );
  return 0;
}
