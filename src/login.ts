import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { childEnv, loginNames } from "./env.js";
import { exec } from "./exec.js";
import type { Harness, LoginCopy } from "./harnesses/harness.js";
import { tempDir, UsageError } from "./scope.js";
import { noteLogin } from "./secrets.js";

// Login files hold secrets, so only the owner may read the copies.
const OWNER_READ_WRITE = 0o600;
// Claude Code 2.1.358 and Codex 0.180.0 renew a login that has less than five minutes left, and not earlier.
const RENEW_WITHIN_MS = 300_000;
// Long enough that a slow network does not end the CLI between spending a refresh token and saving the next one.
const RENEW_TIMEOUT_SECONDS = 60;
const ASK_TIMEOUT_SECONDS = 20;

/** A harness and the executable that runs it. */
interface Ready {
  harness: Harness;
  bin: string;
}

/**
 * Finds the user's own copy of a login file.
 * @param harness - The adapter.
 * @param relative - One of its login files, relative to a home.
 * @returns The file's path, in the directory that the harness's own variable names when it is set.
 */
export function loginSource(
  harness: Pick<Harness, "login">,
  relative: string,
): string {
  const { dir } = harness.login ?? {};
  const moved = dir && process.env[dir.variable];
  return moved
    ? path.resolve(moved, path.relative(dir.path, relative))
    : path.join(os.homedir(), relative);
}

/**
 * Reads what a run gets of a login file.
 * @param harness - The adapter.
 * @param source - The user's file.
 * @returns The text to write, and when the login in it ends; no text when there is none.
 */
function readLogin(harness: Harness, source: string): LoginCopy {
  if (!fs.existsSync(source)) return { text: null, expiresAt: null };
  const text = fs.readFileSync(source, "utf8");
  return harness.login?.copy(text) ?? { text, expiresAt: null };
}

const renewals = new Map<string, Promise<unknown>>();

/**
 * Lets the user's own CLI renew its login, in the user's own home, where it saves the refresh token that replaces the
 * one it spends. Runs that ask at the same time share one renewal.
 * @param bin - The CLI.
 * @param args - The free command that renews.
 */
async function renew(bin: string, args: string[]): Promise<void> {
  const running =
    renewals.get(bin) ??
    exec(bin, args, {
      cwd: os.tmpdir(),
      env: process.env,
      timeoutSeconds: RENEW_TIMEOUT_SECONDS,
      reapOnExit: true,
    }).finally(() => renewals.delete(bin));
  renewals.set(bin, running);
  await running;
}

/**
 * Copies the login into a run's home, without what works only once: an agent that spent the user's refresh token would
 * sign the user out of their own agent. What the run gets is a secret from then on, which `redact` takes out.
 * @param located - The harness.
 * @param home - The run's home.
 * @returns Why no login reached the home, when the login has ended and could not be renewed; else null.
 */
export async function copyLogin(
  located: Ready,
  home: string,
): Promise<string | null> {
  const { harness } = located;
  const { login } = harness;
  const named = login?.variables.some((name) => process.env[name]) ?? false;
  for (const relative of harness.authFiles) {
    const source = loginSource(harness, relative);
    let copy = readLogin(harness, source);
    const left = (copy.expiresAt ?? Infinity) - Date.now();
    if (login && !named && left < RENEW_WITHIN_MS) {
      await renew(located.bin, login.renew);
      copy = readLogin(harness, source);
      if ((copy.expiresAt ?? Infinity) <= Date.now()) {
        return `the login in ${source} has ended, and \`${[harness.bin, ...login.renew].join(" ")}\` did not renew it. Start \`${harness.bin}\` and sign in again, then repeat the command`;
      }
    }
    if (copy.text === null) continue;
    const target = path.join(home, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, copy.text, { mode: OWNER_READ_WRITE });
    // The mode of a file that was there already, which a setup step can leave, would otherwise stay.
    fs.chmodSync(target, OWNER_READ_WRITE);
  }
  noteLogin(harness.authFiles, home);
  return null;
}

/** What a check before the first run needs to know of the command. */
interface Coming {
  /** The config's `env`. */
  pass: string[] | undefined;
  /** The home folders of the cases that will run. */
  homes: (string | null)[];
}

/**
 * Asks, without a model, whether a harness could run at all: in a home like a run's, with a run's environment.
 * @param located - The harness.
 * @param coming - What will run.
 * @returns What stops every run, and what the user can do about it, or null.
 */
export async function notReady(
  located: Ready,
  coming: Coming,
): Promise<string | null> {
  const { harness, bin } = located;
  const { dir, variables } = harness.login ?? {};
  const moved = dir && process.env[dir.variable];
  const home = tempDir("home-");
  try {
    const ended = await copyLogin(located, home.dir);
    if (ended !== null) return ended;
    const sources = harness.authFiles.map((one) => loginSource(harness, one));
    if (harness.preflight) {
      const env = childEnv({
        home: home.dir,
        base: process.env,
        harnessEnv: dir
          ? { [dir.variable]: path.join(home.dir, dir.path) }
          : {},
        authEnv: loginNames(harness, process.env),
        scrubEnv: harness.scrubEnv,
        pass: coming.pass ?? [],
        withhold: [],
        needs: ["node", bin],
      });
      return await harness.preflight({
        env,
        sources,
        homes: coming.homes.filter((one) => one !== null),
        platform: process.platform,
        uid: process.getuid?.() ?? null,
        ask: async (args) => {
          const ran = await exec(bin, args, {
            cwd: home.dir,
            env,
            timeoutSeconds: ASK_TIMEOUT_SECONDS,
            reapOnExit: true,
          });
          return ran.stdout;
        },
      });
    }
    const keys = [...harness.authEnv, ...(variables ?? [])];
    return moved &&
      !sources.some((one) => fs.existsSync(one)) &&
      !keys.some((name) => process.env[name])
      ? `${dir.variable} is set, and ${sources.join(", ")} does not exist, so no login reaches a run. Sign in with ${dir.variable} set as it is now, or unset it`
      : null;
  } finally {
    home.dispose();
  }
}

/**
 * Refuses a command whose every run would fail before the model answers, while nothing is paid for yet.
 * @param located - The harnesses that will start, the judge's included.
 * @param coming - What will run.
 * @throws {UsageError} Names the harness, and what the user can do.
 */
export async function requireReady(
  located: (Ready | undefined)[],
  coming: Coming,
): Promise<void> {
  const unique = new Map(
    located.flatMap((one) => (one ? [[one.harness.id, one] as const] : [])),
  );
  for (const [id, one] of unique) {
    const problem = await notReady(one, coming);
    if (problem !== null) throw new UsageError(`${id}: ${problem}`);
  }
}
