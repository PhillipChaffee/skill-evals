import { onTestFinished } from "vitest";

/**
 * Makes standard output a terminal until the test ends.
 * @param columns - Its width; 0 for one that does not know it.
 * @param colors - Whether it shows colors.
 */
export function terminal(columns: number, colors = false): void {
  const before = Object.getOwnPropertyDescriptors(process.stdout);
  const set = { isTTY: true, columns, hasColors: () => colors };
  for (const [key, value] of Object.entries(set)) {
    Object.defineProperty(process.stdout, key, { value, configurable: true });
    onTestFinished(() => {
      const old = Object.entries(before).find(([name]) => name === key)?.[1];
      Reflect.deleteProperty(process.stdout, key);
      if (old !== undefined) Object.defineProperty(process.stdout, key, old);
    });
  }
}
