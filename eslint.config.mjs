// The rules are full-lint's; ./gates links them into node_modules/.full-lint.
// Turning a full-lint rule off or loosening it fails the lint-floor gate
// unless its line ends with "// exception: <reason>", and then CI warns
// about it. What is below is what only this repository knows.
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
      "examples/cases/**/workspace/",
      "test/target/cases/**/workspace/",
    ],
  },
];
