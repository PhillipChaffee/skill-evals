import type { Outcome, TurnSlice } from "../checks/index.js";
import type { Parsed } from "../harnesses/shared.js";
import type { Snapshot } from "../snapshot.js";
import type { SessionResult } from "../session/session.js";
import { diffSnapshots, snapshot, unlistedIn } from "../snapshot.js";

/**
 * Hashes the workspace and the home as the run left them, and compares them with the seeds.
 * A directory that the agent deleted is an empty snapshot, so every seeded file in it reads as deleted.
 * @param ran - What the session produced, while its directories still exist.
 * @returns The file fields of an outcome: both directories, both seeds, and what changed in each.
 */
export function fileState(
  ran: Pick<SessionResult, "workspace" | "seed" | "home" | "homeSeed"> &
    Partial<Pick<SessionResult, "canaryChanges">>,
): Required<
  Pick<
    Outcome,
    | "canaryChanges"
    | "workspace"
    | "seed"
    | "changed"
    | "unlisted"
    | "home"
    | "homeSeed"
    | "homeChanged"
    | "homeUnlisted"
  >
> {
  const { workspace, seed, home, homeSeed } = ran;
  const after = snapshot(workspace);
  const homeAfter = snapshot(home);
  const both = (before: Snapshot, later: Snapshot): string[] => [
    ...new Set([...unlistedIn(before), ...unlistedIn(later)]),
  ];
  return {
    canaryChanges: ran.canaryChanges ?? null,
    workspace,
    seed,
    changed: diffSnapshots(seed, after),
    unlisted: both(seed, after),
    home,
    homeSeed,
    homeChanged: diffSnapshots(homeSeed, homeAfter),
    homeUnlisted: both(homeSeed, homeAfter),
  };
}

/** What the agent said, as a parse has it. */
type Said = Pick<
  Parsed,
  "finalText" | "toolCalls" | "transcript" | "loaded" | "askedUser"
>;

/** The rest of an outcome, every field required: what the run left, and how its checks read it. */
type Left = Required<
  Omit<Outcome, keyof Said | "turn" | "turns" | "preQuestion">
> & {
  /** One slice for each turn of a case with `turns`; undefined for a single prompt. */
  turns: TurnSlice[] | undefined;
  /** True for a record made before the question kind. */
  preQuestion: boolean;
};

/**
 * Puts together what the checks of a run observe, for a live run and for a stored one. Each field that the outcome may
 * leave out is a required part here, so neither caller can forget one.
 * @param said - What the agent said: a live run's parse, every field of which comes along, or what a record kept.
 * @param left - What the run left, and how its checks read it.
 * @returns What the checks of the run read.
 */
export function outcomeOf(said: Said, left: Left): Outcome {
  const { turns, preQuestion, ...rest } = left;
  return {
    ...said,
    ...(preQuestion && { preQuestion }),
    ...(turns && { turns }),
    ...rest,
  };
}
