import type { Stratum } from "./stats.js";

// The 97.5% point of the normal distribution, which leaves the tails of a 95% interval.
const Z = 1.959963984540054;
// Runs of a case whose scores all lie this close say little about its scale, so the range is taken to be this wide.
const LEAST_RANGE = 0.1;
// Absorbs float error, so that equal scores that were summed in another order are equal.
const EPSILON = 1e-9;
const SQUARE = 2;
const HALVES = 2;

/** How far an interval reaches from its delta, each way. */
interface Reach {
  below: number;
  above: number;
}

/**
 * Takes the Wilson 95% interval of a mean on a scale from 0 to 1.
 * @param mean - The mean: the share of passing runs, when each run scores 0 or 1.
 * @param n - The number of runs.
 * @returns The ends of the interval. All five of five runs give 0.57 to 1.
 */
function wilson(mean: number, n: number): { low: number; high: number } {
  const z2 = Z * Z;
  const centre = (mean + z2 / (n + n)) / (1 + z2 / n);
  const half =
    (Z / (1 + z2 / n)) *
    Math.sqrt((mean * (1 - mean)) / n + z2 / (n + n) / (n + n));
  return { low: centre - half, high: centre + half };
}

/**
 * Finds the scale that the scores of a case lie on.
 * @param scores - Every run score of the case, of both sides.
 * @returns The range of the scores, at least `LEAST_RANGE` wide; 0 to 1 when every score is the same, because then the
 *   runs say nothing about the scale.
 */
function scaleOf(scores: number[]): { from: number; width: number } {
  const from = Math.min(...scores);
  const width = Math.max(...scores) - from;
  if (width === 0) return { from: 0, width: 1 };
  return width >= LEAST_RANGE
    ? { from, width }
    : { from: from - (LEAST_RANGE - width) / HALVES, width: LEAST_RANGE };
}

/**
 * Measures the doubt that a bootstrap cannot see. Resampling runs that all scored the same gives that score each time,
 * as if it were certain, though five passes of five are likely enough for a subject that passes nine times of ten.
 * @param strata - The cases, each with its runs.
 * @returns For each side of a case whose runs all agree, the reach of its Wilson interval, weighted as the case is in the
 *   suite delta; independent parts add up as squares; 0 both ways when each side has runs that differ.
 */
export function flatReach(strata: Stratum[]): Reach {
  const total = strata.reduce((sum, { weight }) => sum + weight, 0);
  const reach = { below: 0, above: 0 };
  for (const { a, b, weight } of strata) {
    const { from, width } = scaleOf([...a, ...b]);
    for (const [runs, isB] of [
      [a, false],
      [b, true],
    ] as const) {
      const [first = 0] = runs;
      if (runs.some((score) => Math.abs(score - first) > EPSILON)) continue;
      const at = (first - from) / width;
      const { low, high } = wilson(at, runs.length);
      const share = (weight / total) * width;
      const down = Math.pow(share * (at - low), SQUARE);
      const up = Math.pow(share * (high - at), SQUARE);
      // A lower mean of A makes the delta larger.
      reach.below += isB ? down : up;
      reach.above += isB ? up : down;
    }
  }
  return { below: Math.sqrt(reach.below), above: Math.sqrt(reach.above) };
}
