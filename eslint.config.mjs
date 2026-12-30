// The rules are full-lint's; ./gates links them into node_modules/.full-lint.
// Turning a full-lint rule off or loosening it fails the lint-floor gate,
// except in an entry with name: "exception: <reason>", which CI shows as a
// warning. What is below is what only this repository knows.
import fullLint from "./node_modules/.full-lint/eslint.config.mjs";

export default [
  ...fullLint,
  {
    // What the docs build writes is in docs/dist/ and docs/.astro/ (the built
    // site and Astro's generated types). The workspace directories are case
    // fixtures: files an agent under test edits, not this package's code.
    ignores: [
      "docs/dist/",
      "docs/.astro/",
      "examples/skills/*/evals/**/workspace/",
      "test/target/cases/**/workspace/",
    ],
  },
  {
    // Shipped code resolves links the way the operating system does. Node's
    // JavaScript `fs.realpathSync` and `fs.realpath` rewrite a link's target by
    // text, so for `lnk -> other/../w`, where `other` is itself a link, they
    // drop the `..` before they follow `other`: they return a path the system
    // never opens, or throw ENOENT. Their `.native` forms ask the system. Tests
    // are exempt: they only compute expected paths of layouts they built.
    files: ["src/**/*.{ts,tsx,cts,mts}"],
    ignores: ["src/**/__tests__/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: [
            "MemberExpression[object.name='fs'][property.name=/^realpath(Sync)?$/]:not(MemberExpression.object)",
            "MemberExpression[object.name='fs'][property.value=/^realpath(Sync)?$/]:not(MemberExpression.object)",
          ].join(", "),
          message:
            "Use fs.realpathSync.native or fs.realpath.native: the JavaScript forms drop a `..` in a link's target before they follow a link before the `..`, so they can return a path the system never opens.",
        },
      ],
      "no-restricted-imports": [
        "error",
        ...["fs", "node:fs"].map((name) => ({
          name,
          importNames: ["realpathSync"],
          message:
            "Import fs and call fs.realpathSync.native, so the no-restricted-syntax rule can tell it from the JavaScript fs.realpathSync.",
        })),
      ],
    },
  },
];
