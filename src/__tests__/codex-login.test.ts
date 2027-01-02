import { expect, test } from "vitest";
import { codexLogin } from "../harnesses/codex/login.js";

const EXPIRES = 1_800_000_000;
const MS = 1000;

/**
 * Writes a token with some claims.
 * @param claims - What the token says.
 * @returns A JSON Web Token without a real signature.
 */
const token = (claims: unknown): string =>
  `head.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sign`;

test("the copy of a ChatGPT login has no refresh token, and its end when the token states one", () => {
  const copy = (access: unknown) =>
    codexLogin.copy(
      JSON.stringify({
        mode: "chatgpt",
        tokens: { access_token: access, refresh_token: "once" },
      }),
    );
  const whole = copy(token({ exp: EXPIRES }));
  expect(JSON.parse(whole.text ?? "")).toMatchObject({
    mode: "chatgpt",
    tokens: { refresh_token: "" },
  });
  expect(whole.expiresAt).toBe(EXPIRES * MS);
  for (const unknown of [
    ...[token({ exp: "soon" }), token(null), "no-dots", "a.%%%.c", undefined],
  ]) {
    const { text, expiresAt } = copy(unknown);
    expect(text).not.toContain("once");
    expect(expiresAt).toBeNull();
  }
});

test("an API key login and a file that is no login are kept as they are", () => {
  for (const text of ['{"OPENAI_API_KEY":"k"}', "[1]", "{broken"]) {
    expect(codexLogin.copy(text)).toEqual({ text, expiresAt: null });
  }
});
