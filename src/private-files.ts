import fs from "node:fs";
import { redact } from "./secrets.js";

const OWNER_ONLY = { mode: 0o600 };
const OWNER_ONLY_DIR = { recursive: true, mode: 0o700 };

/**
 * Makes a directory for what agents print, which only the owner may open.
 * @param dir - The directory. One that exists keeps its mode.
 */
export function privateDir(dir: string): void {
  fs.mkdirSync(dir, OWNER_ONLY_DIR);
}

/**
 * Writes a text that an agent may have printed: only the owner may read it, and the login values are taken out of all
 * of it, so it is not for a file that names cases, skills or paths.
 * @param file - Where it goes. One that exists keeps its mode.
 * @param text - What it holds.
 */
export function writePrivate(file: string, text: string): void {
  fs.writeFileSync(file, redact(text), OWNER_ONLY);
}

/**
 * Writes a file that only the owner may read, as it is given.
 * @param file - Where it goes. One that exists keeps its mode.
 * @param text - What it holds, redacted field by field (`redactFields`) where an agent may have written it.
 */
export function writeRedacted(file: string, text: string): void {
  fs.writeFileSync(file, text, OWNER_ONLY);
}

/**
 * Adds to a file as `writeRedacted` writes one, with one call, so that lines never mix.
 * @param file - The file, which is made when it is missing.
 * @param text - What to add, redacted as `writeRedacted` says.
 */
export function appendRedacted(file: string, text: string): void {
  fs.appendFileSync(file, text, OWNER_ONLY);
}
