/**
 * Forms the qualified tool name used in case replies and harness transcripts.
 * @param server - Registered server identifier.
 * @param tool - Contract filename without the extension.
 * @returns The key shared by the catalog, staging and stream checks.
 */
export const toolKey = (server: string, tool: string): string =>
  `${server}.${tool}`;

/** One entry in a mock tool's ordered reply queue. */
export interface McpResponse {
  /** Argument name to a regular expression its value must match. Absent: the response fits every call. */
  readonly when?: Readonly<Record<string, string>>;
  /** The text returned; `{{argument}}` is filled from the call's arguments. */
  readonly text: string;
  /** True for a result that the tool marks as failed. */
  readonly isError?: boolean;
}

/** The schema-only contract of one `<server>/<tool>.json` file. */
export interface McpContract {
  readonly description: string;
  /** The JSON Schema of the tool's arguments, as `tools/list` states it. */
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

/** One tool in a case's catalog: its contract paired with its ordered reply queue. */
export interface QueuedTool extends McpContract {
  /** Replies returned in call order; empty means no scripted replies. */
  readonly sequence: readonly McpResponse[];
}

/** What a server exposes: its name and its queued tools by name. */
export interface ServerSpec {
  name: string;
  tools: Readonly<Record<string, QueuedTool>>;
}

/** The resolved mock MCP servers of one case: contracts joined with its reply queues. */
export interface McpCatalog {
  /** The server names, sorted. */
  readonly servers: readonly string[];
  /** Server name to its directory path relative to the cases root, with `/` separators. */
  readonly directories: Readonly<Record<string, string>>;
  /** Server name to tool name to contract and ordered replies. */
  readonly tools: Readonly<
    Record<string, Readonly<Record<string, QueuedTool>>>
  >;
}

/** What a mock server answered to one call. */
export interface McpAnswer {
  text: string;
  isError: boolean;
}

/** One line of the mock log: a call a mock server answered. */
export interface McpCall {
  server: string;
  tool: string;
  input: unknown;
  response: McpAnswer;
  /** When the server admitted the call, as an ISO 8601 time. */
  at: string;
}

/** One server as a harness is told to start it. */
export interface McpServerEntry {
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** What an adapter gets to register a run's mock servers. */
export interface McpRegistration {
  /** The run's own mock directory, outside the workspace and the home, where the adapter writes its config. */
  dir: string;
  home: string;
  workspace: string;
}
