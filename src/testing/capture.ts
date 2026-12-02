import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";

const script = path.resolve(
  import.meta.dirname,
  "../../scripts/capture-streams.sh",
);

/** What a run of the script printed and exited with. */
export interface Ran {
  status: number;
  stdout: string;
  stderr: string;
}

/**
 * Runs the script.
 * @param args - Its arguments.
 * @param input - Standard input.
 * @returns What it did.
 */
export function capture(args: string[], input?: string): Ran {
  const ran = spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    ...(input === undefined ? {} : { input }),
  });
  return { status: ran.status ?? -1, stdout: ran.stdout, stderr: ran.stderr };
}

/**
 * Writes a file in a directory that the test removes.
 * @param name - The file name.
 * @param text - Its content.
 * @returns Its path.
 */
export function planted(name: string, text: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "capture-"));
  onTestFinished(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, name);
  fs.writeFileSync(file, text);
  return file;
}

/**
 * Builds a string of the shape of a secret from parts, so that this file holds none.
 * @param parts - The pieces, joined.
 * @returns The string.
 */
export const made = (...parts: string[]): string => parts.join("");

/** The first placeholder that the script gives an id. */
export const FIRST = "id-001";
