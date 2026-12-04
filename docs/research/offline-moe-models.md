# Offline fallback: small MoE models (research, 2026-12-02)

Status: **exploring**. No decision yet; this becomes an ADR after the test plan below.

## Why MoE
On a CPU, speed tracks **active** parameters and memory tracks **total** parameters.
A 30B-A3B model generates at roughly 3B-dense speed but still needs the full ~18–23 GB in RAM.
The customer's RAM is the constraint, so FieldStick should detect RAM at launch and pick a tier.
The model must fit in RAM: if it doesn't, llama.cpp pages weights from the stick and slows to a crawl.

## Candidates (sizes are approximate, from blogs; verify on the model cards)

| Tier (host RAM) | Model | Total / active | Q4-ish size | Notes |
|---|---|---|---|---|
| A (8 GB) | LFM2.5-8B-A1B (Liquid) | ~8B / ~1.5B | ~4–6 GB | Very fast on CPU (~27 tok/s on 4 threads reported). One third-party test found tool calling unreliable: 8/14 at Q8, 4/14 at Q4. If used, use Q8. |
| A (8 GB) | Granite 4.0 H Tiny (IBM) | ~7B / ~1B (unverified) | unverified | Hybrid Mamba MoE; needs a recent llama.cpp (`granitehybrid`). IBM markets tool calling on the Granite 4 family. |
| B (16 GB) | gpt-oss-20b (OpenAI) | ~21B / 3.6B | ~12 GB | Best reputation for reliable tool calls in agent loops. Tight on 16 GB once context is added. |
| C (32 GB+) | Qwen3.6-35B-A3B | 35B / 3B | ~18–23 GB | Strong agentic benchmarks (MCP-Atlas 62.8, TAU3 67.2, per Qwen). Don't go below ~Q2_K_XL for tool calls. |
| C (32 GB+) | GLM-4.7-Flash (Z.ai) | ~30B / ~3B | ~17–18 GB | τ²-Bench 79.5 (per Z.ai). MIT license. |
| C (32 GB+) | Nemotron 3 Nano (NVIDIA) | 31.6B / 3.2B | ~15 GB (quant unstated) | Built for agent/tool workflows, very long context. No tool-call score found yet. |

Carrying A + B + one C model is about 40 GB, so plan on a 128 GB stick. Loading 12 GB over USB 3 takes ~30 s.

## Serving
`llama-server` (llama.cpp) is one portable binary per OS. It serves OpenAI `/v1/chat/completions`
**and** Anthropic `/v1/messages` (merged Nov 2025), so the `local` profile works with Claude Code and opencode.
Tool calling depends on the model's chat template; start with `--jinja`.
llama.cpp itself says Anthropic compatibility is not guaranteed, so expect rough edges with Claude Code.

## Test plan (before choosing)
1. **Machines:** an 8 GB Windows laptop, a 16 GB Windows desktop, an M-series Mac. CPU only.
2. **Tasks:** 15 field-style tool tasks, e.g. run a PowerShell query and summarize it, grep an event log, edit a config file, write and run a short script.
3. **Measure:** tool-call success rate, tokens/sec, time to first token, load time from the stick, peak RAM.
4. **Both harnesses:** Claude Code via `/v1/messages` and opencode via `/v1/chat/completions`.
5. **Pass bar:** at least 80% tool-call success at 10+ tok/s on the tier's target machine.

## Open questions
- Does the RAM-tier auto-pick leave enough headroom for the customer's own apps?
- Do the Q4 quants of the tier-A models clear the bar at all, or is tier A "shell helper only"?
- Licensing for redistribution on a stick we hand to others (check each model's license).

## Sources
- https://tinyweights.dev/posts/best-small-language-models-2026/
- https://inventivehq.com/blog/moe-on-cpu-benchmark
- https://huggingface.co/LiquidAI/LFM2.5-8B-A1B-GGUF
- https://huggingface.co/Myric/granite-4.0-h-tiny-APEX-GGUF
- https://vdf.ai/blog/best-local-llm-for-agents-tool-calling/
- https://openclawdc.com/blog/best-20b-35b-local-llms/
- https://onyx.app/self-hosted-llm-leaderboard
- https://pinggy.io/blog/top_5_local_llm_tools_and_models/
- https://research.nvidia.com/labs/nemotron/Nemotron-3
- https://huggingface.co/blog/ggml-org/anthropic-messages-api-in-llamacpp
