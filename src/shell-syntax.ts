/** A loop whose body is being read. */
export interface Loop {
  name: string;
  /** The values that the body has not run with. */
  rest: string[];
  /** Where the body starts. */
  start: number;
}

/** The command being read. */
export interface Command {
  words: string[];
  inputs: string[];
  /** The body of its here-document. */
  body: string;
}

/** A here-document whose body starts on the next line. */
export interface Heredoc {
  delimiter: string;
  owner: Command;
}

/** A position in a text, shared by the subshells that read it. */
export interface Cursor {
  text: string;
  at: number;
}

export const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);
const SCRIPT_FLAG = /^-[a-z]*c[a-z]*$/;
export const ASSIGNS = new Set([
  "export",
  "readonly",
  "local",
  "declare",
  "typeset",
]);
export const VARIABLE = /\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/y;
// An expansion that is left as it is: `$((...))` or `${...}`.
export const KEPT = /\$\(\(.*?(?:\)\)|$)|\$\{.*?(?:\}|$)/sy;
export const BACKTICKS = /`((?:[^`\\]|\\.)*)`?/sy;
// `>`, `>>`, `>|`, `>&`, `<`, `<&`, `<>`, `<<`, `<<-` and `<<<`, each with the descriptor in front of it.
export const REDIRECTION = /(?:&|\d+)?(?:>>|>\||>&|>|<<<|<<-|<<|<&|<>|<)/y;
export const OPERATOR = /\|\||&&|\|&|;;&|;;|;&|[;|&\n]/y;
export const ESCAPABLE_IN_QUOTES = new Set(['"', "\\", "$", "`"]);
const BEFORE_TILDE = /^(?:[A-Za-z_]\w*=)?$/;
const AFTER_TILDE = /^(?:[\s/;&|)]|$)/;
// Words that may stand before a command, and start or end no loop.
export const KEYWORDS = new Set([
  ...["if", "then", "elif", "else", "fi", "do"],
  ...["{", "}", "!"],
]);

/**
 * Starts a word.
 * @returns An empty one.
 */
export const newWord = () => ({ text: "", begun: false, quoted: false });

/**
 * Starts a command.
 * @returns An empty one.
 */
export const newCommand = (): Command => ({ words: [], inputs: [], body: "" });

/**
 * Matches a sticky expression at the cursor.
 * @param expression - An expression with the `y` flag.
 * @param cursor - Where to match; left where it is.
 * @returns The match that starts there, or null.
 */
export function matchAt(
  expression: RegExp,
  cursor: Cursor,
): RegExpExecArray | null {
  expression.lastIndex = cursor.at;
  return expression.exec(cursor.text);
}

/**
 * Finds the script that a shell is given.
 * @param operands - The words after the shell's name.
 * @param body - The body of its here-document.
 * @returns The word after `-c`, else the body; "" when it has neither.
 */
export function scriptOf(operands: string[], body: string): string {
  const flag = operands.findIndex((word) => SCRIPT_FLAG.test(word));
  return (flag < 0 ? undefined : operands[flag + 1]) ?? body;
}

/**
 * Reads the body of a here-document, which is text and no command.
 * @param cursor - Where the body starts; moved to after the line that ends it.
 * @param delimiter - The line that ends it.
 * @returns The lines of the body.
 */
export function bodyAt(cursor: Cursor, delimiter: string): string {
  const start = cursor.at;
  while (cursor.at < cursor.text.length) {
    const from = cursor.at;
    const newline = cursor.text.indexOf("\n", from);
    const end = newline < 0 ? cursor.text.length : newline;
    cursor.at = end + 1;
    if (cursor.text.slice(from, end).trim() === delimiter)
      return cursor.text.slice(start, from);
  }
  return cursor.text.slice(start);
}

/**
 * Tells whether a character that was just read means the home directory.
 * @param char - The character.
 * @param word - The word before it.
 * @param cursor - Where the text goes on.
 * @returns True for a `~` at the start of a word or of a value, when the name ends there.
 */
export const isTilde = (char: string, word: string, cursor: Cursor): boolean =>
  char === "~" &&
  BEFORE_TILDE.test(word) &&
  AFTER_TILDE.test(cursor.text.charAt(cursor.at));
