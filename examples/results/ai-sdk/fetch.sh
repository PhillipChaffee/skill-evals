#!/usr/bin/env bash
# Fetches the published skill and the packages that the cases' project uses.
set -euo pipefail
cd "$(dirname "$0")/skills/ai-sdk"
npm ci --prefix evals/_shared/project --ignore-scripts --no-audit --no-fund
# The skill comes from the package itself, and leaves the project, so that the side without the skill does not have it.
cp evals/_shared/project/node_modules/ai/skills/ai-sdk/SKILL.md SKILL.md
rm -r evals/_shared/project/node_modules/ai/skills
