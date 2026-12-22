// The dependency-graph contract for the template layout, checked by
// dependency-cruiser validate (depcruise). dependency-cruiser 18.3.1 is
// pinned in package.json. Every rule carries its reason; a rule whose
// reason dies gets deleted on the next review.

module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment:
        "a module cycle compiles but cannot be reasoned about top-down; break the cycle by extracting the shared shape (the depcruiser equivalent of the python/rust layer contracts)",
      from: {},
      to: {
        circular: true,
      },
    },
    {
      name: "no-orphans",
      severity: "error",
      comment:
        "a module nothing imports and that is not an entry point is dead weight the knip dead-file gate and this check both own; dependency-cruiser is the second opinion that also sees dynamic imports",
      from: {
        orphan: true,
        pathNot: ["node_modules", "\\.d\\.ts$"],
      },
      to: {},
    },
    {
      name: "entry-is-leaf",
      severity: "error",
      comment:
        "nothing may import the entry point: src/index.ts is the outbound edge of the package (what other modules import), not a layer below the shipped code",
      from: {
        pathNot: ["node_modules"],
      },
      to: {
        path: "^src/index\\.ts$",
      },
    },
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
  options: {
    doNotFollow: {
      path: "node_modules",
    },
  },
};
