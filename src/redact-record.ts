import type { Case } from "./cases/cases.js";
import type { CaseMeta } from "./cases/case-meta.js";
import type { Loaded } from "./harnesses/shared.js";
import { redactFields } from "./redact-fields.js";
import type { Kept } from "./redact-fields.js";
import type { CheckResult, RunRecord } from "./run/run-plan.js";
import { KEPT_OF_A_CALL } from "./transcript.js";

const LOADED: Kept<Loaded> = {
  paths: true,
  skills: true,
  agents: true,
  rules: true,
  mcpServers: true,
  rawSkills: true,
  plugins: true,
};

// What a check is about, which the tables name it by. What it looks for is free text, which may quote a secret.
const CHECK: Kept<CheckResult> = {
  type: true,
  skill: true,
  anyOf: true,
  via: true,
  name: true,
  kind: true,
  path: true,
  event: true,
  options: true,
  probabilities: true,
  judgedBy: true,
};

const RECORD: Kept<RunRecord> = {
  harness: true,
  subject: true,
  options: true,
  caseId: true,
  model: true,
  inputHash: true,
  historyMode: true,
  stoppedBy: true,
  toolCalls: KEPT_OF_A_CALL,
  agentTokens: true,
  skillsLoaded: true,
  skillEvents: true,
  strippedLoaded: true,
  loaded: LOADED,
  userTurns: {
    kind: true,
    event: true,
    skipped: true,
    sessionId: true,
    loaded: LOADED,
  },
  transcriptFile: true,
  workspaceArchive: { path: true },
  // These are files of the subject. A file that the agent made is called what the agent wanted.
  subjectChanges: { modified: true, deleted: true },
  rules: true,
  checks: CHECK,
  preconditions: CHECK,
};

const META: Kept<CaseMeta> = {
  base: true,
  variant: true,
  tags: true,
  targets: true,
  kind: true,
  model: true,
  judgeModel: true,
};

/**
 * Takes the secrets out of a run's record: out of what the agent, the harness and the judge wrote.
 * @param record - What a run left, with its checks scored.
 * @returns A copy that may be kept and shown.
 */
export const redactRecord = (record: RunRecord): RunRecord =>
  redactFields(record, RECORD);

/**
 * Takes the secrets out of what the results keep of a case.
 * @param meta - From `metaOf`.
 * @returns A copy that may be kept.
 */
export const redactMeta = (meta: CaseMeta): CaseMeta =>
  redactFields(meta, META);

/**
 * Takes the secrets out of a case's checks, which a report shows.
 * @param caseDef - A case as loaded.
 * @returns A copy whose checks may be shown.
 */
export const redactCase = (caseDef: Case): Case => ({
  ...caseDef,
  checks: redactFields(caseDef.checks, CHECK),
  turns:
    caseDef.turns?.map((turn) => ({
      ...turn,
      checks: redactFields(turn.checks, CHECK),
    })) ?? null,
});
