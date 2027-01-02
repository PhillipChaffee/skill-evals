/**
 * Makes a stand-in for Codex that prints one stream and keeps some rollouts.
 * @param stream - What it prints.
 * @param rollouts - What each rollout file holds.
 * @returns The body of the stand-in.
 */
export const codex = (stream: string, ...rollouts: string[]): string =>
  [
    'dir="$CODEX_HOME/sessions/2027/01/02"; mkdir -p "$dir"',
    ...rollouts.map(
      (text, at) =>
        `cat > "$dir/rollout-${String(at)}.jsonl" <<'END'\n${text}\nEND`,
    ),
    `cat <<'END'\n${stream}\nEND`,
  ].join("\n");

/**
 * Makes the first line of a rollout.
 * @param id - The thread.
 * @param parent - The thread that started it; null for the main one.
 * @param role - The role that the subagent was given; null for none.
 * @returns The line.
 */
export const meta = (
  id: string,
  parent: string | null,
  role: string | null = null,
) => ({
  type: "session_meta",
  payload: {
    id,
    parent_thread_id: parent,
    source: { subagent: { thread_spawn: { agent_role: role } } },
  },
});
