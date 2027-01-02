import path from "node:path";
import { loadCatalog } from "../mcp/mocks.js";
import { TOOL } from "./mcp.js";
import { sandbox } from "./sandbox.js";

/** The name of the planted server, whose one tool is `get`. */
export const SERVER = "tracker";

/** Where the sandbox holds that tool. */
export const TOOL_FILE = "cases/evals/c/mcp/tracker/get.json";

/** A harness whose stream shows its MCP calls. */
export const STREAM_MCP = { capabilities: new Set(["mcp" as const]) };

/** A harness that takes the servers and does nothing with them. */
export const UNUSED_REGISTRATION = { id: "pi", registerMcp: () => undefined };

/**
 * Plants one case with one server.
 * @param text - What the tool replies.
 * @returns The sandbox, the servers, and the run's home and workspace.
 */
export function planted(text = "t") {
  const box = sandbox();
  box.write(TOOL_FILE, TOOL);
  const root = path.join(box.root, "cases", "evals");
  const dir = path.join(root, "c");
  const source = loadCatalog(
    { dir, root, file: path.join(dir, "case.json") },
    ["./mcp/tracker"],
    { "tracker.get": [{ text }] },
  );
  if (!source) throw new Error("no test catalog");
  return { box, source, dirs: { home: box.root, workspace: box.root } };
}
