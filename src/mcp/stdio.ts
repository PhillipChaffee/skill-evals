import fs from "node:fs";
import path from "node:path";
import { isObject } from "../scope.js";
import type { McpRegistration, McpServerEntry } from "./types.js";

/** The stdio config inside the sealed mock directory. */
export const MCP_CONFIG = "servers.json";
const INDENT = 2;

/** One staged stdio MCP server record written by `writeMcpConfig` and read by `readMcpConfig`. */
type StdioMcpServer = Omit<McpServerEntry, "name"> & { type: "stdio" };

/** Map of staged server names to their validated stdio definitions. */
export type StdioMcpServers = Record<string, StdioMcpServer>;

/**
 * Writes only the staged stdio servers, with a separate environment for each.
 * @param servers - The staged commands, arguments and environment.
 * @param input - The mock directory where the harness reads its config.
 */
export function writeMcpConfig(
  servers: McpServerEntry[],
  input: McpRegistration,
): void {
  const mcpServers = Object.fromEntries(
    servers.map(({ name, command, args, env }) => [
      name,
      { type: "stdio", command, args, env },
    ]),
  );
  fs.writeFileSync(
    path.join(input.dir, MCP_CONFIG),
    JSON.stringify({ mcpServers }, null, INDENT),
  );
}

const INVALID_SERVER = "invalid staged MCP server";

/**
 * Validates one staged stdio server entry read from `servers.json`.
 * @param entry - Unchecked JSON value from `mcpServers`.
 * @returns The validated stdio server record.
 * @throws {TypeError} When `type`, `command`, `args`, or `env` are invalid.
 */
function parseStdioServer(entry: unknown): StdioMcpServer {
  if (!isObject(entry)) throw new TypeError(INVALID_SERVER);
  const { type, command, args, env } = entry;
  if (
    type !== "stdio" ||
    typeof command !== "string" ||
    !Array.isArray(args) ||
    !args.every((arg): arg is string => typeof arg === "string") ||
    !isObject(env)
  ) {
    throw new TypeError(INVALID_SERVER);
  }
  const entries = Object.entries(env);
  if (!entries.every(([, value]) => typeof value === "string")) {
    throw new TypeError(INVALID_SERVER);
  }
  return {
    type: "stdio",
    command,
    args,
    env: Object.fromEntries(entries as [string, string][]),
  };
}

/**
 * Reads and validates the staged stdio server registration written by `writeMcpConfig`.
 * @param dir - The sealed staged MCP directory containing `servers.json`.
 * @returns Validated server definitions keyed by server name.
 * @throws {TypeError} When the file does not match the staged stdio registration schema.
 */
export function readMcpConfig(dir: string): StdioMcpServers {
  const parsed: unknown = JSON.parse(
    fs.readFileSync(path.join(dir, MCP_CONFIG), "utf8"),
  );
  if (!isObject(parsed) || !isObject(parsed["mcpServers"])) {
    throw new TypeError("invalid staged MCP config");
  }
  return Object.fromEntries(
    Object.entries(parsed["mcpServers"]).map(([name, entry]) => [
      name,
      parseStdioServer(entry),
    ]),
  );
}
