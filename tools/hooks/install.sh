#!/bin/sh
# Install the repo's git hooks. Run once per clone.
set -e
root="$(git rev-parse --show-toplevel)"
cp "$root/tools/hooks/pre-commit" "$root/.git/hooks/pre-commit"
chmod +x "$root/.git/hooks/pre-commit"
echo "Installed pre-commit hook (gitleaks)."
