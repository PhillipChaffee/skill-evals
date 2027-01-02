import crypto from "node:crypto";

const MARK_LENGTH = 16;
// What the author of the case wrote, who may name a tag on purpose.
const TRUSTED = new Set(["task", "rubric"]);

/**
 * Makes the end of a tag's name that the material cannot hold.
 * @param names - The plain names of the tags, which hold letters only.
 * @param texts - The texts that an agent wrote.
 * @returns Nothing when no text holds one of the tags; else a hash of every text, which its author cannot know before
 *   the text is written. The same texts always get the same end, so an answer in the judge cache still applies.
 */
export function markFor(names: string[], texts: string[]): string {
  const tag = new RegExp(`</?\\s*(?:${names.join("|")})\\b`, "i");
  if (!texts.some((text) => tag.test(text))) return "";
  const hash = crypto.createHash("sha256").update(JSON.stringify(texts));
  return `-${hash.digest("hex").slice(0, MARK_LENGTH)}`;
}

/**
 * Wraps the parts of a prompt in tags that no part can close or open.
 * @param parts - The text of each part by its tag; an undefined part is left out.
 * @returns For each part, in order, its opening tag, its text and its closing tag. The tags are the plain names, unless
 *   the agent wrote one of them: then every name has the end that `markFor` makes.
 */
export function fenced(parts: Record<string, string | undefined>): string[][] {
  const given = Object.entries(parts).filter(
    (part): part is [string, string] => part[1] !== undefined,
  );
  const mark = markFor(
    Object.keys(parts),
    given.flatMap(([name, text]) => (TRUSTED.has(name) ? [] : [text])),
  );
  return given.map(([name, text]) => [
    `<${name}${mark}>`,
    text,
    `</${name}${mark}>`,
  ]);
}
