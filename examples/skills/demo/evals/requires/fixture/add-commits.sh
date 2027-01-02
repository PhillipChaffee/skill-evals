#!/usr/bin/env bash
# Runs in the workspace during setup.
set -euo pipefail
for subject in "order the notes by date" "fix two typos" "remove the old notes"; do
	echo "- $subject" >>notes.md
	git commit -q -a -m "$subject"
done
