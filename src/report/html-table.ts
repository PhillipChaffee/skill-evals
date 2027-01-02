import { oneLine } from "./text.js";
import { escapeXml } from "./xml.js";

/**
 * Makes text safe for the page.
 * @param text - Any text, such as an error of a harness.
 * @returns The text on one line, its hidden characters written out and its markup escaped.
 */
export const escaped = (text: string): string => escapeXml(oneLine(text));

/** One row of a table. */
export interface HtmlRow {
  /** One entry for each column; a list has a line for each of its entries. */
  cells: (string | string[])[];
  /** The class of the row, which gives its color. */
  status?: string;
}

/**
 * Writes one table. Each cell also carries its column's title, which a narrow screen shows beside the value, because
 * there a row is a block and the header is gone.
 * @param head - The column titles.
 * @param rows - The rows; the text of every cell is escaped.
 * @returns The `table` element.
 */
export function htmlTable(head: string[], rows: HtmlRow[]): string {
  const header = head.map((title) => `<th>${escaped(title)}</th>`).join("");
  const cellOf = (cell: string | string[], at: number): string =>
    `<td data-label="${escaped(head[at] ?? "")}">${[cell].flat().map(escaped).join("<br>")}</td>`;
  const body = rows.map(
    ({ cells, status }) =>
      `<tr${status === undefined ? "" : ` class="${escaped(status)}"`}>${cells.map(cellOf).join("")}</tr>`,
  );
  return `<table><thead><tr>${header}</tr></thead><tbody>${body.join("")}</tbody></table>`;
}
