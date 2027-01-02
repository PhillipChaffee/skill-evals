import fs from "node:fs";
import path from "node:path";
import type { Mode } from "../checks/fields.js";
import type { JudgedCheck } from "../checks/index.js";
import { leaves } from "../paths.js";
import { UsageError, isObject, messageOf } from "../scope.js";
import { idProblem } from "./case-id.js";
import type { InputFile } from "./case-inputs.js";
import { collide } from "./case-inputs.js";
import { DEFAULT_TIMEOUT_SECONDS, settingsOf } from "./case-settings.js";
import type { Case } from "./cases.js";

// The evals file of the agentskills guide (https://agentskills.io/skill-creation/evaluating-skills). This module is
// the only one that knows its keys.
const EVALS_FILE = "evals.json";
const FILE_KEYS = new Set(["$schema", "skill_name", "evals"]);
const ENTRY_KEYS = new Set([
  "id",
  "prompt",
  "expected_output",
  "files",
  "assertions",
  // What skill-creator calls `assertions`.
  "expectations",
]);

/** One entry of a skill's `evals.json`: named, and not yet checked, so that a fault in it matters only when it is selected. */
export interface EvalEntry {
  /** The entry's `id` as text: the last part of its case's id, and unique in the file. */
  id: string;
  /** The absolute path of the file. */
  file: string;
  /** The `skill_name` of the file; undefined when it has none. */
  skill: string | undefined;
  /** One line that names the keys of the file that nothing reads; null when there are none. */
  notice: string | null;
  /** The entry as parsed. Only this module looks inside. */
  raw: unknown;
}

/**
 * Names the keys that nothing reads, because one of them, such as `setup`, may change what a score means.
 * @param file - The file's path.
 * @param parsed - The whole file.
 * @param entries - Its entries.
 * @returns One line for the whole file, or null.
 */
function noticeOf(
  file: string,
  parsed: Record<string, unknown>,
  entries: unknown[],
): string | null {
  const unread = new Set([
    ...Object.keys(parsed).filter((key) => !FILE_KEYS.has(key)),
    ...entries
      .filter(isObject)
      .flatMap((entry) => Object.keys(entry))
      .filter((key) => !ENTRY_KEYS.has(key)),
  ]);
  return unread.size === 0
    ? null
    : `${file}: these keys have no effect: ${[...unread].join(", ")}`;
}

/**
 * Says what is wrong with the `id` of an entry.
 * @param id - The value as parsed.
 * @returns The problem, or null for a whole number or a text that can be one part of a case id.
 */
function entryIdProblem(id: unknown): string | null {
  if (typeof id !== "string" && !Number.isInteger(id)) {
    return 'needs an "id", a whole number or text';
  }
  const text = String(id);
  return text.includes("/")
    ? `has the id ${JSON.stringify(text)}, which may not hold "/"`
    : idProblem(text);
}

/**
 * Reads and parses the file.
 * @param file - Its path.
 * @returns The object and its `evals` list; null when there is no such file.
 * @throws {UsageError} When it cannot be read, is not JSON or has no `evals` list.
 */
function parsedFile(
  file: string,
): { parsed: Record<string, unknown>; evals: unknown[] } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new UsageError(`${file}: ${messageOf(error)}`);
  }
  const evals = isObject(parsed) ? parsed["evals"] : undefined;
  if (!isObject(parsed) || !Array.isArray(evals)) {
    throw new UsageError(`${file}: needs an object with an "evals" list`);
  }
  return { parsed, evals };
}

/**
 * Lists the entries of a skill's `evals.json`.
 * @param casesDir - The skill's `evals/` folder; the file is looked for in it and at no other depth.
 * @param onFault - Collecting mode: hears of each fault, with the file's path, and the entry or file is left out.
 *   Absent: the first fault throws.
 * @returns The entries, in the file's order; none when there is no file.
 * @throws {UsageError} When the file is not JSON or has no `evals` list, or an entry's id is missing, is given twice or
 *   cannot be part of a case id, and `onFault` is absent.
 */
export function entriesOf(
  casesDir: string,
  onFault?: (where: string, message: string) => void,
): EvalEntry[] {
  const file = path.resolve(casesDir, EVALS_FILE);
  const fault = (message: string): void => {
    if (!onFault) throw new UsageError(message);
    onFault(file, message);
  };
  let read: ReturnType<typeof parsedFile>;
  try {
    read = parsedFile(file);
  } catch (error) {
    fault(messageOf(error));
    return [];
  }
  if (read === null) return [];
  const { parsed, evals } = read;
  const name = parsed["skill_name"];
  const shared = {
    file,
    skill: typeof name === "string" && name !== "" ? name : undefined,
    notice: noticeOf(file, parsed, evals),
  };
  const ids = new Set<string>();
  return evals.flatMap((raw, index): EvalEntry[] => {
    const id = isObject(raw) ? raw["id"] : undefined;
    const problem =
      entryIdProblem(id) ??
      (ids.has(String(id)) ? `repeats the id ${String(id)}` : null);
    if (problem !== null) {
      fault(`${file} evals[${String(index)}]: ${problem}`);
      return [];
    }
    ids.add(String(id));
    return [{ ...shared, id: String(id), raw }];
  });
}

// Part of every check, so that the record says what the judge was told. The guide asks for "concrete evidence for a PASS".
const FAILS_WHEN =
  "The statement is false, only partly true, or not shown by the material above. That the agent says it did something does not show that it did.";

/**
 * Makes the check of one statement about a run.
 * @param statement - What holds for a good run.
 * @returns A judge check that sees the answer, the transcript, and the files the run changed or was given: an assertion
 *   does not say which of them it is about.
 */
const checkOf = (statement: string): JudgedCheck => ({
  type: "judge",
  weight: 1,
  rubric: { pass: statement, fail: FAILS_WHEN },
  scale: "binary",
  sees: ["final", "transcript", "files"],
});

/**
 * Reads a text of an entry.
 * @param entry - The entry as parsed.
 * @param key - Which text.
 * @param where - Names the entry in a message.
 * @returns The text without the space around it; undefined when it is left out or blank.
 * @throws {UsageError} When it is something other than text.
 */
function textOf(
  entry: Record<string, unknown>,
  key: string,
  where: string,
): string | undefined {
  const value = entry[key];
  if (value !== undefined && typeof value !== "string") {
    throw new UsageError(`${where}: "${key}" must be text`);
  }
  return value?.trim() || undefined;
}

/**
 * Reads the assertions of an entry.
 * @param entry - The entry as parsed.
 * @param where - Names the entry in a message.
 * @param mode - Under `lenient` an assertion that is not text is dropped with a warning.
 * @returns The texts; none when the entry has no list or an empty one.
 * @throws {UsageError} When both names of the list are set, it is no list, or it holds something other than text.
 */
function assertionsOf(
  entry: Record<string, unknown>,
  where: string,
  mode: Mode,
): string[] {
  const { assertions, expectations } = entry;
  if (assertions !== undefined && expectations !== undefined) {
    throw new UsageError(
      `${where}: "assertions" and "expectations" are two names of one list; keep one`,
    );
  }
  const list = assertions ?? expectations ?? [];
  if (!Array.isArray(list)) {
    throw new UsageError(`${where}: "assertions" must be a list of texts`);
  }
  return list.flatMap((one: unknown, index): string[] => {
    if (typeof one === "string" && one.trim() !== "") return [one];
    const problem = `${where}: assertion ${String(index + 1)} is not text, and only text can be graded`;
    if (!mode.lenient) {
      throw new UsageError(
        `${problem}; write it as a statement, or drop it with --lenient`,
      );
    }
    mode.warn?.(`${problem}; it is left out`);
    return [];
  });
}

/**
 * Finds the relative paths that a prompt names.
 * @param prompt - The entry's prompt.
 * @returns Each path as the agent would resolve it in its workspace; a path that is absolute or leaves it is not one.
 */
const pathsIn = (prompt: string): string[] =>
  prompt
    .split(/[\s"'`()<>[\]{},;:|]+/)
    .map((word) => path.posix.normalize(word.replace(/[.!?]+$/, "")))
    .filter((word) => !/^([/~]|\.\.(\/|$))/.test(word));

/**
 * Chooses where the agent finds an input file.
 * @param below - The file's path below `evals/`, without a leading `files/`.
 * @param named - The paths that the prompt names.
 * @returns `below`, unless the prompt names the file under exactly one other path with a folder in it: the guide's own
 *   example keeps `evals/files/sales_2025.csv` and its prompt says `data/sales_2025.csv`.
 */
function placeOf(below: string, named: string[]): string {
  if (named.includes(below)) return below;
  const base = path.posix.basename(below);
  const others = new Set(
    named.filter(
      (one) => one.includes("/") && path.posix.basename(one) === base,
    ),
  );
  const [only] = others;
  return only !== undefined && others.size === 1 ? only : below;
}

/**
 * Finds the file that a reference of an entry means.
 * @param reference - One item of `files`.
 * @param evalsDir - The skill's `evals/` folder.
 * @returns The file's path below `evals/`, with `/`; null when no regular file is there. The guide writes paths from the
 *   skill's folder, and files in use also write them from `evals/` or `evals/files/`, so each is tried in turn. A file must be inside `evals/`, also
 *   with its links resolved: `approve` covers that folder, and the agent's copy of the skill leaves it out.
 */
function belowEvals(reference: string, evalsDir: string): string | null {
  const real = fs.realpathSync.native(evalsDir);
  const files = path.join(evalsDir, "files");
  for (const base of [path.dirname(evalsDir), evalsDir, files]) {
    const file = path.join(base, reference);
    const below = path.relative(evalsDir, file);
    const inside =
      !leaves(below) &&
      below !== EVALS_FILE &&
      fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true &&
      !leaves(path.relative(real, fs.realpathSync.native(file)));
    if (inside) return below.split(path.sep).join("/");
  }
  return null;
}

/**
 * Resolves the input files of an entry, and makes sure that the prompt names each one.
 * @param given - The entry's `files` as parsed, and its prompt.
 * @param given.files - Paths, as `belowEvals` takes them.
 * @param given.prompt - What the entry asks.
 * @param entry - Names the file, which the paths are resolved beside.
 * @param where - Names the entry in a message.
 * @returns The inputs, and the prompt. It ends in one `Input files:` line, as the guide's own instructions to the agent
 *   do, for those that it does not name.
 * @throws {UsageError} When `files` is no list of paths, a file is not there, or two would go to one place.
 */
function inputsOf(
  given: { files: unknown; prompt: string },
  entry: EvalEntry,
  where: string,
): { inputs: InputFile[]; prompt: string } {
  const { files = [], prompt } = given;
  if (!Array.isArray(files)) {
    throw new UsageError(`${where}: "files" must be a list of paths`);
  }
  const evalsDir = path.dirname(entry.file);
  const named = pathsIn(prompt);
  const inputs: InputFile[] = [];
  for (const reference of files as unknown[]) {
    const below =
      typeof reference === "string" ? belowEvals(reference, evalsDir) : null;
    if (below === null) {
      throw new UsageError(
        `${where}: the input file ${JSON.stringify(reference)} is not a file in ${evalsDir}; put it there, such as in evals/files/`,
      );
    }
    const to = placeOf(below.replace(/^files\//, ""), named);
    const other = inputs.find((one) => collide(one.path, to));
    if (other) {
      throw new UsageError(
        `${where}: the input files ${other.source} and ${JSON.stringify(reference)} would both go to ${to} in the workspace`,
      );
    }
    inputs.push({ source: path.join(evalsDir, below), path: to });
  }
  const unnamed = inputs
    .map((input) => input.path)
    .filter((to) => !named.includes(to));
  return {
    inputs,
    prompt:
      unnamed.length === 0
        ? prompt
        : `${prompt}\n\nInput files: ${unnamed.join(", ")}`,
  };
}

/**
 * Makes the case of one entry.
 * @param id - The case's id, which ends in the entry's.
 * @param entry - The entry, from `entriesOf`.
 * @param mode - Under `lenient` an assertion that is not text is dropped with a warning; otherwise it is an error.
 * @returns A case with one binary judge check for each assertion, so that its score is the share that passed, or one for
 *   `expected_output` when the entry has no assertions yet. Everything else is what a case file that leaves it out gets.
 * @throws {UsageError} Naming the file and the entry, when it has no prompt, nothing to grade, or a file or assertion
 *   that cannot be used.
 */
export function caseOfEntry(id: string, entry: EvalEntry, mode: Mode): Case {
  const where = `${entry.file}: the entry ${entry.id}`;
  const raw = entry.raw as Record<string, unknown>;
  const asked = textOf(raw, "prompt", where);
  const expected = textOf(raw, "expected_output", where);
  if (asked === undefined) throw new UsageError(`${where} has no "prompt"`);
  const assertions = assertionsOf(raw, where, mode);
  const statements =
    assertions.length === 0 && expected !== undefined
      ? [`The run produced this result: ${expected}`]
      : assertions;
  if (statements.length === 0) {
    throw new UsageError(
      `${where} has nothing to grade; add "assertions" or "expected_output"`,
    );
  }
  const given = { files: raw["files"], prompt: asked };
  const { inputs, prompt } = inputsOf(given, entry, where);
  return {
    ...settingsOf(() => undefined),
    id,
    base: id,
    variant: null,
    prompt,
    turns: null,
    expected,
    checks: statements.map(checkOf),
    targets: entry.skill === undefined ? [] : [entry.skill],
    weight: 1,
    timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
    requires: [],
    workspaceDir: null,
    graderDir: null,
    setup: [],
    fixtureDirs: [],
    fixtureDir: null,
    homeDir: null,
    extensions: {},
    evalsFile: entry.file,
    ...(inputs.length > 0 && { inputs }),
  };
}
