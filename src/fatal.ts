import { EXIT } from "./exit-codes.js";
import { UsageError } from "./scope.js";

/**
 * Tells whether `parseArgs` refused the command line.
 * @param error - What a command threw.
 * @returns True for the errors that `parseArgs` raises, whose code starts with `ERR_PARSE_ARGS`.
 */
const isParseArgsError = (error: unknown): error is Error =>
  error instanceof Error &&
  "code" in error &&
  String(error.code).startsWith("ERR_PARSE_ARGS");

// What the system answers when there is no room, or no right, to write a result.
const CANNOT_WRITE = new Set(["ENOSPC", "EDQUOT", "EROFS"]);

/**
 * Prints an error that is not the command line's: one line when the disk takes no more, else the stack trace.
 * @param error - What was thrown or rejected.
 * @returns 5.
 */
function internal(error: unknown): number {
  if (
    error instanceof Error &&
    "code" in error &&
    CANNOT_WRITE.has(String(error.code))
  ) {
    console.error(
      `skill-evals: cannot write the results: ${error.message}. Make room on that disk, then continue with --resume <the output directory>`,
    );
    return EXIT.error;
  }
  console.error(
    `skill-evals: internal error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  );
  return EXIT.error;
}

/**
 * Reports a failure of a command line.
 * @param error - What the command threw.
 * @returns 2 with one line on standard error for a usage error or a flag that `parseArgs` refused; else 5, with the
 *   stack trace on standard error, or one line when the disk is full.
 */
export function failed(error: unknown): number {
  if (error instanceof UsageError || isParseArgsError(error)) {
    console.error(`skill-evals: ${error.message}`);
    return EXIT.usage;
  }
  return internal(error);
}

/**
 * Reports a failure that nothing caught and ends the process with exit code 5, as `main` does for an internal error.
 * @param error - What was thrown or rejected.
 * @param end - Ends the process. Default: `process.exit`.
 */
export function onFatal(
  error: unknown,
  end: (code: number) => void = (code) => process.exit(code),
): void {
  end(internal(error));
}

/**
 * Makes an uncaught exception and an unhandled rejection end the process with exit code 5, not 1. A reader that closes
 * the pipe of standard output or standard error, as `| head` does, is no failure: the command goes on without it, so
 * that the runs it pays for are finished and kept.
 */
export function installFatalHandlers(): void {
  for (const stream of [process.stdout, process.stderr]) {
    stream.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") onFatal(error);
    });
  }
  process.on("uncaughtException", (error) => {
    onFatal(error);
  });
  process.on("unhandledRejection", (reason) => {
    onFatal(reason);
  });
}
