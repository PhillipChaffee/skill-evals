import path from "node:path";
import { findOnPath, isExecutable } from "../capabilities.js";
import { DOCS_URL } from "../docs-url.js";
import { UsageError } from "../scope.js";
import claudeCode from "./claude-code/index.js";
import codex from "./codex/index.js";
import cursor from "./cursor/index.js";
import opencode from "./opencode/index.js";
import { overrideVar } from "./override.js";
import pi from "./pi/index.js";
import { runtimeOf } from "./runtime.js";
import type { Harness } from "./shared.js";
import type { Subject } from "../subject/subject.js";

export { overrideVar };

/**
 * The harness adapters in default-preference order: the first installed one runs when `--harness` is absent.
 * The order is how much of each was proven with a real model (see agents/verified).
 */
export const HARNESSES: Harness[] = [claudeCode, cursor, pi, opencode, codex];

const CLAUDE_CODE_SETUP = "https://code.claude.com/docs/en/setup";
const AGENTS_PAGE = `${DOCS_URL}agents/harnesses/`;

/** A harness with the executable to spawn for it. */
export interface Located {
  harness: Harness;
  bin: string;
}

type Env = Record<string, string | undefined>;

/**
 * Explains what must be installed for a harness that could not be located.
 * @param harness - The missing harness.
 * @returns The binary or runtime requirements, without a leading status.
 */
export const installationOf = (harness: Harness): string =>
  runtimeOf(harness.id)?.installation(harness) ?? `"${harness.bin}" not found`;

/**
 * Looks for a harness on this machine.
 * @param harness - The harness to find.
 * @param env - Where `PATH` and the harness's `SKILL_EVALS_BIN_<ID>` override are read from.
 * @returns The executable to spawn, or null when the harness is not installed.
 */
export function findBin(
  harness: Harness,
  env: Env = process.env,
): string | null {
  const resolveBin = (bin: string): string | null =>
    !bin.includes(path.sep)
      ? findOnPath(bin, env)
      : isExecutable(path.resolve(bin))
        ? path.resolve(bin)
        : null;
  const override = env[overrideVar(harness)];
  const runtime = runtimeOf(harness.id);
  if (runtime !== undefined) return runtime.locate(override, resolveBin);
  return resolveBin(override || harness.bin);
}

/**
 * Looks a harness up by its id.
 * @param id - What the user typed.
 * @param where - Names the option, to start the message with; undefined for none.
 * @returns The harness.
 * @throws {UsageError} When no harness has the id.
 */
function byId(id: string, where: string | undefined): Harness {
  const harness = HARNESSES.find((h) => h.id === id);
  if (!harness) {
    throw new UsageError(
      `${where === undefined ? "" : `${where}: `}unknown harness "${id}"; known: ${HARNESSES.map((h) => h.id).join(", ")}`,
    );
  }
  return harness;
}

/**
 * Reads a `--harness` value.
 * @param spec - A comma-separated list of ids, or "all".
 * @param where - Names the option, to start the message with; undefined for none.
 * @returns The harnesses the list names; every known harness when the list is absent or "all".
 * @throws {UsageError} When the list names an unknown harness.
 */
export function namedHarnesses(
  spec: string | undefined,
  where?: string,
): Harness[] {
  return !spec || spec === "all"
    ? HARNESSES
    : spec.split(",").map((id) => byId(id.trim(), where));
}

/**
 * Keeps the harnesses that are installed.
 * @param harnesses - The harnesses to look for. Default: every known one.
 * @param env - Where the executables are looked up.
 * @returns Each installed harness with its executable, in the order given.
 */
export function installedOf(
  harnesses: Harness[] = HARNESSES,
  env: Env = process.env,
): Located[] {
  return harnesses.flatMap((harness) => {
    const bin = findBin(harness, env);
    return bin ? [{ harness, bin }] : [];
  });
}

/**
 * Chooses the harnesses a run uses.
 * @param spec - A `--harness` value. Absent means the first installed harness in preference order.
 * @param env - Where the executables are looked up.
 * @returns The chosen harnesses, each with its executable, and why they were chosen.
 * @throws {UsageError} When a named harness is not installed, or none is installed at all.
 */
export function selectHarnesses(
  spec: string | undefined,
  env: Env = process.env,
): { chosen: Located[]; reason: string } {
  const order = HARNESSES.map((h) => h.id).join(", ");
  const located = namedHarnesses(spec).map((harness) => ({
    harness,
    bin: findBin(harness, env),
  }));
  const installed = located.flatMap(({ harness, bin }) =>
    bin ? [{ harness, bin }] : [],
  );
  if (spec && spec !== "all") {
    const missing = located
      .filter((entry) => !entry.bin)
      .map(
        ({ harness }) =>
          `${harness.id} (${runtimeOf(harness.id)?.installation(harness) ?? `no "${harness.bin}" on PATH; ${harness === claudeCode ? `install it from ${CLAUDE_CODE_SETUP} or ` : ""}set ${overrideVar(harness)}`})`,
      );
    if (missing.length) {
      throw new UsageError(`harness not installed: ${missing.join("; ")}`);
    }
    return { chosen: installed, reason: "named with --harness" };
  }
  const [first] = installed;
  if (!first) {
    throw new UsageError(
      [
        `found no agent program on PATH; looked for ${order}`,
        `Install Claude Code first: ${CLAUDE_CODE_SETUP}`,
        `The others work too: ${AGENTS_PAGE}`,
      ].join("\n"),
    );
  }
  if (spec === "all") {
    return { chosen: installed, reason: `every installed harness of ${order}` };
  }
  return {
    chosen: [first],
    reason: `default, the first installed harness in the order ${order}`,
  };
}

/** A subject, as far as a harness may be unable to load it. */
type Loads = Pick<Subject, "kind" | "exported">;

/**
 * Names a login variable that a harness cannot start without and that is not set.
 * @param harness - The adapter.
 * @returns What to set; null when nothing is missing.
 */
function loginFault(harness: Harness): string | null {
  const missing = (harness.requiredEnv ?? []).filter(
    (name) => !process.env[name]?.trim(),
  );
  return missing.length > 0
    ? `${harness.id} needs ${missing.join(", ")}, which is not set in your shell`
    : null;
}

/**
 * Asks an adapter whether it loads a subject.
 * @param harness - The adapter.
 * @param loads - What a run would load.
 * @returns What a plugin lacks for this harness; null for a subject that it loads.
 */
const pluginFault = (harness: Harness, loads: Loads): string | null =>
  loads.kind === "plugin" && loads.exported !== null
    ? (harness.pluginFault?.(loads.exported) ?? null)
    : null;

/**
 * Finds why one run of a harness cannot start, without launching it.
 * @param harness - The adapter.
 * @param run - What the run would load, and its model.
 * @param run.subject - What its home and command line name.
 * @param run.model - The model; undefined for the harness's default, which not every harness has.
 * @returns What to change; null when it can start.
 */
export const startFault = (
  harness: Harness,
  run: { subject: Loads; model: string | undefined },
): string | null =>
  pluginFault(harness, run.subject) ??
  (run.model?.trim() ? undefined : runtimeOf(harness.id)?.modelError) ??
  loginFault(harness);

/**
 * Refuses a command that would start a harness without a login variable that it needs.
 * @param harnesses - The adapters that will start.
 * @throws {UsageError} Naming the first harness that lacks one, and the variable.
 */
export function requireLogins(harnesses: Harness[]): void {
  const fault = harnesses.map(loginFault).find((one) => one !== null);
  if (fault) throw new UsageError(fault);
}

/**
 * Refuses a plugin that a harness would load nothing of, which would score as if the plugin did not help.
 * @param harness - The adapter.
 * @param subjects - What the command loads.
 * @throws {UsageError} What the plugin lacks.
 */
export function requireLoadable(harness: Harness, subjects: Loads[]): void {
  const fault = subjects
    .map((subject) => pluginFault(harness, subject))
    .find((one) => one !== null);
  if (fault) throw new UsageError(fault);
}

/**
 * Refuses `--isolated` for a harness that cannot start isolated and prove from its report what it loaded.
 * @param chosen - The harnesses that will run.
 * @param role - What they do, put before their names in the message; empty for the harnesses under test.
 * @throws {UsageError} Naming each harness that lacks the `isolated` or the `loadedReport` capability.
 */
export function requireIsolation(chosen: Located[], role = ""): void {
  const lacking = chosen
    .map(({ harness }) => harness)
    .filter(
      (harness) =>
        !(
          harness.capabilities.has("isolated") &&
          harness.capabilities.has("loadedReport")
        ),
    )
    .map((harness) => harness.id);
  if (lacking.length > 0) {
    throw new UsageError(
      `--isolated cannot run with ${role ? `${role} ` : ""}${lacking.join(", ")}: the harness must start with nothing loaded but the subject and prove from its own report what it loaded`,
    );
  }
}

/**
 * Refuses `--isolated` unless the harnesses under test and the judge harness can both isolate and prove it.
 * @param chosen - The harnesses that will run.
 * @param judge - The harness that scores judged checks; absent when it is the harness under test.
 * @throws {UsageError} Naming the harnesses that cannot.
 */
export function requireIsolatedRun(
  chosen: Located[],
  judge: Located | undefined,
): void {
  requireIsolation(chosen);
  requireIsolation(judge ? [judge] : [], "the judge harness");
}
