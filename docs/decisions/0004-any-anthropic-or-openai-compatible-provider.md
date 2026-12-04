# 0004 — Any Anthropic- or OpenAI-compatible provider, chosen in the app; Kimi by API key as the default

- **Status:** accepted
- **Date:** 2026-12-02
- **Decider(s):** Matt + Claude

## Context
Subscription logins (Claude, ChatGPT) write to the host's keychain and need browser re-auth; whether wrapping them in our own app fits each vendor's terms is unverified.
An API key is portable, needs no host keychain, and can be rotated or capped. Matt wants end users to add any compatible endpoint, keep several, and pick provider and model per session.

## Decision
A provider registry (`config/providers.json`): name, API format (`anthropic` | `openai`), base URL, key reference, models.
The app lists every profile; the user picks provider and model per session. Kimi (Moonshot, Anthropic-compatible endpoint) is the first default profile.

## Alternatives considered
- **Subscription logins on the stick** — keychain writes on the host, re-auth friction, terms risk.
- **Single hard-wired provider** — no fallback, no data-residency option.

## Consequences
Customer data goes to whichever host serves the model. Kimi K2 is open-weight, so a US-hosted profile
(Fireworks/Together/OpenRouter) is the option for sensitive clients. Spending caps and alerts go on each key.
