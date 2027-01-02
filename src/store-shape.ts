import { isObject } from "./scope.js";
/** One field of a run record that the report, the command line or a resume reads, and what it may hold. */
type Shape = (value: unknown) => boolean;

const text: Shape = (value) => typeof value === "string";
const count: Shape = (value) => typeof value === "number";
const flag: Shape = (value) => typeof value === "boolean";
const list: Shape = (value) => Array.isArray(value);
const orNull =
  (inner: Shape): Shape =>
  (value) =>
    value === null || inner(value);

/**
 * Checks the cost of a scoring model's calls in one run, which the totals line adds up.
 * @param value - The `judge` or `decision` field of a line.
 * @returns True for an object with the calls, the duration, the cost, the cache hits and the tokens that the report reads.
 */
const usage: Shape = (value) =>
  isObject(value) &&
  count(value["calls"]) &&
  count(value["durationMs"]) &&
  orNull(count)(value["costUsd"]) &&
  (value["cacheHits"] === undefined || count(value["cacheHits"])) &&
  orNull(
    (tokens) =>
      isObject(tokens) &&
      (tokens["input"] === undefined || count(tokens["input"])) &&
      (tokens["output"] === undefined || count(tokens["output"])),
  )(value["tokens"]);

/**
 * Lets a field be absent.
 * @param inner - What the field must be when it is there.
 * @returns A shape that also accepts undefined, for a field that older lines do not have.
 */
const optional =
  (inner: Shape): Shape =>
  (value) =>
    value === undefined || inner(value);

/**
 * The fields that a line may have: when present, each must be of its kind. `attempts` lists the earlier attempts, and
 * `skippedGraders` marks a run whose judged and decision checks were skipped.
 */
const OPTIONAL_FIELDS: Record<string, Shape> = {
  attempts: optional(
    (value) =>
      Array.isArray(value) &&
      value.every(
        (each) =>
          isObject(each) &&
          text(each["error"]) &&
          orNull(count)(each["costUsd"]) &&
          count(each["durationMs"]),
      ),
  ),
  costAtLeastUsd: optional(count),
  skippedGraders: optional((value) => value === true),
  inputHash: optional(text),
  canaryChanges: optional(
    (value) =>
      isObject(value) &&
      Array.isArray(value["changed"]) &&
      value["changed"].every((each) => typeof each === "string") &&
      Array.isArray(value["problems"]) &&
      value["problems"].every((each) => typeof each === "string"),
  ),
  historyMode: optional(orNull(text)),
  model: optional(orNull(text)),
  workspaceArchive: optional(
    orNull((value) => isObject(value) && text(value["path"])),
  ),
};

/** The fields that every record of a run must have, in `results.json` and in `results.jsonl`. */
const RECORD_FIELDS: Record<string, Shape> = {
  harness: text,
  caseId: text,
  subject: text,
  rep: count,
  ok: flag,
  error: orNull(text),
  finalText: text,
  subjectLoaded: orNull(flag),
  isolated: flag,
  unexpected: list,
  reportMissing: flag,
  judgeProblem: orNull(text),
  checks: (value) =>
    Array.isArray(value) &&
    value.every(
      (check) =>
        isObject(check) &&
        (check["score"] === null || typeof check["score"] === "number"),
    ),
  score: orNull(count),
  durationMs: count,
  tokens: orNull(isObject),
  costUsd: orNull(count),
  judge: orNull(usage),
  decision: orNull(usage),
};

/**
 * The fields that every line of `results.jsonl` must have. A line that lacks one, or has the wrong kind of value, is
 * not a run record: reading it would fail where the report, the progress line or a resume uses the field.
 */
export const LINE_FIELDS: Record<string, Shape> = {
  key: text,
  attempt: (value) => Number.isInteger(value) && (value as number) >= 1,
  ...RECORD_FIELDS,
};

/**
 * Tells whether a parsed value has the shape of a run's record, as `results.json` holds it.
 * @param value - What `JSON.parse` returned.
 * @returns True when it is an object with every field of a record, each of its kind.
 */
export const isRecord = (value: unknown): boolean =>
  isObject(value) &&
  [...Object.entries(RECORD_FIELDS), ...Object.entries(OPTIONAL_FIELDS)].every(
    ([name, shape]) => shape(value[name]),
  );

/**
 * Tells whether a parsed line has the shape of a stored run.
 * @param value - What `JSON.parse` returned.
 * @returns True when it is an object with every field of `LINE_FIELDS`, each of its kind.
 */
export const isStoredRun = (value: unknown): boolean =>
  isObject(value) &&
  [...Object.entries(LINE_FIELDS), ...Object.entries(OPTIONAL_FIELDS)].every(
    ([name, shape]) => shape(value[name]),
  );
