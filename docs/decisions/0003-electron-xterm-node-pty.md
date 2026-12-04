# 0003 — Electron + xterm.js + node-pty for the app shell

- **Status:** proposed
- **Date:** 2026-12-02
- **Decider(s):** Matt (+ Claude, drafted)

## Context
ADR 0002 needs pixel-identical rendering on Windows, macOS and Linux, and a real PTY on each.

## Decision
Electron (bundles its own Chromium, so rendering is identical), xterm.js for the terminal,
node-pty for the PTY (ConPTY on Windows). The same stack as VS Code's terminal.

## Alternatives considered
- **Tauri** — far smaller, but uses each OS's webview (WebView2/WKWebView), so not truly identical; WebView2 must exist on Windows.
- **Native Rust UI (egui/wgpu)** — identical and fast, but we'd be writing a terminal emulator.
- **WezTerm, branded** — days instead of weeks; kept as a fallback/prototype.

## Consequences
~150 MB per platform build (fine on a stick). node-pty is a native module: one build per OS/arch/Electron ABI.
Electron writes to the host by default; every path must be redirected before `app.ready`.
