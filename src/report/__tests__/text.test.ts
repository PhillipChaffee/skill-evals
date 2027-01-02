import { expect, test } from "vitest";
import { codeSpan, oneLine, reasonsByRep } from "../text.js";

test("a code span keeps markup as text, whatever backticks the text has", () => {
  expect(codeSpan("<img src=x> @someone [a](b)")).toBe(
    "`<img src=x> @someone [a](b)`",
  );
  expect(codeSpan("a `b` ```c")).toBe("````a `b` ```c````");
  expect(codeSpan("`a`")).toBe("`` `a` ``");
});

test("text of a harness is put on one line with its control and bidi characters visible", () => {
  expect(oneLine(" one\n\ttwo \u001b[31mred\u202e ")).toBe(
    "one two \\x1b[31mred\\u202e",
  );
});

test("a reason that reps share is given once, with their numbers", () => {
  expect(
    reasonsByRep([
      { rep: 1, reason: "no match" },
      { rep: 3, reason: "no match" },
      { rep: 2, reason: "no match" },
      { rep: 4, reason: "timed out" },
      { rep: 5, reason: "no match" },
    ]),
  ).toEqual(["reps 1-3, 5: no match", "rep 4: timed out"]);
  expect(reasonsByRep([])).toEqual([]);
});
