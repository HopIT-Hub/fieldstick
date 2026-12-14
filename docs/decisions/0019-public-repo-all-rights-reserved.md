# 0019 — Public repo, all rights reserved

- **Status:** accepted
- **Date:** 2026-12-14
- **Decider(s):** Matt (+ Claude, drafted)

## Context
GitHub Free gives private repos 500 MB of Actions artifact storage; one CI run makes about 540 MB, so builds stopped
uploading. Matt chose to make HopIT-Hub/fieldstick public with a restrictive license and no secrets published.

## Decision
The repo is public. `LICENSE` is all rights reserved (Hop Holdings Ltd): viewing only, no use, copying, modification or
distribution. Carried over from ADR 0011: gitleaks pre-commit hook and CI scan, no secrets or signing in CI, never
`pull_request_target`, read-only workflow token. Added: GitHub secret scanning and push protection (free on public repos),
`persist-credentials: false` on checkout, 14-day artifact retention. Before going public the full history was scanned.

## Alternatives considered
- **Stay private, paid plan** — costs money; artifacts still capped.
- **Source-available license (PolyForm Strict, BUSL)** — grants some use; Matt asked for restrictive.

## Consequences
Anyone can read the code and ADRs. A fork on GitHub carries no right to use it. Pull requests from forks run CI with a
read-only token and no secrets.
