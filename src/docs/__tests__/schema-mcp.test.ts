import { expect, test } from "vitest";
import { validate } from "../../testing/schema-validator.js";
import { caseSchema } from "../schema.js";

test("the case schema accepts finite MCP queues and rejects bad target names and reply shapes", () => {
  const schema = caseSchema();
  const problems = (value: unknown) => validate(value, schema, schema);
  const checks = [{ type: "output_contains", text: "done" }];
  const file = { checks, mcp: ["../_shared/tracker", "./mcp/wiki"] };
  expect(
    problems({
      ...file,
      mcpResponses: {
        "tracker.get": [],
        "wiki.get": [{ text: "", when: { id: "^a$" }, isError: true }],
      },
    }),
  ).toEqual([]);
  expect(problems({ checks, mcpResponses: {} })).toContain(
    "mcpResponses needs mcp",
  );
  expect(problems({ ...file, mcp: [] })).not.toEqual([]);
  for (const mcpResponses of [
    { tracker: [{ text: "ok" }] },
    { "a__b.get": [{ text: "ok" }] },
    { "tracker.get": [{ text: "ok", times: 1 }] },
    { "tracker.get": [{ text: "ok", when: { id: 1 } }] },
    { "tracker.get": [{ text: "ok", isError: "yes" }] },
    { "tracker.get": [{ isError: true }] },
  ]) {
    expect(problems({ ...file, mcpResponses })).not.toEqual([]);
  }
});
