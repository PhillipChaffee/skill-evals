import fs from "node:fs";
import path from "node:path";
import type { Confinement } from "../os-sandbox.js";
import { leaves } from "../paths.js";
import {
  CURSOR_JUDGE_MODEL_ERROR,
  CURSOR_MODEL_ERROR,
  CURSOR_PLUGIN_ERROR,
  CURSOR_REQUIREMENTS,
  cursorIdentity,
  cursorJudgeIdentity,
  cursorRuntime,
} from "./cursor-runtime.js";
import { overrideVar } from "./override.js";

/** Internal runtime descriptor for harnesses backed by a local SDK instead of a standalone CLI binary. */
export interface HarnessRuntime {
  locate: (
    override: string | undefined,
    resolveBin: (bin: string) => string | null,
  ) => string | null;
  installation: (harness: { id: string }) => string;
  version: () => string | null;
  actorIdentity: () => string | undefined;
  judgeIdentity: (harness: {
    id: string;
    argvRevision: number;
  }) => string | undefined;
  modelError?: string;
  judgeModelError?: string;
  pluginError?: string;
  diagnoseSandboxFailure?: (
    args: readonly string[],
    sandbox: Confinement,
    stderr: string,
  ) => string | null;
}

const within = (child: string, parent: string): boolean =>
  !leaves(path.relative(parent, child));

/**
 * Resolves a worker path or its nearest real parent so source-mode checks still match sandbox masks.
 * @param target - The worker path passed to Node.
 * @returns The real path when readable, or the real parent joined with the basename.
 */
function realWorkerPath(target: string): string {
  try {
    return fs.realpathSync.native(target);
  } catch {
    try {
      return path.join(
        fs.realpathSync.native(path.dirname(target)),
        path.basename(target),
      );
    } catch {
      return path.resolve(target);
    }
  }
}

/**
 * Checks whether a worker path is hidden by bubblewrap masks and not bound back.
 * @param worker - The worker file passed to Node.
 * @param sandbox - The active confinement.
 * @returns Whether bubblewrap hides the worker file from the sandboxed Node process.
 */
function hiddenInBwrap(worker: string, sandbox: Confinement): boolean {
  if (sandbox.backend !== "bwrap") return false;
  const real = realWorkerPath(worker);
  return (
    (sandbox.masked ?? []).some((dir) => within(real, dir)) &&
    !(sandbox.exposed ?? []).some((dir) => within(real, dir))
  );
}

const RUNTIMES = new Map<string, HarnessRuntime>([
  [
    "cursor",
    {
      locate: (override, resolveBin) => {
        if (!cursorRuntime()) return null;
        return override ? resolveBin(override) : process.execPath;
      },
      installation: (harness) =>
        `requires ${CURSOR_REQUIREMENTS}; ${overrideVar(harness)} overrides the Node launcher only`,
      version: () => cursorRuntime()?.version ?? null,
      actorIdentity: () => cursorIdentity("cursor"),
      judgeIdentity: (harness) => cursorJudgeIdentity(harness),
      modelError: CURSOR_MODEL_ERROR,
      judgeModelError: CURSOR_JUDGE_MODEL_ERROR,
      pluginError: CURSOR_PLUGIN_ERROR,
      diagnoseSandboxFailure: (args, sandbox, stderr) => {
        const worker = args[0] ?? "";
        if (!worker || sandbox.backend !== "bwrap") return null;
        return hiddenInBwrap(worker, sandbox) ||
          stderr.includes(`Cannot find module '${worker}'`)
          ? `Cursor SDK worker installation is not visible inside --sandbox; requires ${CURSOR_REQUIREMENTS}`
          : null;
      },
    },
  ],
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
