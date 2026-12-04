# 0017 — API keys are added and removed in the app

- **Status:** accepted
- **Date:** 2026-12-04
- **Decider(s):** Matt (+ Claude, drafted)

## Context
ADR 0005 put keys in a passphrase-encrypted `keys.age` built with a CLI from a plaintext keys.json. Matt: no user
should have to hand-build a secrets file.

## Decision
First run on a stick asks for a passphrase (8+ characters) and writes an empty `keys.age`. A Keys panel lists every
`keyRef` named in `providers.json` as saved or not, and adds, replaces or removes keys. Main keeps the passphrase in
memory while unlocked and re-encrypts the whole file on each change (temp file, fsync, rename). Key values travel
renderer → main only; main returns `set: true/false`, never a value. Writes are refused unless this launch created or
unlocked the file, and create never replaces an existing file. `tools/make-secrets.mjs` stays for scripted builds.

## Alternatives considered
- **CLI only (ADR 0005 as written)** — needs a terminal and a plaintext keys.json on some disk first.
- **Ask for the passphrase again on each save** — safer against a walk-up user, more friction; revisit if needed.

## Consequences
The passphrase sits in main-process memory as long as the keys do. A changed key reaches new chats only; running chats
keep the key they started with. No passphrase change or in-app provider editing yet.
