# 0014 — One locked-down opencode server per chat

- **Status:** proposed
- **Date:** 2026-12-04
- **Decider(s):** Matt (+ Claude, drafted)

## Context
opencode v2's server API changed from v1; its config can pull in project rules, a hosted provider, and resolved keys.

## Decision
Each chat runs its own `opencode serve --stdio --hostname 127.0.0.1 --port 0` with a random per-launch Basic-auth
password held in memory. Config: every tool `ask`; only the chat's provider enabled; key referenced through the
provider's `env` list (`FIELDSTICK_API_KEY`), never `apiKey` (that is returned resolved by `/api/config`).
`OPENCODE_DISABLE_PROJECT_CONFIG`, `_MODELS_FETCH` and `_AUTOUPDATE` are set. Sessions stop on `before-quit`.

## Alternatives considered
- **One shared server** — every provider key in one process; one crash ends all chats.

## Consequences
~1–2 s start per chat and one process each. Chats don't survive an app restart. A customer repo's opencode.json can't relax approvals.
