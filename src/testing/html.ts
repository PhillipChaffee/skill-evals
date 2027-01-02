const ENTITIES: Record<string, string> = {
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&amp;": "&",
};

/**
 * Reads the rows of the tables of an HTML report.
 * @param html - The text of `report.html`, or a part of it.
 * @returns For each row, header rows included, the text of its cells joined by " | "; the lines of a cell are joined by
 *   " / ".
 */
export const htmlRows = (html: string): string[] =>
  [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].map(([, row = ""]) =>
    [...row.matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/g)]
      .map(([, cell = ""]) =>
        cell
          .replaceAll("<br>", " / ")
          .replace(/&[^;]+;/g, (entity) => ENTITIES[entity] ?? entity),
      )
      .join(" | "),
  );
