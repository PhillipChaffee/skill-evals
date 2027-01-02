// Says which sums are wrong.
const { add } = require("../src/add.js");

const wrong = [
  [2, 3, 5],
  [10, -4, 6],
].filter(([a, b, sum]) => add(a, b) !== sum);
for (const [a, b, sum] of wrong) {
  console.log(`FAIL add(${a}, ${b}) is ${add(a, b)}, not ${sum}`);
}
console.log(wrong.length === 0 ? "all passed" : `${wrong.length} failed`);
process.exitCode = wrong.length === 0 ? 0 : 1;
