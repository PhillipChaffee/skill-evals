import type { Answered } from "./attempts.js";
import { ProviderError, askUntil } from "./attempts.js";
import type { DecisionCheck } from "./checks/index.js";
import type { Tokens } from "./harnesses/shared.js";
import type { Seen } from "./judge/judge-render.js";
import { fenced } from "./judge/fence.js";
import { messageOf } from "./scope.js";

// A provider may round each probability before it sends it; the published runtime keeps 6 decimals.
const ROUNDING_STEP = 1e-6;
// Rounding moves a number by half a step at most.
const WORST_ROUNDING = 0.5;
// Float error in a sum of a few numbers near 1, far below one rounding step.
const FLOAT_ERROR = 1e-9;

/**
 * Says how far from 1 the probabilities of the allowed answers may add up.
 * @param count - The number of allowed answers.
 * @returns What rounding alone can explain: half a rounding step for each answer, and float error. It grows with the
 *   count because three honest probabilities can add up to 0.999999 or 1.000001. It stays far below any probability
 *   a model keeps back on purpose, for example for an "I don't know" answer, so such a reply is still rejected.
 */
const sumTolerance = (count: number): number =>
  count * WORST_ROUNDING * ROUNDING_STEP + FLOAT_ERROR;

/** One question to a decision model: a yes or no question, or a choice among named options. */
export type DecisionQuestion =
  | { kind: "yes_no"; question: string }
  | { kind: "choice"; question: string; options: string[] };

/** What to decide: the material every question is about, and the questions by name. */
export interface DecisionRequest {
  state: string;
  questions: Record<string, DecisionQuestion>;
}

/** What a decision model returned for one request. A number the provider does not report is null. */
export interface DecisionReply {
  /**
   * Question name, then answer, then probability. A yes or no question has the answers "yes" and "no". The values
   * come from outside this program, so they are not trusted to be numbers until `expectedValue` has read them.
   */
  probabilities: Record<string, Record<string, unknown> | undefined>;
  tokens: Tokens | null;
  costUsd: number | null;
}

/** A model that generates no text: it returns a probability for each allowed answer of each question. */
export interface DecisionModel {
  /** Rejects when the request fails or the provider's reply cannot be read. */
  decide: (request: DecisionRequest) => Promise<DecisionReply>;
}

/** A decision model that is ready to call, and the environment variable that holds its key, which no harness may see. */
export interface DecisionService {
  model: DecisionModel;
  secret: string;
}

/** What one request to the decision model cost. */
export interface DecisionCall {
  durationMs: number;
  tokens: Tokens | null;
  costUsd: number | null;
}

/** What a decision check gets from one run. */
export interface DecisionResult {
  /** Null when the model gave no usable probabilities. */
  score: number | null;
  /** The probability of each allowed answer, as the model returned it. */
  probabilities?: Record<string, number>;
  /** Why there is no score. */
  reason?: string;
}

/**
 * Says what each answer of a decision check is worth.
 * @param check - A decision check.
 * @returns Its `options`; for a yes or no question, 1 for the expected answer and 0 for the other one.
 */
const answerValues = (check: DecisionCheck): Record<string, number> =>
  check.options ?? {
    yes: Number(check.expect === "yes"),
    no: Number(check.expect === "no"),
  };

/**
 * Writes what the decision model reads.
 * @param task - The prompt the agent got.
 * @param answer - The agent's final message.
 * @param seen - What else it sees; absent for the final answer only, which is what 0.0.1 sent.
 * @returns The parts, delimited, and nothing that says where the answer came from.
 */
function decisionState(task: string, answer: string, seen?: Seen): string {
  // A blank line comes before each part after the task, which is the state 0.0.1 sent.
  return fenced({
    task,
    answer: seen?.final === false ? undefined : answer,
    transcript: seen?.transcript,
    files: seen?.files,
  })
    .map((lines) => lines.join("\n"))
    .join("\n\n");
}

/**
 * Scores one decision check from the probabilities of its answers.
 * @param values - What each allowed answer is worth.
 * @param returned - What the model returned for the question.
 * @returns The expected value, which is the sum of probability times value, and the probabilities it was computed from.
 * @throws {Error} When an allowed answer has no probability, a probability is not a number from 0 to 1, or the
 *   probabilities of the allowed answers do not add up to 1 within what rounding explains. Nothing is filled in or
 *   scaled.
 */
function expectedValue(
  values: Record<string, number>,
  returned: Record<string, unknown> | undefined,
): { score: number; probabilities: Record<string, number> } {
  if (!returned) throw new Error("it returned no probabilities for a question");
  const probabilities: Record<string, number> = {};
  let sum = 0;
  let score = 0;
  for (const [answer, value] of Object.entries(values)) {
    const probability = Object.hasOwn(returned, answer)
      ? returned[answer]
      : undefined;
    if (
      typeof probability !== "number" ||
      !(probability >= 0 && probability <= 1)
    ) {
      throw new Error(
        `the probability of "${answer}" must be a number from 0 to 1, got ${JSON.stringify(probability)}`,
      );
    }
    probabilities[answer] = probability;
    sum += probability;
    score += probability * value;
  }
  if (Math.abs(sum - 1) > sumTolerance(Object.keys(values).length)) {
    throw new Error(
      `the probabilities of ${Object.keys(values).join(", ")} add up to ${String(sum)}, not 1`,
    );
  }
  // No probability is below 0 and no value is outside 0 to 1, so the score is from 0 to the sum, and the sum may
  // pass 1 by the tolerance above.
  return { score: Math.min(score, 1), probabilities };
}

/** One request and what came back. */
interface Attempt extends Answered {
  probabilities: DecisionReply["probabilities"];
  call: DecisionCall;
}

/**
 * Sends one request and times it.
 * @param model - The decision model.
 * @param request - The state and the questions.
 * @returns The probabilities, or why there are none, and what the request cost. A failed request reports no tokens.
 */
async function attempt(
  model: DecisionModel,
  request: DecisionRequest,
): Promise<Attempt> {
  const started = Date.now();
  try {
    const reply = await model.decide(request);
    const { tokens, costUsd, probabilities } = reply;
    return {
      error: null,
      probabilities,
      call: { durationMs: Date.now() - started, tokens, costUsd },
    };
  } catch (error) {
    const call = {
      durationMs: Date.now() - started,
      tokens: null,
      costUsd: null,
    };
    return {
      error: messageOf(error),
      probabilities: {},
      call,
      ...(error instanceof ProviderError
        ? { rejected: error.rejected, busy: error.busy }
        : {}),
    };
  }
}

/**
 * Scores every decision check of one run with one request, sent again as `askUntil` says when the answer is unusable.
 * @param model - The decision model.
 * @param run - What to decide about.
 * @param run.task - The prompt the agent got.
 * @param run.answer - The agent's final message.
 * @param run.checks - The decision checks of the case; each becomes one question of the request.
 * @param run.seen - What the model sees besides the task; absent for the final answer only.
 * @returns One result for each check, in order, what every request cost, and, when the provider would reject every other
 *   request too, why. Without a usable answer no check has a score: one question without usable probabilities fails
 *   the whole request.
 */
export async function decide(
  model: DecisionModel,
  run: {
    task: string;
    answer: string;
    checks: DecisionCheck[];
    seen?: Seen;
  },
): Promise<{
  results: DecisionResult[];
  calls: DecisionCall[];
  rejected: string | null;
}> {
  const names = run.checks.map((_, index) => `q${String(index + 1)}`);
  const request = {
    state: decisionState(run.task, run.answer, run.seen),
    questions: Object.fromEntries(
      run.checks.map(
        ({ question, options }, index): [string, DecisionQuestion] => [
          String(names[index]),
          options
            ? { kind: "choice", question, options: Object.keys(options) }
            : { kind: "yes_no", question },
        ],
      ),
    ),
  };
  const { replies, result, failure } = await askUntil(
    () => attempt(model, request),
    ({ probabilities }) =>
      run.checks.map((check, index) =>
        expectedValue(answerValues(check), probabilities[String(names[index])]),
      ),
  );
  const reason = `the decision model gave no usable answer: ${failure}`;
  return {
    results: result ?? run.checks.map(() => ({ score: null, reason })),
    calls: replies.map(({ call }) => call),
    rejected: replies.at(-1)?.rejected ? failure : null,
  };
}
