// The block between two `---` lines at the top of a Markdown file.
const BLOCK =
  /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)(?:^|\r?\n)---[ \t]*(?:\r?\n|$)/;
const QUOTED = /^(["'])(.*?)\1/;

/**
 * Matches a key at the left edge of a block, quoted or not.
 * @param key - What stands before the colon.
 * @returns The pattern for a whole line; its second group is what follows the colon.
 */
const keyLine = (key: string): RegExp =>
  new RegExp(String.raw`^(["']?)${key}\1[ \t]*:[ \t]*(.*)$`);
const ANY_KEY = /^(?:"[^"]*"|'[^']*'|[^\s#"'\-}\]][^:]*)[ \t]*:(?:\s|$)/;

/**
 * Reads a text value of a file's front matter.
 * @param text - The file.
 * @param key - A key at its top level.
 * @returns The value without quotes or a comment; null when there is no such key, or it has no text beside it.
 */
export function frontMatterValue(text: string, key: string): string | null {
  const line = keyLine(key);
  for (const each of BLOCK.exec(text)?.[1]?.split(/\r?\n/) ?? []) {
    const value = line.exec(each)?.[2]?.trim();
    if (value === undefined) continue;
    return (QUOTED.exec(value)?.[2] ?? value.replace(/(^|\s)#.*$/, "")) || null;
  }
  return null;
}

/**
 * Takes a key out of a file's front matter, with everything that belongs to it.
 * @param text - The file.
 * @param key - A key at its top level.
 * @returns The file without the lines from the key to the next key, and those lines; null when it has no such key.
 */
export function withoutFrontMatterKey(
  text: string,
  key: string,
): { left: string; cut: string } | null {
  const block = BLOCK.exec(text)?.[1];
  if (block === undefined) return null;
  const line = keyLine(key);
  const lines = block.split("\n");
  const from = lines.findIndex((each) => line.test(each.trimEnd()));
  if (from < 0) return null;
  const next = lines.findIndex((each, at) => at > from && ANY_KEY.test(each));
  const cut = lines.splice(from, (next < 0 ? lines.length : next) - from);
  return {
    left: text.replace(block, () => lines.join("\n")),
    cut: cut.join("\n"),
  };
}
