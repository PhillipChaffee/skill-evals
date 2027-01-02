import fs from "node:fs";
import path from "node:path";
import { askGit } from "./git.js";
import { requireOption } from "./option-rules.js";
import { SCHEMA_KEY, checkSchemaKey } from "./schema-key.js";
import type { CaseLocations } from "./skill-cases.js";
import { discoverCases, skillCases } from "./skill-cases.js";
import { listOf } from "./cases/case-roots.js";
import { UsageError, messageOf } from "./scope.js";
import { readJson } from "./json-file.js";

/** The project a command works on. Relative paths on a command line resolve against cwd. */
export interface Project {
  root: string;
  isGitRepo: boolean;
  cwd: string;
}

/**
 * Tells whether a directory or one above it holds `.git`.
 * @param dir - An absolute path.
 * @returns True inside a repository, as far as the disk tells.
 */
function belowGit(dir: string): boolean {
  if (fs.existsSync(path.join(dir, ".git"))) return true;
  const parent = path.dirname(dir);
  return parent !== dir && belowGit(parent);
}

/**
 * Finds the project that holds a working directory.
 * @param cwd - The working directory of the command.
 * @returns The git top level of cwd, or cwd itself when it is not in a git repository.
 * @throws {UsageError} When cwd is in a repository that git refuses to read, or there is no git to read it with.
 */
export function findProject(cwd: string): Project {
  const answer = askGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (answer.kind === "ok")
    return { root: answer.out.trim(), isGitRepo: true, cwd };
  const root = fs.realpathSync.native(cwd);
  if (answer.kind === "failed") {
    throw new UsageError(`git cannot read the repository: ${answer.message}`);
  }
  if (answer.kind === "missing" && belowGit(root)) {
    throw new UsageError(
      `${root} is in a git repository, and git was not found on PATH; install git`,
    );
  }
  return { root, isGitRepo: false, cwd };
}

export const CONFIG_FILE = "skill-evals.config.json";
/** The type of a config key that takes one text or a list of texts. */
export const TEXT_OR_LIST = "string | string[]";

/** What a config key holds, for each word that `CONFIG_KEYS` names its type with. */
interface ConfigValues {
  string: string;
  number: number;
  boolean: boolean;
  "string[]": string[];
  [TEXT_OR_LIST]: string | string[];
}

// Config key -> the type of its value. Each key is the default of the option with the same name, whose description in
// `src/flags` or `src/docs/reference.ts` says what it does. What a value may be beyond its type is in `option-rules.ts`.
export const CONFIG_KEYS = {
  cases: TEXT_OR_LIST,
  harness: "string",
  reps: "number",
  jobs: "number",
  retries: "number",
  maxCost: "number",
  maxDuration: "number",
  model: "string",
  judgeHarness: "string",
  judgeModel: "string",
  judgeApi: "string",
  judgeUrl: "string",
  judgeKeyVar: "string",
  judgeTimeout: "number",
  judgeFallbacks: "boolean",
  decisionModel: "string",
  decisionUrl: "string",
  decisionTimeout: "number",
  minScore: "number",
  minDelta: "number",
  noise: "string",
  seed: "number",
  maxInvalid: "number",
  report: "string[]",
  maxJudgedWeightShare: "number",
  lenient: "boolean",
  isolated: "boolean",
  sandbox: "boolean",
  sandboxExpose: "string[]",
  historyMode: "string",
  keepWorkspaces: "boolean",
  env: "string[]",
  subjectExclude: "string[]",
  subjectInclude: "string[]",
  rules: "string",
  instructionFile: "string",
  blindingWords: "string[]",
} satisfies Record<string, keyof ConfigValues>;

/** The project's optional config file. */
export type Config = {
  [Key in keyof typeof CONFIG_KEYS]?: ConfigValues[(typeof CONFIG_KEYS)[Key]];
};

/**
 * Checks the value of one config key.
 * @param file - The config file, for the message.
 * @param key - A known key.
 * @param value - What the file holds.
 * @throws {UsageError} When the value has the wrong type, or no run could use it.
 */
function checkValue(file: string, key: string, value: unknown): void {
  const type: keyof ConfigValues = CONFIG_KEYS[key as keyof Config];
  const isText = (one: unknown): boolean => typeof one === "string";
  const where = `${file}: "${key}"`;
  if (type === "string[]" || type === TEXT_OR_LIST) {
    const fits =
      (Array.isArray(value) && value.every(isText)) ||
      (type === TEXT_OR_LIST && isText(value));
    if (!fits) {
      throw new UsageError(
        `${where} must be ${type === "string[]" ? "a list of strings" : "a string or a list of strings"}`,
      );
    }
  } else if (typeof value !== type) {
    throw new UsageError(`${where} must be a ${type}`);
  }
  requireOption(key, value, where);
}

/**
 * Reads `skill-evals.config.json` from the project root.
 * @param root - The project root.
 * @returns The config, with `cases` as an absolute path resolved against the root. Empty when the project has no config file.
 * @throws {UsageError} When the file is not one JSON object, or has an unknown key or a value of the wrong type or that no run could use.
 */
function loadConfig(root: string): Config {
  const file = path.join(root, CONFIG_FILE);
  if (!fs.existsSync(file)) return {};
  let parsed: unknown;
  try {
    parsed = readJson(file);
  } catch (error) {
    throw new UsageError(`${file}: ${messageOf(error)}`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new UsageError(`${file}: must hold one JSON object`);
  }
  for (const [key, value] of Object.entries(parsed)) {
    if (key === SCHEMA_KEY) {
      checkSchemaKey(file, { [key]: value as unknown });
      continue;
    }
    if (!Object.hasOwn(CONFIG_KEYS, key)) {
      throw new UsageError(
        `${file}: unknown key "${key}"; known: ${Object.keys(CONFIG_KEYS).join(", ")}`,
      );
    }
    checkValue(file, key, value);
  }
  // Every key and value type was checked above.
  const config = Object.fromEntries(
    Object.entries(parsed).filter(([key]) => key !== SCHEMA_KEY),
  ) as Config;
  return {
    ...config,
    ...(config.cases === undefined
      ? {}
      : { cases: listOf(config.cases).map((dir) => path.resolve(root, dir)) }),
    ...(config.noise === undefined
      ? {}
      : { noise: path.resolve(root, config.noise) }),
  };
}

/**
 * Layers the options a command works with.
 * @param project - Where the config file is, and the project that the search for skills covers.
 * @param options - What the caller set; a property that is undefined counts as not set.
 * @returns The config file, then every option that is set. `cases` is a list of absolute paths: the given ones, else
 *   the config's, else the evals folders the search for skills finds.
 * @throws {UsageError} When an option or the config file is invalid, or a given or configured case directory is not a skill's evals
 *   folder.
 */
export function withConfig<Options extends object>(
  project: Project,
  options: Options & {
    cases?: string | string[] | undefined;
    noise?: string | undefined;
  },
): Omit<Config, "cases"> & Omit<Options, "cases"> & CaseLocations {
  const set = Object.fromEntries(
    Object.entries(options).filter(([, value]) => value !== undefined),
  ) as typeof options;
  for (const [name, value] of Object.entries(set)) requireOption(name, value);
  const config = loadConfig(project.root);
  const absolute = (dirs: string | string[] | undefined, base: string) =>
    listOf(dirs).map((dir) => path.resolve(base, dir));
  const locate = (): CaseLocations =>
    set.cases !== undefined
      ? {
          cases: skillCases(absolute(set.cases, project.cwd), "--cases"),
          casesFrom: "flag",
        }
      : config.cases !== undefined
        ? {
            cases: skillCases(listOf(config.cases), `${CONFIG_FILE} "cases"`),
            casesFrom: "config",
          }
        : { cases: discoverCases(project.root), casesFrom: "search" };
  return {
    ...config,
    ...set,
    ...locate(),
    ...(set.noise === undefined
      ? {}
      : { noise: path.resolve(project.cwd, set.noise) }),
  };
}
