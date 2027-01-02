/**
 * Splits a list at its commas, except inside braces, where a comma belongs to a glob such as `{a,b}`.
 * @param text - The list.
 * @returns Each item as written, spaces and empty items included.
 */
export function splitTopLevel(text: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let item = "";
  for (const char of text) {
    if (char === "{") depth++;
    else if (char === "}" && depth > 0) depth--;
    if (char === "," && depth === 0) {
      items.push(item);
      item = "";
    } else {
      item += char;
    }
  }
  return [...items, item];
}
