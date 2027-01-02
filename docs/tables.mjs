// A rehype plugin that makes the tables of the docs readable at every width.
// A table whose rows are long, such as the flags of the command line, becomes a
// list of entries: each row is a block that starts with its name. Any other
// table stays a table, in a box of its own that scrolls sideways, that the
// keyboard can reach, and that has a name.

// A table of three columns or more is a list of entries when the longest cells
// of its columns hold more characters than this together. The column of text is
// about 90 characters wide.
const ENTRIES_FROM = 220;
const MIN_ENTRY_COLUMNS = 3;

const elements = (node, ...names) =>
  node.children.filter(
    (child) => child.type === "element" && names.includes(child.tagName),
  );

/** @returns {string} The text of a node and everything in it. */
const textOf = (node) =>
  node.type === "text"
    ? node.value
    : (node.children ?? []).map((child) => textOf(child)).join("");

/** @returns {any} A copy of an element with more properties. */
const withProperties = (node, properties, children = node.children) => ({
  type: "element",
  tagName: node.tagName,
  properties: { ...node.properties, ...properties },
  children,
});

/**
 * Lays a table out as entries. The rows are then blocks and no longer table
 * rows to a browser, which drops the meaning of a table from its
 * accessibility tree, so the roles are written out.
 * @param {any} table - The table element.
 * @param {string} name - The name that assistive technology reads.
 * @param {string[]} headers - The text of each column header.
 * @returns {any} The table element to show.
 */
function entries(table, name, headers) {
  const section = (part) =>
    withProperties(
      part,
      { role: "rowgroup" },
      elements(part, "tr").map((row) =>
        withProperties(
          row,
          { role: "row" },
          elements(row, "th", "td").map((cell, column) =>
            withProperties(
              cell,
              cell.tagName === "th"
                ? { role: "columnheader" }
                : { role: "cell", "data-label": headers[column] },
            ),
          ),
        ),
      ),
    );
  return withProperties(
    table,
    { role: "table", "aria-label": name, class: "entries" },
    elements(table, "thead", "tbody").map(section),
  );
}

/**
 * The plugin, as a factory: it starts again for each page.
 * @returns {object} What to do with each heading and table of the page.
 */
export function readableTables() {
  let heading = "";
  const names = new Map();
  return {
    name: "readable-tables",
    element: {
      filter: ["h2", "h3", "h4", "table"],
      visit(node) {
        if (node.tagName !== "table") {
          heading = textOf(node);
          return undefined;
        }
        const rows = elements(node, "thead", "tbody")
          .flatMap((part) => elements(part, "tr"))
          .map((row) => elements(row, "th", "td").map((cell) => textOf(cell)));
        const [headers] = rows;
        const base = heading ? `${heading}, table` : headers.join(", ");
        const count = (names.get(base) ?? 0) + 1;
        names.set(base, count);
        const name = count > 1 ? `${base} ${count}` : base;
        const width = headers
          .map((_, column) =>
            Math.max(...rows.map((row) => row[column]?.length ?? 0)),
          )
          .reduce((total, longest) => total + longest, 0);
        if (headers.length >= MIN_ENTRY_COLUMNS && width > ENTRIES_FROM)
          return entries(node, name, headers);
        return {
          type: "element",
          tagName: "div",
          properties: {
            class: "table-scroll",
            role: "region",
            "aria-label": name,
            tabindex: "0",
          },
          children: [node],
        };
      },
    },
  };
}
