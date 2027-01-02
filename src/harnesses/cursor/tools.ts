import { MCP_NAME, isServerName } from "../../mcp/contracts.js";
import { toolKey } from "../../mcp/types.js";
import { isObject } from "../../scope.js";
import { canonical } from "../../tree-hash.js";
import type { Dispatch, ToolKind } from "../shared.js";
import { TOOL_KINDS, toolCall } from "../shared.js";
import type { CursorToolCallEvent, CursorToolResultEvent } from "./end.js";

/** An update that cannot be evidence. Its message holds fixed words and names, and never what a tool got or gave. */
export class CursorToolError extends TypeError {}

const KINDS: Record<string, ToolKind> = {
  read: "read",
  shell: "shell",
  edit: "edit",
  delete: "edit",
  grep: "search",
  glob: "search",
  ls: "search",
  task: "subagent",
};

const asString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;
const isKind = (kind: unknown): kind is ToolKind =>
  TOOL_KINDS.some((known) => known === kind);
const duration = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const only = (value: object, fields: string): boolean => {
  const allowed = fields.split(" ");
  return Object.keys(value).every((key) => allowed.includes(key));
};

const validDispatch = (value: unknown): boolean =>
  value === undefined ||
  (isObject(value) &&
    [value["type"], value["model"], value["effort"]].every(
      (field) => field === null || typeof field === "string",
    ));

/**
 * Reserves qualified names for canonical MCP tools, not native tool names.
 * @param name - The name on the private call frame.
 * @param kind - The kind on that frame.
 * @returns Whether the kind and name agree.
 */
function validCallKind(name: string, kind: unknown): boolean {
  const dot = name.indexOf(".");
  if (dot !== -1)
    return (
      kind === "mcp" &&
      isServerName(name.slice(0, dot)) &&
      MCP_NAME.test(name.slice(dot + 1))
    );
  return name !== "mcp" && kind === toolCall(KINDS, name, {}).kind;
}

const REQUIRED_ARG: Record<string, string> = {
  read: "path",
  edit: "path",
  delete: "path",
  shell: "command",
};

const hasRequiredArg = (
  name: string,
  input: Record<string, unknown>,
): boolean => {
  const key = REQUIRED_ARG[name];
  return key === undefined || Boolean(asString(input[key]));
};

/**
 * Validates the tool-specific portion of a private event before pairing.
 * @param value - The decoded event whose step the stream parser checks separately.
 * @returns Whether this is a supported call or result with no derived metadata.
 */
export function isCursorToolEvent(
  value: Record<string, unknown>,
): value is (CursorToolCallEvent | CursorToolResultEvent) &
  Record<string, unknown> {
  const { type, role, name, kind, callId } = value;
  if (typeof callId !== "string" || callId === "") return false;
  if (type === "tool_call") {
    const { input, dispatch, turn } = value;
    return (
      role === "assistant" &&
      typeof turn === "number" &&
      typeof name === "string" &&
      name !== "" &&
      validCallKind(name, kind) &&
      isObject(input) &&
      hasRequiredArg(name, input) &&
      validDispatch(dispatch) &&
      (name !== "task" ||
        dispatch === undefined ||
        canonical(dispatch) === canonical(dispatchOf(input))) &&
      only(value, "type role turn callId name kind input dispatch")
    );
  }
  const { isError, output, durationMs } = value;
  return (
    type === "tool_result" &&
    role === "tool" &&
    typeof isError === "boolean" &&
    (name === undefined || !!asString(name)) &&
    (kind === undefined || isKind(kind)) &&
    (output === undefined || typeof output === "string") &&
    (durationMs === undefined || duration(durationMs)) &&
    only(value, "type role turn callId name kind isError output durationMs")
  );
}

/**
 * Preserves the dispatch decision without using the child agent's response.
 * @param args - The Task arguments, before any child agent has started.
 * @returns The requested type and model, with no inferred effort.
 */
function dispatchOf(args: Record<string, unknown>): Dispatch {
  const type = isObject(args["subagentType"]) ? args["subagentType"] : {};
  const { kind, name } = type;
  return {
    type: (kind === "custom" ? asString(name) : asString(kind)) ?? null,
    model: asString(args["model"]) ?? null,
    effort: null,
  };
}

/**
 * Reads both output streams from a completed shell call, including an empty reply.
 * @param value - The SDK's shell success payload, also used for nonzero exits.
 * @returns The output and failure bit, with the time reported by the shell.
 * @throws {CursorToolError} When the completion does not report its exit and output.
 */
function shellResult(value: Record<string, unknown>) {
  const { stdout, stderr, exitCode, signal, executionTime } = value;
  if (
    typeof stdout !== "string" ||
    typeof stderr !== "string" ||
    !Number.isSafeInteger(exitCode)
  ) {
    throw new CursorToolError("incomplete Cursor shell result");
  }
  const separator = stdout && stderr && !stdout.endsWith("\n") ? "\n" : "";
  return {
    output: stdout + separator + stderr,
    isError: exitCode !== 0 || (typeof signal === "string" && signal !== ""),
    durationMs: executionTime,
  };
}

/**
 * Selects public output from the SDK's success payload. Task conversation steps
 * and raw SDK error objects are not transcript output.
 * @param name - The SDK tool's discriminator.
 * @param value - The nested success payload.
 * @returns Tool output, absent where the SDK gives no public text or searched files.
 * @throws {CursorToolError} For a read completion without observed content.
 */
function outputOf(
  name: string,
  value: Record<string, unknown>,
): string | undefined {
  switch (name) {
    case "read":
      if (typeof value["content"] !== "string") {
        throw new CursorToolError("incomplete Cursor read result");
      }
      return value["content"];
    case "edit":
      return asString(value["diffString"]);
    case "grep":
      return JSON.stringify({
        workspaceResults: value["workspaceResults"],
        activeEditorResult: value["activeEditorResult"],
      });
    case "glob":
      return JSON.stringify(value["files"]);
    case "ls":
      return JSON.stringify(value["directoryTreeRoot"]);
    case "task":
      return asString(value["resultSuffix"]);
    default:
      return undefined;
  }
}

/**
 * Interprets an explicit completion, including failure inside a success wrapper.
 * @param name - The SDK tool's discriminator.
 * @param result - The SDK's nested status envelope.
 * @returns The fields that can safely be promoted to transcript evidence.
 * @throws {CursorToolError} For a completion without a readable outcome.
 */
function completion(name: string, result: unknown) {
  if (!isObject(result))
    throw new CursorToolError("missing Cursor tool result");
  const { status, value } = result;
  if (status === "error") return { isError: true };
  if (status !== "success" || !isObject(value)) {
    throw new CursorToolError("invalid Cursor tool result");
  }
  if (value["status"] === "error" || value["isError"] === true) {
    return { isError: true };
  }
  if (name === "shell") return shellResult(value);
  return {
    output: outputOf(name, value),
    isError: false,
    durationMs: value["durationMs"],
  };
}

type ToolContext = {
  servers: Readonly<Record<string, unknown>>;
  call: CursorToolCallEvent | undefined;
  turn: number;
};

/**
 * Reads the SDK's MCP success wrapper, including tool-reported failures.
 * @param result - The SDK's completion envelope.
 * @returns The complete text and tool error bit.
 * @throws {CursorToolError} When there is no complete textual MCP result.
 */
function mcpResult(result: unknown): { output: string; isError: boolean } {
  const value =
    isObject(result) && result["status"] === "success"
      ? result["value"]
      : undefined;
  if (
    !isObject(value) ||
    typeof value["isError"] !== "boolean" ||
    !Array.isArray(value["content"])
  )
    throw new CursorToolError("incomplete Cursor MCP result");
  const parts: string[] = [];
  for (const item of value["content"] as unknown[]) {
    if (!isObject(item) || Object.keys(item).some((key) => key !== "text"))
      throw new CursorToolError("invalid Cursor MCP content");
    const { text } = item;
    if (!isObject(text) || typeof text["text"] !== "string")
      throw new CursorToolError("invalid Cursor MCP content");
    parts.push(text["text"]);
  }
  if (!parts.length) throw new CursorToolError("missing Cursor MCP text");
  return { output: parts.join(""), isError: value["isError"] };
}

/**
 * Normalizes a committed SDK MCP update without borrowing anything from the journal.
 * @param args - The SDK MCP invocation envelope.
 * @param context - The open call and allowed servers.
 * @returns The canonical tool name and observed input.
 * @throws {CursorToolError} For a foreign, malformed or contradictory invocation.
 */
function mcpInvocation(args: Record<string, unknown>, context: ToolContext) {
  const { call, servers } = context;
  const { providerIdentifier: provider, toolName: tool, args: input } = args;
  if (
    typeof provider !== "string" ||
    !isServerName(provider) ||
    !Object.hasOwn(servers, provider) ||
    typeof tool !== "string" ||
    !MCP_NAME.test(tool) ||
    !isObject(input)
  )
    throw new CursorToolError("invalid Cursor MCP invocation");
  if (call && canonical(input) !== canonical(call.input))
    throw new CursorToolError("contradictory Cursor MCP input");
  return { name: toolKey(provider, tool), input };
}

/**
 * Translates an SDK MCP start or completion update into a closed wire event.
 * @param delta - The committed SDK update.
 * @param callId - The namespaced call identifier.
 * @param context - The requesting step, allowed servers, and open call.
 * @returns The MCP tool call or result event.
 */
function mcpToolEvent(
  delta: Record<string, unknown>,
  callId: string,
  context: ToolContext,
): CursorToolCallEvent | CursorToolResultEvent {
  const tool = delta["toolCall"] as Record<string, unknown>;
  const { name, input } = mcpInvocation(
    tool["args"] as Record<string, unknown>,
    context,
  );
  if (delta["type"] === "tool-call-started") {
    return {
      role: "assistant",
      type: "tool_call",
      callId,
      name,
      kind: "mcp",
      input: structuredClone(input),
      turn: context.turn,
    };
  }
  const { output, isError } = mcpResult(tool["result"]);
  return {
    role: "tool",
    type: "tool_result",
    callId,
    name,
    kind: "mcp",
    turn: context.turn,
    output,
    isError,
  };
}

/**
 * Translates a committed SDK tool update, without using partial arguments.
 * @param delta - An SDK tool start or completion.
 * @param callId - The already namespaced ID used by both events.
 * @param context - The one-based requesting step, allowed servers and open call.
 * @returns The claim or outcome to pass to `numbered`.
 * @throws {CursorToolError} When the update cannot establish the call or its outcome.
 */
export function cursorTool(
  delta: unknown,
  callId: string,
  context: ToolContext,
): CursorToolCallEvent | CursorToolResultEvent {
  if (!isObject(delta) || !isObject(delta["toolCall"])) {
    throw new CursorToolError("missing Cursor tool call");
  }
  const { type: name, args, result } = delta["toolCall"];
  if (typeof name !== "string" || !name || !isObject(args)) {
    throw new CursorToolError("invalid Cursor tool call");
  }
  if (!hasRequiredArg(name, args)) {
    throw new CursorToolError("missing Cursor identifying argument");
  }
  if (name === "mcp") return mcpToolEvent(delta, callId, context);
  const { turn } = context;
  if (delta["type"] === "tool-call-started") {
    const snapshot = structuredClone(args);
    return {
      role: "assistant",
      type: "tool_call",
      callId,
      name,
      kind: toolCall(KINDS, name, {}).kind,
      input: snapshot,
      turn,
      ...(name === "task" ? { dispatch: dispatchOf(snapshot) } : {}),
    };
  }
  if (delta["type"] !== "tool-call-completed") {
    throw new CursorToolError("uncommitted Cursor tool update");
  }
  const { output, isError, durationMs } = completion(name, result);
  return {
    role: "tool",
    type: "tool_result",
    callId,
    name,
    turn,
    isError,
    ...(output !== undefined && { output }),
    ...(duration(durationMs) && { durationMs }),
  };
}
