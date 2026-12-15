# Coursera Quiz Solver & Course Automator — `v5.0.0` Implementation Plan ("Full Autopilot — Safe Hybrid Edition")

## 1. Executive Summary & Goal

Upgrade **Coursera Quiz Solver** from `v4.2.0` (0-token non-graded item automator + manual AI quiz solver) to **`v5.0.0` ("Full Autopilot")**: a **3-Tier Hybrid Autonomous Engine** capable of completing Coursera items **#1 through #15** end-to-end under Auto-Advance while preserving **Co-Pilot Mode** (the safe `v4.2.0` default), strict backward compatibility, and low-footprint human-like execution.

### What We Keep vs. What We Borrow vs. What We Reject

* **Keep (Our Core Strengths):**
  * Dual-provider AI engine (**Gemini + Groq**) with primary/backup failover, batching, truncation recovery, `AbortController` timeouts, and all **8 question types** (including rich-text AI-graded essays, dropdowns, math LaTeX, ordering, and code).
  * Persistent MV3 Finite State Machine (**FSM**) in `background.js` backed by `chrome.storage.local` + `chrome.alarms`.
  * Full **Items #1–#15** coverage: Peer Assignments (text + in-browser Blob file generation + Peer Review + Shareable Link), Embedded Code self-debugging, JupyterLab labs, and **Tier 3 (`Gemini Computer Use` + `chrome.debugger` CDP)** for unknown Launch Apps, VS Code/RStudio labs, and stubborn widgets.
  * Modular Vanilla ES2020+ JS, IIFE re-injection safety (`__cqsCleanup`), zero `.innerHTML`, and automated `verify_core.js` + `verify_ui.js` verification suites.

* **Borrow (Safe, High-Value Upgrades):**
  * **16x Muted Playback Fallback (Tier 1):** If a lecture ignores instant seek-to-end or gates progress on playback ticks, automatically fall back to muted `16x` playback instead of failing.
  * **Live Execution Logs (Diagnostics Drawer):** Collapsible, strictly DOM-safe (`document.createElement` + `.textContent`) terminal drawer in the popup showing live FSM state, tier escalations, API budget usage, and action logs.
  * **Archive Vault (Offline Study Backup ZIP):** Zero-dependency Vanilla JS ZIP builder to export the current course's outline, readings, and transcripts as an offline study `.zip` bundle.
  * **Clean URL Export:** Strip tracking/UTM parameters cleanly when copying shareable/course links.
  * **UI & Release Ops Polish (Phase 6):** Separate `popup.css` / `options.css` stylesheets and `.github/workflows/release.yml` to auto-attach `dist/coursera-quiz-solver-vX.Y.Z.zip` on tag push.

* **Explicitly Reject (Zero-Risk Boundary — NEVER Implement):**
  * **NO Raw Coursera Course-Completion REST/GraphQL Blasting:** Never forge millisecond watch-time sync payloads, never complete 40 lectures in 3 seconds via raw `fetch()`, never spoof Coursera's internal GraphQL AI Coach or Widget session endpoints, and never require a manual numeric `userId` override. All course progress happens on real loaded pages (DOM / Text Chat / CDP) to avoid schema drift and backend anomaly/Project Helix detection.
  * **NO Blind Honor Code Auto-Signing:** Never auto-submit graded quizzes without explicit **Full Autopilot** opt-in, **Confidence Gate** verification, and realistic minimum dwell time.

### Distribution & Branching Strategy

* **Target Build:** Personal / GitHub Open-Source Power Extension (unpacked Chrome MV3 build).
* **Branch Isolation:** Develop on `v5.0-full-autopilot` branched from `main` (`v4.2.0` / `d3374bc`). Never force-push or squash-merge; use `--no-ff` at final release so every milestone commit is preserved.
* **Zero-Dependency & Security Mandate:** Pure Vanilla ES2020+ JS, HTML5, CSS3, and built-in Node.js modules for tests/packaging. Zero `.innerHTML`, `.outerHTML`, `insertAdjacentHTML`, `eval(`, or `new Function(`.

---

## 2. The 3-Tier Hybrid Architecture

Instead of fragile single-page scripts that die on page reloads, cross-origin iframes, or child tabs, `v5.0.0` runs a **Persistent Finite State Machine (FSM)** in `background.js` backed by `chrome.storage.local` and `chrome.alarms` (surviving MV3 service worker sleep), orchestrating three safe escalation tiers:

### Tier 1 — Fast Path (0 API Tokens, Real DOM + 16x Fallback)

* **Engine:** `content/course_automator.js` (upgraded from `v4.2.0`).
* **Scope:** Video Lectures (`/lecture/`), Audio Supplements (`<audio>`), Readings (`/supplement/`), and Ungraded Plugins (`/ungradedWidget/`) with native *"Mark as completed"* buttons.
* **Resilience Upgrade:** Attempts instant muted seek-to-end first; if Coursera's player rejects the seek or does not register completion, automatically escalates to **muted `16x` playback fallback** before marking the item failed.
* **Bugfix Included:** Reclassify `/gradedLti/` out of `quiz_or_assignment` into `external_app` so manual *Complete Item* never falsely triggers *Solve This Quiz*.

### Tier 2 — Structured DOM, Text-Chat & Local Lab API Path (1–3 LLM Calls)

* **Engines:**
  * `bg/autopilot_fsm.js` — Persistent per-tab Finite State Machine (`INSPECTING` → `ENTERING_ITEM` → `SOLVING` → `VERIFYING` → `SUBMITTING` → `POST_RESULT` → `ADVANCING`).
  * `content/dialogue_agent.js` — Multi-turn Socratic **real UI Text-Chat** solver for **Coursera Coach Dialogues**, **AI Role Play** (`/dialogue/`), and **Discussion Prompts** (`/discussionPrompt/`).
  * `content/peer_agent.js` — **Peer-Graded Assignment** solver (text drafts, in-browser Blob file generation via `DataTransfer`, peer review rubric grading, and Clean/Shareable Link extraction).
  * `content/main_world_bridge.js` — Dynamic `world: "MAIN"` helpers for Monaco, CodeMirror, MathQuill, and Slate/ProseMirror rich-text editors.
  * `bg/jupyter_solver.js` — Authenticated **JupyterLab Server API** (`/api/contents`, `/api/kernels`) inside the user's open Jupyter lab tab (reads `.ipynb` cells, writes code, executes kernels, and self-debugs on `stderr` up to 3 retries).
  * `content/archive_exporter.js` — Zero-dependency Vanilla JS **Archive Vault (ZIP)** generator for offline study backups (course outline, readings, transcripts).
* **Scope:** Practice Quizzes, Graded Quizzes/Exams, AI-Graded Assignments, Honors Assignments, In-Video Quizzes, Coach Dialogues & Role Play, Discussions, Peer-Graded Assignments, Embedded Code Blocks, and JupyterLab Coursera Labs.

### Tier 3 — Universal Visual Fallback (`Gemini Computer Use` + `chrome.debugger` CDP)

* **Engines:**
  * `bg/cdp_controller.js` — Wraps `chrome.debugger` (`1.3`) to dispatch genuine OS-level trusted inputs (`Input.dispatchMouseEvent`, `Input.dispatchKeyEvent`, `Input.insertText`, `DOM.setFileInputFiles`) and manage viewport coordinate scaling (attaching *before* measurement so Chrome's debugger banner does not offset clicks).
  * `bg/computer_use_agent.js` — Screenshot → Gemini Computer Use (`environment: "browser"`, `enable_prompt_injection_detection: true`) → CDP action → verify loop with hard turn caps.
* **Scope:** Drag-and-drop Ordering widgets, visual/diagram-heavy quizzes, VS Code / RStudio / Terminal Coursera Labs, and third-party **Launch Apps** (`/ungradedLti/`, `/gradedLti/` — Vocareum, IBM Skills Network, etc.) tracked via `chrome.tabs.onCreated` / `onUpdated` child-tab binding.

---

## 3. Anti-Spike & Behavioral Safety Guardrails

To protect your account and grades from automated-velocity or bot-typing heuristics:

1. **Co-Pilot Mode Remains Default:** `autopilotMode: 'copilot'` preserves `v4.2.0` safety (0-token automation + manual review/submit on graded work) until the user explicitly opts into `full_autopilot`.
2. **Randomized Pacing Jitter:** Every transition between items applies randomized human-like jitter (`minItemDelayMs`..`maxItemDelayMs`, default `2500ms–6000ms`)—never parallel bursts.
3. **Minimum Graded Dwell Time:** In Full Autopilot, graded quizzes enforce a configurable minimum dwell time (`minQuizDwellSec`, default `25s`) between clicking *Start Assignment* and clicking *Submit*, preventing impossible 2-second completion timestamps.
4. **Confidence Gate & Budget Circuit Breaker:** Auto-submit triggers only when 100% of questions are answered and average confidence ≥ `minConfidenceToSubmit` (default `0.85`). A hard `maxApiCallsPerRun` cap (default `60`) stops runaway loops.
5. **Prompt-Injection Protection:** All Tier 3 Computer Use calls enforce `enable_prompt_injection_detection: true` and a strict `maxComputerUseTurns` cap (default `20`).

---

## 4. Complete Coverage Matrix (Items #1–#15)

| # | Coursera Item Type | Tier | Safe Autonomous Execution Flow |
| :--- | :--- | :--- | :--- |
| 1 | **Video Lectures** (`/lecture/`) | Tier 1 | Wait for Video.js metadata → muted seek near end (`timeupdate`/`ended`); if rejected, fall back to **muted 16x playback** → restore mute. |
| 2 | **Audio Supplements** | Tier 1 | Seek `<audio>` to end (or 16x fallback), fire `ended`. |
| 3 | **Readings & Resources** (`/supplement/`) | Tier 1 | Scroll `<main>`, finish embedded media, click *"Mark as completed"*. |
| 4 | **Ungraded Plugins** (`/ungradedWidget/`) | Tier 1 / 3 | Click *"Mark as completed"* if present; escalate to Tier 3 if interactive iframe requires input. |
| 5 | **Practice Quizzes & Assignments** | Tier 2 | FSM clicks *Start / Resume* → solves all 8 types → respects dwell time → checks Honor Code & submits → clicks *Next*. |
| 6 | **Graded Quizzes, Exams & AI-Graded** | Tier 2 (+3) | Same as #5 + **Confidence Gate** + minimum dwell time + optional retry using wrong-answer feedback if retakes remain. |
| 7 | **Honors Assignments** | Tier 2 | Same FSM loop as Graded Quizzes. |
| 8 | **In-Video Quizzes** | Tier 2 | Overlay observer inside `/lecture/` extracts popup MCQ → solves via LLM → clicks Submit/Continue → finishes video. |
| 9 | **Coach Dialogues & AI Role Play** | Tier 2 | Auto-clicks *"Use text chat"* → scrapes Overview + task list + chat log → multi-turn real-UI LLM loop (max 12 turns, paced) until completion badge → Next. |
| 10 | **Ungraded & Graded Discussions** | Tier 2 | Clicks *"Mark as completed"* if available; otherwise scrapes prompt/rubric → drafts unique reply → injects into editor → clicks Post → Next. |
| 11 | **Peer-Graded Assignments** (`/peer/`) | Tier 2 (+3) | Fills text prompts, generates `.txt`/`.md`/`.csv`/`.py`/`.pdf` Blob attachments via `DataTransfer`/CDP, submits, grades required peers on *Review Peers* tab, copies Clean Shareable Link, advances. |
| 12 | **Complex Quiz Widgets** *(Drag Ordering, MathQuill, Diagrams)* | Tier 2 + 3 | `MAIN`-world API injection + Gemini Vision for diagrams + CDP trusted drag-and-drop (`mousePressed` → stepped `mouseMoved` → `mouseReleased`). |
| 13 | **Embedded Code Blocks** (`/programming/`) | Tier 2 | `MAIN`-world Monaco/CodeMirror injection → click *Run* → read `stderr`/test output → self-debug loop (max 3 retries) → Submit. |
| 14 | **Coursera Labs** *(Jupyter, VS Code, RStudio)* | Tier 2 + 3 | JupyterLab via authenticated lab REST API cell loop; VS Code/RStudio/Terminal via Tier 3 Computer Use + CDP on child/lab tab. |
| 15 | **Launch Apps** (`/ungradedLti/`, `/gradedLti/`) | Tier 3 | Click *Launch App* → bind spawned child tab to parent tab → run Tier 3 Computer Use + CDP until completion → close child tab → refresh parent tab → Next. |

*(Out of scope by design: #16 proprietary external artifacts like video recordings/CAD files, #17 server-side locked items — unlocked naturally when prerequisites finish — and #18 OS-level lockdown/proctored exams.)*

---

## 5. Manifest, Permissions & Settings Contract

### `manifest.json` (`"version": "5.0.0"`)

* **Required Permissions:** `["activeTab", "storage", "scripting", "tabs", "alarms"]`
* **Optional Permissions (Requested Only When User Enables Tier 3 / Lab Mode):**
  * `optional_permissions`: `["debugger"]`
  * `optional_host_permissions`: `["https://*/*"]` (for JupyterLab subdomains `*.coursera-apps.org`, `*.labs.coursera.org`, and third-party LTI Launch Apps).
* **Content Script Load Order (Exact Parity Across `manifest.json`, `background.js`, `popup.js`):**
  1. `content/dom_utils.js`
  2. `content/extractors.js`
  3. `content/injectors.js`
  4. `content/dialogue_agent.js`
  5. `content/peer_agent.js`
  6. `content/archive_exporter.js`
  7. `content/course_automator.js`
  8. `content.js`

### `defaults.js` (Preserve All 15 `v4.2.0` Keys + Add `v5.0.0` Keys)

Preserve all existing 15 keys untouched and append:

* `autopilotMode`: `'copilot'` (`'copilot'` | `'full_autopilot'`) — safe Co-Pilot default.
* `autoSubmitQuizzes`: `false` — only honored when `autopilotMode === 'full_autopilot'`.
* `minConfidenceToSubmit`: `0.85` — float clamped to `0.50..1.00`.
* `minQuizDwellSec`: `25` — integer clamped to `0..180` (anti-spike guard before graded submit).
* `maxRetriesPerQuiz`: `1` — integer clamped to `0..3`.
* `enablePlaybackFallback16x`: `true` — falls back to muted 16x playback if video seek fails.
* `automateCoachDialogues`: `true`
* `automateDiscussions`: `true`
* `automatePeerAssignments`: `false` (opt-in)
* `automateLabsAndLti`: `false` (opt-in; prompts for optional permissions)
* `maxComputerUseTurns`: `20` — integer clamped to `5..40`.
* `maxApiCallsPerRun`: `60` — hard quota circuit breaker (clamped `10..300`).

---

## 6. Persistent FSM & IPC Contracts

### Storage State Schema (`chrome.storage.local['cqsAutopilotSessions']`)

Keyed by `parentTabId`:

```json
{
  "parentTabId": 123,
  "childTabId": null,
  "state": "SOLVING",
  "itemType": "quiz_or_assignment",
  "currentUrl": "https://www.coursera.org/learn/...",
  "apiCallsUsed": 4,
  "turnCount": 0,
  "retryCount": 0,
  "startedAt": 1734250000000,
  "lastHeartbeatAt": 1734250012000,
  "logs": []
}
```

### New Background / Content IPC Messages

* `START_AUTOPILOT` / `STOP_AUTOPILOT` / `GET_AUTOPILOT_STATE` / `GET_EXECUTION_LOGS`
* `FSM_STEP_REPORT` (content → background: reports item detection, completion, confidence score, or escalation request)
* `RUN_DIALOGUE_AGENT` / `RUN_PEER_AGENT` / `INJECT_MAIN_WORLD_EDITOR`
* `EXPORT_ARCHIVE_VAULT` (triggers zero-dependency offline ZIP export of course outline/readings/transcripts)
* `RUN_JUPYTER_SOLVER` / `RUN_COMPUTER_USE_TASK`
* `REQUEST_OPTIONAL_PERMISSIONS` (popup/options → background)

---

## 7. Phased Implementation Roadmap (Prompt 0 → Prompt 6)

Each phase fits cleanly inside a single Antigravity conversation without context overload, with mandatory verification gates (`node --check`, `verify_core.js`, `verify_ui.js`, security scan, and `package_release.js`) before committing.

* **Prompt 0 (Setup & Alignment):** Create branch `v5.0-full-autopilot` from `main` (`v4.2.0`), run read-only alignment audit against `implementation_plan_v5_0_0.md`, and flag any contract mismatches before coding.
* **Prompt 1 (Core FSM, Full Quiz Loop & 16x Fallback):** Update `manifest.json` (`5.0.0`, `alarms`, optional permissions) and `defaults.js`, build `bg/autopilot_fsm.js`, wire `chrome.alarms` heartbeat and session persistence in `background.js`, fix `/gradedLti/` routing + add **16x video playback fallback** in `course_automator.js`, and implement the full **Practice/Graded/Honors Quiz** loop (with Confidence Gate + `minQuizDwellSec`) plus **In-Video Quizzes** (#1–#8).
* **Prompt 2 (Conversational, Peer & Archive Agents):** Build `content/dialogue_agent.js` (real-UI Text-Chat Coach Dialogues / AI Role Play + Discussions, #9–#10), `content/peer_agent.js` (Peer-Graded text + Blob file generation + Peer Review rubric grading + Clean Shareable Link, #11), and `content/archive_exporter.js` (offline Study Backup ZIP).
* **Prompt 3 (`MAIN`-World Editors & Self-Debugging Code):** Build `content/main_world_bridge.js` for Monaco, CodeMirror, MathQuill, and Slate/ProseMirror, plus the Run → `stderr` → Self-Debug loop for `/programming/` code blocks (#12–#13).
* **Prompt 4 (JupyterLab REST API & Child-Tab Tracker):** Build `bg/jupyter_solver.js` for Coursera JupyterLab notebooks (#14) and `chrome.tabs.onCreated`/`onUpdated` child-tab binding in `background.js`.
* **Prompt 5 (Tier 3: `chrome.debugger` CDP & Gemini Computer Use):** Build `bg/cdp_controller.js` and `bg/computer_use_agent.js` for drag-and-drop widgets, VS Code/RStudio labs, and third-party LTI Launch Apps (#12, #14, #15) with strict turn/budget caps and prompt-injection protection.
* **Prompt 6 (UI Overhaul, Diagnostics Drawer, Tests, CI & Release):** Upgrade `popup.html`/`popup.js`/`popup.css` (Co-Pilot vs. Full Autopilot toggle, collapsible **Live Execution Logs** drawer, **Archive Vault ZIP** button, API budget meter) and `options.html`/`options.js`/`options.css` (optional permission grant button + all `v5.0` settings), add `.github/workflows/release.yml`, expand `tests/verify_core.js`, `tests/verify_ui.js`, and offline sandboxes, verify 0 forbidden patterns, build `dist/coursera-quiz-solver-v5.0.0.zip`, merge `--no-ff` into `main`, tag `v5.0.0`, and push.

---

## 8. Non-Negotiable Verification Gates (Every Phase)

1. `node --check` passes with exit code `0` on every `.js` file in the repository.
2. `node tests/verify_core.js` passes 100% (including backward compatibility for all 15 `v4.2.0` settings, 16x fallback, and MV3 FSM sleep/resume tests).
3. `node tests/verify_ui.js` passes 100% with **0 forbidden patterns** (`.innerHTML`, `.outerHTML`, `insertAdjacentHTML`, `eval(`, `new Function(`) across all runtime files.
4. `node scripts/package_release.js` produces a clean release archive excluding all dev docs and personal `.txt` files.
5. Secrets scan confirms zero hardcoded API keys in tracked files.