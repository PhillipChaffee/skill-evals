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
 * Writes a file that may hold what an agent printed: only the owner may read it, and the login values are taken out.
 * @param file - Where it goes. One that exists keeps its mode.
 * @param text - What it holds.
 */
export function writePrivate(file: string, text: string): void {
  fs.writeFileSync(file, redact(text), OWNER_ONLY);
}

/**
 * Adds to a file as `writePrivate` writes one, with one call, so that lines never mix.
 * @param file - The file, which is made when it is missing.
 * @param text - What to add.
 */
export function appendPrivate(file: string, text: string): void {
  fs.appendFileSync(file, redact(text), OWNER_ONLY);
}
