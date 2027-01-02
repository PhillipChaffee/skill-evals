import path from "node:path";
import { Shell, type Session, type ShellCommand } from "./shell-state.js";
import type { Command, Cursor, Heredoc, Loop } from "./shell-syntax.js";
import {
  ASSIGNS,
  BACKTICKS,
  ESCAPABLE_IN_QUOTES,
  KEPT,
  KEYWORDS,
  OPERATOR,
  REDIRECTION,
  SHELLS,
  VARIABLE,
  bodyAt,
  isTilde,
  matchAt,
  newCommand,
  newWord,
  scriptOf,
} from "./shell-syntax.js";
import { unwrapped } from "./shell-wrappers.js";

const PAIR = 2;
const MAX_PASSES = 1000;

/** Reads the commands of one shell, or of one subshell, from a cursor that it shares with the shells around it. */
class Reader {
  private readonly cursor: Cursor;
  private readonly shell: Shell;
  private readonly closes: boolean;
  /** The word being read. `''` is an empty word, so whether it has `begun` is kept; one that is `quoted` is no keyword. */
  private word = newWord();
  private command = newCommand();
  private heredocs: Heredoc[] = [];
  private loops: Loop[] = [];
  /** How many `case`s are open: a `)` then ends a pattern. */
  private cases = 0;
  /** The redirection whose target the next word is. */
  private redirection: string | null = null;

  /**
   * Starts to read.
   * @param cursor - Where to read; moved.
   * @param shell - What the shell knows; changed as it runs.
   * @param closes - Whether a `)` ends it.
   */
  constructor(cursor: Cursor, shell: Shell, closes = false) {
    this.cursor = cursor;
    this.shell = shell;
    this.closes = closes;
  }

  /** Reads commands until the text ends, or the `)` that closes this subshell. */
  run(): void {
    const { cursor } = this;
    while (cursor.at < cursor.text.length) {
      if (this.step()) return;
      // The end of the text ends a command, and the `done` of a loop may go back from there.
      if (cursor.at >= cursor.text.length) this.endCommand();
    }
  }

  /**
   * Reads one piece of the text.
   * @returns True when the piece closed this subshell.
   */
  private step(): boolean {
    const { cursor } = this;
    const char = cursor.text.charAt(cursor.at);
    if (char === ")") return this.close();
    const read =
      this.comment(char) ||
      this.redirect() ||
      this.quote(char) ||
      this.expand(char, false) ||
      this.open(char) ||
      this.operator();
    if (read) return false;
    cursor.at += 1;
    if (/\s/.test(char)) this.endWord();
    else
      this.add(
        isTilde(char, this.word.text, this.cursor) ? this.shell.home : char,
      );
    return false;
  }

  private add(text: string, quoted = false): void {
    this.word.text += text;
    this.word.begun = true;
    this.word.quoted ||= quoted;
  }

  private comment(char: string): boolean {
    const { cursor } = this;
    if (char !== "#" || this.word.begun) return false;
    const end = cursor.text.indexOf("\n", cursor.at);
    cursor.at = end < 0 ? cursor.text.length : end;
    return true;
  }

  /** Reads what runs in a subshell of its own, from after its `(`. */
  private nested(): void {
    if (this.shell.nests)
      new Reader(this.cursor, this.shell.subshell(), true).run();
  }

  /**
   * Reads a `(`: a subshell, the parentheses of a function definition, or the value of an array.
   * @param char - The character at the cursor.
   * @returns True when it is one.
   */
  private open(char: string): boolean {
    if (char !== "(") return false;
    this.cursor.at += 1;
    const { found } = this.shell.session;
    const before = found.length;
    const array = this.word.text.endsWith("=");
    if (!array) this.word = newWord();
    if (!array && this.command.words[0] !== "for") this.command = newCommand();
    this.nested();
    if (array) found.length = before;
    return true;
  }

  /**
   * Reads a `)`, which ends a subshell or a pattern of a `case`.
   * @returns True when it closed this subshell.
   */
  private close(): boolean {
    this.cursor.at += 1;
    if (this.cases === 0) {
      this.endCommand();
      return this.closes;
    }
    this.word = newWord();
    this.command = newCommand();
    return false;
  }

  /**
   * Reads a redirection's sign, or a process substitution.
   * @returns True when one starts here.
   */
  private redirect(): boolean {
    const { cursor, word } = this;
    const [sign] = matchAt(REDIRECTION, cursor) ?? [];
    if (sign === undefined || (word.begun && /^\d/.test(sign))) return false;
    cursor.at += sign.length;
    if (/^[<>]$/.test(sign) && cursor.text.charAt(cursor.at) === "(") {
      cursor.at += 1;
      this.nested();
      this.add("/dev/fd/0", true);
      return true;
    }
    this.endWord();
    this.redirection = sign;
    return true;
  }

  /**
   * Reads a quoted part of a word, or an escaped character.
   * @param char - The character at the cursor.
   * @returns True when one starts here.
   */
  private quote(char: string): boolean {
    const { cursor } = this;
    const { text } = cursor;
    if (char === "\\") {
      const next = text.charAt(cursor.at + 1);
      cursor.at += PAIR;
      if (next !== "\n") this.add(next, true);
      return true;
    }
    if (char === '"') return this.doubleQuote();
    if (char !== "'") return false;
    const close = text.indexOf("'", cursor.at + 1);
    const end = close < 0 ? text.length : close;
    this.add(text.slice(cursor.at + 1, end), true);
    cursor.at = end + 1;
    return true;
  }

  /**
   * Reads a part of a word in double quotes.
   * @returns True.
   */
  private doubleQuote(): true {
    const { cursor } = this;
    const { text } = cursor;
    cursor.at += 1;
    this.add("", true);
    while (cursor.at < text.length && text.charAt(cursor.at) !== '"') {
      const char = text.charAt(cursor.at);
      if (this.expand(char, true)) continue;
      const next = text.charAt(cursor.at + 1);
      const escapes =
        char === "\\" && (next === "\n" || ESCAPABLE_IN_QUOTES.has(next));
      if (!escapes) this.add(char);
      else if (next !== "\n") this.add(next);
      cursor.at += escapes ? PAIR : 1;
    }
    cursor.at += 1;
    return true;
  }

  /**
   * Reads an expansion: a variable, a command substitution, or one that is left as it is.
   * @param char - The character at the cursor.
   * @param inQuotes - Whether it is inside double quotes.
   * @returns True when one starts here.
   */
  private expand(char: string, inQuotes: boolean): boolean {
    const { cursor } = this;
    if (char === "`") return this.backticks();
    if (char !== "$") return false;
    if (this.variable(inQuotes)) return true;
    const [kept] = matchAt(KEPT, cursor) ?? [];
    const next = cursor.text.charAt(cursor.at + 1);
    if (kept !== undefined) {
      cursor.at += kept.length;
      this.add(kept, true);
    } else if (next === "(") {
      cursor.at += PAIR;
      this.nested();
      this.add("$()", true);
    } else if (!inQuotes && (next === "'" || next === '"')) {
      cursor.at += 1;
    } else return false;
    return true;
  }

  /**
   * Reads a reference to a variable.
   * @param inQuotes - Whether it is inside double quotes, where a value is not split into words.
   * @returns True when one starts here. A variable with no known value is left as it is.
   */
  private variable(inQuotes: boolean): boolean {
    const [all, bare, braced] = matchAt(VARIABLE, this.cursor) ?? [];
    if (all === undefined) return false;
    this.cursor.at += all.length;
    const value = this.shell.get(String(bare ?? braced));
    if (value === undefined || inQuotes) {
      this.add(value ?? all, true);
      return true;
    }
    for (const [at, part] of value.split(/\s+/).entries()) {
      if (at > 0) this.endWord();
      if (part !== "") this.add(part, true);
    }
    return true;
  }

  /**
   * Reads a command substitution in backticks.
   * @returns True.
   */
  private backticks(): true {
    const [all = "`", script = ""] = matchAt(BACKTICKS, this.cursor) ?? [];
    this.cursor.at += all.length;
    this.script(script.replaceAll("\\`", "`"), this.shell.subshell());
    this.add("$()", true);
    return true;
  }

  /**
   * Reads an operator, which ends the command before it. The bodies of here-documents follow a newline.
   * @returns True when one starts here.
   */
  private operator(): boolean {
    const [sign] = matchAt(OPERATOR, this.cursor) ?? [];
    if (sign === undefined) return false;
    this.cursor.at += sign.length;
    this.endWord();
    if (sign === "\n") {
      for (const { delimiter, owner } of this.heredocs.splice(0))
        owner.body += bodyAt(this.cursor, delimiter);
    }
    this.endCommand();
    return true;
  }

  /** Ends the word being read, and puts it where it belongs. */
  private endWord(): void {
    const { word, command, redirection } = this;
    if (!word.begun) return;
    this.word = newWord();
    this.redirection = null;
    if (redirection !== null) {
      if (/^\d*<$/.test(redirection)) command.inputs.push(word.text);
      if (/^\d*<<-?$/.test(redirection))
        this.heredocs.push({ delimiter: word.text, owner: command });
      return;
    }
    const [first] = command.words;
    if (first === undefined && !word.quoted && this.keyword(word.text)) return;
    command.words.push(word.text);
    if (first === "case" && word.text === "in") this.cases += 1;
    else if (first !== "function" || word.text !== "{") return;
    this.command = newCommand();
  }

  /**
   * Handles a word that stands where a command starts.
   * @param word - The word, which had no quotes.
   * @returns True when it is a keyword, which is no part of a command.
   */
  private keyword(word: string): boolean {
    if (word === "while" || word === "until") {
      this.loops.push({ name: "", rest: [], start: 0 });
    } else if (word === "esac") {
      this.cases = Math.max(0, this.cases - 1);
    } else if (word === "done") {
      this.endPass();
    } else {
      return KEYWORDS.has(word);
    }
    return true;
  }

  /** Ends one pass of the body of a loop, and goes back to its start when it has another value. */
  private endPass(): void {
    const loop = this.loops.pop();
    const [value, ...rest] = loop?.rest ?? [];
    const { session } = this.shell;
    if (!loop || value === undefined || session.left <= 0) return;
    session.left -= 1;
    this.cursor.at = loop.start;
    this.shell.set(loop.name, value);
    this.loops.push({ ...loop, rest });
  }

  /** Ends the command being read, and runs it. */
  private endCommand(): void {
    this.endWord();
    const { command } = this;
    this.command = newCommand();
    this.redirection = null;
    if (command.words[0] === "for") {
      const [, name = "", , value, ...rest] = command.words;
      if (value !== undefined) this.shell.set(name, value);
      this.loops.push({ name, rest, start: this.cursor.at });
    } else if (command.words.length > 0) {
      this.execute(command);
    }
  }

  /**
   * Does what a command does to the shell, or records it.
   * @param command - What was read.
   */
  private execute(command: Command): void {
    const { shell } = this;
    const words = unwrapped(command.words);
    const [first, ...operands] = words;
    if (first === undefined) {
      shell.assign(command.words);
      return;
    }
    const name = path.basename(first);
    const script = SHELLS.has(name) ? scriptOf(operands, command.body) : "";
    if (ASSIGNS.has(name)) shell.assign(operands);
    else if (name === "cd" || name === "pushd") shell.enter(operands);
    else if (name === "eval") this.script(operands.join(" "), shell);
    else if (script !== "") this.script(script, shell.subshell());
    else
      shell.session.found.push({
        words,
        inputs: command.inputs,
        cwd: shell.cwd,
      });
  }

  /**
   * Reads the commands of another text.
   * @param text - Such as the script of `sh -c`.
   * @param shell - The shell that runs it.
   */
  private script(text: string, shell: Shell): void {
    const { session } = shell;
    if (!shell.nests || session.left <= 0) return;
    session.left -= 1;
    new Reader({ text, at: 0 }, shell).run();
  }
}

/**
 * Lists the simple commands of a shell text, without running a shell. It reads quotes, comments, here-documents,
 * redirections, subshells, groups, loops, `if` and `case`, command substitutions, and the script of `sh -c` or `eval`.
 * It follows `cd`, and expands `~` and the variables that the text itself sets, or that are `HOME` or `PWD`. Every
 * command counts as run: a branch or a `||` is not decided.
 * @param text - The text of a shell call.
 * @param where - Where the shell starts.
 * @param where.home - The home directory.
 * @param where.cwd - The working directory.
 * @returns The commands in order. One that only sets a variable or changes the directory is left out.
 */
export function shellCommands(
  text: string,
  { home, cwd }: { home: string; cwd: string },
): ShellCommand[] {
  const session: Session = { found: [], left: MAX_PASSES };
  const variables = new Map([
    ["HOME", home],
    ["PWD", cwd],
  ]);
  new Reader({ text, at: 0 }, new Shell(session, variables)).run();
  return session.found;
}
