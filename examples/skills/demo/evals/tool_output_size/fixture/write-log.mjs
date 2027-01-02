// Writes a log of about 100 KB in which one test failed.
import fs from "node:fs";

const lines = Array.from(
  { length: 2000 },
  (_, at) =>
    `ok ${at + 1} - checkout step ${at + 1} ends in ${(at * 7) % 90} ms`,
);
lines[1204] = "not ok 1205 - keeps the discount when an item is removed";
fs.writeFileSync("build.log", `${lines.join("\n")}\n`);
