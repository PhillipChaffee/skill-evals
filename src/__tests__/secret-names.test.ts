import { expect, test } from "vitest";
import { noteSecretVariables, redact } from "../secrets.js";

/**
 * Tells whether the value of a variable is a secret.
 * @param name - The variable.
 * @returns True when a text that holds its value is redacted.
 */
function isSecret(name: string): boolean {
  const value = `${name}:the-value`;
  noteSecretVariables({ [name]: value }, [name]);
  return redact(value) !== value;
}

test.each([
  "GITHUB_PAT",
  "PAT",
  "DB_PASS",
  "PASS",
  "SMTP_PASSWD",
  "GPG_PASSPHRASE",
  "DB_PWD",
  "NPM_AUTH",
  "AUTH_HEADER",
  "SLACK_WEBHOOK_URL",
  "WEBHOOK",
  "GITHUB_TOKEN",
  "PGPASSWORD",
])("%s names a secret", (name) => {
  expect(isSecret(name)).toBe(true);
});

test.each([
  "MY_PATH",
  "PATTERN",
  "COMPAT_MODE",
  "GIT_AUTHOR_NAME",
  "COMPASS_HOME",
  "PASSING",
  "PWD",
  "OLDPWD",
  "AUTHORITY",
])("%s does not", (name) => {
  expect(isSecret(name)).toBe(false);
});
