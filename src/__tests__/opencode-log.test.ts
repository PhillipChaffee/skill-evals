import { expect, test } from "vitest";
import { ranBy } from "../testing/harness-run.js";

const OPENCODE = "opencode";
const LIMIT =
  "AI_APICallError: Free usage limit reached. Free models work in OpenCode";
/**
 * Makes the shell command that logs an error the way OpenCode 1.19.6 does (captured from a real run).
 * @param error - The error's text.
 * @param message - The entry's own message.
 * @returns The command.
 */
const logs = (error: string, message = '"stream error"'): string =>
  `echo 'timestamp=2027-01-02T00:39:54.762Z level=ERROR run=b4a22ba8 message=${message} providerID=opencode small=false error.error=${JSON.stringify(error)}' >&2`;
const UNRELATED =
  'echo \'timestamp=2027-01-02T00:39:53.000Z level=ERROR run=b4a22ba8 message="Failed to fetch models.dev" cause="usage limit reached"\' >&2';

test("a used-up limit that OpenCode waits on ends the run at once, with the limit as its error", async () => {
  const { error, stoppedBy, ending, durationMs } = await ranBy(
    OPENCODE,
    `${UNRELATED}; ${logs(LIMIT)}; sleep 15`,
  );
  expect(error).toBe(LIMIT);
  expect(stoppedBy).toBe("agent");
  expect(ending.exec.kind).toBeNull();
  expect(durationMs).toBeLessThan(10_000);
});

test("an error that OpenCode tries again does not end the run, and a timeout names it", async () => {
  const busy = "AI_APICallError: Service unavailable";
  const { error, stoppedBy } = await ranBy(
    OPENCODE,
    `${logs(busy)}; sleep 15`,
    { timeoutSeconds: 1 },
  );
  expect(stoppedBy).toBe("timeout");
  expect(error).toBe(
    `timed out after 1 s; the last error that opencode logged: ${busy}`,
  );
});

test("an error event that only points to the log is replaced by what the log says", async () => {
  const event = (message: string) =>
    `echo '${JSON.stringify({ type: "error", sessionID: "s", error: { data: { message } } })}'`;
  const logged = logs(
    "ProviderModelNotFoundError: Model not found: a/b.",
    "failed",
  );
  const vague = "Unexpected server error. Check server logs for details.";
  const of = async (message: string) =>
    (await ranBy(OPENCODE, `${event(message)}; ${logged}; exit 1`)).error;
  expect(await of(vague)).toBe(
    "ProviderModelNotFoundError: Model not found: a/b.",
  );
  expect(await of("The key is wrong")).not.toContain("Model not found");
});
