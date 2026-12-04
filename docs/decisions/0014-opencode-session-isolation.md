# 0014 — One locked-down opencode server per chat

- **Status:** proposed
- **Date:** 2026-12-04
- **Decider(s):** Matt (+ Claude, drafted)

## Context
opencode v2's server API changed from v1; its config can pull in project rules, a hosted provider, and resolved keys.

## Decision
Each chat runs its own `opencode serve --stdio --hostname 127.0.0.1 --port 0` with a random per-launch Basic-auth
password held in memory. Config: deny every tool, then `ask` only for actions opencode checks on each call
(read, edit, glob, grep, shell, webfetch, websearch, subagent, skill, external_directory); Code Mode `execute` and
tools without a per-call check stay denied. Only the chat's provider is enabled; the key is referenced through the
provider's `env` list (`FIELDSTICK_API_KEY`), never `apiKey` (that is returned resolved by `/api/config`).
Each server gets its own `run/opencode-<id>/` (config file, `XDG_DATA_HOME`, `XDG_STATE_HOME`, an empty
`OPENCODE_CONFIG_DIR`), removed when the chat closes or the app exits.
`OPENCODE_DISABLE_PROJECT_CONFIG`, `_MODELS_FETCH` and `_AUTOUPDATE` are set. Sessions stop on `before-quit`.

## Alternatives considered
- **One shared server** — every provider key in one process; one crash ends all chats.

## Consequences
~1–2 s start per chat and one process each. Chats don't survive an app restart. A customer repo's opencode.json can't relax approvals.
Transcripts are gone after each chat. Host-level opencode config (`/etc/opencode`, MDM) is still read.
On an opencode upgrade, re-check the action list; the GUI test fails on any new tool.
