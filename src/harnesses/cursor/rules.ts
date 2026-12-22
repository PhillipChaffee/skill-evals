import fs from "node:fs";
import path from "node:path";
import type { RulesFile, RulesTarget } from "../rules.js";
import type { RunInput } from "../shared.js";

const AREA = ".cursor/rules";
const HEADER = Buffer.from("---\nalwaysApply: true\n---\n");

const targetOf = (file: RulesFile): RulesTarget =>
  file.role === "instruction"
    ? { root: "workspace", path: "AGENTS.md" }
    : {
        root: "workspace",
        path: `${AREA}/${file.relative.slice(0, -".md".length)}.mdc`,
        area: AREA,
      };

/**
 * Reserves the places Cursor discovers its project rules and instructions.
 * @param files - The subject's selected Markdown rules and instruction file.
 * @returns The workspace destinations in the same order, for collision checks.
 */
export const cursorRulesTargets = (files: RulesFile[]): RulesTarget[] =>
  files.map(targetOf);

/**
 * Checks a destination without following links from the workspace down.
 * @param workspace - The run's workspace, already checked to be a directory.
 * @param relative - The destination's path inside the workspace.
 * @param destinations - Every selected destination, including this one.
 * @throws {Error} When a parent is not a real directory or the destination exists.
 */
function requireVacant(
  workspace: string,
  relative: string,
  destinations: Set<string>,
): void {
  let parent = "";
  for (const part of relative.split("/").slice(0, -1)) {
    parent = path.posix.join(parent, part);
    const entry = fs.lstatSync(path.join(workspace, parent), {
      throwIfNoEntry: false,
    });
    if (destinations.has(parent) || (entry && !entry.isDirectory())) {
      throw new Error(`${parent} is not a real directory in the workspace`);
    }
  }
  if (fs.lstatSync(path.join(workspace, relative), { throwIfNoEntry: false })) {
    throw new Error(`${relative} already exists in the workspace`);
  }
}

/**
 * Stages Cursor rules without replacing case content or following linked parents.
 * @param files - The selected files from the run's subject copy.
 * @param dirs - The attempt's private directories.
 * @param dirs.workspace - Where Cursor will discover the files.
 * @returns The installed workspace paths in subject order.
 * @throws {Error} For duplicates, occupied paths or an unreadable or unwritable file.
 */
export function installCursorRules(
  files: RulesFile[],
  { workspace }: Pick<RunInput, "home" | "workspace">,
): string[] {
  if (!fs.lstatSync(workspace).isDirectory())
    throw new Error("the workspace is not a real directory");
  const installs = files.map((file) => ({ file, target: targetOf(file) }));
  const paths = new Set(installs.map(({ target }) => target.path));
  if (paths.size !== installs.length)
    throw new Error("duplicate Cursor workspace rule destinations");
  for (const relative of paths) requireVacant(workspace, relative, paths);
  const area = path.join(workspace, AREA);
  if (
    installs.some(({ target }) => target.area === AREA) &&
    fs.existsSync(area) &&
    fs.readdirSync(area).length > 0
  ) {
    throw new Error(`${AREA} is not empty in the workspace`);
  }
  return installs.map(({ file, target }) => {
    const to = path.join(workspace, target.path);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (file.role === "instruction") {
      fs.copyFileSync(file.path, to, fs.constants.COPYFILE_EXCL);
    } else {
      fs.writeFileSync(
        to,
        Buffer.concat([HEADER, fs.readFileSync(file.path)]),
        {
          flag: "wx",
        },
      );
    }
    return `workspace/${target.path}`;
  });
}
