import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { MCP_CONFIG } from "../../mcp/stdio.js";
import type { McpServerEntry } from "../../mcp/types.js";
import { isObject } from "../../scope.js";

type Stdio = Omit<McpServerEntry, "name"> & { type: "stdio" };
type Servers = Record<string, Stdio>;

/**
 * Validates one staged stdio server entry read from disk.
 * @param entry - Unchecked JSON value from `servers.json`.
 * @param turnIndex - The prompt index whose discovery receipt this server records.
 * @returns The validated stdio config with receipt environment variables.
 * @throws {TypeError} When the staged entry is malformed.
 */
function stagedServer(entry: unknown, turnIndex: number): Stdio {
  if (!isObject(entry)) throw new TypeError("invalid staged Cursor MCP server");
  const { command, args, env } = entry;
  if (
    typeof command !== "string" ||
    !Array.isArray(args) ||
    !args.every((arg): arg is string => typeof arg === "string") ||
    !isObject(env) ||
    typeof env["CALLS_LOG"] !== "string"
  ) {
    throw new TypeError("invalid staged Cursor MCP server");
  }
  return {
    type: "stdio",
    command,
    args,
    env: { CALLS_LOG: env["CALLS_LOG"], DISCOVERY_TURN: String(turnIndex) },
  };
}

/**
 * Reads the sealed registration written by `writeMcpConfig` for this attempt.
 * @param dir - The staged directory from the worker request.
 * @param turnIndex - The user prompt whose discovery the server must record.
 * @returns The local SDK options, with the receipt environment scoped to each server.
 * @throws {TypeError} When the staged registration file does not match the expected shape.
 */
export function cursorServers(dir: string, turnIndex: number): Servers {
  const parsed: unknown = JSON.parse(
    fs.readFileSync(path.join(dir, MCP_CONFIG), "utf8"),
  );
  if (!isObject(parsed) || !isObject(parsed["mcpServers"]))
    throw new TypeError("invalid staged Cursor MCP config");
  return Object.fromEntries(
    Object.entries(parsed["mcpServers"]).map(([name, entry]) => [
      name,
      stagedServer(entry, turnIndex),
    ]),
  );
}

/**
 * Checks settings locations before the SDK can start any server from a file.
 * @returns Whether another MCP config is present.
 */
export function hasCursorMcpSettings(): boolean {
  const user = path.join(homedir(), ".cursor");
  return [
    user,
    process.env["CURSOR_CONFIG_DIR"] ?? user,
    path.join(process.cwd(), ".cursor"),
  ].some(
    (root) =>
      fs.lstatSync(path.join(root, "mcp.json"), { throwIfNoEntry: false }) !==
      undefined,
  );
}
