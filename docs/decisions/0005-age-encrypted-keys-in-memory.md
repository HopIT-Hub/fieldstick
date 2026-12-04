# 0005 — API keys encrypted with age on the stick, decrypted into memory only

- **Status:** proposed
- **Date:** 2026-12-02
- **Decider(s):** Matt (+ Claude, drafted)

## Context
A lost stick must not leak keys. Rotation only helps once the loss is noticed.

## Decision
Keys live in `secrets/keys.age` (passphrase/scrypt age, same format as our vault).
The app asks for the passphrase at launch, decrypts in the main process, and hands each key to a session only as an environment variable. Never written to the host disk.

## Alternatives considered
- **VeraCrypt / BitLocker To Go volume** — needs admin rights or a driver on the host.
- **Plaintext key + rotation** — rotation lags exposure.

## Consequences
Pure-JS `age-encryption` library, no per-OS binary. Keys are visible to child processes' env while a session runs.
