# 0010 — Defer the offline model runtime; target Skootr's 2stroke engine

- **Status:** accepted
- **Date:** 2026-12-04
- **Decider(s):** Matt + Claude

## Context
The offline fallback was planned around llama.cpp's llama-server (research note: small MoE models).
Matt wants FieldStick's offline engine to be Skootr's own 2stroke engine instead.

## Decision
No offline runtime in this build-out. The "local" provider profile stays as a plain endpoint entry
(any OpenAI/Anthropic-compatible server on localhost). The offline engine will be 2stroke, added later.

## Alternatives considered
- **Ship llama-server now** — throwaway work if 2stroke replaces it.

## Consequences
llama-server and models are not fetched or bundled. Gap to close before 2stroke fits FieldStick:
its documented backends are GPU-only (CUDA, ROCm, Metal) on Linux/macOS, while most customer
machines are CPU-only Windows PCs. The research note's model tiers and test plan still apply.
