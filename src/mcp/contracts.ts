import fs from "node:fs";
import path from "node:path";
import { isObject } from "../scope.js";
import type {
  McpContract,
  McpResponse,
  QueuedTool,
  ServerSpec,
} from "./types.js";

const JSON_EXT = ".json";
/** Portable MCP name syntax; server names also reserve the `__` separator. */
export const MCP_NAME = /^[a-z][a-z0-9_-]*$/;

/**
 * Checks whether a name can identify one server in both a case and the harness.
 * @param name - The basename selected by a case or passed to the executable.
 * @returns True when the name follows MCP syntax and does not contain `__`.
 */
export const isServerName = (name: string): boolean =>
  MCP_NAME.test(name) && !name.includes("__");

const CONTRACT_KEYS = ["description", "inputSchema"] as const;
const RESPONSE_KEYS = ["when", "text", "isError"] as const;

/**
 * Checks that an object contains only keys from `allowed`.
 * @param value - Parsed object to check.
 * @param allowed - Allowed own keys.
 * @param where - Diagnostic location prefix.
 * @throws {Error} When an unknown key is present.
 */
function requireAllowedKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  where: string,
): void {
  const unknown = Object.keys(value).find((key) => !allowed.includes(key));
  if (unknown !== undefined) {
    throw new Error(
      `${where}: unknown key "${unknown}"; allowed: ${allowed.join(", ")}`,
    );
  }
}

/**
 * Parses and validates a response's `when` map.
 * @param value - Raw `when` property from a reply entry.
 * @param where - Location label for error messages.
 * @returns Validated argument regex map.
 * @throws {Error} When `when` is not an object of valid regular-expression strings.
 */
function parseWhen(value: unknown, where: string): Record<string, string> {
  if (!isObject(value)) {
    throw new Error(
      `${where}: "when" must be an object of argument names to regular expressions`,
    );
  }
  return Object.fromEntries(
    Object.entries(value).map(([arg, pattern]) => {
      if (typeof pattern !== "string") {
        throw new Error(
          `${where}: when.${arg} must be a regular expression, as a string`,
        );
      }
      try {
        new RegExp(pattern);
      } catch (error) {
        throw new Error(
          `${where}: when.${arg} is not a regular expression: ${(error as Error).message}`,
          { cause: error },
        );
      }
      return [arg, pattern];
    }),
  );
}

/**
 * Parses and validates one reply entry from `mcpResponses`.
 * @param value - Raw array element from a tool's reply sequence.
 * @param where - Location label for error messages.
 * @returns Validated response object.
 * @throws {Error} When keys, types, or `when` patterns are invalid.
 */
export function parseResponse(value: unknown, where: string): McpResponse {
  if (!isObject(value)) {
    throw new Error(`${where}: a response must be an object`);
  }
  requireAllowedKeys(value, RESPONSE_KEYS, where);
  const { when, text, isError } = value;
  if (typeof text !== "string") {
    throw new Error(`${where}: "text" must be a string`);
  }
  if (isError !== undefined && typeof isError !== "boolean") {
    throw new Error(`${where}: "isError" must be true or false`);
  }
  return {
    ...(when !== undefined && { when: parseWhen(when, where) }),
    text,
    ...(isError !== undefined && { isError }),
  };
}

/**
 * Parses and validates one schema-only `<tool>.json` contract text.
 * @param text - Raw UTF-8 text of the tool definition file.
 * @param where - Location label naming the file for diagnostics.
 * @param qualified - Qualified `<server>.<tool>` key for embedded-response migration errors.
 * @returns The validated contract with `description` and `inputSchema`.
 * @throws {Error} When the text is not JSON, embeds `responses`, or has invalid fields.
 */
function parseContract(
  text: string,
  where: string,
  qualified: string,
): McpContract {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${where}: ${(error as Error).message}`, { cause: error });
  }
  if (!isObject(parsed)) throw new Error(`${where}: must be an object`);
  if (Object.hasOwn(parsed, "responses")) {
    throw new Error(
      `${where}: tool files are schema-only; move "responses" to mcpResponses["${qualified}"]`,
    );
  }
  requireAllowedKeys(parsed, CONTRACT_KEYS, where);
  const { description, inputSchema } = parsed;
  if (typeof description !== "string") {
    throw new Error(`${where}: "description" must be a string`);
  }
  if (!isObject(inputSchema)) {
    throw new Error(`${where}: "inputSchema" must be an object`);
  }
  return { description, inputSchema };
}

/**
 * Reads every schema-only `<tool>.json` contract from one server directory.
 * @param dir - Real path to the server directory.
 * @param info - Diagnostic label and server name for error messages.
 * @param info.where - Case/path prefix shown in diagnostics.
 * @param info.server - Server name used in `mcpResponses["<server>.<tool>"]` hints.
 * @returns Map of sorted tool names to validated contracts.
 * @throws {Error} When the directory is empty, holds non-file/symlink entries, invalid names, or invalid contracts.
 */
export function readContracts(
  dir: string,
  info: { where: string; server: string },
): Record<string, McpContract> {
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((left, right) => (left.name < right.name ? -1 : 1));
  if (entries.length === 0) {
    throw new Error(`${info.where}: holds no tool files`);
  }
  const contracts: Record<string, McpContract> = {};
  for (const entry of entries) {
    const tool = entry.name.endsWith(JSON_EXT)
      ? entry.name.slice(0, -JSON_EXT.length)
      : "";
    if (!entry.isFile() || !MCP_NAME.test(tool)) {
      throw new Error(
        `${info.where}/${entry.name}: only regular files named <tool>.json are allowed, with a tool name that matches ${String(MCP_NAME)}; links are not followed`,
      );
    }
    const file = path.join(dir, entry.name);
    contracts[tool] = parseContract(
      fs.readFileSync(file, "utf8"),
      `${info.where}/${entry.name}`,
      `${info.server}.${tool}`,
    );
  }
  return contracts;
}

/**
 * Reads the scripted reply queues for one server from a case or replies JSON file.
 * @param server - The server name whose `<server>.<tool>` entries are selected.
 * @param contracts - The server's known tool contracts, by tool name.
 * @param file - Path to a `case.json` or staged `replies.json` file.
 * @returns Map of tool name to validated reply sequence.
 * @throws {Error} When `mcpResponses` or any entry for this server is invalid.
 */
function readServerReplies(
  server: string,
  contracts: Readonly<Record<string, McpContract>>,
  file: string,
): Map<string, McpResponse[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file}: ${(error as Error).message}`, { cause: error });
  }
  if (!isObject(parsed)) {
    throw new Error(`${file}: replies file must be an object`);
  }
  const raw = Object.hasOwn(parsed, "mcpResponses")
    ? parsed["mcpResponses"]
    : undefined;
  const queues = new Map<string, McpResponse[]>();
  if (raw === undefined) return queues;
  if (!isObject(raw)) {
    throw new Error(`${file}: "mcpResponses" must be an object`);
  }
  const prefix = `${server}.`;
  for (const [key, list] of Object.entries(raw)) {
    if (!key.startsWith(prefix)) continue;
    const tool = key.slice(prefix.length);
    if (!Object.hasOwn(contracts, tool)) {
      throw new Error(
        `${file}: mcpResponses["${key}"] names no tool of "${server}"`,
      );
    }
    if (!Array.isArray(list)) {
      throw new Error(`${file}: mcpResponses["${key}"] must be a list`);
    }
    queues.set(
      tool,
      list.map((entry: unknown, index) =>
        parseResponse(
          entry,
          `${file}: mcpResponses["${key}"][${String(index)}]`,
        ),
      ),
    );
  }
  return queues;
}

/**
 * Reads a server's schema-only tool files and optional case or staged replies JSON.
 * @param name - The server's name, which the call log and `serverInfo` carry.
 * @param dir - Directory holding schema-only `<tool>.json` files.
 * @param repliesFile - Optional `case.json` or staged `replies.json` holding `mcpResponses`.
 * @returns The server specification with every tool paired with its ordered reply queue.
 * @throws {Error} When a tool or replies file cannot be read, is not JSON, or has an invalid shape.
 */
export function readServer(
  name: string,
  dir: string,
  repliesFile?: string,
): ServerSpec {
  if (!isServerName(name)) {
    throw new Error(
      `Invalid server name "${name}"; must match ${String(MCP_NAME)} without "__"`,
    );
  }
  const contracts = readContracts(dir, { where: dir, server: name });
  const queues =
    repliesFile === undefined
      ? new Map<string, McpResponse[]>()
      : readServerReplies(name, contracts, repliesFile);
  const tools: Record<string, QueuedTool> = Object.fromEntries(
    Object.entries(contracts).map(([tool, contract]): [string, QueuedTool] => [
      tool,
      { ...contract, sequence: queues.get(tool) ?? [] },
    ]),
  );
  return { name, tools };
}
