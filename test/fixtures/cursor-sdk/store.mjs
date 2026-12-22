import fs from "node:fs";
import path from "node:path";
import process from "node:process";

export class JsonlLocalAgentStore {
  constructor(rootDir) {
    this.rootDir = rootDir;
    const file = path.join(rootDir, "agents.jsonl");
    this.agents = {
      get: async ({ agentId }) =>
        fs.existsSync(file)
          ? (fs
              .readFileSync(file, "utf8")
              .trim()
              .split("\n")
              .map((line) => JSON.parse(line))
              .findLast((row) => row.agentId === agentId) ?? null)
          : null,
    };
    this.save = (row) => {
      fs.mkdirSync(rootDir, { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
    };
  }
}

export function treatment(model) {
  const dir = path.join(process.env.CURSOR_CONFIG_DIR, "skills");
  const placedNames = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  const skill = path.join(dir, "greet");
  return JSON.stringify({
    model,
    placedNames,
    installedEvals: fs.existsSync(path.join(skill, "evals")),
    skill: fs.existsSync(path.join(skill, "SKILL.md"))
      ? fs.readFileSync(path.join(skill, "SKILL.md"), "utf8")
      : null,
  });
}

export function readFile(options, emit, file, callId) {
  const toolCall = { type: "read", args: { path: file } };
  emit({ type: "tool-call-started", callId, toolCall });
  const content = fs.readFileSync(
    path.resolve(options.local.cwd, file),
    "utf8",
  );
  emit({
    type: "tool-call-completed",
    callId,
    toolCall: {
      ...toolCall,
      result: { status: "success", value: { content } },
    },
  });
  return content;
}

export function readCode(options, emit) {
  return readFile(options, emit, "one.txt", "shared-read").trim();
}

export function createActionLog(actionLogUrl) {
  return {
    actions() {
      return fs.existsSync(actionLogUrl)
        ? fs
            .readFileSync(actionLogUrl, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
        : [];
    },
    record(options, action, id, fields) {
      fs.appendFileSync(
        actionLogUrl,
        `${JSON.stringify({ action, id, pid: process.pid, model: options.model.id, ...fields })}\n`,
      );
    },
  };
}
