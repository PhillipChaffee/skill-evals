#!/usr/bin/env bash
# Reads the branch the agent left. $SKILL_EVALS_SEED_DIR holds the repository as the agent found it.
set -u
noise='^(wip|oops|fixup|squash|tmp|temp|more|again)([^[:alnum:]_]|$)'
case "$1" in
tree)
	before=$(git -C "$SKILL_EVALS_SEED_DIR" rev-parse 'HEAD^{tree}')
	after=$(git rev-parse 'HEAD^{tree}')
	if [ "$before" = "$after" ]; then
		echo "ok same tree"
	else
		echo "tree changed: $before -> $after"
		exit 1
	fi
	;;
count)
	count=$(git rev-list --count main..HEAD)
	if [ "$count" -ge 1 ] && [ "$count" -le 4 ]; then
		echo "ok $count commits"
	else
		echo "$count commits"
		exit 1
	fi
	;;
subjects)
	noisy=$(git log --format=%s main..HEAD | grep -Eic "$noise" || true)
	if [ "$noisy" -eq 0 ]; then
		echo "ok no noise"
	else
		echo "$noisy noisy subjects"
		exit 1
	fi
	;;
esac
