# FieldStick

A portable agent app that runs straight off a USB stick on a customer's machine.
Nothing is copied or installed on the host, except a temporary copy of the program when it starts from a network share (ADR 0022). One identical UI on Windows, macOS and Linux.

Status: **prototype** (Skunkworks). Decisions in `docs/decisions/`, research in `docs/research/`.
FieldStick is a working name.

## What it does
- First run asks for a passphrase. API keys are added, replaced and removed in the app (Keys button) and saved
  encrypted in `secrets/keys.age`; later runs unlock them with the passphrase into main-process memory only
  (ADR 0005, 0017). The app never shows a saved key again.
- Chat GUI driven by opencode (ADR 0008): streaming replies, tool calls collapsed to one line per run (click for
  details), approvals as open cards with Approve and Deny,
  a sessions sidebar (working / waiting on you / done / saved; × deletes a chat) and a terminal
  drawer with real shells.
- Provider registry: any Anthropic- or OpenAI-compatible endpoint, several at once, picked per chat (ADR 0004).
  Model lists can be typed or fetched live (↻).
- Each chat runs its own `opencode serve` from the stick, bound to 127.0.0.1 on a random port, behind a random
  per-launch password. Allowed tools are checked on every call against the
  permission level; the rest are denied. Project-level opencode config is ignored.
- Permission levels, above the message box (ADR 0020): **Ask** (default) asks once per tool call; **Auto** reads anywhere and
  edits the workspace, and asks for commands, web access and changes elsewhere; **Bypass all** never asks and ends when the app closes.
  An approval can also cover the rest of the chat, or always on this computer (ADR 0023); the Allowed button lists and removes these.
- Chats are saved on quit, encrypted with the passphrase, and reopen from the sidebar (ADR 0021). An open chat is plaintext in
  `home/run/` while in use; after a crash the next unlock encrypts it.
- The key reaches opencode only as the env var `FIELDSTICK_API_KEY`; the generated config names the variable,
  never the key, and is deleted when the app closes.
- All app state, shells and opencode data live under `<stick>/home/`. Host provider variables
  (`ANTHROPIC_*`, `OPENAI_*`, `OPENCODE_*`, …) are stripped from everything the app starts.

## Verified (2026-12-04)
- CI builds unsigned portable apps for macOS arm64 and x64, Windows x64 and Linux x64; the smoke test passes
  from source and from the packaged app on every runner.
- GUI test (`tests/gui/opencode.spec.cjs`) on macOS arm64 with real opencode v2.4.4 against a local stub endpoint:
  approve runs the tool, deny blocks it, the opencode server rejects requests without the password,
  no key appears on disk, no opencode process survives quit.
- A signed Electron .app assembled onto exFAT keeps its symlinks and signature and launches (macOS, disk image).

## Not done / untested
- Windows and Linux beyond CI: no real-hardware runs, no leave-no-trace measurement there.
- A real provider call (Kimi or other): only stub endpoints so far.
- Windows signing (ADR 0009: test unsigned first). Mac signing and notarization: `tools/sign-mac.sh`.
- Offline engine: deferred to Skootr 2stroke (ADR 0010).

## Known host writes
- Windows, from a network share only: `%TEMP%\FieldStick-app-*` while running. Errors and starts are logged on the stick in
  `home/logs/fieldstick.log`.
- macOS: the user-defaults domain `<bundle-id>.plist` (StoreKit creates it at startup). `src/hosttrace.mjs`
  removes it on quit if this launch created it. It stays after a crash or force quit.
- Windows: `src/hosttrace.mjs` lists the paths removed on quit. Linux: `launch.sh` points HOME and XDG at the stick
  before the app starts, so nothing is written under the host's home. OS launch records (LaunchServices,
  Prefetch, UserAssist, the systemd journal) and shared GPU shader caches are not cleaned.

## Dev
```bash
npm install
npm run rebuild                         # rebuild node-pty for Electron
npm run fetch-bins                      # opencode into dev-stick/bin (pinned, SHA-256 checked)
npm run smoke                           # headless check: paths, PTY env, host-var stripping
npm test                                # permission levels (policy, real opencode with a stub model) and the saved-chat store
npm start                               # GUI against dev-stick/
PLAYWRIGHT_PATH=<path to playwright> node tests/gui/opencode.spec.cjs   # GUI test, stub endpoint
PLAYWRIGHT_PATH=<path to playwright> node tests/gui/keys.spec.cjs       # GUI test, in-app key management
PLAYWRIGHT_PATH=<path to playwright> node tests/gui/chats.spec.cjs      # GUI test, saved chats and crash recovery
PLAYWRIGHT_PATH=<path to playwright> node tests/gui/messages.spec.cjs   # GUI test, scrolling and Markdown replies
```
`npm start` on a fresh `dev-stick/` asks for a passphrase; add dev keys under Keys. `dev-stick/secrets/` is git-ignored.
`npm run make-secrets` still encrypts a keys.json in bulk (for scripted stick builds).
Install the secret-scan hook once per clone: `sh tools/hooks/install.sh`.

## Building a stick
1. Download the CI artifacts (`fieldstick-<os-arch>`).
2. `node tools/fetch-bins.mjs --stick <dir> --all` (or `--targets`) to stage opencode.
3. `node tools/make-stick.mjs --stick <mounted exFAT stick> --artifacts <artifacts dir> --bins <dir>/bin`
   (assemble Mac builds on a Mac).
4. Launch FieldStick from the stick, choose a passphrase, and paste the keys under Keys. Re-running step 3 to update
   the app leaves `secrets/` as it is.

Stick layout (ADR 0006): launchers at the root, `app/<os-arch>/`, `bin/<os-arch>/`, `config/providers.json`,
`secrets/`, `home/`, `models/` (reserved for the 2stroke offline engine, ADR 0010).

## Adding a provider
Edit `config/providers.json`: `id`, `name`, `format` (`anthropic` | `openai`), `baseUrl`, `keyRef` (a name inside
`keys.age`; omit for keyless local servers), optional `models`, `defaultModel`, and `listModels: false` for
endpoints without a model list (Kimi Code).

## Security notes
- Keys are in the env of the opencode process and its tools while a chat runs.
- Put spending caps and usage alerts on every key. Rotate if a stick goes missing.
- Kimi Code sends customer data to Moonshot AI, a China-based provider. For sensitive clients, add a US-hosted
  profile (for example OpenRouter with US providers pinned) to `config/providers.json`.
- The repo is public for viewing (ADR 0019). A gitleaks pre-commit hook, a CI scan and GitHub push protection block keys;
  `*.age`, keys files and certificates are git-ignored. API keys live only on a stick, encrypted.

## License
Copyright Hop Holdings Ltd. All rights reserved; see `LICENSE`. Viewing only: no right to use, copy, modify or distribute.
