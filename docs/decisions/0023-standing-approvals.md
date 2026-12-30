# 0023 — "Allow in this chat" and "Always allow"

- **Status:** accepted (Matt asked for it); proposed (the exact scopes below)
- **Date:** 2026-12-30
- **Decider(s):** Matt + Claude

## Context
In Ask and Auto, repeated work in one folder or with one command asked again every time.

## Decision
An approval card offers Approve once, Allow in this chat, Always allow, Deny, and states what the middle two cover:
a folder with its subfolders (reading, or reading and changing), one exact command, one website, or web search.
The main process works this out from the tool call (`src/grants.mjs`); unclear calls offer only Approve once.
"Always" rules are stored per computer name, encrypted, in `home/chats/rules.age`. Chat rules end when the app closes.
FieldStick's own files outside the workspace never match a rule. The Allowed button lists and removes rules.

## Alternatives considered
- **Command prefixes (`git *`)** — `git status; other-command` would pass. Exact match only.
- **"Always" on every computer** — the stick moves between customers.

## Consequences
Similar but not identical commands still ask. A renamed computer starts without rules.
