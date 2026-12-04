# FieldStick

A portable agent harness that runs straight off a USB stick on a customer's machine.
Nothing is copied or installed on the host. One identical UI on Windows, macOS and Linux.

Status: **prototype scaffold** (Skunkworks). Decisions in `docs/decisions/`, research in `docs/research/`.

## What works today (verified on macOS arm64, 2026-12-02)
- Electron app with an unlock screen, a provider/model/harness picker and terminal tabs (xterm.js + node-pty).
- Electron's configured paths (userData, session, cache, temp, logs, crash dumps) and each session's
  `HOME`, `XDG_*` and `TMPDIR` point at `<stick>/home/`. Checked by `npm run smoke`.
- Host provider variables (`ANTHROPIC_*`, `OPENAI_*`, `CLAUDE_*`, `OPENCODE_*`, …) are stripped from sessions,
  so a harness can't fall back to the customer's own keys or endpoints. Checked by `npm run smoke`.
- `secrets/keys.age` (passphrase age, same format as the HopHold vault) decrypts into memory only.
- Provider registry: any Anthropic- or OpenAI-compatible endpoint, several at once, picked per session.
  Model list can be typed or fetched live from the endpoint (↻).
- Harness routing: Anthropic-format profiles can use Claude Code or opencode; OpenAI-format profiles use opencode.
  Claude Code launch verified from the GUI (fresh config on the stick, onboarding screen shown).
  The opencode config is generated per session, references the key by env var only, and is deleted on exit.

## Known host writes (measured on macOS, 2026-12-02)
- `~/Library/Preferences/com.github.Electron.plist` — macOS user defaults, written for any app. A packaged build
  writes `<bundle-id>.plist` instead. Fix to try: delete our defaults domain on quit.
- Not yet separable on the dev Mac because Claude Code itself runs there: `~/Library/Caches/claude-cli-nodejs`.
  Needs the clean-host snapshot test.

## Not done / untested
- Windows and Linux builds (node-pty is native: one build per OS/arch).
- Packaging (electron-builder), code signing and notarization.
- Running from a real exFAT stick (see ADR 0006 open questions).
- A live call to Kimi or any provider: only dummy keys so far.
- opencode sessions (opencode isn't installed on the dev Mac).
- Bundling the CLIs (`claude`, `opencode`), PortableGit, `llama-server`, models and a bundled mono font.
- Leave-no-trace run on a clean host with `tools/snapshot-test.mjs`.

## Dev
```bash
npm install
npm run rebuild             # rebuild node-pty for Electron
npm run smoke               # headless check: paths, PTY env and host-var stripping
npm start                   # GUI against dev-stick/
```

`dev-stick/` stands in for the USB stick. Create its `secrets/keys.age` with `npm run make-secrets` using dummy
keys; it is git-ignored and never committed. FieldStick is a working name.

## Stick layout (ADR 0006)
```
<stick>/
  launch.command | launch.cmd | launch.sh   from launchers/
  app/<os-arch>/            packaged FieldStick builds
  bin/<os-arch>/            claude, opencode, llama-server, PortableGit (Windows)
  config/providers.json     from config/providers.example.json
  secrets/keys.age          node tools/make-secrets.mjs keys.json <stick>/secrets/keys.age
  home/                     all runtime state; never leaves the stick
  models/                   offline GGUF models
```

## Adding a provider
Edit `config/providers.json`. Each entry has `id`, `name`, `format` (`anthropic` | `openai`), `baseUrl`,
`keyRef` (a name inside `keys.age`; omit for keyless local servers), optional `models`, `defaultModel`,
`smallModel`, and `claudeAuth: "api-key"` for Anthropic's own API (others take a Bearer token).
Then add the key: put `{ "<keyRef>": "<key>" }` in a JSON file, run `make-secrets`, and delete the JSON.

## Security notes
- Keys are in the env of running sessions; anyone on the host who can read process env while a session runs can see them.
- Put spending caps and usage alerts on every key. Rotate if a stick goes missing.
- Kimi via Moonshot sends customer data to a China-based provider; use the US-hosted profile for sensitive clients (ADR 0004).
- `npm audit` flags `tar` via node-gyp in `@electron/rebuild`: build-time only, not shipped.
