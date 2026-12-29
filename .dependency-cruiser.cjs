// The dependency rules are full-lint's, plus the two that keep harness folders apart.
module.exports = {
  extends: "./node_modules/.full-lint/.dependency-cruiser.cjs",
  forbidden: [
    {
      name: "no-harness-internals-from-outside",
      severity: "error",
      comment:
        "code outside a harness folder must import that harness only through its index.ts entry point",
      from: {
        pathNot: ["^src/harnesses/[^/]+/", "(^|/)__tests__/", "^src/testing/"],
      },
      to: {
        path: "^src/harnesses/(?!__tests__/)[^/]+/(?!index\\.ts$)",
      },
    },
    {
      name: "no-cross-harness-imports",
      severity: "error",
      comment:
        "one harness folder may not import any file from another harness folder",
      from: {
        path: "^src/harnesses/([^/]+)/",
      },
      to: {
        path: "^src/harnesses/(?!__tests__/)[^/]+/",
        pathNot: "^src/harnesses/$1/",
      },
    },
  ],
};
