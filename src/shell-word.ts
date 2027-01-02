const SAFE_WORD = /^[A-Za-z0-9_./-]+$/;

/**
 * Quotes a word for the shell, where it needs quotes.
 * @param word - A path, an id or a command.
 * @returns The word as it is when the shell would read it as one word, else in single quotes.
 */
export const shellWord = (word: string): string =>
  SAFE_WORD.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
