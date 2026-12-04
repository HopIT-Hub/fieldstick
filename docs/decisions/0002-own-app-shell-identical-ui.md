# 0002 — Our own app shell with one identical UI on every host OS

- **Status:** accepted
- **Date:** 2026-12-02
- **Decider(s):** Matt + Claude

## Context
Host terminals differ wildly (Terminal.app, Windows Terminal, conhost, random Linux emulators),
and so do fonts, keybindings and behavior. Matt wants the tool to look and act the same everywhere.

## Decision
Ship our own GUI app that embeds a terminal, with bundled fonts and our own keybindings,
plus app-level UI (unlock screen, provider/model picker, session tabs).

## Alternatives considered
- **Use the host's terminal** — inconsistent, and some (conhost) are painful.
- **Ship a branded third-party terminal (WezTerm)** — near-identical, fine as a stopgap, but no room for our own panels.

## Consequences
We own a GUI app per platform/arch. Framework choice is ADR 0003.
