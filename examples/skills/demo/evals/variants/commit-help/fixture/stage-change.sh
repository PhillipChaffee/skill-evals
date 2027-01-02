#!/usr/bin/env bash
# Runs in the workspace during setup.
set -euo pipefail
cat >>src/cart.js <<'JS'

export const isEmpty = (cart) => cart.length === 0;
JS
git add src/cart.js
