import { describeCheck } from "../checks/index.js";
import type { Results } from "../evaluate.js";
import { modelsRan } from "../models-ran.js";

/** The case hashes of one side, by harness id and case id. */
type Hashes = Record<string, Record<string, string>>;

/**
 * Lists the cases of one side.
 * @param mine - The side's hashes.
 * @param keep - Tells whether to list a case, from its hash and the other side's, which is undefined for a case that the
 *   other side lacks.
 * @param theirs - The other side's hashes.
 * @returns `<harness> <case>` for each case that is kept.
 */
const casesWhere = (
  mine: Hashes,
  keep: (hash: string, other: string | undefined) => boolean,
  theirs: Hashes,
): string[] =>
  Object.entries(mine).flatMap(([harness, cases]) =>
    Object.entries(cases)
      .filter(([id, hash]) => keep(hash, theirs[harness]?.[id]))
      .map(([id]) => `${harness} ${id}`),
  );

/**
 * Says how the cases of two results differ.
 * @param a - The earlier side's hashes.
 * @param b - The later side's.
 * @returns A line for the cases that changed, and one for the cases that only one side has; none when there are none.
 */
function caseWarnings(a: Hashes, b: Hashes): string[] {
  const alone = (_hash: string, other: string | undefined): boolean =>
    other === undefined;
  return [
    {
      text: "the case changed (its hash differs) in",
      ids: casesWhere(
        a,
        (hash, other) => other !== undefined && other !== hash,
        b,
      ),
    },
    { text: "cases only in A", ids: casesWhere(a, alone, b) },
    { text: "cases only in B", ids: casesWhere(b, alone, a) },
  ].flatMap(({ text, ids }) =>
    ids.length === 0 ? [] : [`${text}: ${ids.join(", ")}`],
  );
}

/**
 * Says which checks have a part in the scores of only one of two results, so that a score that moved because a check
 * stopped counting is not read as a change of the skill.
 * @param a - The earlier results.
 * @param b - The later results.
 * @returns One line for each side that leaves checks out which the other counts; none when both count the same.
 */
function countWarnings(a: Results, b: Results): string[] {
  const named = (results: Results, counted: boolean): Set<string> =>
    new Set(
      results.records.flatMap(({ harness, caseId, checks }) =>
        checks
          .filter((check) => (check.notCounted === undefined) === counted)
          .map((check) => `${harness} ${caseId} ${describeCheck(check)}`),
      ),
    );
  return [
    { name: "A", left: named(a, false), other: named(b, true) },
    { name: "B", left: named(b, false), other: named(a, true) },
  ].flatMap(({ name, left, other }) => {
    const only = [...left].filter((one) => other.has(one));
    return only.length === 0
      ? []
      : [
          `the scores of ${name} leave out checks that the other side counts, because one subject there could not be held to them: ${only.join("; ")}`,
        ];
  });
}

/**
 * Says what differs between the settings of two results.
 * @param a - The earlier results.
 * @param b - The later results.
 * @returns One line for each difference. The harness sets are compared sorted.
 */
export function warningsOf(a: Results, b: Results): string[] {
  const warnings: string[] = [];
  const { meta: metaA } = a;
  const { meta: metaB } = b;
  const ranA = modelsRan(a.records);
  for (const [harness, models] of modelsRan(b.records)) {
    const [from, to] = [ranA.get(harness) ?? [], models].map((one) =>
      [...one].sort().join(", "),
    );
    if (from && from !== to) {
      warnings.push(
        `${harness} ran on another model: A ${from}; B ${String(to)}`,
      );
    }
  }
  const setA = [...a.harnesses].sort();
  const setB = [...b.harnesses].sort();
  if (setA.join(",") !== setB.join(",")) {
    warnings.push(
      `the harnesses differ: A ${setA.join(", ")}; B ${setB.join(", ")}`,
    );
  }
  for (const kind of ["agent", "judge", "decision"] as const) {
    if (metaA.models[kind] !== metaB.models[kind]) {
      warnings.push(
        `the ${kind} model differs: A ${metaA.models[kind] ?? "unset"}; B ${metaB.models[kind] ?? "unset"}`,
      );
    }
  }
  if (metaA.toolVersion !== metaB.toolVersion) {
    warnings.push(
      `the tool version differs: A ${metaA.toolVersion}; B ${metaB.toolVersion}`,
    );
  }
  return [
    ...warnings,
    ...caseWarnings(metaA.caseHashes, metaB.caseHashes),
    ...countWarnings(a, b),
  ];
}

/**
 * Says what differs in the subjects that two results share by label: their options, and the revision of what they loaded.
 * @param a - The earlier results.
 * @param b - The later results.
 * @returns One line for each shared label whose options or revision differ, so that a `kit` run set against a
 *   `kit:hooks=off` run is not mistaken for a pair of the same subject.
 */
export function subjectWarnings(a: Results, b: Results): string[] {
  const revisionOf = (results: Results, label: string): string | undefined =>
    results.meta.subjects.find((one) => one.label === label)?.revision;
  const optionsOf = (results: Results, label: string): string =>
    results.subjects.find((one) => one.label === label)?.options ?? "";
  const shared = a.subjects
    .map((one) => one.label)
    .filter((label) => b.subjects.some((one) => one.label === label));
  return shared.flatMap((label) => {
    const [before, after] = [optionsOf(a, label), optionsOf(b, label)];
    const [from, to] = [revisionOf(a, label), revisionOf(b, label)];
    return [
      ...(before === after
        ? []
        : [
            `the options of subject ${label} differ: A ${before || "none"}; B ${after || "none"}`,
          ]),
      ...(from !== undefined && to !== undefined && from !== to
        ? [`the revision of subject ${label} differs: A ${from}; B ${to}`]
        : []),
    ];
  });
}

/**
 * Pairs the subject labels of two results.
 * @param a - The earlier results.
 * @param b - The later results.
 * @returns The labels both have, each compared with itself, and a warning for each label that only one has. When they
 *   share none, the bar subject of each (the last unless `--bar-subject` said another), with a warning.
 */
export function labelPairs(
  a: Results,
  b: Results,
): { pairs: { a: string; b: string }[]; warnings: string[] } {
  const labelsA = a.subjects.map((one) => one.label);
  const labelsB = b.subjects.map((one) => one.label);
  const common = labelsA.filter((label) => labelsB.includes(label));
  if (common.length === 0) {
    return {
      pairs: [{ a: a.barSubject, b: b.barSubject }],
      warnings: [
        `the two have no subject label in common, so A's ${a.barSubject} is compared with B's ${b.barSubject}`,
      ],
    };
  }
  const only = (name: string, mine: string[], theirs: string[]): string[] => {
    const alone = mine.filter((label) => !theirs.includes(label));
    return alone.length === 0
      ? []
      : [`the subject label ${alone.join(", ")} is only in ${name}`];
  };
  return {
    pairs: common.map((label) => ({ a: label, b: label })),
    warnings: [...only("A", labelsA, labelsB), ...only("B", labelsB, labelsA)],
  };
}
