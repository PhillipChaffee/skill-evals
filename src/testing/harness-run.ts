import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";
import { HARNESSES } from "../harnesses/index.js";
import type { SessionInput, SessionResult } from "../session/session.js";
import { session } from "../session/session.js";

const EXECUTABLE = 0o755;
const TIMEOUT_SECONDS = 20;

/**
 * Writes a stand-in harness that lasts as long as the test.
 * @param script - The body of a bash script; its arguments are the harness's.
 * @returns The path of the executable.
 */
function standIn(script: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stand-in-"));
  onTestFinished(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const bin = path.join(dir, "harness");
  fs.writeFileSync(bin, `#!/bin/bash\n${script}\n`);
  fs.chmodSync(bin, EXECUTABLE);
  return bin;
}

/**
 * Runs one prompt in a stand-in harness, as a run of a case does.
 * @param id - The adapter that starts it and reads its stream.
 * @param script - The body of the stand-in.
 * @param options - Settings of the session to change.
 * @returns What the session left.
 * @throws {Error} For an id that no adapter has.
 */
export function ranBy(
  id: string,
  script: string,
  options: Partial<SessionInput> = {},
): Promise<SessionResult> {
  const harness = HARNESSES.find((one) => one.id === id);
  if (harness === undefined) throw new Error(`no harness "${id}"`);
  return session(
    {
      harness,
      bin: standIn(script),
      subject: null,
      prompt: "go",
      timeoutSeconds: TIMEOUT_SECONDS,
      ...options,
    },
    (result) => result,
  );
}
