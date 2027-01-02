import fs from "node:fs";
import path from "node:path";
import { isObject } from "./scope.js";

// What a variable, or a field of a login file, is called when its value logs someone in.
const NAMES_A_SECRET = /key|token|secret|password|credential|access|refresh/i;
// `models.json` of Pi can hold the name of a variable where a key goes.
const NAMES_A_VARIABLE = /^[A-Z][A-Z0-9_]*$/;
// The password of a URL such as that of a proxy.
const URL_PASSWORD = /^\w+:\/\/[^/@\s]*:([^/@\s]+)@/;
// A shorter value, or one of digits only, is likely to stand in a text, or in JSON, for something else.
const MIN_LENGTH = 8;
const DIGITS = /^\d+$/;
const REDACTED = "[redacted]";

/** Every form in which a secret may stand in a file: as it is, and as JSON writes it. */
const forms = new Set<string>();

/**
 * Notes a secret, so that `redact` takes it out of every text from now on.
 * @param value - The secret.
 */
function note(value: string): void {
  if (value.length < MIN_LENGTH || DIGITS.test(value)) return;
  forms.add(value);
  forms.add(JSON.stringify(value).slice(1, -1));
}

/**
 * Notes the secrets among the variables that an agent is given.
 * @param env - Every variable of the agent, by name.
 * @param names - The ones that may hold a login: the harness's own, and those that the config's `env` names.
 */
export function noteSecretVariables(
  env: Record<string, string>,
  names: string[],
): void {
  for (const [name, value] of Object.entries(env)) {
    if (names.includes(name) && NAMES_A_SECRET.test(name)) note(value);
    const [, password] = URL_PASSWORD.exec(value) ?? [];
    if (password !== undefined) note(password);
  }
}

/**
 * Notes the secrets in a part of a login file.
 * @param value - Some parsed JSON, whose fields are looked through.
 * @param name - The nearest key above it; empty for the whole file.
 */
function noteIn(value: unknown, name: string): void {
  if (typeof value === "string") {
    if (NAMES_A_SECRET.test(name) && !NAMES_A_VARIABLE.test(value)) note(value);
  } else if (isObject(value) || Array.isArray(value)) {
    for (const [key, each] of Object.entries(value)) {
      noteIn(each, Array.isArray(value) ? name : key);
    }
  }
}

/**
 * Notes the secrets in the login files that an agent is given. It is called again after the run: a harness that
 * refreshes its login writes the new one there.
 * @param files - Paths relative to the home. One that is missing, or is not JSON, has none that can be told apart.
 * @param home - The home that holds the agent's copies.
 */
export function noteLogin(files: string[], home: string): void {
  for (const file of files) {
    try {
      noteIn(JSON.parse(fs.readFileSync(path.join(home, file), "utf8")), "");
    } catch {
      // The docs say that only the values of a JSON login file are known.
    }
  }
}

/**
 * Takes the login values that this tool gave to an agent out of a text that is kept or printed.
 * @param text - What an agent, a harness or a check may have written.
 * @returns The text with `[redacted]` in their place. A value that the agent changed, such as by encoding it, stays.
 */
export function redact(text: string): string {
  // The longest first, so that a secret that holds another one leaves nothing of itself.
  return [...forms]
    .sort((a, b) => b.length - a.length)
    .reduce((kept, secret) => kept.replaceAll(secret, REDACTED), text);
}
