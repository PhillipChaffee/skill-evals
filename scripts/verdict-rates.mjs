#!/usr/bin/env node
// Prints how often the verdict and the delta bars are right and wrong, from the package's own statistics code.
// The docs quote this output. Run it from the root of a checkout: npm run build && node scripts/verdict-rates.mjs
import process from "node:process";

import { noiseOf } from "../dist/noise.js";
import {
  RESAMPLES,
  bootstrapSuite,
  mulberry32,
  seedFor,
  verdict,
} from "../dist/stats.js";

const SEED = 20270102;
const print = (text) => process.stdout.write(`${text}\n`);
const percent = (share) => `${(share * 100).toFixed(1)}%`;
const row = (cells) => `| ${cells.join(" | ")} |`;
const table = (title, head, rows) =>
  print(
    [
      "",
      title,
      "",
      row(head),
      row(head.map(() => "---")),
      ...rows.map(row),
    ].join("\n"),
  );

const chances = new Map();
/** The chance of each number of passes in n runs of a case that passes with chance p. */
const binomial = (n, p) => {
  const key = `${n} ${p}`;
  if (!chances.has(key)) {
    let ways = 1;
    chances.set(
      key,
      Array.from({ length: n + 1 }, (_, k) => {
        if (k > 0) ways = (ways * (n - k + 1)) / k;
        return ways * p ** k * (1 - p) ** (n - k);
      }),
    );
  }
  return chances.get(key);
};

const runs = (passes, n) =>
  Array.from({ length: n }, (_, at) => (at < passes ? 1 : 0));

const judged = (strata, name) => {
  const interval = bootstrapSuite(strata, {
    resamples: RESAMPLES,
    seed: seedFor(SEED, name),
  });
  return verdict(interval.delta, interval, null);
};

const verdicts = new Map();
const verdictOf = (a, b, n) => {
  const key = `${a} ${b} ${n}`;
  if (!verdicts.has(key)) {
    verdicts.set(
      key,
      judged([{ a: runs(a, n), b: runs(b, n), weight: 1 }], key),
    );
  }
  return verdicts.get(key);
};

/** Adds up the chance of every outcome of n runs a side that the test accepts: exact, not simulated. */
const chanceOf = (before, after, n, accepts) =>
  binomial(n, before).reduce(
    (sum, chanceA, a) =>
      sum +
      binomial(n, after).reduce(
        (part, chanceB, b) => part + (accepts(a, b) ? chanceA * chanceB : 0),
        0,
      ),
    0,
  );

const hurt = (n) => (a, b) => verdictOf(a, b, n) === "hurt";
const anyVerdict = (n) => (a, b) => verdictOf(a, b, n) !== "within noise";
const below = (bar, n) => (a, b) => (b - a) / n < bar - 1e-9;

const SIZES = [5, 10, 20];
const SAME = [0.99, 0.95, 0.9, 0.8, 0.5];
const DROPS = [
  [1, 0.8],
  [1, 0.6],
  [0.95, 0.5],
  [0.9, 0.2],
  [1, 0],
];

table(
  "A pass/fail case that gets worse: how often its verdict is `hurt`",
  ["True pass rate", ...SIZES.map((n) => `${n} reps`)],
  DROPS.map(([from, to]) => [
    `${from} to ${to}`,
    ...SIZES.map((n) => percent(chanceOf(from, to, n, hurt(n)))),
  ]),
);

table(
  "A pass/fail case that did not change: how often it still gets `helped` or `hurt`, and how often one of 10 such cases does",
  ["True pass rate", ...SIZES.flatMap((n) => [`${n} reps`, `one of 10`])],
  SAME.map((p) => [
    p,
    ...SIZES.flatMap((n) => {
      const one = chanceOf(p, p, n, anyVerdict(n));
      return [percent(one), percent(1 - (1 - one) ** 10)];
    }),
  ]),
);

const BARS = [
  [5, 0],
  [5, -0.2],
  [5, -0.4],
  [10, -0.2],
  [10, -0.3],
];
table(
  "How often a `minDelta` bar fails the command for one pass/fail case",
  ["True pass rate", ...BARS.map(([n, bar]) => `${bar}, ${n} reps`)],
  [...SAME.map((p) => [p, p]), ...DROPS].map(([from, to]) => [
    from === to ? `${from}, unchanged` : `${from} to ${to}`,
    ...BARS.map(([n, bar]) => percent(chanceOf(from, to, n, below(bar, n)))),
  ]),
);

const SCORES = [1, 0.8];
table(
  "How often a `minScore` bar fails the command for one pass/fail case at 5 reps",
  ["True pass rate", ...SCORES.map((bar) => `minScore ${bar}`)],
  [...SAME, 0.2].map((p) => [
    p,
    ...SCORES.map((bar) =>
      percent(
        binomial(5, p).reduce(
          (sum, chance, passes) => sum + (passes / 5 < bar - 1e-9 ? chance : 0),
          0,
        ),
      ),
    ),
  ]),
);

/** The bound that `calibrate` writes for a case that passed `a` and `b` times in its two sides of n runs. */
const boundOf = (a, b, n) => {
  const side = (subject, passes) =>
    runs(passes, n).map((score) => ({
      caseId: "c",
      subject,
      score,
      checks: [],
    }));
  const noise = noiseOf([...side("a", a), ...side("b", b)], {
    harness: "h",
    reps: n,
    seed: SEED,
    caseIds: ["c"],
    weights: {},
  });
  return noise.perCase.c.p95AbsDelta;
};
const FLAKY = 0.8;
const DROPPED = 0.2;
const outcomes = (n, before, after) =>
  binomial(n, before).flatMap((chanceA, a) =>
    binomial(n, after).map((chanceB, b) => ({
      a,
      b,
      chance: chanceA * chanceB,
    })),
  );
const sumOf = (list, value) =>
  list.reduce((sum, one) => sum + one.chance * value(one), 0);
table(
  `Calibrating a pass/fail case with a true pass rate of ${FLAKY}, and what the noise file does to a drop to ${DROPPED}`,
  ["Reps", "Mean bound", "Bound is 0", "`hurt` without it", "`hurt` with it"],
  SIZES.map((n) => {
    const bounds = outcomes(n, FLAKY, FLAKY).map(({ a, b, chance }) => ({
      chance,
      bound: boundOf(a, b, n),
    }));
    const drops = outcomes(n, FLAKY, DROPPED).filter(({ a, b }) =>
      hurt(n)(a, b),
    );
    return [
      n,
      sumOf(bounds, ({ bound }) => bound).toFixed(2),
      percent(sumOf(bounds, ({ bound }) => (bound < 1e-9 ? 1 : 0))),
      percent(sumOf(drops, () => 1)),
      percent(
        sumOf(drops, ({ a, b }) =>
          sumOf(bounds, ({ bound }) => (a / n - b / n > bound + 1e-9 ? 1 : 0)),
        ),
      ),
    ];
  }),
);

const TRIALS = 1000;
const next = mulberry32(SEED);
/** A judge's score: around 0.7 with a standard deviation of 0.1, from 0 to 1. */
const judgeScore = () => {
  const normal =
    Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  return Math.min(1, Math.max(0, 0.7 + 0.1 * normal));
};
const sideOf = (n) => Array.from({ length: n }, judgeScore);
const falseShare = (cases, n) => {
  let wrong = 0;
  for (let trial = 0; trial < TRIALS; trial++) {
    const strata = Array.from({ length: cases }, () => ({
      a: sideOf(n),
      b: sideOf(n),
      weight: 1,
    }));
    if (judged(strata, `${trial}`) !== "within noise") wrong += 1;
  }
  return percent(wrong / TRIALS);
};
table(
  `A judged 0-1 score that did not change, around 0.7 with a standard deviation of 0.1: how often it still gets \`helped\` or \`hurt\` (${TRIALS} trials)`,
  ["What the verdict is on", ...SIZES.map((n) => `${n} reps`)],
  [
    ["One case", ...SIZES.map((n) => falseShare(1, n))],
    ["A suite of 10 such cases", ...SIZES.map((n) => falseShare(10, n))],
  ],
);
