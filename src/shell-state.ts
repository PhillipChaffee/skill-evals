import path from "node:path";

/** One simple command of a shell text. */
export interface ShellCommand {
  /** The command's name and operands, unquoted, without assignments, redirections and wrappers such as `sudo`. */
  words: string[];
  /** The files that `<` feeds to it. */
  inputs: string[];
  /** The directory it runs in, as far as the `cd`s before it tell. */
  cwd: string;
}

/** What all the shells of one text share. */
export interface Session {
  found: ShellCommand[];
  /** How many more loop passes and scripts are read, so that a text that runs itself ends. A long one counts as several. */
  left: number;
}

const ASSIGNMENT = /^([A-Za-z_]\w*)=(.*)$/s;
const MAX_VALUE = 10_000;
const MAX_DEPTH = 50;

// A pass over more text than this counts as several.
const PASS_LENGTH = 1000;

/** What a shell knows while it runs. */
export class Shell {
  readonly session: Session;
  private readonly variables: Map<string, string>;
  private readonly depth: number;

  /**
   * Starts a shell.
   * @param session - Where its commands go.
   * @param variables - The variables whose value is known, `HOME` and `PWD` among them.
   * @param depth - How many shells it is in.
   */
  constructor(session: Session, variables: Map<string, string>, depth = 0) {
    this.session = session;
    this.variables = variables;
    this.depth = depth;
  }

  /**
   * Reads `HOME`.
   * @returns The home directory.
   */
  get home(): string {
    return this.variables.get("HOME") ?? "~";
  }

  /**
   * Reads `PWD`.
   * @returns The working directory.
   */
  get cwd(): string {
    return this.variables.get("PWD") ?? "";
  }

  /**
   * Limits how deep shells nest.
   * @returns Whether it may start another one.
   */
  get nests(): boolean {
    return this.depth < MAX_DEPTH;
  }

  /**
   * Counts one more pass of a loop, or one more script, by its text: a long body in a loop cannot hold the process.
   * @param length - How many characters it reads.
   * @returns Whether it may be read.
   */
  passes(length: number): boolean {
    const { session } = this;
    if (session.left <= 0) return false;
    session.left -= 1 + Math.floor(length / PASS_LENGTH);
    return true;
  }

  /**
   * Starts a subshell, whose changes end with it.
   * @returns A shell that knows the same.
   */
  subshell(): Shell {
    return new Shell(this.session, new Map(this.variables), this.depth + 1);
  }

  /**
   * Reads a variable.
   * @param name - Its name.
   * @returns Its value; undefined when the text does not show it.
   */
  get(name: string): string | undefined {
    return this.variables.get(name);
  }

  /**
   * Sets a variable. A value that grew out of any real use is not kept.
   * @param name - The variable.
   * @param value - Its value.
   */
  set(name: string, value: string): void {
    if (value.length <= MAX_VALUE) this.variables.set(name, value);
  }

  /**
   * Sets a variable for each word that assigns one.
   * @param words - The words, such as `NAME=value`.
   */
  assign(words: string[]): void {
    for (const word of words) {
      const [, name, value = ""] = ASSIGNMENT.exec(word) ?? [];
      if (name !== undefined) this.set(name, value);
    }
  }

  /**
   * Changes the directory. One that only a command substitution or an unknown variable tells is not known here.
   * @param operands - The words after `cd`.
   */
  enter(operands: string[]): void {
    const [to = this.home] = operands.filter((word) => !/^-./.test(word));
    const target = to === "-" ? this.get("OLDPWD") : to;
    if (target === undefined || target.includes("$")) return;
    const { cwd } = this;
    this.set("PWD", path.resolve(cwd, target));
    this.set("OLDPWD", cwd);
  }
}
