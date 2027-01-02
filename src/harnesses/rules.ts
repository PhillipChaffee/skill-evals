import fs from "node:fs";
import path from "node:path";

/** One file of a subject's rules that a run installs: a file of the rules directory, or the instruction file. */
export interface RulesFile {
  /** Where the file is, in the run's copy of the subject. */
  path: string;
  /** For a rule, its path inside the rules directory; for the instruction file, its name. Posix separators. */
  relative: string;
  role: "rule" | "instruction";
}

/** Where one file goes: a path under the run's workspace or under its throwaway home. */
export interface RulesTarget {
  root: "workspace" | "home";
  /** Relative to `root`, with `/` as the separator. */
  path: string;
  /**
   * The directory, relative to `root`, that holds the rules; a rule that goes in it makes the whole directory the
   * subject's, so a file of a case in it is a clash too. Absent for a single file such as an instruction file.
   */
  area?: string;
  /** Whether parent symlinks inside `root` may be followed. Default: true. */
  followLinks?: boolean;
}

/** Where rules are placed, with optional adapter-specific transforms or duplicate wording. */
export interface PlaceRulesInto {
  home: string;
  workspace: string;
  /** Custom error message when two files map to the same destination. */
  duplicateError?: string;
  /** Returns transformed file bytes to write exclusively, or null to copy the source file directly. */
  transform?: (file: RulesFile) => Uint8Array | null;
}

/**
 * Inspects a parent path segment, treating dangling symlinks as obstacles even when following links.
 * @param file - The path segment to inspect.
 * @param followLinks - True when real symlinked parent directories are permitted.
 * @returns `"absent"`, `"dir"`, or `"obstacle"`.
 */
function parentKind(
  file: string,
  followLinks: boolean,
): "absent" | "dir" | "obstacle" {
  if (!followLinks) {
    const link = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!link) return "absent";
    return link.isDirectory() ? "dir" : "obstacle";
  }
  const resolved = fs.statSync(file, { throwIfNoEntry: false });
  if (resolved) return resolved.isDirectory() ? "dir" : "obstacle";
  const link = fs.lstatSync(file, { throwIfNoEntry: false });
  return link ? "obstacle" : "absent";
}

/**
 * Finds an obstacle inside a root directory that would block installing a rule or reserving its area.
 * @param dir - The root directory to inspect.
 * @param place - A posix-relative path under `dir`.
 * @param options - How to inspect `place`.
 * @param options.whole - True when `place` is an area directory where any existing entry is a clash.
 * @param options.followLinks - True when symlinked parent directories inside `dir` are allowed.
 * @returns The full path of the obstacle, or null when the place is clear.
 */
export function obstacleAt(
  dir: string,
  place: string,
  options: { whole: boolean; followLinks: boolean },
): string | null {
  const { whole, followLinks } = options;
  const parts = place.split("/");
  const leaf = parts.pop() ?? "";
  let parent = dir;
  for (const part of parts) {
    parent = path.join(parent, part);
    const kind = parentKind(parent, followLinks);
    if (kind === "absent") return null;
    if (kind === "obstacle") return parent;
  }
  const file = path.join(parent, leaf);
  const entry = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!entry) return null;
  const isDir =
    entry.isDirectory() ||
    (followLinks &&
      entry.isSymbolicLink() &&
      fs.statSync(file, { throwIfNoEntry: false })?.isDirectory() === true);
  if (!whole || !isDir) return file;
  const [inside] = fs.readdirSync(file);
  return inside === undefined ? null : path.join(file, inside);
}

/**
 * Pre-validates all target destinations before writing so partial installs never occur.
 * @param targets - The planned destinations, one per file.
 * @param dirs - The run's home and workspace directories.
 * @param dirs.home - The throwaway home directory.
 * @param dirs.workspace - The run's workspace directory.
 * @param duplicateError - Optional message when two files target the same path.
 * @throws {Error} When a root, parent, destination, or reserved area cannot accept the rules.
 */
function validateTargets(
  targets: RulesTarget[],
  dirs: { home: string; workspace: string },
  duplicateError: string | undefined,
): void {
  const byRoot = { home: new Set<string>(), workspace: new Set<string>() };
  for (const target of targets) {
    if (
      target.followLinks === false &&
      !fs.lstatSync(dirs[target.root]).isDirectory()
    ) {
      throw new Error(`the ${target.root} is not a real directory`);
    }
    const seen = byRoot[target.root];
    if (seen.has(target.path)) {
      throw new Error(
        duplicateError ??
          `duplicate rule destination ${target.path} in the ${target.root}`,
      );
    }
    seen.add(target.path);
  }
  for (const target of targets) {
    validateTarget(target, dirs[target.root], byRoot[target.root]);
  }
  checkAreas(targets, dirs);
}

/**
 * Validates one target's parent segments and leaf path before any writes occur.
 * @param target - The target destination.
 * @param rootDir - The resolved directory for `target.root`.
 * @param destinations - Every destination planned inside `target.root`.
 * @throws {Error} When a parent is not a real directory or the destination already exists.
 */
function validateTarget(
  target: RulesTarget,
  rootDir: string,
  destinations: Set<string>,
): void {
  const followLinks = target.followLinks ?? true;
  let parent = "";
  for (const part of target.path.split("/").slice(0, -1)) {
    parent = path.posix.join(parent, part);
    if (
      destinations.has(parent) ||
      parentKind(path.join(rootDir, parent), followLinks) === "obstacle"
    ) {
      throw new Error(
        `${parent} is not a real directory in the ${target.root}`,
      );
    }
  }
  const to = path.join(rootDir, target.path);
  if (fs.lstatSync(to, { throwIfNoEntry: false })) {
    throw new Error(`${target.path} already exists in the ${target.root}`);
  }
}

/**
 * Verifies that every reserved rule area directory is empty before writing.
 * @param targets - The planned destinations.
 * @param dirs - The run's home and workspace directories.
 * @param dirs.home - The throwaway home directory.
 * @param dirs.workspace - The run's workspace directory.
 * @throws {Error} When an existing area directory already contains entries.
 */
function checkAreas(
  targets: RulesTarget[],
  dirs: { home: string; workspace: string },
): void {
  const checked = new Set<string>();
  for (const target of targets) {
    if (target.area === undefined) continue;
    const key = `${target.root}/${target.area}`;
    if (checked.has(key)) continue;
    checked.add(key);
    const areaDir = path.join(dirs[target.root], target.area);
    if (fs.existsSync(areaDir) && fs.readdirSync(areaDir).length > 0) {
      throw new Error(`${target.area} is not empty in the ${target.root}`);
    }
  }
}

/**
 * Atomically copies or transforms rule files to the places an adapter chose, never overwriting existing entries.
 * @param files - The files to install.
 * @param targets - One place for each file, in the same order.
 * @param into - The run's home and workspace directories, plus optional content transform or duplicate wording.
 * @returns The places, as `home/<path>` or `workspace/<path>`, in the order of `files`.
 * @throws {Error} When a place is already taken, obstructed, or duplicated.
 */
export function placeRules(
  files: RulesFile[],
  targets: RulesTarget[],
  into: PlaceRulesInto,
): string[] {
  validateTargets(targets, into, into.duplicateError);
  return files.map((file, index) => {
    const target = targets[index] as RulesTarget;
    const to = path.join(into[target.root], target.path);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    const bytes = into.transform?.(file) ?? null;
    if (bytes !== null) {
      fs.writeFileSync(to, bytes, { flag: "wx" });
    } else {
      fs.copyFileSync(file.path, to, fs.constants.COPYFILE_EXCL);
    }
    return `${target.root}/${target.path}`;
  });
}
