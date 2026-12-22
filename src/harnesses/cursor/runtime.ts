import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isObject } from "../../scope.js";

const PEER = "@cursor/sdk";
const VERSION = "1.6.0";
const NODE_MAJOR = 22;
const NODE_MINOR = 13;

const CURSOR_RUNTIME = `${PEER}@${VERSION}`;
const CURSOR_NODE_FLOOR = `Node >=${String(NODE_MAJOR)}.${String(NODE_MINOR)}`;
export const CURSOR_REQUIREMENTS = `${CURSOR_RUNTIME} beside skill-evals and ${CURSOR_NODE_FLOOR}`;
export const CURSOR_UNAVAILABLE = `Cursor SDK unavailable: requires ${CURSOR_RUNTIME} and ${CURSOR_NODE_FLOOR}`;
export const CURSOR_PLUGIN_ERROR =
  "Cursor SDK cannot load a plugin subject; use a skills subject or none";
export const CURSOR_MODEL_ERROR =
  "Cursor SDK needs an explicit model; set --model or the case model";
export const CURSOR_JUDGE_MODEL_ERROR =
  "the Cursor SDK judge needs an explicit model; set --judge-model, --model or the case judgeModel";

/**
 * Checks whether the current Node runtime satisfies the Cursor SDK version floor.
 * @returns Whether `process.versions.node` is at least 22.13.
 */
export function supportsCursorNode(): boolean {
  const [majorText, minorText] = process.versions.node.split(".");
  const major = Number(majorText);
  const minor = Number(minorText);
  return major > NODE_MAJOR || (major === NODE_MAJOR && minor >= NODE_MINOR);
}

/**
 * Versions evidence for the Cursor actor without resolving or importing the SDK.
 * @param id - The actor harness id.
 * @returns The runtime marker for Cursor, absent for every other actor.
 */
export const cursorIdentity = (id: string): string | undefined =>
  id === "cursor" ? CURSOR_RUNTIME : undefined;

/**
 * Versions SDK judge evidence independently of the actor.
 * @param harness - The judge's harness and its invocation revision.
 * @param harness.id - Determines whether this is an SDK judge.
 * @param harness.argvRevision - The revision that distinguishes launch behavior.
 * @returns The Cursor judge identity, absent for every other harness.
 */
export function cursorJudgeIdentity({
  id,
  argvRevision,
}: {
  id: string;
  argvRevision: number;
}): string | undefined {
  const runtime = cursorIdentity(id);
  return runtime === undefined
    ? undefined
    : `${id}:${runtime}:${String(argvRevision)}`;
}

const resolvePeer = () => import.meta.resolve(PEER);

/**
 * Finds the manifest governing the resolved ESM file, not the case directory.
 * @param file - The SDK entry path returned by Node.
 * @returns The decoded nearest manifest, or null when no directory owns it.
 */
function manifestOf(file: string): unknown {
  for (let dir = path.dirname(file); ;) {
    const manifest = path.join(dir, "package.json");
    if (fs.existsSync(manifest))
      return JSON.parse(fs.readFileSync(manifest, "utf8"));
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Locates the pinned optional peer without loading SDK code or consulting the case's cwd.
 * @param resolve - The ESM resolution step; defaults to resolving from this module.
 * @returns The verified ESM URL and version, or null if unavailable in this Node process.
 */
export function cursorRuntime(
  resolve = resolvePeer,
): { url: string; version: string } | null {
  if (!supportsCursorNode()) return null;
  try {
    const url = resolve();
    const file = fileURLToPath(url);
    if (!fs.statSync(file).isFile()) return null;
    const manifest = manifestOf(file);
    return isObject(manifest) &&
      manifest["name"] === PEER &&
      manifest["version"] === VERSION
      ? { url, version: VERSION }
      : null;
  } catch {
    return null;
  }
}
