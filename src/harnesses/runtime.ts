import { cursorRuntimeDescriptor } from "./cursor/index.js";
import type { HarnessRuntime } from "./override.js";

const RUNTIMES = new Map<string, HarnessRuntime>([
  ["cursor", cursorRuntimeDescriptor],
]);

/**
 * Looks up the internal runtime descriptor for a harness, if it uses one.
 * @param id - The harness id.
 * @returns The runtime descriptor, or undefined for conventional CLI harnesses.
 */
export const runtimeOf = (id: string): HarnessRuntime | undefined =>
  RUNTIMES.get(id);

/**
 * Returns the static actor evidence identity for a harness without resolving or importing peers.
 * @param id - The actor harness id.
 * @returns The runtime identity marker, or undefined for conventional CLI harnesses.
 */
export const actorIdentityOf = (id: string): string | undefined =>
  RUNTIMES.get(id)?.actorIdentity();

/**
 * Returns the static judge evidence identity for a harness without resolving or importing peers.
 * @param harness - The judge harness descriptor.
 * @param harness.id - The judge harness identifier.
 * @param harness.argvRevision - The invocation revision for cache keying.
 * @returns The judge identity marker, or undefined for conventional CLI harnesses.
 */
export const judgeIdentityOf = (harness: {
  id: string;
  argvRevision: number;
}): string | undefined => RUNTIMES.get(harness.id)?.judgeIdentity(harness);

/**
 * Validates subject and model prerequisites for a single probe run without launching the harness.
 * @param id - The harness id.
 * @param run - The probe subject and optional model.
 * @param run.subject - The subject being probed.
 * @param run.subject.kind - Whether the subject is a plugin, skill set, or none.
 * @param run.model - The model passed to `check`.
 * @returns Why the probe cannot start, or null when it can.
 */
export function probePreflightError(
  id: string,
  run: { subject: { kind: string }; model: string | undefined },
): string | null {
  const runtime = RUNTIMES.get(id);
  if (runtime === undefined) return null;
  if (run.subject.kind === "plugin" && runtime.pluginError !== undefined)
    return runtime.pluginError;
  return !run.model?.trim() && runtime.modelError !== undefined
    ? runtime.modelError
    : null;
}
