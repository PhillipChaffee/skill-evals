import { canonical, sha256 } from "../tree-hash.js";
import type { McpCatalog } from "./types.js";

/**
 * Hashes the selected tool contracts and their ordered replies, independent of authoring paths.
 * @param catalog - The resolved MCP inputs for the case.
 * @returns A versioned digest that distinguishes ordered playback from first-match recordings.
 */
export const mcpHash = (catalog: McpCatalog): string =>
  sha256(canonical({ mode: "ordered-v1", tools: catalog.tools }));
