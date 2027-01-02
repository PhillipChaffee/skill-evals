import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Image } from "./image.js";
import { writeImage } from "./image.js";
import { leaves, present } from "./paths.js";
import { UsageError, messageOf, tempDir } from "./scope.js";
import type { ChangedFiles, Snapshot } from "./snapshot.js";
import {
  allChanged,
  diffSnapshots,
  mergeChanges,
  snapshot,
  snapshotFiles,
} from "./snapshot.js";
import type { Picks } from "./subject/subject-files.js";
import {
  filesOf,
  filesOfCommit,
  matchesAny,
  orBelow,
} from "./subject/subject-files.js";
import { keptPaths } from "./subject/subject-narrow.js";
import { walkTree } from "./walk.js";

/**
 * Builds the test for the paths a subject leaves out.
 * @param globs - Globs relative to the subject's root, each matching a whole path; a directory that matches is left
 *   out with everything in it, and one that ends in `/**` also leaves out the directory itself.
 * @param root - The source directory or unpacked commit, where a skill is recognised by its SKILL.md.
 * @returns Tells a relative posix path that a glob names, or that is in the `evals` folder of a skill.
 */
function leaveOut(
  globs: readonly string[],
  root: string,
): (relative: string) => boolean {
  const named = matchesAny(globs);
  return orBelow(
    (relative) =>
      (path.basename(relative) === "evals" &&
        fs.existsSync(path.join(root, path.dirname(relative), "SKILL.md"))) ||
      named(relative),
  );
}

/**
 * Runs a program that the export needs.
 * @param program - `git` or `tar`.
 * @param args - Its arguments, passed as they are with no shell.
 * @param purpose - What the program does, for the message of a failure.
 * @throws {UsageError} When the program is not installed or exits with an error.
 */
function run(program: string, args: string[], purpose: string): void {
  const ran = spawnSync(program, args, { encoding: "utf8" });
  if (ran.error) {
    const missing = (ran.error as NodeJS.ErrnoException).code === "ENOENT";
    throw new UsageError(
      missing
        ? `${program} is needed to export a git ref and was not found on PATH; install it, or pass a directory`
        : `${program} could not run: ${ran.error.message}`,
    );
  }
  if (ran.status !== 0) {
    throw new UsageError(`${purpose} failed: ${ran.stderr.trim()}`);
  }
}

/**
 * Writes the files of a commit into a directory, leaving out what `export-ignore` marks.
 * @param repoRoot - The repository.
 * @param commit - The full hash.
 * @param into - An empty directory.
 */
function extractCommit(repoRoot: string, commit: string, into: string): void {
  // The equivalent of `git archive | tar -x`. The archive passes through a file because the export is synchronous.
  const scratch = tempDir("kit-");
  try {
    const archive = path.join(scratch.dir, "files.tar");
    run(
      "git",
      ["-C", repoRoot, "archive", "--format=tar", "-o", archive, commit],
      "git archive",
    );
    run("tar", ["-x", "-f", archive, "-C", into], "tar -x");
  } finally {
    scratch.dispose();
  }
}

/**
 * Finds where a link really leads, following every link on the way, even when the end does not exist.
 * @param link - The path of the link, in a tree whose own directories are not links.
 * @param target - What the link says.
 * @returns The real path, or for a path that does not exist the real path of its deepest existing part and the rest.
 */
function leadsTo(link: string, target: string): string {
  const parts = `${path.dirname(link)}/${target}`.split("/");
  for (let used = parts.length; used > 0; used--) {
    try {
      // The native call follows a link before it applies `..`, as the operating system does; the other one does not.
      const real = fs.realpathSync.native(
        parts.slice(0, used).join("/") || "/",
      );
      return path.resolve(real, ...parts.slice(used));
    } catch {
      // A part that does not exist, or a loop of links: try the part before it.
    }
  }
  return path.resolve(target);
}

/**
 * Makes sure that no link of a tree leads out of it, however many links it goes through. A link that is absolute
 * would reach the source directory from a copy, so it counts as outside, too.
 * @param root - The tree.
 * @param owner - What the tree is, for the message. Default: "the subject".
 * @throws {UsageError} Naming the first link whose target is absolute, or leads outside the tree.
 */
export function requireLinksInside(root: string, owner = "the subject"): void {
  const real = fs.realpathSync.native(root);
  walkTree(root, {
    visit: ({ relative, file, dirent }) => {
      if (!dirent.isSymbolicLink()) return undefined;
      const target = fs.readlinkSync(file);
      const absolute = path.isAbsolute(target);
      if (absolute || leaves(path.relative(real, leadsTo(file, target)))) {
        throw new UsageError(
          `${relative} is a link to ${target}${absolute ? ", an absolute path" : ""}; links outside ${owner} are not allowed`,
        );
      }
      return undefined;
    },
  });
}

/**
 * Refuses an entry that is no file, directory or link, which a copy cannot hold.
 * @param file - The path in the source.
 * @throws {UsageError} Naming the path, for a socket, a FIFO or a device.
 */
function requireRegular(file: string): void {
  const entry = fs.lstatSync(file);
  if (!entry.isFile() && !entry.isDirectory() && !entry.isSymbolicLink()) {
    throw new UsageError(
      `${file} is a socket, a pipe or a device, which a subject cannot hold; remove it or list it in subjectExclude`,
    );
  }
}

/** Where a subject's files are. */
interface Source {
  /** The directory to copy; for a commit, the repository, which the commit is looked up in. */
  dir: string;
  /** The full hash of the commit to export, or null to copy `dir` as it is on disk. */
  commit: string | null;
  repoRoot: string;
}

/** Which files of a source make the subject. */
export interface Selection extends Picks {
  /** Globs, relative to the root of the subject, of what to leave out. They win over `include`. */
  exclude: readonly string[];
}

/** A copy of a subject in a temp directory, which the command reads before the first run. */
export interface Export {
  dir: string;
  /** What was passed over, because git ignores it or because it holds dependencies or secrets, and no glob names it. */
  leftOut: string[];
  /**
   * Cuts the export down to some of its paths and what their links lead to, then checks every link that is left.
   * @param wanted - The paths, relative to the subject; null keeps all.
   * @throws {UsageError} For a link that leads outside the subject, or to a file that is not part of it.
   */
  settle: (wanted: readonly string[] | null) => void;
  /** Lists the files of the subject that changed in the source directory since the export; none for a commit. */
  sourceChanges: () => string[];
  dispose: () => void;
}

/**
 * Copies files out of a directory.
 * @param source - The directory.
 * @param files - Relative posix paths of files and links.
 * @param into - An empty directory.
 * @throws {UsageError} When an entry cannot be copied, naming it.
 */
function copyFiles(
  source: string,
  files: readonly string[],
  into: string,
): void {
  for (const relative of files) {
    const from = path.join(source, relative);
    const to = path.join(into, relative);
    try {
      requireRegular(from);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      if (fs.lstatSync(from).isSymbolicLink())
        fs.symlinkSync(fs.readlinkSync(from), to);
      else fs.copyFileSync(from, to);
    } catch (error) {
      if (error instanceof UsageError) throw error;
      throw new UsageError(
        `cannot copy the subject ${source}: ${messageOf(error)}`,
      );
    }
  }
}

/**
 * Refuses a link whose target is in the source directory and not in the export, which a run would find broken.
 * @param dir - The export.
 * @param source - The source directory.
 * @throws {UsageError} Naming the link and its target.
 */
function requireTargets(dir: string, source: string): void {
  const real = fs.realpathSync.native(dir);
  walkTree(dir, {
    visit: ({ relative, file, dirent }) => {
      if (!dirent.isSymbolicLink()) return undefined;
      const led = leadsTo(file, fs.readlinkSync(file));
      const target = path.relative(real, led);
      if (!present(led) && present(path.join(source, target))) {
        throw new UsageError(
          `${relative} is a link to ${target}, which is left out of the subject; add it to the config key "subjectInclude", or leave the link out with "subjectExclude"`,
        );
      }
      return undefined;
    },
  });
}

/**
 * Exports a subject to a temp directory, so that nothing loads from the source in place.
 * From a directory it takes what git would ship: the tracked files, and the untracked ones that are not ignored. A
 * commit is written with `git archive` and `tar`, which honours `export-ignore`. Links are kept as links.
 * @param source - What to export.
 * @param selection - What to take besides, and what to leave out.
 * @returns The export; its `dispose` also runs at process exit. Its links are checked by `settle`.
 * @throws {UsageError} When `git` or `tar` is missing, or an entry cannot be copied.
 */
export function exportSubject(source: Source, selection: Selection): Export {
  const out = tempDir("kit-");
  const scratch = source.commit ? tempDir("kit-") : null;
  const from = scratch?.dir ?? source.dir;
  let kept: (relative: string) => boolean = () => true;
  const left = leaveOut(selection.exclude, from);
  const list = (): string[] =>
    filesOf(source.dir, selection).files.filter((file) => !left(file));
  try {
    if (source.commit) extractCommit(source.repoRoot, source.commit, from);
    const { files, leftOut } = source.commit
      ? { files: filesOfCommit(from, selection.include), leftOut: [] }
      : filesOf(from, selection);
    const taken = files.filter((file) => !left(file));
    const before = snapshotFiles(source.dir, source.commit ? [] : taken);
    copyFiles(from, taken, out.dir);
    return {
      ...out,
      leftOut: leftOut.filter((one) => !left(one)),
      settle: (wanted) => {
        if (wanted !== null) {
          kept = keptPaths(out.dir, wanted);
          removeOthers(out.dir, kept);
        }
        requireLinksInside(out.dir);
        if (!source.commit) requireTargets(out.dir, source.dir);
      },
      sourceChanges: () => {
        if (source.commit) return [];
        const mine = new Map([...before].filter(([file]) => kept(file)));
        let now = [...mine.keys()];
        try {
          now = list().filter(kept);
        } catch {
          // Git stopped answering, as when the directory is gone: the files known from the start tell what changed.
        }
        return allChanged(
          diffSnapshots(mine, snapshotFiles(source.dir, now)),
        ).sort();
      },
    };
  } catch (error) {
    out.dispose();
    throw error;
  } finally {
    scratch?.dispose();
  }
}

/**
 * Removes the files of an export that no kept path covers, and the directories that this leaves empty.
 * @param root - The export.
 * @param kept - Tells a relative posix path that stays.
 */
function removeOthers(root: string, kept: (relative: string) => boolean): void {
  const clean = (dir: string, prefix: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const relative = `${prefix}${entry.name}`;
      if (kept(relative)) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        clean(file, `${relative}/`);
        if (fs.readdirSync(file).length === 0) fs.rmdirSync(file);
      } else fs.unlinkSync(file);
    }
  };
  clean(root, "");
}

/** One run's copy of an export, which the run may edit. */
export interface RunCopy {
  dir: string;
  /** Hashes the copy again and lists what the run changed in it, against the hashes taken when it was made. */
  changes: () => ChangedFiles;
  dispose: () => void;
}

/**
 * Writes a subject to disk for one run, so that what the run edits never reaches another run.
 * @param image - The subject's files.
 * @returns The copy, in a temp directory whose name gives the agent no hint of why it exists.
 */
export function copyForRun(image: Image): RunCopy {
  const copy = tempDir("kit-");
  try {
    writeImage(image, copy.dir);
  } catch (error) {
    copy.dispose();
    throw error;
  }
  const before = snapshot(copy.dir);
  return {
    ...copy,
    changes: () => diffSnapshots(before, snapshot(copy.dir)),
  };
}

/**
 * Hashes directories now, for a comparison after the harness has run.
 * @param dirs - Each directory, and the path that its contents have inside the subject.
 * @returns A function that hashes them again and lists what changed, with every path put under its directory's prefix.
 */
export function watchDirs(
  dirs: { dir: string; prefix: string }[],
): () => ChangedFiles {
  const before = dirs.map(({ dir }) => snapshot(dir));
  return () =>
    dirs.reduce<ChangedFiles>(
      (all, { dir, prefix }, index) => {
        const one = diffSnapshots(
          before[index] ?? (new Map() as Snapshot),
          snapshot(dir),
        );
        const under = (files: string[]): string[] =>
          files.map((file) => (prefix ? `${prefix}/${file}` : file));
        return mergeChanges(all, {
          created: under(one.created),
          modified: under(one.modified),
          deleted: under(one.deleted),
        });
      },
      { created: [], modified: [], deleted: [] },
    );
}
