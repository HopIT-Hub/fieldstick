# 0024 — Replies are shown as Markdown, built from parsed tokens

- **Status:** accepted
- **Date:** 2026-12-30
- **Decider(s):** Matt + Claude

## Context
Models answer in Markdown and the chat showed the raw text. A reply can be steered by a file or web page the agent
read, so its HTML, images and links cannot be trusted.

## Decision
`marked` (MIT, no dependencies, pinned to an exact version) only parses. `src/renderer/markdown.js` builds the page with
`createElement` and text nodes. HTML shows as text, images and links show their full address and are never fetched or live.

## Alternatives considered
- **`marked` HTML plus DOMPurify** — two libraries, and safety depends on the sanitizer's settings.
- **Own parser** — small at first, then wrong on nested lists and tables.

## Consequences
Addresses must be copied by hand. No syntax colours in code blocks. User messages stay plain text.
