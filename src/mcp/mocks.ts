import fs from "node:fs";
import path from "node:path";
import { mcpDirectoryOf } from "../case-dirs.js";
import { UsageError, isObject, messageOf } from "../scope.js";
import type {
  McpCatalog,
  McpContract,
  McpResponse,
  McpSource,
  QueuedTool,
} from "./types.js";
import { MCP_NAME } from "./types.js";

const JSON_FILE = ".json";
const CONTRACT_KEYS = ["description", "inputSchema"];
const TOOL_KEYS = [...CONTRACT_KEYS, "responses"];
const RESPONSE_KEYS = ["when", "text", "isError"];

type Obj = Record<string, unknown>;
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
 * Checks that an object has no key besides the known ones.
 * @param given - The parsed object.
 * @param known - The keys it may have.
 * @param where - Names the file and the place in it, for the message.
 * @throws {UsageError} Naming the first unknown key and the keys that are allowed.
 */
function requireKnownKeys(given: Obj, known: string[], where: string): void {
  const unknown = Object.keys(given).find((key) => !known.includes(key));
  if (unknown !== undefined)
    fail(`${where}: unknown key "${unknown}"; allowed: ${known.join(", ")}`);
}

/**
 * Reads the `when` of a response: argument names with patterns that must compile.
 * @param value - The parsed value.
 * @param where - Names the file and the response, for the message.
 * @returns The map.
 * @throws {UsageError} When it is no object of strings, or a pattern is not a regular expression.
 */
function readWhen(value: unknown, where: string): Record<string, string> {
  if (!isObject(value))
    fail(
      `${where}: "when" must be an object of argument names to regular expressions`,
    );
  return Object.fromEntries(
    Object.entries(value).map(([name, pattern]) => {
      if (typeof pattern !== "string")
        fail(
          `${where}: when.${name} must be a regular expression, as a string`,
        );
      try {
        new RegExp(pattern);
      } catch (error) {
        fail(
          `${where}: when.${name} is not a regular expression: ${messageOf(error)}`,
        );
      }
      return [name, pattern];
    }),
  );
}

/**
 * Reads one response of a tool.
 * @param value - The parsed value.
 * @param where - Names the file and the response, for the message.
 * @returns The response as the mock server will use it, with `isError` left out when the file does.
 * @throws {UsageError} For an unknown key, a missing or non-string `text`, a non-boolean `isError`, or a bad `when`.
 */
function readResponse(value: unknown, where: string): McpResponse {
  if (!isObject(value)) fail(`${where}: a response must be an object`);
  requireKnownKeys(value, RESPONSE_KEYS, where);
  const { when, text, isError } = value;
  if (typeof text !== "string") fail(`${where}: "text" must be a string`);
  if (isError !== undefined && typeof isError !== "boolean")
    fail(`${where}: "isError" must be true or false`);
  return {
    ...(when !== undefined && { when: readWhen(when, where) }),
    text,
    ...(isError !== undefined && { isError }),
  };
}

/**
 * Parses a JSON file and requires a plain object at the top level.
 * @param text - The file's UTF-8 text.
 * @param where - Names the file, for error messages.
 * @returns The parsed object.
 * @throws {UsageError} When the text is not valid JSON or not an object.
 */
function parseJsonObject(text: string, where: string): Obj {
  let given: unknown;
  try {
    given = JSON.parse(text);
  } catch (error) {
    fail(`${where}: ${messageOf(error)}`);
  }
  if (!isObject(given)) fail(`${where}: must be an object`);
  return given;
}

/**
 * Validates `description` and `inputSchema` on a parsed tool object.
 * @param given - The parsed object.
 * @param where - Names the file, for error messages.
 * @returns The validated contract.
 * @throws {UsageError} When `description` is not a string or `inputSchema` is not an object.
 */
function readContractFields(given: Obj, where: string): McpContract {
  const { description, inputSchema } = given;
  if (typeof description !== "string")
    fail(`${where}: "description" must be a string`);
  if (!isObject(inputSchema)) fail(`${where}: "inputSchema" must be an object`);
  return { description, inputSchema };
}

/**
 * Iterates validated regular `<tool>.json` files in one server directory.
 * @param dir - The server directory's absolute path.
 * @param prefix - Diagnostic prefix naming the server directory.
 * @param onFile - Called for each valid regular tool file with its name, text, and diagnostic path.
 * @throws {UsageError} When the directory is empty or holds any non-regular or invalidly named entry.
 */
function visitToolFiles(
  dir: string,
  prefix: string,
  onFile: (tool: string, text: string, where: string) => void,
): void {
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => byCodeUnit(a.name, b.name));
  if (entries.length === 0) fail(`${prefix}: holds no tool files`);
  for (const entry of entries) {
    const tool = entry.name.endsWith(JSON_FILE)
      ? entry.name.slice(0, -JSON_FILE.length)
      : "";
    const filePath = path.join(dir, entry.name);
    const where = `${prefix}/${entry.name}`;
    if (
      !entry.isFile() ||
      !fs.lstatSync(filePath).isFile() ||
      !MCP_NAME.test(tool)
    )
      fail(
        `${where}: only regular files named <tool>.json are allowed, with a tool name that matches ${String(MCP_NAME)}; links are not followed`,
      );
    onFile(tool, fs.readFileSync(filePath, "utf8"), where);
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
        readResponse(one, `${label}[${String(i)}]`),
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
    const map = new Map<string, McpContract>();
    visitToolFiles(
      dir,
      `${where.file}: mcp (${ref}): ${relative}`,
      (t, txt, w) => {
        const given = parseJsonObject(txt, w);
        if (Object.hasOwn(given, "responses"))
          fail(
            `${w}: tool definitions may not embed "responses"; move scripted replies to mcpResponses["${server}.${t}"] in case.json`,
          );
        requireKnownKeys(given, CONTRACT_KEYS, w);
        map.set(t, readContractFields(given, w));
      },
    );
    dirs.set(server, relative);
    contracts.set(server, map);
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

/**
 * Loads the mock MCP servers of a case: `mcp/<server>/<tool>.json`.
 * @param caseDir - The case's directory.
 * @param file - The case file, for an error message.
 * @returns The servers, or null when the case has no `mcp/` directory.
 * @throws {UsageError} When `mcp` is invalid or any server or tool file is invalid.
 */
export function loadMcp(caseDir: string, file: string): McpSource | null {
  const dir = path.join(caseDir, "mcp");
  let found: fs.Stats;
  try {
    found = fs.lstatSync(dir);
  } catch {
    return null;
  }
  if (!found.isDirectory())
    fail(`${file}: mcp must be a directory, not a link or file`);
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  if (entries.length === 0) fail(`${file}: mcp/ holds no server`);
  for (const entry of entries) {
    if (!entry.isDirectory() || !isServerName(entry.name))
      fail(
        `${file}: mcp/${entry.name} must be a directory named like ${String(MCP_NAME)}, without "__"`,
      );
    visitToolFiles(
      path.join(dir, entry.name),
      `${file}: mcp/${entry.name}`,
      (_t, txt, w) => {
        const given = parseJsonObject(txt, w);
        requireKnownKeys(given, TOOL_KEYS, w);
        readContractFields(given, w);
        const { responses } = given;
        if (!Array.isArray(responses) || responses.length === 0)
          fail(`${w}: "responses" must be a non-empty list`);
        responses.forEach((one: unknown, i) =>
          readResponse(one, `${w} responses[${String(i)}]`),
        );
      },
    );
  }
  return { dir, servers: entries.map((entry) => entry.name).sort() };
}
