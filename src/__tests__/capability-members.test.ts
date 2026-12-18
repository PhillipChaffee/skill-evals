import { expect, test } from "vitest";
import { HARNESSES } from "../harnesses/index.js";
import { CAPABILITY_MEMBERS } from "../testing/lacking.js";

test("every adapter has each member that a capability it declares needs", () => {
  const gaps = HARNESSES.flatMap((harness) =>
    [...harness.capabilities].flatMap((capability) =>
      (CAPABILITY_MEMBERS[capability] ?? [])
        .filter((member) => harness[member] === undefined)
        .map(
          (member) =>
            `${harness.id} declares ${capability} but has no ${member}`,
        ),
    ),
  );
  expect(gaps).toEqual([]);
});
