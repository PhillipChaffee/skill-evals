import { onTestFinished } from "vitest";
import type { Capability } from "../capabilities.js";
import claudeCode from "../harnesses/claude-code/index.js";
import { HARNESSES } from "../harnesses/index.js";
import type { Harness } from "../harnesses/shared.js";

/** A member of `Harness` that an adapter may leave out. */
type OptionalMember = {
  [K in keyof Harness]-?: object extends Pick<Harness, K> ? K : never;
}[keyof Harness];

/**
 * The members that an adapter must have to do what each capability promises. The capability alone decides which cases
 * run on a harness, so without one of them such a case runs and the member's step silently does not happen or makes the
 * run invalid. A member without its capability is allowed: an adapter may carry one before the CLI confirms it.
 */
export const CAPABILITY_MEMBERS: Partial<
  Record<Capability, readonly OptionalMember[]>
> = {
  userInvoke: ["userInvocation"],
  turnGrouping: ["countTurns"],
  isolated: ["isolation"],
  rules: ["rulesTargets", "installRules"],
  mcp: ["registerMcp"],
  historyNative: ["installHistory"],
  sessionStore: ["installSessions"],
};

/**
 * An adapter without some of its capabilities, and without the hooks that go with them, so that a test can show what a
 * case needs on a harness that lacks one.
 * @param harness - The adapter.
 * @param missing - The capabilities to drop.
 * @returns A copy of the adapter that declares none of them.
 */
export function lacking(harness: Harness, ...missing: Capability[]): Harness {
  const dropped = new Set<string>(
    missing.flatMap((capability) => CAPABILITY_MEMBERS[capability] ?? []),
  );
  const kept = Object.entries(harness).filter(([key]) => !dropped.has(key));
  return {
    ...(Object.fromEntries(kept) as Harness),
    capabilities: new Set(
      [...harness.capabilities].filter((has) => !missing.includes(has)),
    ),
  };
}

/**
 * Puts Claude Code without some of its capabilities in its place in the list of harnesses until the test ends, so that
 * the command line runs it.
 * @param missing - The capabilities to drop.
 */
export function installLacking(...missing: Capability[]): void {
  const place = HARNESSES.findIndex(({ id }) => id === claudeCode.id);
  const before = HARNESSES[place] as Harness;
  HARNESSES[place] = lacking(claudeCode, ...missing);
  onTestFinished(() => {
    HARNESSES[place] = before;
  });
}

/**
 * Claude Code as a version that offers `AskUserQuestion` in print mode would be. 2.1.335 does not, so the real adapter
 * does not declare `askUser`; the question and reply machinery is tested through this one.
 */
const asking: Harness = {
  ...claudeCode,
  capabilities: new Set([...claudeCode.capabilities, "askUser"]),
};

/** Puts {@link asking} in place of Claude Code in `HARNESSES` until the test ends. */
export function installAsking(): void {
  const place = HARNESSES.findIndex(({ id }) => id === claudeCode.id);
  const before = HARNESSES[place] as Harness;
  HARNESSES[place] = asking;
  onTestFinished(() => {
    HARNESSES[place] = before;
  });
}
