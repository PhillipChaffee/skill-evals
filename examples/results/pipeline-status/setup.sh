#!/usr/bin/env bash
# Usage: setup.sh <skill-evals checkout> <new directory>
# Makes a git repository whose main branch has the first draft of the skill,
# and whose working tree has the version in the checkout.
set -euo pipefail
src=$1 dir=$2
mkdir -p "$dir/skills"
cp -R "$src/examples/skills/pipeline-status" "$dir/skills/"
cd "$dir"
git init -q -b main
cat > skills/pipeline-status/SKILL.md <<'MD'
---
name: pipeline-status
description: Look up the status of a GitLab pipeline.
---

Call get_pipeline with the project ID and pipeline ID.
Reply with only the status.
MD
git add -A
git -c user.name=demo -c user.email=demo@example.com commit -qm "Add the pipeline-status skill"
cp "$src/examples/skills/pipeline-status/SKILL.md" skills/pipeline-status/SKILL.md
git diff
