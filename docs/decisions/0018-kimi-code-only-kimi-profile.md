# 0018 — Kimi Code subscription is the only built-in Kimi profile

- **Status:** accepted
- **Date:** 2026-12-14
- **Decider(s):** Matt (+ Claude, drafted)

## Context
Matt uses a Kimi Code membership, served at `https://api.kimi.ai/coding/v1` (OpenAI format, model `kimi-for-coding`).
The Moonshot pay-per-use profile (ADR 0016) and the OpenRouter "Kimi US-hosted" profile showed as empty key rows.

## Decision
Ship one Kimi profile, `kimi-code`, first in the list. Remove the `kimi` (Moonshot) and `kimi-us` (OpenRouter) profiles.
Anthropic, OpenAI and the local endpoint stay.

## Alternatives considered
- **Keep all three Kimi profiles** — clutter in the Keys panel for keys Matt does not hold.

## Consequences
No US-hosted Kimi option out of the box; add one to `config/providers.json` for sensitive clients.
Real-key test of Kimi Code through opencode is still open.
