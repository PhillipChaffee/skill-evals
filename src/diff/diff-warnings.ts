import type { Results } from "../evaluate.js";

/**
 * Finds the cases whose hash differs between two sides.
 * @param a - The earlier side's hashes, by harness id and case id.
 * @param b - The later side's.
 * @returns `<harness> <case>` for each pair whose hash differs or is on one side only.
 */
function changedHashes(
  a: Record<string, Record<string, string>>,
  b: Record<string, Record<string, string>>,
): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(
    (harness) => {
      const ids = new Set([
        ...Object.keys(a[harness] ?? {}),
        ...Object.keys(b[harness] ?? {}),
      ]);
      return [...ids]
        .filter((id) => a[harness]?.[id] !== b[harness]?.[id])
        .map((id) => `${harness} ${id}`);
    },
  );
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
  const changed = changedHashes(metaA.caseHashes, metaB.caseHashes);
  if (changed.length > 0) {
    warnings.push(
      `the case changed (its hash differs) in: ${changed.join(", ")}`,
    );
  }
  return warnings;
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
