import fs from "node:fs";
import path from "node:path";
import { mcpDirectoryOf } from "../case-dirs.js";
import { UsageError, isObject, messageOf } from "../scope.js";
import { parseResponse, readContracts } from "./mock-server.js";
import type {
  McpCatalog,
  McpContract,
  McpResponse,
  QueuedTool,
} from "./types.js";
import { MCP_NAME } from "./types.js";

type Contracts = Map<string, Map<string, McpContract>>;
type Where = { dir: string; file: string; root: string };

const byCodeUnit = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;
const sortedEntries = <T>(map: Map<string, T>): [string, T][] =>
  [...map.entries()].sort(([a], [b]) => byCodeUnit(a, b));
const isServerName = (name: string): boolean =>
  MCP_NAME.test(name) && !name.includes("__");

/**
 * Throws a `UsageError` with explicit `never` narrowing for TypeScript control flow.
 * @param message - Diagnostic message to report to the caller.
 * @throws {UsageError} Always.
 */
function fail(message: string): never {
  throw new UsageError(message);
}

/**
 * Recursively freezes plain objects and arrays in a JSON-shaped snapshot.
 * @param value - Value to freeze in place.
 * @returns The same value, deeply frozen.
 */
function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  for (const item of Object.values(value) as unknown[]) deepFreeze(item);
  return Object.freeze(value);
}

/**
 * Reports an error from the standalone readers as a case input error.
 * @param read - The shared contract or reply reader to call.
 * @returns The validated input.
 * @throws {UsageError} With the reader's diagnostic if it rejects the input.
 */
function readCaseInput<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    fail(messageOf(error));
  }
}

/**
 * Resolves a `mcpResponses` key against the catalog's declared servers and tools.
 * @param target - A key of `mcpResponses`, expected to be `<server>.<tool>`.
 * @param contracts - Declared servers and their tools.
 * @param file - The case file path for error messages.
 * @returns The validated server and tool names.
 * @throws {UsageError} When the key is malformed or names an unknown server or tool.
 */
function resolveTarget(
  target: string,
  contracts: Contracts,
  file: string,
): { server: string; tool: string } {
  const label = `${file}: mcpResponses["${target}"]`;
  const dot = target.indexOf(".");
  const server = dot > 0 ? target.slice(0, dot) : "";
  const tool = dot > 0 ? target.slice(dot + 1) : "";
  const valid =
    dot > 0 &&
    target.indexOf(".", dot + 1) === -1 &&
    isServerName(server) &&
    MCP_NAME.test(tool);
  if (!valid)
    fail(`${label}: target must be "<server>.<tool>" for a declared tool`);
  const serverTools = contracts.get(server);
  if (!serverTools)
    fail(
      `${label}: unknown server "${server}"; selected servers: ${[...contracts.keys()].sort(byCodeUnit).join(", ")}`,
    );
  if (!serverTools.has(tool))
    fail(
      `${label}: server "${server}" has no tool "${tool}"; declared tools: ${[...serverTools.keys()].sort(byCodeUnit).join(", ")}`,
    );
  return { server, tool };
}

/**
 * Validates `mcpResponses` against the declared servers and tools.
 * @param replies - The raw `mcpResponses` value from the case file.
 * @param contracts - Declared server names mapped to their tool contracts.
 * @param file - The case file path, for diagnostics.
 * @returns Qualified `<server>.<tool>` keys mapped to validated response queues.
 * @throws {UsageError} When `replies` is not an object, targets an undeclared server or tool, or contains an invalid response.
 */
function readReplies(
  replies: unknown,
  contracts: Contracts,
  file: string,
): Map<string, readonly McpResponse[]> {
  const queues = new Map<string, readonly McpResponse[]>();
  if (replies === undefined) return queues;
  if (!isObject(replies))
    fail(
      `${file}: "mcpResponses" must be an object mapping "<server>.<tool>" to a list of responses`,
    );
  for (const [target, queue] of Object.entries(replies)) {
    const { server, tool } = resolveTarget(target, contracts, file);
    const label = `${file}: mcpResponses["${target}"]`;
    if (!Array.isArray(queue)) fail(`${label} must be a list of responses`);
    queues.set(
      `${server}.${tool}`,
      queue.map((one: unknown, i) =>
        readCaseInput(() => parseResponse(one, `${label}[${String(i)}]`)),
      ),
    );
  }
  return queues;
}

/**
 * Fails with a migration diagnostic when a case without explicit `mcp` refs still has a `<case>/mcp` entry.
 * @param dir - The case's directory.
 * @param file - The case file path, for the error message.
 * @throws {UsageError} When any `<case>/mcp` entry (directory, file, or link) exists.
 */
function rejectLegacyMcp(dir: string, file: string): void {
  const legacyDir = path.join(dir, "mcp");
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(legacyDir);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return;
    fail(`${file}: cannot inspect legacy mcp entry: ${messageOf(error)}`);
  }
  const suggested = stat.isDirectory()
    ? fs
        .readdirSync(legacyDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => `./mcp/${e.name}`)
        .sort(byCodeUnit)
    : [];
  const hint =
    suggested.length > 0
      ? `"mcp": ${JSON.stringify(suggested)}`
      : '"mcp": ["./mcp/<server>"]';
  fail(
    `${file}: found legacy mcp/ entry without explicit "mcp" references; add ${hint} and move tool responses into "mcpResponses", or remove mcp/`,
  );
}

/**
 * Resolves each `mcp` directory reference and reads its schema-only tool contracts.
 * @param where - The case's directory, its case file for diagnostics, and the cases root.
 * @param refs - Non-empty list of relative server directory paths.
 * @returns Maps of server name to root-relative directory and server name to tool contracts.
 * @throws {UsageError} On invalid paths, invalid or duplicate server names, empty servers, or bad contracts.
 */
function readServers(
  where: Where,
  refs: readonly string[],
): { dirs: Map<string, string>; contracts: Contracts } {
  const dirs = new Map<string, string>();
  const contracts: Contracts = new Map();
  for (const ref of refs) {
    const { dir, relative } = mcpDirectoryOf(where, ref);
    const server = path.basename(dir);
    if (!isServerName(server))
      fail(
        `${where.file}: mcp: ${ref} has invalid server name "${server}"; must match ${String(MCP_NAME)} without "__"`,
      );
    const prev = dirs.get(server);
    if (prev !== undefined)
      fail(
        `${where.file}: mcp: duplicate server name "${server}" from ${ref} (already selected from ${prev})`,
      );
    const found = readCaseInput(() =>
      readContracts(dir, {
        server,
        where: `${where.file}: mcp (${ref}): ${relative}`,
      }),
    );
    dirs.set(server, relative);
    contracts.set(server, new Map(Object.entries(found)));
  }
  return { dirs, contracts };
}

/**
 * Resolves a case's explicitly listed mock MCP server directories and joins their contracts with `mcpResponses`.
 * @param where - The case's directory, its case file for diagnostics, and the cases root.
 * @param refs - The case's `mcp` list of relative server directory paths; undefined when omitted.
 * @param replies - The case's `mcpResponses` map; undefined when omitted.
 * @returns The immutable catalog snapshot, or undefined when the case declares no `mcp` servers.
 * @throws {UsageError} When `refs` is missing with `replies` or a legacy `<case>/mcp` entry; when any reference is
 *   invalid, escaping, symlinked, held out, empty, duplicated, or holds non-regular or invalid tool files; or when
 *   `replies` is malformed or targets an undeclared tool.
 */
export function loadCatalog(
  where: Where,
  refs: readonly string[] | undefined,
  replies: unknown,
): McpCatalog | undefined {
  if (refs === undefined) {
    if (replies !== undefined)
      fail(
        `${where.file}: "mcpResponses" requires "mcp" to list the server directories this case uses`,
      );
    rejectLegacyMcp(where.dir, where.file);
    return undefined;
  }
  if (refs.length === 0)
    fail(`${where.file}: "mcp" must be a non-empty list of server directories`);
  const { dirs, contracts } = readServers(where, refs);
  const queues = readReplies(replies, contracts, where.file);
  const tools = Object.fromEntries(
    sortedEntries(contracts).map(([server, serverTools]) => [
      server,
      Object.fromEntries(
        sortedEntries(serverTools).map(([tool, c]): [string, QueuedTool] => [
          tool,
          { ...c, sequence: queues.get(`${server}.${tool}`) ?? [] },
        ]),
      ),
    ]),
  );
  return deepFreeze({
    servers: [...contracts.keys()].sort(byCodeUnit),
    directories: Object.fromEntries(sortedEntries(dirs)),
    tools,
  });
}
