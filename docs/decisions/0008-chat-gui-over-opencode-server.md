# 0008 — Chat GUI driven by opencode's server; opencode is the only harness for now

- **Status:** accepted
- **Date:** 2026-12-04
- **Decider(s):** Matt + Claude

## Context
The prototype shows each agent's terminal UI inside a tab. Matt wants a real GUI (chat, tool-call cards,
background session status) like the Codex and Antigravity apps, and a harness choice behind it later.

## Decision
FieldStick becomes a chat GUI that talks to opencode through `opencode serve` (HTTP + event stream).
opencode is the only harness at first. A terminal drawer stays for raw shell work.
The GUI talks to opencode through one small adapter interface so Pi or Sidecar can be added later.

## Alternatives considered
- **Keep hosting TUIs in xterm tabs** — no structured approvals or session overview.
- **Pi and Sidecar now** — Pi's RPC mode is unverified; Sidecar's headless mode doesn't stream or take approvals yet.
- **Claude Code** — Anthropic-format only, and redistributing its binary on sticks is an open question. Dropped.

## Consequences
Supersedes 0007. Only the opencode binary ships in `bin/`. Adding Pi/Sidecar later means one adapter each
(Sidecar also needs a streaming + approval mode first).
