import { onTestFinished } from "vitest";
import type { Capability } from "../capabilities.js";
import claudeCode from "../harnesses/claude-code.js";
import { HARNESSES } from "../harnesses/index.js";
import type { Harness } from "../harnesses/shared.js";

/**
 * An adapter without some of its capabilities, and without the hooks that go with them, so that a test can show what a
 * case needs on a harness that lacks one.
 * @param harness - The adapter.
 * @param missing - The capabilities to drop.
 * @returns A copy of the adapter that declares none of them.
 */
export function lacking(harness: Harness, ...missing: Capability[]): Harness {
  const derived: Harness = {
    ...harness,
    capabilities: new Set(
      [...harness.capabilities].filter((has) => !missing.includes(has)),
    ),
  };
  if (missing.includes("userInvoke")) delete derived.userInvocation;
  if (missing.includes("historyNative")) delete derived.installHistory;
  if (missing.includes("sessionStore")) delete derived.installSessions;
  return derived;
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
