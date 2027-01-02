/* global URL, console, process */

// Checks that every built docs page still shows each flag and placeholder that
// its Markdown source writes. Markdown has two ways to lose them, and both
// have happened: smart punctuation turns the hyphens of --jobs into a dash,
// and <glob> outside backticks is an HTML tag that a browser hides.
//
// Usage: node scripts/check-text.mjs <folder that holds the built site>
import fs from "node:fs";
import path from "node:path";
import { HTML_ELEMENTS } from "../repo-markdown.mjs";

const built = path.resolve(process.argv[2] ?? "dist", "docs");
const sources = new URL("../src/content/docs/", import.meta.url).pathname;

const FLAG = /(?<![\w-])--[a-z][a-z-]*/g;
const PLACEHOLDER = /<\/?([a-z][^<>\n]*)>/gi;
const ENTITIES = {
  "&lt;": "<",
  "&gt;": ">",
  "&#x3C;": "<",
  "&#x26;": "&",
  "&quot;": '"',
  "&amp;": "&",
};

/** @returns {string} What a reader sees of a page, without its tags. */
const visibleText = (html) =>
  html
    .replace(/<(script|style|head)\b.*?<\/\1>/gs, "")
    .replace(/<\/?(?:a|code|em|span|strong)\b[^>]*>/g, "")
    .replace(/<[^>]*>/g, "\n")
    .replace(/&(?:lt|gt|quot|amp|#x3C|#x26);/g, (entity) => ENTITIES[entity]);

/** @returns {Map<string, number>} How often a text writes each one. */
function countTokens(text) {
  const placeholders = [...text.matchAll(PLACEHOLDER)]
    .filter(
      ([, tag]) =>
        !HTML_ELEMENTS.has(/^[\w-]*/.exec(tag)[0].toLowerCase()) &&
        !tag.includes("://"),
    )
    .map(([token]) => token);
  const counts = new Map();
  for (const token of [...(text.match(FLAG) ?? []), ...placeholders])
    counts.set(token, (counts.get(token) ?? 0) + 1);
  return counts;
}

const problems = [];
let checked = 0;
const files = fs
  .readdirSync(sources, { recursive: true })
  .filter((file) => file.endsWith(".md"));
for (const file of files) {
  const source = fs
    .readFileSync(path.join(sources, file), "utf8")
    .replace(/^---\n.*?\n---\n/s, "")
    // An escaped character is shown without its backslash.
    .replace(/\\([<>|-])/g, "$1");
  const address = file.replace(/(^|\/)index\.md$/, "$1").replace(/\.md$/, "");
  const html = fs.readFileSync(path.join(built, address, "index.html"), "utf8");
  const shown = countTokens(visibleText(html));
  for (const [token, count] of countTokens(source)) {
    checked += count;
    const missing = count - (shown.get(token) ?? 0);
    if (missing > 0)
      problems.push(`${file}: ${missing} of ${count} ${token} not shown`);
  }
}

console.log(
  `${checked} flags and placeholders of ${files.length} pages checked in ${built}`,
);
if (problems.length) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
}
