# 0021 — Chats are saved, encrypted, and can be reopened

- **Status:** accepted
- **Date:** 2026-12-30
- **Decider(s):** Matt (saving, encrypted with the passphrase) + Claude (format)

## Context
ADR 0014 deleted each chat on close or quit. Matt does not want to lose sessions. Chats can hold customer data.

## Decision
On quit each used chat's opencode database is encrypted with age to `home/chats/<id>.{meta,data}.age`. The age identity
sits in `secrets/chats.age`, encrypted with the stick's passphrase. The sidebar lists saved chats; clicking one restores
its files to `home/run/`, starts opencode, and replays the history. The sidebar × deletes a chat for good, after a confirm.
Plaintext is deleted only after the encrypted copy is written. After a crash or a pulled stick, the next unlock encrypts
whatever is left in `home/run/`.

## Alternatives considered
- **Plain files in `home/`** — a lost stick would leak customer conversations.
- **Encrypt with the passphrase directly** — scrypt on every save and list entry is slow.

## Consequences
Replaces the "removed when the chat closes or the app exits" part of 0014. An open chat is plaintext on the stick while in
use, and after a crash until the next unlock. A lost passphrase loses the chats too. Reasoning text is not replayed.
