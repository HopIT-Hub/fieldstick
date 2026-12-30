# 0022 — From a network share, the program runs from a temporary local copy

- **Status:** accepted
- **Date:** 2026-12-30
- **Decider(s):** Matt + Claude

## Context
Matt runs FieldStick on a virtual server from `\\JRX\FieldStick`. Windows does not start Chromium's sandboxed GPU and
window processes from a share (`launch-failed`, error 18), so the app quits at startup. ADR 0001 copies nothing to the host.

## Decision
`launch.cmd` detects a share (UNC path or mapped drive), copies only `app/win-<arch>/` to a random folder in `%TEMP%`,
runs it there with the sandbox on, and deletes it on exit; the next start removes copies left by a crash. Keys, settings,
chats and opencode stay on the stick, reached through a temporary drive letter (`pushd`). From a drive nothing changes.

## Alternatives considered
- **`--no-sandbox` on shares** — no copy, but removes a security layer on a customer's server.
- **USB passthrough to the virtual machine** — works unchanged; depends on the host. Still an option.

## Consequences
An exception to 0001 for shares only. Each start copies a few hundred MB, and a console window stays open. An open chat's
plaintext files cross the network. SQLite over SMB is not guaranteed by its authors: verify on each new setup.
opencode needs Windows 10 1809 / Server 2019 or later (it fails on build 14393 with 0xC0000139).
