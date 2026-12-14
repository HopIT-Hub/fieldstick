# 0016 — Kimi via Moonshot's OpenAI-compatible endpoint

- **Status:** superseded by 0018
- **Date:** 2026-12-04
- **Decider(s):** Matt + Claude

## Context
ADR 0004 named Moonshot's Anthropic-compatible endpoint for the default Kimi profile. opencode's Anthropic provider
sends the key as `x-api-key`. Moonshot's Anthropic endpoint documents Bearer auth, so the pairing is unverified.

## Decision
The `kimi` profile uses `format: openai` and `https://api.moonshot.ai/v1` (Bearer auth). This replaces only the endpoint
detail of ADR 0004; the provider registry decision stands.

## Alternatives considered
- **Keep the Anthropic endpoint** — needs a real-key test to prove `x-api-key` works; no gain for opencode.

## Consequences
Verify with a real Kimi key on hardware (open item). Users can still add an Anthropic-format profile for any endpoint.
