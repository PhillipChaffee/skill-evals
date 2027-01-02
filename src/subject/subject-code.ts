import path from "node:path";
import { canonical, sha256 } from "../tree-hash.js";
import type { Subject } from "./subject.js";

// What an agent or a person reads. Everything else a subject holds counts as code, so a kind of file that is not known
// is asked about and not passed over.
const READ_ONLY = new Set([
  ...["", ".adoc", ".csv", ".markdown", ".md", ".mdx", ".rst", ".txt"],
  ...[".gif", ".ico", ".jpeg", ".jpg", ".pdf", ".png", ".svg", ".webp"],
]);
const EXECUTE = 0o111;
const SHOWN = 5;

/** The code that subjects hold: for each file the key that its approval is kept under, and its path in the subject. */
export type Code = Record<string, string>;

/**
 * Finds the code that an agent can run from the subjects, such as scripts, hooks and the configuration that names them.
 * @param subjects - The resolved subjects.
 * @returns Each file that is not text or an image, or that may be executed. A file that two subjects share is there
 *   once. The key covers the path and the content, so an edit makes it new, and the same file of another version does not.
 */
export function codeOf(subjects: Pick<Subject, "image">[]): Code {
  const code: Code = {};
  for (const { image } of subjects) {
    for (const [file, entry] of image ?? []) {
      if ("target" in entry) continue;
      const runs = (entry.mode & EXECUTE) !== 0;
      const extension = path.extname(file).toLowerCase();
      if (!runs && READ_ONLY.has(extension)) continue;
      code[sha256(canonical({ file, content: sha256(entry.bytes) }))] = file;
    }
  }
  return code;
}

/**
 * Names files in one phrase.
 * @param files - Their paths.
 * @returns The first few, and how many more there are.
 */
export const namesOf = (files: string[]): string =>
  files.length > SHOWN
    ? `${files.slice(0, SHOWN).join(", ")} and ${String(files.length - SHOWN)} more`
    : files.join(", ");
