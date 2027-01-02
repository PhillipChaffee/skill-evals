/** The flags that bound what a run may do and ask before it does it. `FLAGS` checks them against `FlagSpec`. */
export const SAFETY_FLAGS = {
  sandbox: {
    kind: "switch" as const,
    value: "",
    description:
      'Run each harness process in an OS sandbox: bwrap on Linux, sandbox-exec on macOS. The workspace, the throwaway home and the run\'s own temp directory are writable and everything else is read-only; a case with `network: "off"` gets no network. Setup steps and `command` checks run outside it. It exits 2 when no backend is installed. A case with `network: "off"` or `"provider-only"` is not applicable without it, and `provider-only` is not applicable with it.',
    default: "off: the harness runs as you",
  },
  yes: {
    kind: "switch" as const,
    value: "",
    description:
      "Run cases that have not been approved, without asking. On a terminal skill-evals shows what the cases that it has not seen would run, asks, and remembers a yes until a file of the cases directory or the config file changes; without a terminal it exits 2 unless this is given. validate asks only for --deep, and rejudge only when a command check runs or a key of yours is sent. It does not remember a --yes.",
    default: "off: ask on a terminal, refuse without one",
  },
  "show-prompts": {
    as: "showPrompts" as const,
    kind: "switch" as const,
    value: "",
    description:
      "Print what each selected case sends and runs: every prompt, whether a history preamble is added, the variables, the names of the files and the mock MCP servers that it brings, the setup steps and command checks as the shell gets them, and the rubrics; and which secrets and variables the options give away. A character that a terminal would not show is written out.",
    default: "off",
  },
};
