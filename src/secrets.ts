import fs from "node:fs";
import path from "node:path";
import { isObject } from "./scope.js";

// What a variable, or a field of a login file, is called when its value logs someone in.
const NAMES_A_SECRET = /key|token|secret|password|credential|access|refresh/i;
// Short names that stand in longer words, such as PATH, AUTHOR and COMPASS, count as whole words of a variable only.
const WORD_OF_A_SECRET =
  /(?:^|_)(?:pat|pass|passwd|passphrase|auth|webhook)(?:_|$)|_pwd$/i;
// `models.json` of Pi can hold the name of a variable where a key goes.
const NAMES_A_VARIABLE = /^[A-Z][A-Z0-9_]*$/;
// The password of a URL such as that of a proxy.
const URL_PASSWORD = /^[\w+.-]+:\/\/[^/@\s]*:([^/@\s]+)@/;
// A shorter value, or one of digits only, is likely to stand in a text, or in JSON, for something else.
const MIN_LENGTH = 8;
const DIGITS = /^\d+$/;
/** What stands where a secret stood. */
export const REDACTED = "[redacted]";

// The least length of a part of a secret of several lines, such as a private key, that is a secret by itself.
const MIN_PART = 32;
const BESIDE_A_KEY = /^-----/;

// A character that no encoding writes in another way.
const PLAIN = /^[\w.~-]$/;
const SPECIAL = /[$()*+./?[\\\]^{|}]/;
const HEX = 16;
const BYTE_DIGITS = 2;
const UNIT_DIGITS = 4;
// JSON inside JSON doubles the backslashes each time; the bound keeps a long run of them from costing more than a look.
const ESCAPE = String.raw`\\{1,16}`;
const ENTITIES: Record<string, string> = {
  "&": "amp",
  "<": "lt",
  ">": "gt",
  '"': "quot",
  "'": "apos",
};
const CONTROLS: Record<string, string> = { "\n": "n", "\r": "r", "\t": "t" };

const secrets = new Set<string>();
/** Finds every secret, in every form; null until the next use after a secret was noted. */
let finder: RegExp | null = null;

/**
 * Writes a number in hexadecimal digits of either case, as a part of a regular expression.
 * @param value - The number.
 * @param width - The least number of digits.
 * @returns The digits, each letter in both cases.
 */
const hex = (value: number, width: number): string =>
  value
    .toString(HEX)
    .padStart(width, "0")
    .replace(/[a-f]/g, (digit) => `[${digit}${digit.toUpperCase()}]`);

/**
 * Writes the forms of one character of a secret as a regular expression. An agent prints JSON that holds JSON, pages
 * and URLs, and each writes some characters in its own way.
 * @param char - One character.
 * @returns The character as it is, escaped as JSON or a shell escapes it any number of times, as a reference in HTML
 *   or XML, or percent-encoded.
 */
function formsOf(char: string): string {
  if (PLAIN.test(char)) return char.replace(".", String.raw`\.`);
  const code = char.codePointAt(0) ?? 0;
  const units = [...Array(char.length).keys()]
    .map((at) => `${ESCAPE}u${hex(char.charCodeAt(at), UNIT_DIGITS)}`)
    .join("");
  const bytes = [...Buffer.from(char)].map(
    (byte) => `%${hex(byte, BYTE_DIGITS)}`,
  );
  const named = ENTITIES[char];
  const control = CONTROLS[char];
  const itself =
    char === "\\"
      ? ESCAPE
      : `(?:${ESCAPE})?${char.replace(SPECIAL, String.raw`\$&`)}`;
  return `(?:${[
    ...[units, bytes.join("")],
    ...(named === undefined ? [] : [`&${named};`]),
    ...(control === undefined ? [] : [`${ESCAPE}${control}`]),
    ...[`&#0*${String(code)};`, `&#[xX]0*${hex(code, 1)};`],
    itself,
  ].join("|")})`;
}

/**
 * Notes a secret, so that `redact` takes it out of every text from now on.
 * @param given - The secret.
 */
function note(given: string): void {
  const value = given.trim();
  if (value.length < MIN_LENGTH || DIGITS.test(value)) return;
  secrets.add(value);
  // A tool that numbers or indents the lines of a key splits it, and each of its lines still gives it away.
  const parts = value.split(/\s+/).filter((part) => part.length >= MIN_PART);
  for (const part of parts) if (!BESIDE_A_KEY.test(part)) secrets.add(part);
  finder = null;
}

/**
 * Notes the password of a URL, as the URL writes it and as it is.
 * @param value - The value of a variable, which may be such a URL.
 */
function notePassword(value: string): void {
  const [, password] = URL_PASSWORD.exec(value) ?? [];
  if (password === undefined) return;
  note(password);
  try {
    note(decodeURIComponent(password));
  } catch {
    // A percent sign that encodes nothing: the password is what it says.
  }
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
    const secret = NAMES_A_SECRET.test(name) || WORD_OF_A_SECRET.test(name);
    if (names.includes(name) && secret) note(value);
    notePassword(value);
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
 * Takes the login values that this tool gave to an agent out of a text that is kept or printed. It is for free text
 * only: a case, a skill or a folder may be called what a password is, so a record is cleaned field by field
 * (`redact-record.ts`).
 * @param text - What an agent, a harness or a check may have written.
 * @returns The text with `[redacted]` in their place, also where JSON, HTML or a URL writes them with other characters.
 *   A value that the agent changed in another way, such as base64, stays.
 */
export function redact(text: string): string {
  if (secrets.size === 0) return text;
  // The longest first, so that a secret that holds another one leaves nothing of itself.
  finder ??= new RegExp(
    [...secrets]
      .sort((a, b) => b.length - a.length)
      .map((secret) => Array.from(secret, formsOf).join(""))
      .join("|"),
    "g",
  );
  return text.replace(finder, REDACTED);
}
