import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Located } from "./harnesses/index.js";

/**
 * Says, once for each harness, that its runs are billed to an API key although a subscription login is there. The key
 * is often set for the judge only, and the agent's runs are the larger bill.
 * @param chosen - The harnesses under test.
 * @param judgeKey - The judge API's own key variable, to name in the advice.
 */
export function warnBilledKey(chosen: Located[], judgeKey: string): void {
  for (const { harness } of chosen) {
    const { id, keyOverLogin, authFiles } = harness;
    if (!keyOverLogin || !process.env[keyOverLogin.key]) continue;
    const file = authFiles.find((one) =>
      fs.existsSync(path.join(os.homedir(), one)),
    );
    const login = process.env[keyOverLogin.login]
      ? keyOverLogin.login
      : file && `~/${file}`;
    if (!login) continue;
    console.error(
      `skill-evals: warning: the ${id} runs are billed to ${keyOverLogin.key}, not to the subscription login in ${login}, because ${id} uses the key when both are there; to use the login, unset ${keyOverLogin.key}, and put a key for the judge in ${judgeKey}`,
    );
  }
}
