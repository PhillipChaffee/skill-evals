import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { CALLS_LOG_ENV, DISCOVERY_TURN_ENV } from "../../mcp/mock-server.js";
import type { StdioMcpServers } from "../../mcp/stdio.js";
import { readMcpConfig } from "../../mcp/stdio.js";

/**
 * Reads the sealed registration written by `writeMcpConfig` for this attempt.
 * @param dir - The staged directory from the worker request.
 * @param turnIndex - The user prompt whose discovery the server must record.
 * @returns The local SDK options, with the receipt environment scoped to each server.
 * @throws {TypeError} When the staged registration file does not match the expected shape.
 */
export function cursorServers(dir: string, turnIndex: number): StdioMcpServers {
  let staged: StdioMcpServers;
  try {
    staged = readMcpConfig(dir);
  } catch (error) {
    if (error instanceof TypeError) {
      throw new TypeError(
        `invalid staged Cursor MCP config: ${error.message}`,
        {
          cause: error,
        },
      );
    }
    throw error;
  }
  return Object.fromEntries(
    Object.entries(staged).map(([name, server]) => {
      if (typeof server.env[CALLS_LOG_ENV] !== "string") {
        throw new TypeError("invalid staged Cursor MCP server");
      }
      return [
        name,
        {
          ...server,
          env: { ...server.env, [DISCOVERY_TURN_ENV]: String(turnIndex) },
        },
      ];
    }),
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
