import fs from "node:fs";
import type { RulesFile, RulesTarget } from "../rules.js";
import { placeRules } from "../rules.js";
import type { RunInput } from "../shared.js";

const AREA = ".cursor/rules";
const HEADER = Buffer.from("---\nalwaysApply: true\n---\n");

const targetOf = (file: RulesFile): RulesTarget =>
  file.role === "instruction"
    ? { root: "workspace", path: "AGENTS.md", followLinks: false }
    : {
        root: "workspace",
        path: `${AREA}/${file.relative.slice(0, -".md".length)}.mdc`,
        area: AREA,
        followLinks: false,
      };

/**
 * Reserves the places Cursor discovers its project rules and instructions.
 * @param files - The subject's selected Markdown rules and instruction file.
 * @returns The workspace destinations in the same order, for collision checks.
 */
export const cursorRulesTargets = (files: RulesFile[]): RulesTarget[] =>
  files.map(targetOf);

/**
 * Stages Cursor rules without replacing case content or following linked parents.
 * @param files - The selected files from the run's subject copy.
 * @param dirs - The attempt's private directories.
 * @returns The installed workspace paths in subject order.
 * @throws {Error} For duplicates, occupied paths or an unreadable or unwritable file.
 */
export function installCursorRules(
  files: RulesFile[],
  dirs: Pick<RunInput, "home" | "workspace">,
): string[] {
  return placeRules(files, cursorRulesTargets(files), {
    ...dirs,
    duplicateError: "duplicate Cursor workspace rule destinations",
    transform: (file) =>
      file.role === "instruction"
        ? null
        : Buffer.concat([HEADER, fs.readFileSync(file.path)]),
  });
}
