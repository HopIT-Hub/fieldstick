# 0013 — exFAT works for the Mac bundle; no .dmg fallback

- **Status:** proposed
- **Date:** 2026-12-04
- **Decider(s):** Matt (+ Claude, drafted)

## Context
ADR 0006 left open whether a signed .app (framework symlinks, code seal) survives on exFAT.

## Decision
Use exFAT for the whole stick. Verified 2026-12-04 on macOS (disk-image volume, newer exFAT driver):
`tools/make-stick.mjs` copies the .app with symlinks intact, `codesign --deep --strict` stays valid, and the app
launches from the volume. Mac builds must be assembled on macOS. `dot_clean` removes `._` files afterwards.

## Alternatives considered
- **.app inside a read-only .dmg on the stick** — kept in reserve if a case below fails.

## Consequences
Still open: older macOS exFAT drivers, a notarized build under Gatekeeper from a real stick, how Windows/Linux treat
the mac bundle's symlink entries, Linux automount exec permission. Manual Finder/ditto copies hit exFAT's 1980 timestamp limit; use the script.
