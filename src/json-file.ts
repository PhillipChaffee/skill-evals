import fs from "node:fs";

/**
 * Reads a JSON file that a person may have written. An editor on Windows can put a byte order mark before the text.
 * @param file - Where it is.
 * @returns The parsed value.
 */
export const readJson = (file: string): unknown =>
  JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
