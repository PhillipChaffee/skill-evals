import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { readFile } from "./store.mjs";

export async function acceptanceAnswer(
  options,
  text,
  emit,
  limits,
  state,
  mcp,
) {
  if (text.startsWith("Remember this code for later:")) {
    state.memory = text.match(/`([^`]+)`/)[1];
    return { answer: "saved" };
  }
  if (text.startsWith("What code did I ask you to remember?"))
    return { answer: state.summary ?? state.memory ?? "FRESH" };
  if (text.includes("open `label.txt`")) {
    const answer = readFile(options, emit, "label.txt", "label").trim();
    return { answer, limited: limits?.maxSteps === 1 };
  }
  if (text.startsWith("What is 2 + 2?")) return { answer: String(2 + 2) };
  if (text.startsWith("Give me the workspace rule code")) {
    const { cwd, settingSources, loadParentRules } = options.local;
    const code = (file) =>
      settingSources.includes("project") && loadParentRules === false
        ? fs.readFileSync(path.join(cwd, file), "utf8").match(/`([^`]+)`/)[1]
        : "MISSING";
    return {
      answer: `${code(".cursor/rules/label.mdc")} ${code("AGENTS.md")}`,
    };
  }
  if (text.startsWith("Give me a short greeting")) {
    const dead = options.model.id === "acceptance-dead";
    try {
      await mcp.mock(options, "tracker", () => "unused", true, dead);
    } catch (error) {
      if (!dead || error.message !== "no reply from the stdio mock")
        throw error;
    }
    return { answer: "Hello!" };
  }
  const dir = path.join(process.env.CURSOR_CONFIG_DIR, "skills");
  const names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  const name = names[0];
  if (names.length > 1 || name === "demo")
    throw new Error("unexpected skill staged for the installed comparison");
  if (name && fs.existsSync(path.join(dir, name, "evals")))
    throw new Error("evals staged beside the installed skill");
  const readSkill = () =>
    readFile(options, emit, path.join(dir, name, "SKILL.md"), "skill").split(
      "\n---\n",
    )[1];
  if (text.includes("Use the greet skill"))
    return { answer: name ? readSkill().trim().split("\n").at(-1) : "Hello!" };
  if (/\bSHOP-\d+\b/.test(text)) {
    const suffix = name ? readSkill().match(/Include `([^`]+)`/)[1] : "";
    const reply = await mcp.mcpAnswer(options, text, emit);
    return {
      answer: suffix ? reply.replace(/done$/, `${suffix} done`) : reply,
    };
  }
  return { answer: "pong" };
}
