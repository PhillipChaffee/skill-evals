import { KEY_VARIABLE } from "./baseten.js";
import { DEFAULT_KEY_VAR, DEFAULT_URL } from "./judge/judge-config.js";
import type { Config } from "./project.js";
import { clean } from "./show-text.js";

/**
 * Says what the options of a command give away of this machine, for a person who is about to approve them.
 * @param options - The options after the config file was applied.
 * @returns One line for each: where a secret is sent and which variable holds it, the variables of the shell that the
 *   agent gets, and the paths that the sandbox leaves open. None for options that give nothing away.
 */
export function exposureLines(options: Config): string[] {
  const { judgeApi, judgeUrl, judgeKeyVar, decisionUrl } = options;
  const { env = [], sandboxExpose = [] } = options;
  const sends = (key: string, url: string): string =>
    `sends the secret in $${key} to ${url}`;
  const lines = [
    ...(judgeApi === undefined
      ? []
      : [
          `the judge ${sends(judgeKeyVar ?? DEFAULT_KEY_VAR, judgeUrl ?? DEFAULT_URL)}`,
        ]),
    ...(decisionUrl === undefined
      ? []
      : [`each decision check ${sends(KEY_VARIABLE, decisionUrl)}`]),
    ...(env.length === 0
      ? []
      : [
          `the agent gets these variables of your shell: ${env.map((name) => `$${name}`).join(", ")}`,
        ]),
    ...(sandboxExpose.length === 0
      ? []
      : [`the sandbox lets the agent read ${sandboxExpose.join(", ")}`]),
  ];
  return lines.map(clean);
}
