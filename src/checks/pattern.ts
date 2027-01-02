import vm from "node:vm";
import { Worker } from "node:worker_threads";
import { MS_PER_SECOND } from "../seconds.js";

/** How long the patterns of one check may run in the worker thread before the check is unscored. */
const MATCH_BUDGET_MS = 10_000;
// How long the patterns of one check may hold the main thread, which the other runs and the signal handlers share. The
// tests that do not fit go to the worker.
const MAIN_THREAD_MS = 100;
const BYTES_PER_KB = 1024;
const SHOWN_SOURCE = 80;

let budgetMs = MATCH_BUDGET_MS;

/**
 * Sets how long the patterns of one check may run in the worker. Internal: a test sets a short budget so that it is fast.
 * @param ms - The budget in milliseconds; absent restores `MATCH_BUDGET_MS`.
 */
export function setMatchBudget(ms: number = MATCH_BUDGET_MS): void {
  budgetMs = ms;
}

/** A pattern that took longer than the budget. The check that tested it has no score. */
export class OverBudget extends Error {
  override name = "OverBudget";
}

/** One pattern and one text it was asked to test. */
interface Pair {
  expression: RegExp;
  text: string;
}

const keyOf = ({ expression }: Pair): string => String(expression);

/** What the passes of a rule know so far. */
interface Passes {
  /** Each pattern, as text, to each text it tested, to whether it matched. */
  known: Map<string, Map<string, boolean>>;
  /** What has to be answered before the next pass. */
  pending: Pair[];
}

// The passes of the rule that runs now. A rule is synchronous, so no other rule runs while it is set.
let current: Passes | null = null;

/**
 * Keeps the answer to a pair.
 * @param known - The answers so far; changed in place.
 * @param pair - What was tested.
 * @param answer - Whether the pattern matched the text.
 */
function keep(known: Passes["known"], pair: Pair, answer: boolean): void {
  const key = keyOf(pair);
  const texts = known.get(key) ?? new Map<string, boolean>();
  texts.set(pair.text, answer);
  known.set(key, texts);
}

/**
 * Says which pattern ran out of time, and on what.
 * @param pair - What was being tested.
 * @param pair.expression - The pattern.
 * @param pair.text - What it was tested against.
 * @param texts - How many texts were to be tested in the same time.
 * @returns The error.
 */
function overBudget({ expression, text }: Pair, texts: number): OverBudget {
  const shown = String(expression);
  const pattern =
    shown.length > SHOWN_SOURCE ? `${shown.slice(0, SHOWN_SOURCE)}...` : shown;
  const bytes = Buffer.byteLength(text);
  const size =
    bytes < BYTES_PER_KB
      ? `${String(bytes)} bytes`
      : `${String(Math.ceil(bytes / BYTES_PER_KB))} KB`;
  const on = texts === 1 ? size : `${String(texts)} texts`;
  return new OverBudget(
    `the pattern ${pattern} took longer than ${String(budgetMs / MS_PER_SECOND)} s on ${on}`,
  );
}

// `vm` is the only way to stop a regular expression on its own thread. Each call costs 0.1 ms and more, so the tests of
// a pass share one.
const room = vm.createContext({});
const TEST = new vm.Script(`while (answers.length < pairs.length) {
  const { expression, text } = pairs[answers.length];
  expression.lastIndex = 0;
  answers.push(expression.test(text));
}`);

/**
 * Tests pairs on this thread, for a limited time.
 * @param pairs - What to test, in order.
 * @param ms - The most milliseconds they may take.
 * @returns Whether each pattern matched its text, in order, for as many pairs as the time allowed.
 */
function testHere(pairs: Pair[], ms: number): boolean[] {
  const answers: boolean[] = [];
  Object.assign(room, { pairs, answers });
  try {
    TEST.runInContext(room, { timeout: Math.max(1, Math.ceil(ms)) });
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code !== "ERR_SCRIPT_EXECUTION_TIMEOUT"
    ) {
      throw error;
    }
  } finally {
    Object.assign(room, { pairs: [], answers: [] });
  }
  return answers;
}

/**
 * Tells whether the time of a pattern is bounded by its length times the text's, so that no test of it is slow.
 * @param source - The source of a regular expression.
 * @returns True when it has no group and no quantifier.
 */
const isPlain = (source: string): boolean =>
  !/[(*+?{]/.test(source.replaceAll(/\\./gs, ""));

/** The regular expression of a check. No test of it can hold the main thread for long. */
export interface Pattern {
  /**
   * Tests a text from its start, whatever the flags.
   * @param text - What the pattern is tested against.
   * @returns Whether it matches. During a pass of `budgeted`, false for a test that is not answered yet.
   * @throws {OverBudget} When the test takes longer than the budget outside `budgeted`.
   */
  test: (text: string) => boolean;
}

/**
 * Compiles a pattern of a check.
 * @param source - The source of a regular expression.
 * @param flags - Its flags; none when absent.
 * @returns The pattern.
 * @throws {SyntaxError} When the source or the flags are not valid.
 */
export function regex(source: string, flags = ""): Pattern {
  const expression = new RegExp(source, flags);
  const plain = isPlain(source);
  return {
    test: (text) => {
      if (plain) {
        expression.lastIndex = 0;
        return expression.test(text);
      }
      const pair = { expression, text };
      if (current === null) {
        const [answer] = testHere([pair], budgetMs);
        if (answer === undefined) throw overBudget(pair, 1);
        return answer;
      }
      const found = current.known.get(keyOf(pair))?.get(text);
      if (found === undefined) current.pending.push(pair);
      return found ?? false;
    },
  };
}

// Runs in the worker: tests each pair in order and posts each answer as soon as it has it.
const WORKER = `const { parentPort, workerData } = require("node:worker_threads");
for (const { expression, text } of workerData) {
  expression.lastIndex = 0;
  parentPort.postMessage(expression.test(text));
}`;

/**
 * Tests pairs of a pattern and a text in a worker thread, all within the budget.
 * @param pairs - What to test, in order.
 * @returns Whether each pattern matched its text, in order.
 * @throws {OverBudget} When the pairs take longer than the budget; the worker is stopped.
 * @throws {Error} When the worker fails, as a pattern that overflows the stack does.
 */
function inWorker(pairs: Pair[]): Promise<boolean[]> {
  return new Promise((resolve, reject) => {
    const answers: boolean[] = [];
    const worker = new Worker(WORKER, { eval: true, workerData: pairs });
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(overBudget(pairs[answers.length] as Pair, pairs.length));
    }, budgetMs);
    worker.on("message", (answer: boolean) => {
      answers.push(answer);
      if (answers.length < pairs.length) return;
      clearTimeout(timer);
      void worker.terminate();
      resolve(answers);
    });
    worker.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

/**
 * Runs a synchronous rule so that its patterns cannot block the event loop. A test whose answer is not known is
 * answered false and recorded. The recorded tests are made on this thread while `MAIN_THREAD_MS` lasts, and the rest in
 * the worker; the rule then runs again with every answer so far, until a pass asks nothing new. Each pass that asks adds
 * pairs the last did not know, of which a rule has finitely many.
 * @param rule - The rule, which may return a promise; only its synchronous part is passed over.
 * @returns What the last pass of the rule returned.
 * @throws {OverBudget} When the patterns take longer than the budget.
 */
export async function budgeted<T>(rule: () => T): Promise<Awaited<T>> {
  const passes: Passes = { known: new Map(), pending: [] };
  let leftMs = MAIN_THREAD_MS;
  for (;;) {
    current = passes;
    let result: { value: T } | null = null;
    try {
      result = { value: rule() };
    } catch (error) {
      // A rule that a false answer made throw runs again with the true one.
      if (passes.pending.length === 0) throw error;
    } finally {
      current = null;
    }
    const asked = passes.pending;
    if (result !== null && asked.length === 0) return await result.value;
    const started = performance.now();
    const here = leftMs > 0 ? testHere(asked, leftMs) : [];
    leftMs -= performance.now() - started;
    const rest = asked.slice(here.length);
    const answers = rest.length > 0 ? here.concat(await inWorker(rest)) : here;
    asked.forEach((pair, at) => {
      keep(passes.known, pair, answers[at] === true);
    });
    passes.pending = [];
  }
}
