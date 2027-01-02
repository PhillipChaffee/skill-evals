import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { RulesTarget } from "../harnesses/shared.js";
import { canonical, sha256 } from "../tree-hash.js";

/** One file that a run copies into the workspace. */
export interface InputFile {
  /** The absolute path of the file. It is provenance and never hashed, because a checkout may be anywhere. */
  source: string;
  /** Where the agent finds it: relative to the workspace, with `/`, never outside it, and used by one input only. */
  path: string;
}

/**
 * Copies the input files of a case to their places.
 * @param inputs - The files.
 * @param workspace - The run's workspace, which may hold other files already.
 */
export function copyInputs(
  inputs: readonly InputFile[],
  workspace: string,
): void {
  for (const input of inputs) {
    const to = path.join(workspace, input.path);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(input.source, to);
  }
}

/**
 * Hashes the input files of a case, so that an edit of one makes another question of the case.
 * @param inputs - The files.
 * @returns The sha256 over each file's place in the workspace and its bytes.
 */
export const inputsHash = (inputs: readonly InputFile[]): string =>
  sha256(
    canonical(
      Object.fromEntries(
        inputs.map((input) => [
          input.path,
          createHash("sha256")
            .update(fs.readFileSync(input.source))
            .digest("hex"),
        ]),
      ),
    ),
  );

/**
 * Tells whether two places cannot both be files: they are one place, or one would be a directory of the other.
 * @param one - A relative path with `/`.
 * @param other - Another.
 * @returns True when they collide.
 */
export const collide = (one: string, other: string): boolean =>
  one === other || one.startsWith(`${other}/`) || other.startsWith(`${one}/`);

/**
 * Finds the input file that a rule would be installed over, or whose directory the rules take.
 * @param inputs - The case's input files.
 * @param target - Where an adapter puts a rule.
 * @returns The path of the input's source; null when none is in the way.
 */
export function inputAt(
  inputs: readonly InputFile[],
  target: RulesTarget,
): string | null {
  if (target.root !== "workspace") return null;
  const taken = [target.path, ...(target.area ? [target.area] : [])];
  const found = inputs.find((input) =>
    taken.some((place) => collide(input.path, place)),
  );
  return found?.source ?? null;
}
