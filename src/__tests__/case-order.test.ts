import { expect, onTestFinished, test, vi } from "vitest";
import { loadCases } from "../cases/cases.js";
import { sandbox } from "../testing/sandbox.js";

test("cases run in the same order whatever language the machine is set to", () => {
  // Danish sorts "aa" after "z", and Czech sorts "ch" after "h".
  const danish = new Intl.Collator("da");
  const compare = vi
    .spyOn(String.prototype, "localeCompare")
    .mockImplementation(function (this: string, other: string) {
      return danish.compare(this, other);
    });
  onTestFinished(() => {
    compare.mockRestore();
  });
  const box = sandbox();
  const ids = ["zeta", "aaron", "hello", "checks"];
  for (const id of ids) {
    box.write(`cases/${id}/prompt.md`, "say hello\n");
    box.write(`cases/${id}/case.json`, {
      checks: [{ type: "file_exists", path: "a" }],
    });
  }
  const loaded = loadCases(`${box.root}/cases`).map(({ id }) => id);
  expect(loaded).toEqual(["aaron", "checks", "hello", "zeta"]);
});
