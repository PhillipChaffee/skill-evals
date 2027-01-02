/** How many times `limit` jobs of one group run before another group has its turn. */
const ROUNDS = 3;

/**
 * Orders jobs so that jobs of two groups are never in flight together, while every group advances at about the same pace.
 * @param jobs - The jobs, in the order to start them.
 * @param limit - The most jobs in flight at once.
 * @param groupOf - Names the group of a job.
 * @returns The jobs in turns, each of one group: a turn may start only when the one before has ended. With a limit of
 *   1 the order of `jobs` is kept.
 */
export function turnsOf<T>(
  jobs: T[],
  limit: number,
  groupOf: (job: T) => string,
): T[][] {
  const size = limit === 1 ? 1 : limit * ROUNDS;
  const turns: T[][] = [];
  let left = jobs;
  for (let [first] = left; first !== undefined; [first] = left) {
    const group = groupOf(first);
    const same = left.filter((job) => groupOf(job) === group);
    const turn = new Set(
      same.length === left.length ? same : same.slice(0, size),
    );
    turns.push([...turn]);
    left = left.filter((job) => !turn.has(job));
  }
  return turns;
}

/**
 * Runs jobs with at most `limit` in flight at once.
 * @param jobs - The jobs, each started by calling it.
 * @param limit - The most jobs in flight at once, a positive integer.
 * @param gate - Asked before each job starts. After it answers "stop", no new job starts and the jobs in flight finish.
 * @returns What each job resolved with, in the order of `jobs` whatever the order they finished in; a job that never
 *   started is undefined. When a job throws, no new job starts, and the first error is thrown once every job in flight
 *   has settled, so nothing is left running and every cleanup has run.
 */
export async function pool<T>(
  jobs: (() => Promise<T>)[],
  limit: number,
  gate: () => "go" | "stop",
): Promise<(T | undefined)[]> {
  const results = new Array<T | undefined>(jobs.length).fill(undefined);
  const errors: unknown[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (errors.length === 0 && next < jobs.length && gate() === "go") {
      const index = next++;
      try {
        results[index] = await (jobs[index] as () => Promise<T>)();
      } catch (error) {
        errors.push(error);
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, jobs.length) }, worker),
  );
  if (errors.length > 0) throw errors[0];
  return results;
}
