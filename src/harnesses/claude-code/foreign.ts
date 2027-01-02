import type { Loaded, LoadedSubject } from "../shared.js";
import { foreignPaths, samePath } from "../shared.js";

/**
 * Names what Claude Code loaded that is not the subject's.
 * @param loaded - What the init event reported.
 * @param subject - What the run loaded.
 * @returns The plugin paths other than the subject's copy, and the skills of any plugin but the subject's.
 */
export function foreignOfClaude(
  loaded: Loaded,
  subject: LoadedSubject | null,
): string[] {
  const own = (loaded.plugins ?? [])
    .filter(
      (plugin) =>
        subject?.kind === "plugin" && samePath(plugin.path, subject.dir),
    )
    .map((plugin) => plugin.name);
  // The plugin's name is before the first colon: an agent in a subfolder is `plugin:folder:name`.
  const ofOther = (name: string): boolean => {
    const colon = name.indexOf(":");
    return colon >= 0 && !own.includes(name.slice(0, colon));
  };
  // A plugin's MCP server is `plugin:<plugin>:<server>`; every other server comes from somewhere else.
  const serverIsOwn = (name: string): boolean =>
    own.some((plugin) => name.startsWith(`plugin:${plugin}:`));
  return [
    ...foreignPaths(loaded, subject),
    ...(loaded.rawSkills ?? []).filter(ofOther).map((n) => `skill ${n}`),
    ...(loaded.agents ?? []).filter(ofOther).map((n) => `agent ${n}`),
    ...(loaded.mcpServers ?? [])
      .filter((name) => !serverIsOwn(name))
      .map((n) => `MCP server ${n}`),
  ];
}

/**
 * Drops the plugin prefix of a skill name.
 * @param name - A skill as Claude Code lists it, `skill` or `plugin:skill`.
 * @returns The part after the last colon.
 */
export function lastSegment(name: string): string {
  return name.slice(name.lastIndexOf(":") + 1);
}
