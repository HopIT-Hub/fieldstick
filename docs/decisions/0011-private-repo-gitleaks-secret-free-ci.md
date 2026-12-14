# 0011 — Private repo under HopIT-Hub, gitleaks on every commit, CI with no secrets

- **Status:** superseded by 0019
- **Date:** 2026-12-04
- **Decider(s):** Matt (+ Claude, drafted)

## Context
The code must live on GitHub for CI, but API keys and signing material must never reach it.
GitHub secret scanning and push protection are not available on the HopIT-Hub plan (API returned 422).

## Decision
Private repo `HopIT-Hub/fieldstick`. A gitleaks pre-commit hook (`tools/hooks/`, install per clone) with
`.gitleaks.toml` adding catch-alls for any `sk-` key and age identities; a CI job scans full history with a
pinned, checksum-verified gitleaks binary. CI holds no secrets, signs nothing, never uses `pull_request_target`,
and runs with `contents: read`. `*.age`, keys files and certificates are git-ignored.

## Alternatives considered
- **gitleaks-action** — needs a license key for org repos, i.e. a secret in CI.
- **GitHub Advanced Security** — not on the plan.

## Consequences
The hook only protects clones where it is installed; the CI scan catches the rest after push (history rewrite + key rotation if it ever fires).
