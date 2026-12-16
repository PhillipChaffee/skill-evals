import fs from "node:fs";
import path from "node:path";
import type { McpRegistration, McpServerEntry } from "./types.js";

/** The stdio config inside the sealed mock directory. */
export const MCP_CONFIG = "servers.json";
const INDENT = 2;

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
