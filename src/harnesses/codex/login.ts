import type { LoginCopy } from "../harness.js";
import type { Harness } from "../shared.js";
import { isObject } from "../../scope.js";
import { MS_PER_SECOND } from "../../seconds.js";

/**
 * Reads when a token ends.
 * @param token - A JSON Web Token.
 * @returns Its `exp` claim in milliseconds, or null for a token that states none.
 */
function endOf(token: unknown): number | null {
  if (typeof token !== "string") return null;
  try {
    const claims: unknown = JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"),
    );
    const exp = isObject(claims) ? claims["exp"] : null;
    return typeof exp === "number" ? exp * MS_PER_SECOND : null;
  } catch {
    return null;
  }
}

/**
 * Keeps a ChatGPT login without its refresh token, which works once.
 * @param text - The user's `auth.json`.
 * @returns The same file with an empty refresh token: Codex reads no login from a file that lacks the field. An API-key
 *   login, which has no tokens, is kept as it is.
 */
function copyOf(text: string): LoginCopy {
  let all: unknown;
  try {
    all = JSON.parse(text);
  } catch {
    return { text, expiresAt: null };
  }
  const tokens = isObject(all) ? all["tokens"] : null;
  if (!isObject(all) || !isObject(tokens)) return { text, expiresAt: null };
  return {
    text: JSON.stringify({ ...all, tokens: { ...tokens, refresh_token: "" } }),
    expiresAt: endOf(tokens["access_token"]),
  };
}

export const codexLogin: NonNullable<Harness["login"]> = {
  dir: { variable: "CODEX_HOME", path: ".codex" },
  copy: copyOf,
  // Seen on 0.180.0: it renews a login that is about to end, which `codex login status` does not.
  renew: ["mcp", "list"],
  variables: ["CODEX_API_KEY"],
};
