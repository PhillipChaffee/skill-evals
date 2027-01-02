import { evalsOf } from "./plant.js";
import type { Sandbox } from "./sandbox.js";

/** The entry 1 of the agentskills guide, whose prompt names its file under another folder than `files` does. */
export const SALES = {
  id: 1,
  prompt:
    "I have a CSV of monthly sales data in data/sales_2025.csv. Can you find the top 3 months by revenue and make a bar chart?",
  expected_output:
    "A bar chart image showing the top 3 months by revenue, with labeled axes and values.",
  files: ["evals/files/sales_2025.csv"],
};
export const ASSERTIONS = [
  "The chart shows exactly 3 months",
  "Both axes are labeled",
];
/** What the input file of `SALES` holds. */
export const CSV = "month,revenue\njan,10\n";

/**
 * Writes a skill `csv` whose only cases are in an `evals.json`, with the input file of `SALES`.
 * @param box - Where to write it.
 * @param entries - The `evals` list.
 * @param more - Other keys of the file.
 * @returns The skill's `evals/` folder.
 */
export function plantEvals(
  box: Sandbox,
  entries: unknown[],
  more: Record<string, unknown> = { skill_name: "csv" },
): string {
  const evals = evalsOf(box, "csv");
  box.write("csv/evals/evals.json", { ...more, evals: entries });
  box.write("csv/evals/files/sales_2025.csv", CSV);
  return evals;
}
