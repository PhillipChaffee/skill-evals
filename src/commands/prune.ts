import fs from "node:fs";
import path from "node:path";
import { stateDir } from "../approval.js";
import { EXIT } from "../exit-codes.js";
import { requireUnlocked } from "../lock.js";
import { RUN_DIR_NAME } from "../output-dir.js";
import { messageOf, UsageError } from "../scope.js";
import type { Options } from "../usage.js";

const DAY_MS = 86_400_000;

/**
 * Reads when a default run directory was made.
 * @param stamp - The time in its name, with hyphens where the ISO time has colons and a point.
 * @returns Milliseconds since the epoch; NaN for a date that does not exist.
 */
function startedAt(stamp: string): number {
  const [date = "", time = ""] = stamp.split("T");
  const [hours, minutes, seconds, millis] = time.replace("Z", "").split("-");
  return Date.parse(
    `${date}T${String(hours)}:${String(minutes)}:${String(seconds)}.${String(millis)}Z`,
  );
}

/**
 * Tells why an entry of the runs directory is left alone.
 * @param entry - A directory entry of `<state dir>/runs`, as `readdir` gives it.
 * @param olderThan - The age in days that a run directory must exceed; absent: any age.
 * @param now - The time, in milliseconds since the epoch.
 * @returns The reason to skip it, null to prune it, or "newer" for a run directory that is too new, which is no
 *   skip worth a note.
 */
function verdictOn(
  entry: fs.Dirent,
  olderThan: number | undefined,
  now: number,
): string | null {
  if (entry.isSymbolicLink())
    return "a symbolic link, which prune never follows";
  const stamp = RUN_DIR_NAME.exec(entry.name)?.[1];
  const started = stamp === undefined ? NaN : startedAt(stamp);
  if (Number.isNaN(started)) return "not the name of a run directory";
  if (!entry.isDirectory()) return "not a directory";
  if (olderThan !== undefined && now - started <= olderThan * DAY_MS) {
    return "newer";
  }
  return null;
}

/**
 * Finds the run directories that prune may delete, and notes the entries it leaves.
 * @param root - `<state dir>/runs`.
 * @param olderThan - The age in days that a run directory must exceed; absent: any age.
 * @returns The paths to delete, oldest name first.
 */
function candidates(root: string, olderThan: number | undefined): string[] {
  const now = Date.now();
  return fs
    .readdirSync(root, { withFileTypes: true })
    .sort((first, second) => first.name.localeCompare(second.name))
    .flatMap((entry) => {
      const dir = path.join(root, entry.name);
      const reason = verdictOn(entry, olderThan, now);
      if (reason === "newer") return [];
      if (reason === null) {
        try {
          requireUnlocked(dir);
          return [dir];
        } catch (error) {
          console.error(`skill-evals: skipped ${dir}: ${messageOf(error)}`);
          return [];
        }
      }
      console.error(`skill-evals: skipped ${dir}: ${reason}`);
      return [];
    });
}

/**
 * Lists the entries of the runs directory.
 * @param root - `<state dir>/runs`.
 * @returns True when it is a directory; false when there is none.
 * @throws {UsageError} When it is a symbolic link, which prune never follows.
 */
function exists(root: string): boolean {
  try {
    if (fs.lstatSync(root).isSymbolicLink()) {
      throw new UsageError(
        `${root} is a symbolic link, which prune never follows; remove the link or point SKILL_EVALS_STATE_DIR at a real directory`,
      );
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * The `prune` command: deletes the default run directories under `<state dir>/runs`. It never follows a link and
 * never leaves that directory.
 * @param options - The command line's options.
 * @returns 0.
 * @throws {UsageError} When `--older-than` is not a positive number, or `runs` is a symbolic link.
 */
export function prune(options: Options): number {
  const { olderThan, dryRun } = options;
  if (
    olderThan !== undefined &&
    !(Number.isFinite(olderThan) && olderThan > 0)
  ) {
    throw new UsageError("--older-than must be a positive number of days");
  }
  const root = path.join(stateDir(), "runs");
  const found = exists(root) ? candidates(root, olderThan) : [];
  for (const dir of found) {
    if (dryRun !== true) fs.rmSync(dir, { recursive: true });
    console.log(`${dryRun === true ? "would delete" : "deleted"} ${dir}`);
  }
  const count = `${String(found.length)} run ${found.length === 1 ? "directory" : "directories"}`;
  console.log(
    found.length === 0
      ? "nothing to prune"
      : `${count} ${dryRun === true ? "would be deleted" : "deleted"}`,
  );
  return EXIT.ok;
}
