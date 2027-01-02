---
title: Releasing
description: How a version tag becomes a release on npm.
---

Pushing a version tag publishes the package to npm. Nothing on `main` makes a tag or publishes.

1. Open a pull request that sets `version` in `package.json` (and `package-lock.json`) and adds a `## <version>` entry to `CHANGELOG.md`. The `Release check` workflow fails the pull request when the version could not ship.
2. Merge it.
3. Tag the merge commit and push the tag:

   ```sh
   git tag v<version> <commit> && git push origin v<version>
   ```

The `Publish` workflow then has three jobs, each with only the rights it needs:

1. `pack` runs the guards in `scripts/release-plan.sh` and every gate, and packs the tarball. It can only read.
2. `publish` runs `npm publish --provenance` on that tarball. It alone can publish, and it runs no code of this repository or of a dependency.
3. `release` makes the GitHub release from the changelog entry.

It refuses a tag when:

- the tag is not `v` plus the version in `package.json` at that commit
- the tagged commit is not on `main`
- the version is not `MAJOR.MINOR.PATCH`, or has no changelog entry
- the version is not above the latest one on npm
- the registry cannot be reached

A tag whose version is already on npm publishes nothing, so running the workflow again is safe.

Two guards live in the repository's settings and not in this repository. Check that both are on before you rely on them:

- **Who may push a tag.** A tag ruleset for `v*` limits who can create, move, or delete a version tag.
- **A person's approval.** The `publish` job runs in the `npm` environment. Required reviewers on that environment make every release wait for an approval.

The workflow publishes with npm Trusted Publishing over OIDC (`id-token: write`), so no `NPM_TOKEN` secret is needed. On npmjs.com, configure a GitHub Actions trusted publisher for `PhillipChaffee` / `skill-evals`, workflow filename `publish.yml`, environment `npm`, with direct `npm publish` allowed.
