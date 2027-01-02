import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loginNames } from "../env.js";
import { CONFIG_FILE } from "../project.js";
import type { SessionInput } from "./session-attempt.js";
import type { RunEnd } from "./session-end.js";

const KEY = /^(?:AWS_.+|(.+)_API_KEY)$/;
const LOGIN_ERROR =
  /\bapi.?key|\blog(?:ged)? ?in\b|unauthori[sz]ed|authenticat|credential|\b401\b/i;

/**
 * Lists the provider keys in the user's shell that a harness did not get.
 * @param run - What the harness was started with.
 * @returns Their names, without those withheld on purpose.
 */
function keysLeftOut(run: SessionInput): string[] {
  const got = new Set([
    ...loginNames(run.harness, process.env),
    ...(run.pass ?? []),
    ...(run.withhold ?? []),
    ...(run.harness.scrubEnv ?? []),
  ]);
  return Object.keys(process.env).filter(
    (name) => KEY.test(name) && !got.has(name),
  );
}

/**
 * Tells whether a text names the provider of a key.
 * @param text - An error, or the name of a model.
 * @param key - The variable that holds the key, such as `OPENROUTER_API_KEY`.
 * @returns True when it has the first word of the variable's name, or a name of Amazon's service for an AWS variable.
 */
function names(text: string, key: string): boolean {
  const [provider = ""] = key.toLowerCase().split("_");
  return provider === "aws"
    ? /\baws|bedrock/i.test(text)
    : text.toLowerCase().includes(provider);
}

/**
 * Says what of the user's own login a run did not get, when the harness failed before the agent did anything in a way
 * that this may explain.
 * @param run - What the harness was started with.
 * @param end - How it ended.
 * @returns What to change, on one line; empty when nothing was left out that could matter.
 */
export function loginHint(
  run: SessionInput,
  end: Pick<RunEnd, "error" | "parsed">,
): string {
  const { error, parsed } = end;
  if (error === null || parsed.transcript.length > 0) return "";
  const about = `${error} ${run.model ?? ""}`;
  const atLogin = LOGIN_ERROR.test(error);
  const left = keysLeftOut(run);
  const named = left.filter((key) => names(about, key));
  // Many shells hold AWS keys for other work, so only an error or a model that names the service brings them up.
  const likely = left.filter((key) => !key.startsWith("AWS_"));
  const keys = named.length > 0 ? named : atLogin ? likely : [];
  const files = (run.harness.ownConfig ?? []).filter(
    (file) =>
      (atLogin || named.length > 0) &&
      fs.existsSync(path.join(os.homedir(), file)),
  );
  return [
    keys.length > 0 &&
      `${run.harness.id} did not get ${keys.join(", ")} from your shell. If it needs one, add its name to "env" in ${CONFIG_FILE}.`,
    files.length > 0 &&
      `Your ~/${files.join(", ~/")} is not used in a run. A case can bring its own: put the file at the same path in a directory that the case names as its "home".`,
  ]
    .filter(Boolean)
    .join(" ");
}
