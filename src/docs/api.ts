import path from "node:path";
import ts from "typescript";

const ENTRY = path.resolve(import.meta.dirname, "../index.ts");
const FENCE = "```";

/** One export of the package, with what the type checker knows about it. */
interface Export {
  name: string;
  symbol: ts.Symbol;
  checker: ts.TypeChecker;
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
const code = (text: string): string => `\`${text}\``;

/**
 * Writes a Markdown table.
 * @param head - What each column is called.
 * @param rows - Each line under the titles. A vertical bar in a cell is escaped, so it cannot end the cell.
 * @returns The lines of the table, with an empty line before them.
 */
function table(head: string[], rows: string[][]): string[] {
  const line = (cells: string[]): string =>
    `| ${cells.map((cell) => cell.replaceAll("|", String.raw`\|`)).join(" | ")} |`;
  return ["", line(head), line(head.map(() => "---")), ...rows.map(line)];
}

/**
 * Reads the exports of the package's entry point.
 * @returns Every export in the order the entry point names them, each resolved to its declaration.
 */
function readExports(): Export[] {
  const program = ts.createProgram([ENTRY], {
    module: ts.ModuleKind.Preserve,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
  });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(ENTRY);
  const entry = source && checker.getSymbolAtLocation(source);
  if (!entry) throw new Error(`cannot read the exports of ${ENTRY}`);
  return checker.getExportsOfModule(entry).map((alias) => ({
    name: alias.name,
    symbol: checker.getAliasedSymbol(alias),
    checker,
  }));
}

const docOf = ({ symbol, checker }: Omit<Export, "name">): string =>
  oneLine(ts.displayPartsToString(symbol.getDocumentationComment(checker)));

/**
 * Reads the doc tags of one kind.
 * @param item - The export.
 * @param tag - The tag's name, without the at sign.
 * @returns The text of each such tag, on one line.
 */
const tagsOf = (item: Export, tag: string): string[] =>
  item.symbol
    .getJsDocTags(item.checker)
    .filter((entry) => entry.name === tag)
    .map((entry) => oneLine(ts.displayPartsToString(entry.text)));

/**
 * Documents a function from its signature and its doc comment.
 * @param item - The export.
 * @param signature - How the function is called.
 * @returns The signature, the description, the parameters, what it returns, and what it throws.
 */
function functionSection(item: Export, signature: ts.Signature): string[] {
  const { name, checker } = item;
  const parameters = tagsOf(item, "param").map((text) => {
    const [parameter = "", ...words] = text.split(" - ");
    return [code(parameter), words.join(" - ")];
  });
  const returns = tagsOf(item, "returns").map((text) => `**Returns.** ${text}`);
  // A throws tag starts with the error's type in braces.
  const throws = tagsOf(item, "throws").map((text) =>
    text.replace(/^\{(\w+)\} /, "**Throws `$1`.** "),
  );
  return [
    `### ${name}()`,
    "",
    `${FENCE}ts`,
    `function ${name}${checker.signatureToString(signature)}`,
    FENCE,
    "",
    docOf(item),
    ...table(["Parameter", "Description"], parameters),
    ...[...returns, ...throws].flatMap((line) => ["", line]),
  ];
}

/**
 * Documents an interface and links to parent interfaces with their own entries.
 * @param item - The export.
 * @param entries - The exports that have an entry on the page.
 * @returns The description, links to documented parents, and the remaining properties.
 */
function interfaceSection(item: Export, entries: Export[]): string[] {
  const { name, symbol, checker } = item;
  const type = checker.getDeclaredTypeOfSymbol(symbol);
  const parents = (type.getBaseTypes() ?? []).flatMap((base) => {
    const entry = entries.find((other) => other.symbol === base.getSymbol());
    return entry ? [{ base, name: entry.name }] : [];
  });
  const inherited = new Set(
    parents.flatMap(({ base }) => base.getProperties()),
  );
  const links = parents.map(
    ({ name: parent }) => `[${code(parent)}](#${parent.toLowerCase()})`,
  );
  const rows = type
    .getProperties()
    .filter((property) => !inherited.has(property))
    .map((property) => [
      code(
        `${property.name}${property.flags & ts.SymbolFlags.Optional ? "?" : ""}`,
      ),
      code(
        checker.typeToString(
          checker.getTypeOfSymbol(property),
          undefined,
          ts.TypeFormatFlags.NoTruncation,
        ),
      ),
      docOf({ symbol: property, checker }),
    ]);
  return [
    `### ${name}`,
    "",
    docOf(item),
    ...(links.length
      ? ["", `Includes the fields of ${links.join(", ")}.`]
      : []),
    ...(rows.length ? table(["Property", "Type", "Description"], rows) : []),
  ];
}

/**
 * Documents any other export by its declaration.
 * @param item - The export: a type alias, or a value that is not a function.
 * @returns The description and the declaration: a type alias as the source writes it, a value by its type.
 */
function declarationSection(item: Export): string[] {
  const { name, symbol, checker } = item;
  const [declaration] = symbol.getDeclarations() ?? [];
  const text =
    declaration && ts.isTypeAliasDeclaration(declaration)
      ? declaration.getText().replace(/^export /, "")
      : `const ${name}: ${checker.typeToString(checker.getTypeOfSymbol(symbol))}`;
  return [`### ${name}`, "", docOf(item), "", `${FENCE}ts`, text, FENCE];
}

/**
 * Documents one export.
 * @param item - The export.
 * @param entries - The exports that have an entry on the page.
 * @returns Whether it is a value or a type, and its section of the page.
 */
function section(
  item: Export,
  entries: Export[],
): { kind: "value" | "type"; lines: string[] } {
  const { symbol, checker } = item;
  if (symbol.flags & ts.SymbolFlags.Interface) {
    return { kind: "type", lines: interfaceSection(item, entries) };
  }
  if (symbol.flags & ts.SymbolFlags.TypeAlias) {
    return { kind: "type", lines: declarationSection(item) };
  }
  const [signature] = checker.getSignaturesOfType(
    checker.getTypeOfSymbol(symbol),
    ts.SignatureKind.Call,
  );
  return {
    kind: "value",
    lines: signature
      ? functionSection(item, signature)
      : declarationSection(item),
  };
}

// The checker prints the words of a union in the order in which it first met them. These types are read first, so that
// a field table that holds some of the same words, which `Case` leads to, does not decide the order on the page.
const READ_FIRST = new Set(["TranscriptEvent", "Harness"]);

let cached: string | undefined;

/**
 * Writes the API reference from the doc comments of what the package exports.
 * @returns The body of the page: the functions and values, then the types.
 */
export function apiReference(): string {
  if (cached !== undefined) return cached;
  const entries = readExports();
  for (const item of entries) {
    if (READ_FIRST.has(item.name)) section(item, entries);
  }
  const sections = entries.map((item) => section(item, entries));
  const of = (kind: "value" | "type"): string =>
    sections
      .filter((entry) => entry.kind === kind)
      .map((entry) => entry.lines.join("\n"))
      .join("\n\n");
  cached = `## Functions and values

${of("value")}

## Types

${of("type")}
`;
  return cached;
}
