import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { MCP_CONFIG } from "../mcp/stdio.js";
import type { McpServerEntry } from "../mcp/types.js";

type Stdio = Omit<McpServerEntry, "name"> & { type: "stdio" };
type Servers = Record<string, Stdio>;
type StagedServers = Record<string, Stdio & { env: { CALLS_LOG: string } }>;

/**
 * Reads the sealed registration written by `writeMcpConfig` for this attempt.
 * @param dir - The staged directory from the worker request.
 * @param turnIndex - The user prompt whose discovery the server must record.
 * @returns The local SDK options, with the receipt environment scoped to each server.
 */
export function cursorServers(dir: string, turnIndex: number): Servers {
  const { mcpServers } = JSON.parse(
    fs.readFileSync(path.join(dir, MCP_CONFIG), "utf8"),
  ) as { mcpServers: StagedServers };
  return Object.fromEntries(
    Object.entries(mcpServers).map(([name, { command, args, env }]) => [
      name,
      {
        type: "stdio",
        command,
        args,
        env: {
          CALLS_LOG: env.CALLS_LOG,
          DISCOVERY_TURN: String(turnIndex),
        },
      },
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
