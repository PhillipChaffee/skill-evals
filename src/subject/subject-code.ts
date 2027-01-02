import path from "node:path";
import { canonical, sha256 } from "../tree-hash.js";
import type { Subject } from "./subject.js";

// What an agent or a person reads. Everything else a subject holds counts as code, so a kind of file that is not known
// is asked about and not passed over.
const READ_ONLY = new Set([
  ...[".adoc", ".csv", ".markdown", ".md", ".mdx", ".rst", ".txt"],
  ...[".gif", ".ico", ".jpeg", ".jpg", ".pdf", ".png", ".svg", ".webp"],
]);
// The files without an extension that are not code either, by their names in lower case.
const TEXT_NAME =
  /^(?:authors|changelog|changes|code_of_conduct|codeowners|contributing|contributors|copying|history|licen[cs]e|maintainers|notice|readme|security|todo|version)$|^\.git(?:attributes|ignore|keep)$|^\.(?:docker|npm|prettier|eslint)ignore$|^\.(?:editorconfig|keep|nvmrc)$/;
const SHEBANG = Buffer.from("#!");
const EXECUTE = 0o111;
const SHOWN = 5;

/**
 * Tells whether a file is one that only gets read.
 * @param file - Its path in the subject.
 * @returns True for the extensions of texts and images, and for well-known names such as LICENSE. A hook script often
 *   has no extension, and a command can name it without an execute bit, so any other name counts as code.
 */
function isReadOnly(file: string): boolean {
  const extension = path.extname(file).toLowerCase();
  return extension === ""
    ? TEXT_NAME.test(path.basename(file).toLowerCase())
    : READ_ONLY.has(extension);
}

/** The code that subjects hold: for each file the key that its approval is kept under, and its path in the subject. */
export type Code = Record<string, string>;

/**
 * Finds the code that an agent can run from the subjects, such as scripts, hooks and the configuration that names them.
 * @param subjects - The resolved subjects.
 * @returns Each file that is not text or an image, that may be executed, or that starts with `#!`. A file that two subjects share is there
 *   once. The key covers the path and the content, so an edit makes it new, and the same file of another version does not.
 */
export function codeOf(subjects: Pick<Subject, "image">[]): Code {
  const code: Code = {};
  for (const { image } of subjects) {
    for (const [file, entry] of image ?? []) {
      if ("target" in entry) continue;
      const runs =
        (entry.mode & EXECUTE) !== 0 ||
        SHEBANG.equals(entry.bytes.subarray(0, SHEBANG.length));
      if (!runs && isReadOnly(file)) continue;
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
