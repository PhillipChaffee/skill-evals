/** The seconds a run may take when its case does not say. */
export const DEFAULT_TIMEOUT_SECONDS = 600;

/** Reads one key of a case file with its type's parser; undefined when the file leaves the key out. */
export type Read = (key: string) => unknown;

/**
 * Reads the keys that label a case and override the command's settings for it.
 * @param read - Reads a key of the case file.
 * @returns The labels and overrides, with their defaults for the keys the file leaves out.
 */
export const settingsOf = (read: Read) => ({
  tags: (read("tags") as string[] | undefined) ?? [],
  description: read("description") as string | undefined,
  targets: (read("targets") as string[] | undefined) ?? [],
  kind: read("kind") as string | undefined,
  expected: read("expected") as string | undefined,
  guard: (read("guard") as boolean | undefined) ?? false,
  reps: read("reps") as number | undefined,
  model: read("model") as string | undefined,
  judgeModel: read("judgeModel") as string | undefined,
  env: (read("env") as Record<string, string> | undefined) ?? {},
  minDelta: read("minDelta") as number | undefined,
});
