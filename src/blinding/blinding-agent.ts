import type { Case } from "../cases/cases.js";
import type { History } from "../history/history-types.js";
import type { McpCatalog } from "../mcp/types.js";

/** A piece of what the agent reads, with the place to name it by. */
export interface Source {
  where: string;
  text: string;
}

/**
 * Collects every string of a JSON value, keys included.
 * @param value - Parsed JSON.
 * @returns The strings, in document order.
 */
function stringsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsOf);
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, one]) => [
      key,
      ...stringsOf(one),
    ]);
  }
  return [];
}

/**
 * Lists the texts of a conversation that already happened.
 * @param history - The messages.
 * @param where - Names the conversation.
 * @returns Each message's text, and each tool call's name, input and output.
 */
function historySources(history: History, where: string): Source[] {
  return history.flatMap((message, index) => [
    { where: `${where}, message ${String(index + 1)}`, text: message.text },
    ...(message.toolCalls ?? []).flatMap((call) =>
      stringsOf([call.name, call.input, call.output]).map((text) => ({
        where: `${where}, a tool call of message ${String(index + 1)}`,
        text,
      })),
    ),
  ]);
}

/**
 * Lists what the user says in the case.
 * @param caseDef - A loaded case, which may be one variant of a case file.
 * @returns The prompt, or each turn's message, with the arguments of a user invocation. The names of skills are the
 *   subject's and are left out.
 */
function promptSources(caseDef: Case): Source[] {
  if (caseDef.turns === null) {
    return [{ where: "the prompt", text: caseDef.prompt }];
  }
  return caseDef.turns.flatMap((turn, index): Source[] => {
    const where = `turn ${String(index + 1)}`;
    if ("prompt" in turn) return [{ where, text: turn.prompt }];
    if ("reply" in turn) {
      return [{ where: `${where} (a reply)`, text: turn.reply.prompt }];
    }
    if ("invoke" in turn && turn.invoke.args !== undefined) {
      return [{ where: `${where} (an invocation)`, text: turn.invoke.args }];
    }
    return [];
  });
}

/**
 * Lists the texts of the case's mock MCP servers: the names, tool descriptions, input schemas and response texts.
 * @param catalog - The same catalog the runner stages.
 * @returns The visible strings and where the case author can find them.
 */
function mcpSources(catalog: McpCatalog): Source[] {
  return Object.entries(catalog.tools).flatMap(([server, tools]) =>
    Object.entries(tools).flatMap(([name, tool]): Source[] => {
      const file = `${catalog.directories[server] ?? server}/${name}.json`;
      return [
        { where: `the name of ${file}`, text: `${server}/${name}.json` },
        { where: `the description of ${file}`, text: tool.description },
        ...stringsOf(tool.inputSchema).map((text) => ({
          where: `the input schema of ${file}`,
          text,
        })),
        ...tool.sequence.map(({ text }, i) => ({
          where: `mcpResponses["${server}.${name}"][${String(i)}]`,
          text,
        })),
      ];
    }),
  );
}

/**
 * Lists every text of a case that the agent reads: what the user says, the conversation and earlier sessions that are
 * seeded, and the mock servers. Subject content (skill names, rules, agent definitions) and the judge's prompt are not
 * the case's, and are left out.
 * @param caseDef - A loaded case, which may be one variant of a case file.
 * @returns The texts, each with where it is.
 */
export function agentSources(caseDef: Case): Source[] {
  return [
    ...promptSources(caseDef),
    ...historySources(caseDef.history ?? [], "history.json"),
    ...(caseDef.sessions ?? []).flatMap((session) => [
      { where: `the id of session ${session.id}`, text: session.id },
      ...(session.cwd === undefined
        ? []
        : [{ where: `session ${session.id}`, text: session.cwd }]),
      ...historySources(session.messages, `session ${session.id}`),
    ]),
    ...(caseDef.mcp === undefined ? [] : mcpSources(caseDef.mcp)),
    ...Object.entries(caseDef.env).flatMap(([name, value]) => [
      { where: `the name of the variable ${name}`, text: name },
      { where: `the value of the variable ${name}`, text: value },
    ]),
  ];
}
