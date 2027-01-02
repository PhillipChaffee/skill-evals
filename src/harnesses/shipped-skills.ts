/**
 * The skills a harness ships and its skill tool loads, by harness id: the names its own listing holds with nothing
 * installed. Claude Code: the `skills` of the init events of 2.1.335 and 2.1.358. OpenCode: the skills that 1.19.6 says
 * are available when a name is not found. The other harnesses read skills as files, so no name can stand for two.
 */
export const SHIPPED_SKILLS: Readonly<
  Record<string, readonly string[] | undefined>
> = {
  "claude-code": [
    "batch",
    "claude-api",
    "claude-approvals",
    "code-review",
    "dataviz",
    "debug",
    "deep-research",
    "design",
    "design-sync",
    "doctor",
    "eval-builder",
    "fewer-permission-prompts",
    "loop",
    "plugin-authoring",
    "run",
    "run-skill-generator",
    "schedule",
    "simplify",
    "update-config",
    "verify",
    "workflow-authoring",
  ],
  opencode: ["customize-opencode"],
};
