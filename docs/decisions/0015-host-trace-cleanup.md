# 0015 — Clean host traces on quit, only what this launch created

- **Status:** proposed
- **Date:** 2026-12-04
- **Decider(s):** Matt (+ Claude, drafted)

## Context
Some writes bypass Electron's path redirection. On macOS, StoreKit creates `~/Library/Preferences/<bundle-id>.plist`
~36 ms after launch, before any JS runs, and cfprefsd rewrites the file on every change.

## Decision
`src/hosttrace.mjs` records host state before ready and removes, on `quit`, only paths this launch created. The macOS
defaults domain counts as ours only if absent, or created after process start holding only the StoreKit key.
Doubt means keep. The Linux launcher points `HOME`/XDG at the stick before Chromium starts.

## Alternatives considered
- **Delete the domain unconditionally** — could wipe another Electron app's settings in dev.

## Consequences
Traces remain after a crash or force quit, and OS launch records (LaunchServices, Prefetch, UserAssist, journal) are never cleaned.
