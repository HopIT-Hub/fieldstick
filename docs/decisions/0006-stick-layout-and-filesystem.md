# 0006 — Stick layout and filesystem

- **Status:** proposed
- **Date:** 2026-12-02
- **Decider(s):** Matt (+ Claude, drafted)

## Context
One stick must launch on Windows, macOS and Linux, and keep all state on itself.

## Decision
Layout: `app/<os-arch>/` builds, `bin/<os-arch>/` agent CLIs, `config/`, `secrets/`, `home/` (all redirected state), `models/`, launchers at the root.
Filesystem: exFAT, **pending verification**.

## Alternatives considered
- **Second APFS/HFS+ partition for the macOS .app** — if exFAT breaks bundle symlinks or code signatures.
- **A .dmg on the stick, mounted at launch** — keeps the signed bundle intact on any filesystem.

## Consequences
Open questions: does a signed Electron .app (framework symlinks) survive on exFAT; does Linux automount exFAT with exec permission.
