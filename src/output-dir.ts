import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { stateDir } from "./approval.js";
import { messageOf, UsageError } from "./scope.js";

// Bytes of randomness after the time in a default output directory's name, so two commands in one second differ.
const RANDOM_BYTES = 4;
const HEX_PER_BYTE = 2;

/**
 * The name of a default output directory: the ISO time with its colons and point written as hyphens (captured as the
 * first group), a hyphen, and the random bytes in hex.
 */
export const RUN_DIR_NAME = new RegExp(
  `^(\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-\\d{3}Z)-[0-9a-f]{${String(RANDOM_BYTES * HEX_PER_BYTE)}}$`,
);

/**
 * Where a command's results go.
 * @param requested - The directory the user asked for, created when missing. Absent means a new directory under the
 *   state directory.
 * @param cwd - What a relative `requested` resolves against.
 * @param env - Where the state directory is read from. Default: the process's environment.
 * @returns An absolute path to a directory that exists and that nothing removes afterwards. The default is
 *   `<state dir>/runs/<time>-<random>`, outside the system's temp directory, which an agent's tools can list.
 * @throws {UsageError} When the directory cannot be created. For the default one the message names `--out` and
 *   `SKILL_EVALS_STATE_DIR`.
 */
export function outputDir(
  requested: string | undefined,
  cwd: string,
  env: Record<string, string | undefined> = process.env,
): string {
  if (!requested) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const random = randomBytes(RANDOM_BYTES).toString("hex");
    const dir = path.resolve(stateDir(env), "runs", `${stamp}-${random}`);
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (error) {
      throw new UsageError(
        `cannot create the default output directory ${dir}: ${messageOf(error)}. Pass --out <dir>, or set SKILL_EVALS_STATE_DIR to a writable directory.`,
      );
    }
    return dir;
  }
  const dir = path.resolve(cwd, requested);
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (error) {
    throw new UsageError(
      `cannot create the output directory ${dir}: ${messageOf(error)}`,
    );
  }
  return dir;
}
