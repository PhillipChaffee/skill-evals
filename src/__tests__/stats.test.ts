import { expect, test } from "vitest";
import {
  RESAMPLES,
  percentileBounds,
  bootstrapDelta,
  bootstrapSuite,
  mean,
  mulberry32,
  pooledSd,
  quantile,
  resampledDeltas,
  seedFor,
  verdict,
} from "../stats.js";

const A = [0.4, 0.5, 0.6, 0.5, 0.45, 0.55];
const SHIFT = 0.3;
const B = A.map((score) => score + SHIFT);
const WITHIN = "within noise";
const options = (seed: number) => ({ resamples: RESAMPLES, seed });

test("bootstrapDelta is reproducible for a seed and brackets a known shift", () => {
  const first = bootstrapDelta(A, B, options(7));
  expect(first).not.toBeNull();
  expect(bootstrapDelta(A, B, options(7))).toEqual(first);
  expect(bootstrapDelta(A, B, options(8))).not.toEqual(first);
  expect(first?.delta).toBeCloseTo(SHIFT, 10);
  expect(first?.low).toBeLessThan(SHIFT);
  expect(first?.high).toBeGreaterThan(SHIFT);
  // Six runs of a spread of about 0.07 cannot move the mean difference by half the shift.
  expect(first?.low).toBeGreaterThan(SHIFT / 2);
  expect(first?.high).toBeLessThan(SHIFT * 1.5);
});

test("bootstrapDelta has no answer when a side has no run", () => {
  expect(bootstrapDelta([], B, options(1))).toBeNull();
  expect(bootstrapDelta(A, [], options(1))).toBeNull();
});

test("runs that all agree are no proof of certainty: the interval has the width of a Wilson interval", () => {
  const ones = [1, 1, 1, 1, 1];
  const zeros = [0, 0, 0, 0, 0];
  const same = bootstrapDelta(ones, ones, options(1));
  // Five passes of five put the pass rate between 0.57 and 1, so the two sides may differ by 0.43 either way.
  expect(same?.delta).toBe(0);
  expect(same?.low).toBeCloseTo(-0.43, 2);
  expect(same?.high).toBeCloseTo(0.43, 2);
  const apart = bootstrapDelta(zeros, ones, options(1));
  expect(apart?.delta).toBe(1);
  expect(apart?.low).toBeCloseTo(0.39, 2);
  expect(apart?.high).toBe(1);
  // The side whose runs agree sets its margin beside the bootstrap of the other, whose runs do not.
  const mixed = bootstrapDelta([0, 1, 0, 1, 0], ones, options(1));
  expect(mixed?.low).toBeGreaterThan(0);
  expect(mixed?.low).toBeLessThan(0.2);
});

test("the margin follows the scale of the scores, and more runs narrow it", () => {
  const graded = bootstrapDelta(
    Array.from({ length: 5 }, () => 0.5),
    Array.from({ length: 5 }, () => 0.7),
    options(1),
  );
  expect(graded?.delta).toBeCloseTo(0.2, 10);
  expect(graded?.low).toBeCloseTo(0.2 * 0.39, 2);
  const width = (n: number): number => {
    const runs = Array.from({ length: n }, () => 1);
    const found = bootstrapDelta(runs, runs, options(1));
    return Number(found?.high) - Number(found?.low);
  };
  expect(width(20)).toBeLessThan(width(5) / 2);
  // Scores that differ by a hair are no scale to measure doubt on.
  const close = bootstrapDelta([0.5, 0.5], [0.51, 0.51], options(1));
  expect(Number(close?.high) - Number(close?.low)).toBeGreaterThan(0.05);
});

test("the suite bootstrap resamples within each case and weighs the case deltas", () => {
  expect(bootstrapSuite([], options(1))).toBeNull();
  const suite = bootstrapSuite(
    [
      { a: [0, 0], b: [1, 1], weight: 3 },
      { a: [1, 1], b: [1, 1], weight: 1 },
    ],
    options(1),
  );
  // (3 * 1 + 1 * 0) / 4, and a case never borrows runs from another.
  expect(suite?.delta).toBe(0.75);
  expect(suite?.low).toBeLessThan(0.75);
  expect(suite?.high).toBeGreaterThan(0.75);
  // Ten cases that each say the same leave less doubt than one.
  const agreeing = { a: [0, 0, 0, 0, 0], b: [1, 1, 1, 1, 1], weight: 1 };
  const many = bootstrapSuite(
    Array.from({ length: 10 }, () => agreeing),
    options(1),
  );
  expect(many?.low).toBeGreaterThan(0.8);
});

test("the interval never calls a difference that the plain bootstrap would not", () => {
  const sides = Array.from({ length: 6 }, (_, passes) =>
    Array.from({ length: 5 }, (_unused, at) => (at < passes ? 1 : 0)),
  );
  for (const a of sides) {
    for (const b of sides) {
      const found = bootstrapDelta(a, b, options(3));
      const plain = percentileBounds(
        resampledDeltas([{ a, b, weight: 1 }], options(3)),
      );
      expect(found?.low).toBeLessThanOrEqual(plain.low + 1e-9);
      expect(found?.high).toBeGreaterThanOrEqual(plain.high - 1e-9);
    }
  }
});

test("the generator is seeded, stays in [0, 1), and each name gets its own seed", () => {
  const first = mulberry32(5);
  const again = mulberry32(5);
  const drawn = Array.from({ length: 50 }, () => first());
  expect(Array.from({ length: 50 }, () => again())).toEqual(drawn);
  expect(drawn.every((value) => value >= 0 && value < 1)).toBe(true);
  expect(new Set(drawn).size).toBe(drawn.length);
  expect(seedFor(1, "a")).toBe(seedFor(1, "a"));
  expect(seedFor(1, "a")).not.toBe(seedFor(1, "b"));
  expect(seedFor(1, "a")).not.toBe(seedFor(2, "a"));
});

test("mean, pooled spread and quantile do the arithmetic the noise file relies on", () => {
  expect(mean([1, 2, 3])).toBe(2);
  // Two groups with sums of squares 2 and 16 over 1 + 3 degrees of freedom.
  expect(pooledSd([[1, 3], [0, 0, 4, 4], [9]])).toBeCloseTo(
    Math.sqrt(18 / 4),
    10,
  );
  expect(pooledSd([[1], []])).toBe(0);
  const sorted = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  expect(quantile(sorted, 0.95)).toBe(10);
  expect(quantile(sorted, 0.5)).toBe(5);
  expect(quantile(sorted, 0)).toBe(1);
});

test("a verdict is within noise when the interval holds 0 or the delta is inside the noise bound", () => {
  const clear = { low: 0.1, high: 0.3 };
  expect(verdict(0.2, clear, null)).toBe("helped");
  expect(verdict(-0.2, { low: -0.3, high: -0.1 }, null)).toBe("hurt");
  expect(verdict(0.2, { low: -0.1, high: 0.5 }, null)).toBe(WITHIN);
  expect(verdict(0, { low: 0, high: 0 }, null)).toBe(WITHIN);
  expect(verdict(0.2, clear, 0.2)).toBe(WITHIN);
  expect(verdict(0.2, clear, 0.19)).toBe("helped");
  expect(verdict(-0.2, { low: -0.3, high: -0.1 }, 0.25)).toBe(WITHIN);
});

test("the interval ends are the ranks floor(0.025 n) and n - 1 - that, whatever the float error", () => {
  const sorted = Array.from({ length: 2000 }, (_unused, rank) => rank);
  // 0.025 * 2000 is 50.00000000000004 in floating point; the ranks are 50 and 1949.
  expect(percentileBounds(sorted)).toEqual({ low: 50, high: 1949 });
  expect(
    percentileBounds(Array.from({ length: 1000 }, (_u, rank) => rank)),
  ).toEqual({ low: 25, high: 974 });
  expect(percentileBounds([4, 5])).toEqual({ low: 4, high: 5 });
});

test("an interval whose end is zero to within float error holds 0", () => {
  expect(verdict(0.2, { low: 1e-12, high: 0.3 }, null)).toBe(WITHIN);
  expect(verdict(-0.2, { low: -0.3, high: -1e-12 }, null)).toBe(WITHIN);
  expect(verdict(0.2, { low: 1e-6, high: 0.3 }, null)).toBe("helped");
});
