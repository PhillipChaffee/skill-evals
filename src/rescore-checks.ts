import { matchChecks } from "./check-match.js";
import type { Check } from "./checks/index.js";
import { COMMAND_CHECKS } from "./checks/command.js";
import { FILE_CHECKS } from "./checks/files.js";
import { WRITES_CHECK } from "./run/run-confine.js";
import type { CheckResult } from "./run/run-plan.js";

/** Why a check of a stored run keeps its old score. */
export const NO_ARCHIVE = "not re-scored: no workspace archive";

/** Why a check of a stored run has no score: it needs the workspace, and the run was scored without it as written. */
export const NO_MATCH =
  "not re-scored: no workspace archive, and the check is new or changed since the run";

/**
 * Tells whether a check reads the workspace or the home.
 * @param check - Any check of a case.
 * @returns True for a file check, a `command` check, and a judged or decision check that sees `files`.
 */
const needsFiles = (check: Check): boolean =>
  Object.hasOwn(FILE_CHECKS, check.type) ||
  Object.hasOwn(COMMAND_CHECKS, check.type) ||
  check.type === WRITES_CHECK ||
  (check.sees?.includes("files") ?? false);

/** What to do with each check of the current case for a run that has no archive. */
export interface Split {
  /** The checks to score again, in case order. */
  run: Check[];
  /** For each check of the case: its place in `run`, or the result it keeps. */
  parts: ({ at: number } | { kept: CheckResult })[];
}

/**
 * Decides which checks of the current case can be scored again for a run.
 * @param old - The results that the run was stored with.
 * @param current - The checks of the case as it is now.
 * @param archived - Whether the run has an archive of its workspace and home.
 * @returns With an archive, every check is scored again. Without one, a check that needs the workspace or the home
 *   keeps the score of its match among the old results, or has no score when it is new or changed, and says why.
 */
export function splitChecks(
  old: CheckResult[],
  current: Check[],
  archived: boolean,
): Split {
  const matches = matchChecks(old, current);
  const run: Check[] = [];
  const parts = current.map((check, index): Split["parts"][number] => {
    if (archived || !needsFiles(check)) {
      run.push(check);
      return { at: run.length - 1 };
    }
    const before = matches[index];
    const match = before === null || before === undefined ? null : old[before];
    const kept: CheckResult = match
      ? { ...check, score: match.score, reason: NO_ARCHIVE }
      : { ...check, score: null, reason: NO_MATCH };
    return { kept };
  });
  return { run, parts };
}
