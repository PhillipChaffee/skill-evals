import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findOnPath } from "./capabilities.js";
import { CA_VARIABLES } from "./env.js";
import { leaves } from "./paths.js";
import { UsageError } from "./scope.js";

// How many path parts of an npm package a scoped (`@scope/name`) and a plain name take after `node_modules`.
const SCOPED_PARTS = 3;
const PLAIN_PARTS = 2;
const RESOLV_CONF = "/etc/resolv.conf";
// Folders of a home that hold logins, keyrings and settings beside programs, so none is ever bound back whole.
const SHARED_IN_HOME = [
  ".cache",
  ".config",
  ".local",
  ".local/share",
  ".local/state",
];

/**
 * Resolves a path.
 * @param file - A path.
 * @returns Its real path; null when it does not exist.
 */
function realOrNull(file: string | undefined): string | null {
  try {
    return file ? fs.realpathSync.native(file) : null;
  } catch {
    return null;
  }
}

/**
 * Resolves a path to a real directory.
 * @param target - A path that may not exist.
 * @returns Its real path when it is a directory; null otherwise.
 */
function realDir(target: string | undefined): string | null {
  if (!target) return null;
  try {
    const real = fs.realpathSync.native(target);
    return fs.statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

/**
 * Tells whether a path is a directory or lies inside one.
 * @param child - A path.
 * @param parent - A directory.
 * @returns True for the directory itself and for anything below it.
 */
const within = (child: string, parent: string): boolean =>
  !leaves(path.relative(parent, child));

/**
 * Drops the paths that lie inside another of the list, and repeats.
 * @param paths - Real paths.
 * @returns The outermost ones, in the order given.
 */
const outermost = (paths: string[]): string[] => {
  const unique = [...new Set(paths)];
  return unique.filter(
    (one) => !unique.some((other) => other !== one && within(one, other)),
  );
};

/**
 * Tells whether a path would give back more than what it is bound for.
 * @param target - A real path that may be bound back.
 * @param kept - The directories that must never be bound back whole.
 * @returns True when the path is one of them or holds one.
 */
const tooWide = (target: string, kept: string[]): boolean =>
  kept.some((dir) => within(dir, target));

/**
 * Finds what a harness's executable needs to start: where it really is, and the package around it when it is an npm
 * package.
 * @param bin - The executable as the run names it.
 * @param pathVariable - The value of `PATH` that a bare name is looked up in.
 * @param kept - The directories that must never be bound back whole.
 * @returns The executable's directory or package root, or just its file when that directory is too wide.
 */
function installOf(
  bin: string,
  pathVariable: string | undefined,
  kept: string[],
): string[] {
  const found = path.isAbsolute(bin)
    ? bin
    : findOnPath(bin, { PATH: pathVariable });
  const real = realOrNull(found ?? undefined);
  if (real === null) return [];
  const parts = real.split(path.sep);
  const at = parts.lastIndexOf("node_modules");
  const scoped = parts[at + 1]?.startsWith("@") === true;
  const dir =
    at < 0
      ? path.dirname(real)
      : parts
          .slice(0, at + (scoped ? SCOPED_PARTS : PLAIN_PARTS))
          .join(path.sep);
  return [tooWide(dir, kept) ? real : dir];
}

/** What a run hides from the harness, and what it gives back. */
export interface Masking {
  masked: string[];
  exposed: string[];
}

/** What decides the masks of one run. */
interface Where {
  casesDirs?: string[] | undefined;
  outDir: string;
  projectRoot?: string | undefined;
  bin: string;
  subjectDir?: string | undefined;
  /** The config's `env`: variables whose values are files that the harness reads. */
  pass?: string[] | undefined;
  /** The config's `sandboxExpose`. */
  expose?: string[] | undefined;
  /** Where the resolver's configuration is. Default: `/etc/resolv.conf`. */
  resolvConf?: string | undefined;
}

const warned = new Set<string>();

/**
 * Finds the Node that the harness and the mock servers run on: the one this process runs, and the one on `PATH`.
 * @param pathVariable - The value of `PATH` to search.
 * @returns For each, the real path of the executable, and the packages and shared libraries that its install has beside
 *   `bin/`. The install root itself is left out: in `~/.local` it holds your logins and keyrings too.
 */
function nodeOf(pathVariable: string | undefined): string[] {
  return [process.execPath, findOnPath("node", { PATH: pathVariable })].flatMap(
    (file) => {
      const real = realOrNull(file ?? undefined);
      if (real === null) return [];
      if (path.basename(path.dirname(real)) !== "bin") return [real];
      const lib = path.join(path.dirname(path.dirname(real)), "lib");
      const beside = realDir(lib) === null ? [] : fs.readdirSync(lib);
      return [
        real,
        ...beside
          .filter((name) => name === "node_modules" || /\.so(\.|$)/.test(name))
          .map((name) => path.join(lib, name)),
      ];
    },
  );
}

/**
 * Lists the files that the variables the harness is passed name: the certificate variables, and the config's `env`.
 * @param pass - The config's `env`.
 * @returns The real path of each one that exists: a file, or for a certificate variable also a directory.
 */
function namedByVariables(pass: string[] | undefined): string[] {
  return [...CA_VARIABLES, ...(pass ?? [])].flatMap((name) => {
    const real = realOrNull(process.env[name]);
    if (real === null) return [];
    return CA_VARIABLES.includes(name) || fs.statSync(real).isFile()
      ? [real]
      : [];
  });
}

/**
 * Lists the directories of `PATH` that may be bound back.
 * @param pathVariable - The value of `PATH` to search.
 * @param kept - The directories that must never be bound back whole.
 * @returns The real path of each directory that exists and is not too wide; one that is, or is relative, is warned about once.
 */
function directoriesOnPath(
  pathVariable: string | undefined,
  kept: string[],
): string[] {
  return (pathVariable ?? "").split(path.delimiter).flatMap((entry) => {
    const real = path.isAbsolute(entry) ? realOrNull(entry) : null;
    if (real !== null && !tooWide(real, kept)) return [real];
    if (real === null && path.isAbsolute(entry)) return [];
    if (!warned.has(entry)) {
      warned.add(entry);
      console.error(
        `skill-evals: warning: --sandbox does not bind "${entry === "" ? "(empty)" : entry}" back from PATH: it is relative, or it is or holds your home, a folder such as ~/.local, the cases directory or another directory that the sandbox hides`,
      );
    }
    return [];
  });
}

/**
 * Checks the config's `sandboxExpose`.
 * @param paths - The entries.
 * @param casesDirs - The cases directories.
 * @throws {UsageError} For an entry that is not absolute, does not exist, is or holds your real home or a cases
 *   directory, or is inside a cases directory.
 */
export function requireExposable(paths: string[], casesDirs: string[]): void {
  const home = realOrNull(os.homedir());
  const roots = casesDirs.flatMap((dir) => realOrNull(dir) ?? []);
  for (const one of paths) {
    const real = path.isAbsolute(one) ? realOrNull(one) : null;
    if (real === null) {
      throw new UsageError(
        `sandboxExpose: "${one}" must be an absolute path that exists`,
      );
    }
    if (roots.includes(real) || (home !== null && within(home, real))) {
      throw new UsageError(
        `sandboxExpose: "${one}" is or holds your home or the cases directory, which the sandbox exists to hide`,
      );
    }
    if (roots.some((dir) => within(real, dir) || within(dir, real))) {
      throw new UsageError(
        `sandboxExpose: "${one}" holds a cases directory, or is inside one, so it would show cases to the agent`,
      );
    }
  }
}

/**
 * Works out what the sandbox hides behind an empty directory: your real home, the temp directories, `/run` (which holds
 * the sockets of Docker, the user bus and ssh-agent), the cases directory, the output directory, and the project root;
 * and what is bound back so that the harness can start, each inside a hidden directory: its install, Node with its
 * packages and libraries, the directories of `PATH`, the files that the certificate and the passed variables name, the
 * directory that holds the resolver's configuration, the run's copy of the subject, and the config's `sandboxExpose`.
 * @param where - The run's paths.
 * @returns The directories to hide, outermost only, and the paths to bind back.
 */
export function maskingOf(where: Where): Masking {
  const roots = [
    os.homedir(),
    "/tmp",
    os.tmpdir(),
    "/run",
    "/var/run",
    ...(where.casesDirs ?? []),
    where.outDir,
    where.projectRoot,
  ]
    .map(realDir)
    .filter(
      (dir): dir is string => dir !== null && dir !== path.parse(dir).root,
    );
  const masked = outermost(roots);
  // What is bound back comes after what is hidden, so a path that holds a hidden directory would show it again.
  const kept = [
    ...roots,
    ...SHARED_IN_HOME.flatMap(
      (name) => realDir(path.join(os.homedir(), name)) ?? [],
    ),
  ];
  const pathVariable = process.env["PATH"];
  const resolver = realOrNull(where.resolvConf ?? RESOLV_CONF);
  const needed = [
    ...installOf(where.bin, pathVariable, kept),
    ...nodeOf(pathVariable),
    ...directoriesOnPath(pathVariable, kept),
    ...namedByVariables(where.pass),
    ...(resolver === null ? [] : [resolver, path.dirname(resolver)]),
    where.subjectDir,
  ];
  const narrow = (paths: (string | undefined)[], wide: string[]): string[] =>
    paths
      .flatMap((one) => realOrNull(one) ?? [])
      .filter((one) => !tooWide(one, wide))
      .filter((one) => masked.some((dir) => within(one, dir)));
  return {
    masked,
    exposed: outermost([
      ...narrow(needed, kept),
      ...narrow(where.expose ?? [], roots),
    ]),
  };
}
