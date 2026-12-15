# Coursera Quiz Solver — Workspace Rules

## Architecture & Invariants
- Chrome Extension Manifest V3 (`v4.2.0`), pure Vanilla JS/HTML/CSS. Zero build tools, zero bundlers, zero npm runtime dependencies.
- Exact 5-file content script load order across `manifest.json`, `popup.js`, and `background.js`: `['content/dom_utils.js', 'content/extractors.js', 'content/injectors.js', 'content/course_automator.js', 'content.js']`.
- Source of truth for specs and contracts:
  - @implementation_plan_v4_2_0.md
  - @implementation_plan_v4_0_0.md
  - @agent_context_technical_contracts.md
- Never use `innerHTML` with dynamic or scraped page content; always use `.textContent` or `document.createElement`.
- Always escape dynamic DOM IDs with `CSS.escape()`.
- Never click Coursera's Submit button automatically.
- Keep `chrome.storage.local` backward-compatible with all existing `v3.2.0` / `v4.1.1` keys in `defaults.js`.

## Execution Discipline
- Work strictly one phase at a time. Do not modify files outside the current phase's scope.
- After editing any `.js` file, run `node --check <file>` to verify syntax before finishing the turn.
- Before ending a phase, summarize exact files changed, functions added/modified, and verification results.