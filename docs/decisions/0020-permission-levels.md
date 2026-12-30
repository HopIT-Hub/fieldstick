# 0020 — Three permission levels: Ask, Auto, Bypass all

- **Status:** accepted (levels, Matt 2026-12-30); proposed (what Auto allows, Bypass not remembered)
- **Date:** 2026-12-30
- **Decider(s):** Matt (+ Claude, drafted)

## Context
Every tool call asked, reads included. A call outside the workspace asked twice (`external_directory`, then the action).

## Decision
opencode still sends every request; FieldStick's main process answers it by level (`src/permissions.mjs`).
- **Ask** (default): one card per tool call. Approve covers every request of that call.
- **Auto:** reads and searches anywhere, and edits in the workspace, run. Commands, web access and changes elsewhere ask.
- **Bypass all:** nothing asks. One confirmation to turn on; ends when the app closes.

One level applies to all chats and changes take effect at once. Ask and Auto are saved in `home/settings.json`.

## Alternatives considered
- **Levels in the opencode config** — fixed at chat start; a change would need a new chat.
- **Auto-allow "safe" commands** — needs shell parsing that is easy to fool. Left out.

## Consequences
In Auto and Bypass, any file the agent reads goes to the model provider without a prompt. Tools without a per-call
check (Code Mode `execute`, ADR 0014) stay denied at every level, Bypass included.
