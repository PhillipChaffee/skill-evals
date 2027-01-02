import type { RunRecord } from "./run.js";
import type { RunPlan } from "./run-plan.js";
import type { AgentCost } from "../harnesses/shared.js";
import { NOT_REPORTED } from "../harnesses/shared.js";
import { limitFields } from "./run-limits.js";
import { allChecks } from "../cases/case-checks.js";
import { seenFields } from "./run-seen.js";

/**
 * Makes the record of a run that broke while it was being scored, so that one bad run never ends the suite.
 * @param plan - The run.
 * @param message - What went wrong.
 * @param cost - What is known of its agent's cost.
 * @returns An invalid record: it has an error and no score, and its checks are not scored.
 */
export function failedRecord(
  plan: RunPlan,
  message: string,
  cost: AgentCost,
): RunRecord {
  const { harness, subject, caseDef, rep } = plan;
  const none = { created: [], modified: [], deleted: [] };
  return {
    harness: harness.id,
    subject: subject.label,
    caseId: caseDef.id,
    rep,
    ok: false,
    error: `the run could not be scored: ${message}`,
    finalText: "",
    toolCalls: [],
    skillsLoaded: [],
    skillEvents: [],
    transcriptFile: null,
    ...seenFields(plan),
    ...limitFields(harness, caseDef),
    subjectLoaded: null,
    loaded: NOT_REPORTED,
    isolated: plan.isolated ?? false,
    unexpected: [],
    reportMissing: false,
    judgeProblem: null,
    subjectMutated: false,
    subjectChanges: null,
    changedFiles: none,
    checks: allChecks(caseDef).map((check) => ({
      ...check,
      score: null,
      reason: "not scored, because the run is invalid",
    })),
    score: null,
    judge: null,
    decision: null,
    durationMs: 0,
    tokens: null,
    agentTokens: null,
    model: null,
    ...cost,
  };
}
