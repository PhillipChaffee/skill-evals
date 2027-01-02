import { metaOfCommand, metaWith } from "./finish.js";
import type { RunMeta } from "./meta.js";
import type { Context } from "./prepare.js";
import { basePlan } from "./prepare.js";
import { readResultsFile } from "./results-file.js";
import { runsOf } from "./run/run-loop.js";
import { runId } from "./run-id.js";
import { UsageError } from "./scope.js";
import { readRuns, reusable, slotName } from "./store.js";
import { namesOf } from "./subject/subject-code.js";
import type { Subject } from "./subject/subject.js";

/** The runs of an earlier command that this one plans too, and cannot use. */
interface Lost {
  count: number;
  /** The harness, the case and the subject of each. */
  places: { harness: string; caseId: string; subject: string }[];
}

/** What is not the same in two commands. */
interface Changes {
  /** The settings that only decide how an answer is scored. */
  scoring: string[];
  /** Everything else, which decides what the agent does. */
  agent: string[];
}

/**
 * Finds the valid runs that an earlier command recorded, and that this one would make again although it plans them.
 * @param context - What `prepare` settled.
 * @param subjects - The resolved subjects.
 * @param dir - The output directory of the earlier command.
 * @returns How many there are, and where they belong.
 * @throws {UsageError} When `results.jsonl` cannot be read.
 */
function lostRuns(context: Context, subjects: Subject[], dir: string): Lost {
  const recorded = reusable(readRuns(dir).lines);
  const kept = new Set([...recorded.values()].map(runId));
  const places = runsOf(basePlan(context, subjects, dir))
    .filter(({ key, subject }) => !recorded.has(slotName(key, subject.label)))
    .map(({ run, subject }) => ({
      harness: run.harness.id,
      caseId: run.caseDef.id,
      subject: subject.label,
      rep: run.rep,
    }))
    .filter((place) => kept.has(runId(place)));
  return { count: places.length, places };
}

/**
 * Reads how an earlier command made its runs.
 * @param dir - Its output directory.
 * @returns The `meta` of its `results.json`; null when there is none, or it is damaged.
 */
function metaIn(dir: string): RunMeta | null {
  try {
    return readResultsFile(dir).results.meta;
  } catch {
    return null;
  }
}

/**
 * Names who scores the judged checks. A judge that only follows the agent's model is named so, and a change of that
 * model is not told twice.
 * @param meta - What a command recorded of how it was made.
 * @returns The model and where it is asked.
 */
function judgeText(meta: RunMeta): string {
  const { judge, models } = meta;
  if (judge.via === "api") {
    return `${judge.model ?? "the default model"} at ${judge.url ?? "the API"}`;
  }
  const model =
    judge.model === models.agent ? "the agent's model" : judge.model;
  return `${model ?? "the default model"} in ${judge.harness ?? "the harness under test"}`;
}

/**
 * Words one difference.
 * @param what - The setting, as a person would name it.
 * @param before - What the earlier command had; undefined when it did not record it.
 * @param now - What this one has; undefined when it is not known.
 * @returns A text of one element, or none when both are the same or one is not known.
 */
function differs(
  what: string,
  before: string | null | undefined,
  now: string | null | undefined,
): string[] {
  if (before === undefined || now === undefined || before === now) return [];
  return [`${what} (was ${before ?? "not set"}, now ${now ?? "not set"})`];
}

/**
 * Words the differences of the subjects and the cases whose runs are lost.
 * @param before - The `meta` of the earlier command.
 * @param now - The `meta` of this one.
 * @param places - Where the lost runs belong.
 * @returns A text for the content and the options of each subject, and one for the cases.
 */
function inputsChanged(
  before: RunMeta,
  now: RunMeta,
  places: Lost["places"],
): string[] {
  const cases = places
    .filter(({ harness, caseId }) => {
      const old = before.caseHashes[harness]?.[caseId];
      return old !== undefined && old !== now.caseHashes[harness]?.[caseId];
    })
    .map(({ caseId }) => caseId);
  const subjects = now.subjects.flatMap((subject) => {
    const old = before.subjects.find(({ label }) => label === subject.label);
    if (old === undefined) return [];
    const options = differs(
      `the options of ${subject.label}`,
      old.options ?? "no options",
      subject.options ?? "no options",
    );
    // Options change the content, too, so they are named alone.
    return options.length === 0 && old.revision !== subject.revision
      ? [`the files of ${subject.label}`]
      : options;
  });
  return [
    ...subjects,
    ...(cases.length > 0 ? [`the case ${namesOf([...new Set(cases)])}`] : []),
  ];
}

/**
 * Compares how two commands make and score their runs.
 * @param before - The `meta` of the earlier command.
 * @param now - The `meta` of this one; a harness with no version in it is not compared.
 * @param places - Where the lost runs belong.
 * @returns What differs.
 */
function changesOf(
  before: RunMeta,
  now: RunMeta,
  places: Lost["places"],
): Changes {
  const flag = (value: boolean | undefined): string => (value ? "on" : "off");
  return {
    scoring: [
      ...differs("the judge", judgeText(before), judgeText(now)),
      ...differs(
        "the decision model",
        before.models.decision,
        now.models.decision,
      ),
    ],
    agent: [
      ...differs(
        "the version of skill-evals",
        before.toolVersion,
        now.toolVersion,
      ),
      ...[...new Set(places.map(({ harness }) => harness))].flatMap((id) =>
        differs(
          `the version of ${id}`,
          before.harnessVersions[id],
          now.harnessVersions[id],
        ),
      ),
      ...differs("the model", before.models.agent, now.models.agent),
      ...inputsChanged(before, now, places),
      ...differs("--isolated", flag(before.isolated), flag(now.isolated)),
      ...differs("--lenient", flag(before.lenient), flag(now.lenient)),
      ...differs(
        "--history-mode",
        before.historyMode ?? null,
        now.historyMode ?? null,
      ),
      ...differs(
        "--sandbox",
        before.sandbox?.backend ?? null,
        now.sandbox?.backend ?? null,
      ),
    ],
  };
}

/**
 * Says what a resume cannot use, before anything is paid.
 * @param lost - The runs that would be made again.
 * @param dir - The output directory of the earlier command.
 * @param now - The `meta` of this command.
 * @throws {UsageError} When only the way to score changed: the recorded answers can be scored again without an agent.
 */
function tell(lost: Lost, dir: string, now: RunMeta): void {
  const before = metaIn(dir);
  const { scoring, agent } =
    before === null
      ? { scoring: [], agent: [] }
      : changesOf(before, now, lost.places);
  const runs = `${String(lost.count)} recorded ${lost.count === 1 ? "run" : "runs"}`;
  if (scoring.length > 0 && agent.length === 0) {
    throw new UsageError(
      `--resume ${dir}: ${runs} would start the agent again only to be scored in another way. Changed: ${scoring.join("; ")}. To score the recorded runs with the new setting, and start no agent: skill-evals rejudge ${dir}, with the same judge options. To make the runs that are left, resume with the earlier setting; to make every run with the new one, choose another --out`,
    );
  }
  const what = [...agent, ...scoring];
  console.error(
    `skill-evals: warning: --resume ${dir}: ${runs} cannot be used again and will be made, and paid for, once more. ${
      what.length > 0
        ? `Changed: ${what.join("; ")}`
        : "results.json does not tell what changed: it can be the executable of the harness, a variable that the config passes on, or a command that stopped early in between"
    }. To score the recorded runs as they are, without an agent: skill-evals rejudge ${dir}`,
  );
}

/**
 * Tells, before a resume asks for approval and starts an agent, how many recorded runs it cannot use, and why.
 * @param context - What `prepare` settled.
 * @param subjects - The resolved subjects.
 * @throws {UsageError} When `results.jsonl` cannot be read, or when only the way to score changed.
 */
export async function checkResume(
  context: Context,
  subjects: Subject[],
): Promise<void> {
  const { resumed } = context;
  if (resumed === undefined) return;
  const lost = lostRuns(context, subjects, resumed);
  if (lost.count === 0) return;
  tell(lost, resumed, await metaOfCommand(context, subjects));
}

/**
 * Does what `checkResume` does for a plan, which starts no harness, and so does not know its version.
 * @param context - What `prepare` settled.
 * @param subjects - The resolved subjects.
 * @throws {UsageError} As `checkResume` does.
 */
export function checkPlannedResume(
  context: Context,
  subjects: Subject[],
): void {
  const { resumed } = context;
  if (resumed === undefined) return;
  const lost = lostRuns(context, subjects, resumed);
  if (lost.count > 0) tell(lost, resumed, metaWith(context, subjects, {}));
}
