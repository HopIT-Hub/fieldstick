# 0001 — A portable app launched from the stick, not a bootable OS

- **Status:** accepted
- **Date:** 2026-12-02
- **Decider(s):** Matt + Claude

## Context
On-site support needs an agent harness on the customer's machine without installing one.
The tasks run on the customer's live OS (automation while Matt works), so the OS must be running.

## Decision
FieldStick runs straight off the USB stick on the host's existing OS. Nothing is copied or installed;
binaries, config, sessions and secrets all stay on the stick.

## Alternatives considered
- **Bootable live Linux USB** — the customer's OS isn't running, so it's useless for most tasks; also Secure Boot/BitLocker risk.
- **Agent on Matt's laptop driving the host over SSH/WinRM** — needs a remote service enabled on the host; may come back as a second mode.
- **Copy to host and run** — leaves traces; rejected outright.

## Consequences
Must redirect every write (config, cache, temp) to the stick and prove it with a snapshot test.
Exposed to host policy: USB-storage blocks, AppLocker/WDAC, EDR. Need signed launchers per OS.
