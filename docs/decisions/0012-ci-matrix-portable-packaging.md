# 0012 — CI build matrix and unsigned portable packaging with electron-builder

- **Status:** proposed
- **Date:** 2026-12-04
- **Decider(s):** Matt (+ Claude, drafted)

## Context
node-pty is native, so each OS/arch must be built on its own runner (ADR 0003). Builds must run off a stick.

## Decision
electron-builder, one native runner per target: `macos-15` (arm64), `macos-15-intel` (x64), `windows-latest`,
`ubuntu-latest`. Outputs: mac `.app` zip, Windows unpacked folder, Linux `.tar.gz` (keeps exec bits, no FUSE).
node-pty is unpacked from asar. Each runner runs the smoke test from source and from the packaged app.

## Alternatives considered
- **Cross-compiling** — native modules make it unreliable.
- **AppImage / installers** — AppImage needs FUSE and an installer defeats "nothing installed".

## Consequences
Two mac runners on every push cost the most minutes; narrow triggers if needed. macos-13/14 images are retired.
