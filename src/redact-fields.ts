import { redact } from "./secrets.js";

/**
 * What stays as it is in a value: `true` keeps all of it, `"agent"` keeps nothing, the names of fields included, because
 * an agent chose them, and a list of fields says it of each. A field that is not listed is free text, so that a new one
 * never leaks. What is said of a list is said of its items.
 */
export type Kept<T> =
  | true
  | "agent"
  | (T extends readonly (infer Each)[]
      ? Kept<Each>
      : { readonly [Field in keyof T]?: Kept<NonNullable<T[Field]>> });

/** `Kept`, as the walk reads it. */
type Rule = true | "agent" | { readonly [field: string]: Rule } | undefined;

/**
 * Takes the secrets out of a value, field by field.
 * @param value - Some JSON.
 * @param rule - What stays.
 * @returns A copy with the rest redacted.
 */
function walk(value: unknown, rule: Rule): unknown {
  if (rule === true) return value;
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map((each) => walk(each, rule));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, each]) =>
      rule === "agent"
        ? [redact(name), walk(each, rule)]
        : [name, walk(each, rule?.[name])],
    ),
  );
}

/**
 * Takes the secrets out of the free text of a value, and never out of the names in it: a case, a skill or a folder may
 * be called what a password is, and a later command finds the runs by those names.
 * @param value - Some JSON, or a list of it.
 * @param kept - What stays as it is.
 * @returns A copy that may be kept and shown.
 */
export const redactFields = <T>(value: T, kept: Kept<T>): T =>
  walk(value, kept) as T;
