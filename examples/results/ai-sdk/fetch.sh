#!/usr/bin/env bash
# Usage: fetch.sh <new directory>
# Sets up the comparison outside this repository: the cases, the packages that their project uses, and the skill that
# the ai package ships.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
mkdir "$1" "$1/skills" "$1/skills/ai-sdk"
cd "$1/skills/ai-sdk"
cp -R "$here/evals" evals
for name in tool-loop structured-output stream-usage; do
  cp evals/_shared/project-check.mjs "evals/$name/grader/"
done
npm ci --prefix evals/_shared/project --ignore-scripts --no-audit --no-fund
# The skill comes out of the package, and is not left in the project, so that the side without it cannot read it.
mv evals/_shared/project/node_modules/ai/skills/ai-sdk/SKILL.md SKILL.md
rmdir evals/_shared/project/node_modules/ai/skills/ai-sdk evals/_shared/project/node_modules/ai/skills
