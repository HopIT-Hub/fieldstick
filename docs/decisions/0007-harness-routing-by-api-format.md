# 0007 — Route sessions to a harness by the provider's API format

- **Status:** superseded by 0008
- **Date:** 2026-12-02
- **Decider(s):** Matt (+ Claude, drafted)

## Context
ADR 0004 allows both API formats. Claude Code speaks only the Anthropic Messages API.

## Decision
Per session the user picks a harness: **Claude Code** (Anthropic-format providers only, via `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN`)
or **opencode** (both formats, via a generated config that references the key by env var). A plain shell is always available.

## Alternatives considered
- **Build our own agent loop** — weeks of work the existing CLIs already do.
- **A translation proxy (OpenAI → Anthropic) so Claude Code can use everything** — another moving part; maybe later.

## Consequences
Two CLIs ship in `bin/`. opencode installs provider packages into its cache at first use, so the cache must point at the stick (and needs network once).
llama-server exposes `/v1/messages`, so the offline model is an Anthropic-format profile and works with both harnesses.
