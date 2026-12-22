import type { Confinement } from "../os-sandbox.js";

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

/**
 * Names the environment variable that replaces a harness's executable.
 * @param harness - The harness to start.
 * @param harness.id - The harness identifier converted to upper-snake-case.
 * @returns `SKILL_EVALS_BIN_` and the id in upper case, with underscores for dashes.
 */
export const overrideVar = (harness: { id: string }): string =>
  `SKILL_EVALS_BIN_${harness.id.toUpperCase().replaceAll("-", "_")}`;
