# Coursera Quiz Solver — Workspace Rules

## Architecture & Invariants
- Chrome Extension Manifest V3 (`v5.0.0`), pure Vanilla JS/HTML/CSS. Zero build tools, zero bundlers, zero npm runtime dependencies.
- 3-Tier Hybrid Autonomous Engine (`v5.0.0`): Tier 1 fast DOM + 16x muted playback fallback, Tier 2 structured DOM/FSM/agents, Tier 3 CDP + Computer Use fallback (later phases).
- Content script load order across `manifest.json`, `popup.js`, and `background.js`: currently `['content/dom_utils.js', 'content/extractors.js', 'content/injectors.js', 'content/course_automator.js', 'content.js']` (Phase 2 will add `dialogue_agent.js`, `peer_agent.js`, `archive_exporter.js`).
- Source of truth for specs and contracts:
  - @implementation_plan_v5_0_0.md
  - @implementation_plan_v4_2_0.md
  - @implementation_plan_v4_0_0.md
  - @agent_context_technical_contracts.md
- Never use `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `eval(`, or `new Function(`; always use `.textContent` or `document.createElement`.
- Always escape dynamic DOM IDs with `CSS.escape()`.
- Submit Safety Rule:
  - **Co-Pilot Mode (default):** NEVER click Coursera's Submit, Honor Code, Start Assignment, Resume Assignment, Try Again, or Reattempt buttons automatically.
  - **Full Autopilot Mode (explicit opt-in):** May click Start/Resume/Retry and Honor Code/Submit ONLY when `autopilotMode === 'full_autopilot'` AND `autoSubmitQuizzes === true` AND all Confidence Gate + `minQuizDwellSec` + API budget guards pass.
- Keep `chrome.storage.local` backward-compatible with all existing `v3.2.0` / `v4.1.1` / `v4.2.0` keys in `defaults.js`.

## Execution Discipline
- Work strictly one phase at a time. Do not modify files outside the current phase's scope.
- After editing any `.js` file, run `node --check <file>` to verify syntax before finishing the turn.
- Before ending a phase, summarize exact files changed, functions added/modified, and verification results.