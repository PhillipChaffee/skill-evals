import fs from "node:fs";
import path from "node:path";
import { describeCheck } from "../checks/index.js";
import { EXIT } from "../exit-codes.js";
import type { AgentRef, TranscriptEvent } from "../harnesses/shared.js";
import type { Project } from "../project.js";
import { readResultsFile } from "../results-file.js";
import { existingHistory } from "../history/history-file.js";
import type { History } from "../history/history-types.js";
import { within } from "../rescore.js";
import type { RunRecord } from "../run/run.js";
import { resultsByCall } from "../transcript.js";
import { shownHook } from "../harnesses/hook.js";
import { UsageError, messageOf } from "../scope.js";
import { SHOW_CUT, clean, quoted, shown } from "../show-text.js";
import type { Options } from "../usage.js";

const DEFAULT_REP = 1;
const SCORE_DIGITS = 2;

/**
 * Writes the payload of one event on one line, cut where it is long.
 * @param event - The transcript event.
 * @returns What the event carried, as JSON on one line, such as `input {"command":"ls"}`, cleaned and cut at 200
 *   characters with a note. A lifecycle or hook event that carries no text is empty.
 */
function payload(event: TranscriptEvent): string {
  if (event.hook) {
    const { event: name, exit, context } = shownHook(event.hook);
    return `hook ${shown(JSON.stringify({ event: name, exit, context }))}`;
  }
  const [label, value] =
    event.input !== undefined
      ? ["input", event.input]
      : event.output !== undefined
        ? ["output", event.output]
        : ["text", event.text];
  return value === undefined ? "" : `${label} ${shown(JSON.stringify(value))}`;
}

/**
 * Writes one transcript event as a line.
 * @param event - The transcript event to write.
 * @param call - The number that the checks give the call, as in `#0`: the call's own for a call, the call it answers
 *   for a result, and absent for any other event.
 * @returns `<index>: <agent> <kind or type> <name> [call #<n>] <payload>`, with the agent, kind and name quoted. The
 *   first number is the event's place in the transcript; `call #<n>` is the number that a check's reason quotes. An
 *   event with no agent prints `?`, so that one malformed event does not hide the rest.
 */
const eventLine = (event: TranscriptEvent, call?: number): string =>
  [
    `${String(event.index)}:`,
    quoted((event.agent as Partial<AgentRef> | undefined)?.id, "?"),
    quoted(event.kind ?? event.type, "?"),
    quoted(event.name, "-"),
    ...(call === undefined
      ? []
      : [
          `${event.type === "tool_call" ? "call" : "result of call"} #${String(call)}`,
        ]),
    payload(event),
  ]
    .join(" ")
    .trimEnd();

/**
 * Numbers the events that belong to a tool call the way a check's reason does.
 * @param events - The run's events.
 * @returns For the index of an event, the position of its call among the run's calls; a call and the result that
 *   answers it have the same number.
 */
function callNumbers(events: TranscriptEvent[]): Map<number, number> {
  const numbers = new Map<number, number>();
  const calls = events.filter(({ type }) => type === "tool_call");
  calls.forEach((one, position) => numbers.set(one.index, position));
  for (const [position, answer] of resultsByCall(events)) {
    numbers.set(answer.index, position);
  }
  return numbers;
}

/**
 * Writes the seeded history of a run as lines.
 * @param history - The messages of the run's history file.
 * @returns One line for each message, `h<n>: <role> text <text>`, and one for each tool call after it, with the same
 *   `h<n>` and `call <name> input <input>`. These numbers are not the checks' call numbers: no check reads the history.
 */
const historyLines = (history: History): string[] =>
  history.flatMap((message, at) => [
    `h${String(at)}: ${message.role} text ${shown(JSON.stringify(message.text))}`,
    ...(message.toolCalls ?? []).map(
      (call) =>
        `h${String(at)}: ${message.role} call ${quoted(call.name, "-")} input ${shown(JSON.stringify(call.input))}`,
    ),
  ]);

/**
 * Reads the history file that goes with a transcript, if the run has one.
 * @param transcript - The absolute path of the transcript file.
 * @returns The lines of the history, after a heading; none for a run with no history.
 */
function historyOf(transcript: string): string[] {
  const file = existingHistory(transcript);
  if (file === null) return [];
  const history = JSON.parse(fs.readFileSync(file, "utf8")) as History;
  return [
    `history: ${String(history.length)} seeded messages, read by no check; h<n> is the message's place`,
    ...historyLines(history),
  ];
}

/**
 * Reads the transcript file of a run, and says when it cannot.
 * @param record - The stored run.
 * @param dir - The output directory.
 * @returns The events, or the line that says why there are none.
 */
function transcriptLines(record: RunRecord, dir: string): string[] {
  const named = record.transcriptFile;
  if (!named) return ["transcript: the run wrote none"];
  try {
    const file = within(dir, named);
    const events = JSON.parse(
      fs.readFileSync(file, "utf8"),
    ) as TranscriptEvent[];
    const numbers = callNumbers(events);
    return [
      `transcript: ${clean(named)}, ${String(events.length)} events; each input, output, text and line of a reason is cut at ${String(SHOW_CUT)} characters`,
      ...historyOf(file),
      ...events.map((one) => eventLine(one, numbers.get(one.index))),
    ];
  } catch (error) {
    return [
      `transcript: ${clean(named)} cannot be read (${clean(messageOf(error))})`,
    ];
  }
}

/**
 * Writes a list of check results, each with its score and its reason.
 * @param list - The results, in order.
 * @returns One line for each, numbered from 1, then its reason indented.
 */
const scoreLines = (list: RunRecord["checks"]): string[] =>
  list.flatMap((check, index) => [
    `${String(index + 1)}. ${clean(describeCheck(check))}: ${check.score === null ? (check.notScored ? "not scored" : "no score") : check.score.toFixed(SCORE_DIGITS)}${check.notCounted === undefined ? "" : ` (not counted: ${clean(check.notCounted)})`}`,
    ...(check.reason === undefined
      ? []
      : check.reason.split("\n").map((row) => `   ${shown(row)}`)),
  ]);

/**
 * Writes the preconditions and the checks of a run, each with its score and its reason.
 * @param record - The stored run.
 * @returns The preconditions when the run has any, then the checks.
 */
function checkLines(record: RunRecord): string[] {
  return [
    ...(record.preconditions
      ? ["preconditions", ...scoreLines(record.preconditions)]
      : []),
    `checks${record.ok ? "" : ` (run invalid: ${clean(String(record.error))})`}`,
    ...scoreLines(record.checks),
  ];
}

/**
 * Picks the runs that `show` prints, and refuses what does not exist.
 * @param records - Every record of the results.
 * @param wanted - The case, and the subject label and rep when given.
 * @param wanted.caseId - The id of the case whose run is printed.
 * @param wanted.subject - The subject's label; absent for the first label of the results.
 * @param wanted.rep - The number of the run among the case's reps, counted from 1.
 * @param labels - The subject labels of the results, in order.
 * @returns The records of that case, subject and rep, one for each harness.
 * @throws {UsageError} For a case, subject or rep that the results do not hold; the message lists what they hold.
 */
function chosen(
  records: RunRecord[],
  wanted: { caseId: string; subject: string | undefined; rep: number },
  labels: string[],
): RunRecord[] {
  const ofCase = records.filter(({ caseId }) => caseId === wanted.caseId);
  if (ofCase.length === 0) {
    const ids = [...new Set(records.map(({ caseId }) => caseId))].sort();
    throw new UsageError(
      `no case "${clean(wanted.caseId)}" in the results; cases: ${clean(ids.join(", ")) || "none"}`,
    );
  }
  const subject = wanted.subject ?? labels[0];
  const ofSubject = ofCase.filter((record) => record.subject === subject);
  if (ofSubject.length === 0) {
    const held = [...new Set(ofCase.map((record) => record.subject))];
    throw new UsageError(
      `no subject "${clean(String(subject))}" for ${clean(wanted.caseId)}; subjects: ${clean(held.join(", "))}`,
    );
  }
  const found = ofSubject.filter(({ rep }) => rep === wanted.rep);
  if (found.length === 0) {
    const reps = [...new Set(ofSubject.map(({ rep }) => rep))].sort(
      (x, y) => x - y,
    );
    throw new UsageError(
      `no rep ${String(wanted.rep)} of ${clean(wanted.caseId)} for ${clean(String(subject))}; reps: ${reps.join(", ")}`,
    );
  }
  return found;
}

/**
 * The `show` command: prints what one run did, one line for each transcript event, and then what each check scored and
 * why. It only reads: it takes no lock, so it may run beside a command that is still writing.
 * @param options - The command line's options: `subject` (a label) and `rep`.
 * @param project - Where the command runs.
 * @param args - The output directory of an earlier command, and the case id.
 * @returns The exit code, always 0; a fault throws.
 * @throws {UsageError} When the directory holds no results, or the case, subject or rep does not exist in them.
 */
export function show(
  options: Options,
  project: Project,
  args: string[],
): number {
  const { results, dir } = readResultsFile(
    path.resolve(project.cwd, String(args[0])),
  );
  const labels = results.subjects.map(({ label }) => label);
  const records = chosen(
    results.records,
    {
      caseId: String(args[1]),
      subject: options.subject,
      rep: options.rep ?? DEFAULT_REP,
    },
    labels,
  );
  console.log(
    records
      .flatMap((record) => [
        `${clean(record.harness)} ${clean(record.caseId)} ${clean(record.subject)}, rep ${String(record.rep)}`,
        ...transcriptLines(record, dir),
        ...checkLines(record),
        "",
      ])
      .join("\n"),
  );
  return EXIT.ok;
}
