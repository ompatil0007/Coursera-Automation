# Coursera Quiz Solver & Course Automator — Implementation Plan (`v4.2.0`)

## 1. Executive Summary & Architectural Goals

This document is the single source of truth for upgrading **Coursera Quiz Solver** from `v4.1.1` to **`v4.2.0`** on a dedicated branch `v4.2-course-automator` branched from `main`.

`v4.2.0` expands the extension from an 8-type quiz/assignment solver into a unified **Course Automator** by adding three high-value, zero-API-token capabilities:
1. **Shareable Link Generator** (Peer-Review "My Submission" tab → 1-click review URL copy).
2. **Smart Item Completer** (1-click auto-detection & completion for **Videos**, **Audio**, **Readings/Supplements**, **Ungraded Plugins**, and **Dialogues**).
3. **Safe Chained Auto-Advance Runner** (persisted across Coursera SPA/page navigation with an on-page **Stop** pill, configurable pacing delay, per-type Options toggles, and an automatic **Hard Stop** on Quizzes, Peer Assignments, and Labs).

### Strict Architectural Invariants (Non-Negotiable)
- **Zero Build Tools & Zero External Dependencies:** Pure Vanilla ES2020+ JavaScript, HTML5, CSS3, and built-in Node.js modules for tests/packaging.
- **Zero New Manifest Permissions:** Do **NOT** add `cookies`, `downloads`, `webRequest`, or `web_accessible_resources`. All `v4.2.0` features run inside the existing Manifest V3 isolated-world content script and service worker permissions.
- **No Course Backup / Bulk Downloader:** Explicitly excluded to avoid `downloads` permission, third-party `JSZip` bloat, Coursera `429` rate limits, and browser tab memory crashes.
- **Zero Unsafe DOM APIs:** Zero occurrences of `.innerHTML`, `.outerHTML`, `insertAdjacentHTML`, `eval(`, or `new Function(` anywhere in extension `.js` or `.html` files. Always build dynamic UI via `document.createElement()` and `.textContent`.
- **Submit-Button Safety Guard:** The extension must **NEVER** automatically click Coursera's quiz, assignment, or peer-review **Submit** button, nor check the Honor Code checkbox.
- **IIFE Re-Injection Safety:** Every file under `content/` and `content.js` MUST be wrapped in `(function () { 'use strict'; ... })();` with zero top-level `const`/`let`/`class` declarations. Calling `window.__cqsCleanup()` must cleanly tear down all message listeners, timers, observers, and floating UI elements.
- **100% Backward Compatibility:** Preserve all 9 existing `v4.1.1` `chrome.storage.local` keys, all 8 quiz/assignment question types, `Ctrl+Shift+S`, Draft & Review persistence, and DOM Diagnostics.

---

## 2. Target File Architecture & Exact Script Load Order

### File Disposition
- **Create New:**
  - `content/course_automator.js` — IIFE module exposing `window.CQS.automator`.
  - `tests/mock_course_items.html` — Offline 0-token browser sandbox testing Shareable Link, Video, Audio, Reading, Ungraded Plugin, Dialogue, and Auto-Advance Hard-Stop behavior.
- **Modify:**
  - `manifest.json` (bump version to `4.2.0`, add `content/course_automator.js` to `content_scripts[0].js`).
  - `defaults.js` (add 5 new `v4.2.0` keys to `DEFAULT_SETTINGS`).
  - `background.js` (sync `CONTENT_SCRIPT_FILES` to 5 files).
  - `content.js` (register 4 new IPC handlers, call `window.CQS.automator.cleanup()` inside `window.__cqsCleanup()`, auto-resume Auto-Advance on load if enabled).
  - `popup.html` & `popup.js` (bump pill to `v4.2`, sync `CONTENT_SCRIPT_FILES` to 5 files, add compact **Course Tools** card with 3 buttons).
  - `options.html` & `options.js` (add **Course Automation** settings card with pacing delay + 3 item-type checkboxes).
  - `scripts/package_release.js` (verify `content/course_automator.js` is included in the clean release ZIP).
  - `tests/verify_core.js` & `tests/verify_ui.js` (add full automated coverage for `v4.2.0`).
  - `README.md` (document `v4.2.0` features).
- **Keep Unchanged:**
  - `content/dom_utils.js`, `content/extractors.js`, `content/injectors.js`, `bg/prompt_builder.js`, `bg/response_parser.js`, `icons/*`, `LICENSE`.

### Exact 5-File Content Script Load Order (Must Match Everywhere)
Must be identical in `manifest.json` (`content_scripts[0].js`), `popup.js` (`CONTENT_SCRIPT_FILES`), and `background.js` (`CONTENT_SCRIPT_FILES`):
```json
[
  "content/dom_utils.js",
  "content/extractors.js",
  "content/injectors.js",
  "content/course_automator.js",
  "content.js"
]
```

---

## 3. Storage Schema & Backward Compatibility (`defaults.js`)

Preserve all 9 `v4.1.1` keys verbatim and append the 5 new `v4.2.0` keys to `DEFAULT_SETTINGS`:

| Key | Default Value | Validation / Constraints | Added In |
| :--- | :--- | :--- | :--- |
| `llmProvider` | `'gemini'` | `'gemini'` \| `'groq'` | `v3.2.0` |
| `groqApiKey` | `''` | string | `v3.2.0` |
| `groqModel` | `'openai/gpt-oss-20b'` | string | `v3.2.0` |
| `geminiApiKey` | `''` | string | `v3.2.0` |
| `geminiBackupApiKey` | `''` | string | `v3.2.0` |
| `geminiModel` | `'gemini-3.5-flash-lite'` | string | `v3.2.0` |
| `requestTimeoutMs` | `30000` | int, `5000`–`120000` | `v4.0.0` |
| `maxCharsPerBatch` | `14000` | int, `2000`–`60000` | `v4.0.0` |
| `includeReasoning` | `false` | boolean | `v4.1.0` |
| `autoAdvanceEnabled` | `false` | boolean (runtime toggle, persisted across SPA/page nav) | **`v4.2.0`** |
| `autoAdvanceDelayMs` | `2000` | int, `1000`–`10000` (pacing delay before clicking Next) | **`v4.2.0`** |
| `automateVideosAudio` | `true` | boolean (enable video & audio completion) | **`v4.2.0`** |
| `automateReadings` | `true` | boolean (enable reading/supplement completion) | **`v4.2.0`** |
| `automateUngradedPlugins` | `true` | boolean (enable ungraded plugin & dialogue completion) | **`v4.2.0`** |

**Upgrade Rule:** `chrome.runtime.onInstalled` in `background.js` only seeds keys where `current[key] === undefined`, ensuring existing users' API keys, models, and preferences are never overwritten.

---

## 4. Module Specification: `content/course_automator.js` (`window.CQS.automator`)

Wrapped in an IIFE `(function () { 'use strict'; ... })();` attaching to `window.CQS = window.CQS || {}; window.CQS.automator = { ... };`.

### 4.1 Feature 1: Shareable Link Generator (`getShareableLink()`)
**Goal:** Generate the direct peer-review URL when a user is on their peer-graded assignment's **"My Submission"** tab—even when Coursera for Campus hides the native button.

**Algorithm:**
1. **Parse Current URL (`window.location.href`):**
   - Match regex: `/^https:\/\/(?:www\.)?coursera\.org\/learn\/([^/]+)\/peer\/([^/]+)\/([^/?#]+)/i`
   - Extract `courseSlug`, `itemId`, and `itemSlug`.
   - If the URL does not match `/learn/.../peer/...`, return:
     `{ ok: false, error: 'Open a Coursera peer-graded assignment "My Submission" tab first.' }`
2. **Extract `submissionId` (Multi-Strategy Cascade):**
   - **Strategy A (Direct URL check):** If the URL already contains `/review/<submissionId>`, extract `<submissionId>` directly.
   - **Strategy B (DOM Link & Attribute Scan):** Query `a[href*="/peer/"][href*="/review/"]` or `[data-submission-id]` / `[data-peer-submission-id]` on the page. Parse the segment after `/review/` (alphanumeric/underscore/hyphen).
   - **Strategy C (Performance Resource Timing API — zero extra permissions):** Iterate `performance.getEntriesByType('resource')` in reverse (most recent first) looking for Coursera peer API URLs containing `/api/onDemandPeerComments` or `/api/onDemandPeerSubmissions` or `peerSubmissionId=`.
     - Match query parameter `peerSubmissionId=[^&]*~([A-Za-z0-9_-]+)` or `submissionId=([A-Za-z0-9_-]+)`.
3. **Build Output:**
   - If `submissionId` is found:
     - Construct `url = https://www.coursera.org/learn/${courseSlug}/peer/${itemId}/${itemSlug}/review/${submissionId}`
     - Return `{ ok: true, url, submissionId }`.
   - If `submissionId` is NOT found:
     - Return `{ ok: false, error: 'Could not find submission ID. Open the "My Submission" tab, wait for it to load, and try again.' }`.

### 4.2 Feature 2: Smart Page Item Detector (`detectCurrentItemType()`)
Determines what Coursera item is currently active in priority order so quizzes/assignments are **never** misclassified as readings.

**Priority Order & Signals:**
1. **`quiz_or_assignment` (Hard-Stop Target):**
   - URL path contains `/exam/`, `/quiz/`, `/assignment-submission/`, or `/gradedLti/`, OR
   - `window.CQS.extractors?.findQuestionContainers?.().length > 0` (excluding pure discussion prompts when no quiz inputs exist).
2. **`peer_assignment` (Hard-Stop Target):**
   - URL path contains `/peer/`.
3. **`code_lab` (Hard-Stop Target):**
   - URL path contains `/ungradedLab/` or `/programming/`, OR visible iframe pointing to `labs.coursera.org` / `jupyter`.
4. **`video`:**
   - URL path contains `/lecture/`, OR visible `<video>` element present on page.
5. **`audio`:**
   - Visible `<audio>` element present on page (and no primary `<video>`).
6. **`ungraded_plugin` / `dialogue`:**
   - URL path contains `/ungradedWidget/`, `/ungradedLti/`, `/dialogue/`, or `/discussionPrompt/` (when a "Mark as completed" button exists).
7. **`reading`:**
   - URL path contains `/supplement/`, OR page contains `.rc-ReadingItem` / `[data-testid="reading-item"]` / `[data-testid="cml-viewer"]` alongside a completion button.
8. **`unknown`:** None of the above matched.

### 4.3 Feature 3: Skip Video+ & Audio Completion (`completeMediaElement(mediaEl)`)
Completes `<video>` and `<audio>` elements cleanly via the player's own native media events (no fragile hardcoded Coursera internal API payloads):
1. Wait up to `5000ms` for `mediaEl.readyState >= 1` and `Number.isFinite(mediaEl.duration) && mediaEl.duration > 0` (listening for `loadedmetadata` with a timeout fallback).
2. If `duration` is still unavailable or `<= 0`, return `{ ok: false, status: 'not_ready', message: 'Media metadata not loaded yet. Press play once and retry.' }`.
3. Save `const prevMuted = mediaEl.muted;`.
4. Set `mediaEl.muted = true;`.
5. Seek near the end: `mediaEl.currentTime = Math.max(0, mediaEl.duration - 0.5);`.
6. Attempt `await mediaEl.play()` inside `try/catch` (ignore autoplay policy rejections).
7. Dispatch native `new Event('timeupdate')` and, after a short `600ms` wait (or when `ended` fires), ensure `mediaEl.currentTime = mediaEl.duration` and dispatch `new Event('ended')` if not already ended.
8. Restore `mediaEl.muted = prevMuted;`.
9. Return `{ ok: true, itemType: mediaEl.tagName.toLowerCase(), status: 'completed', message: 'Video/Audio marked complete.' }`.

### 4.4 Feature 4: Reading, Supplement, Ungraded Plugin & Dialogue Completion (`completeReadingOrSupplement(itemType)`)
1. **Check Already Completed:** Look for Coursera's completed indicator (`[data-testid="completed-icon"]`, button with `aria-label` or text matching `/^completed$/i` and `disabled`). If already completed, return `{ ok: true, itemType, status: 'already_completed', message: 'Item is already marked completed.' }`.
2. **Scroll to Bottom:** Scroll the main reading container (or `window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' })`) so Coursera's scroll-tracking observers register full reading progress.
3. **Complete Embedded Media First:** If the reading/dialogue contains any visible `<video>` or `<audio>` element, run `await completeMediaElement(el)` on it first.
4. **Click Native Completion Button:**
   - Query candidate buttons in priority order:
     1. `button[data-testid="mark-complete"]`
     2. `button[data-testid="mark-as-completed"]`
     3. Visible `<button>` whose normalized `.textContent` matches `/^mark as completed?$/i` or `/^complete$/i`.
   - **Safety Guard:** NEVER click any button whose text or `aria-label` matches `/submit/i` or `/honor code/i` or `/start assignment/i`.
   - Click the matched button and wait `400ms`.
   - Return `{ ok: true, itemType, status: 'completed', message: 'Marked item as completed.' }`.
5. If no completion button is found (e.g., an ungraded plugin that auto-completes on load/scroll), return `{ ok: true, itemType, status: 'scrolled', message: 'Scrolled item (no Mark Complete button found).' }`.

### 4.5 Unified Entry Point (`completeCurrentItem(settingsOverride)`)
1. Read settings from `chrome.storage.local` merged with `DEFAULT_SETTINGS` (or use `settingsOverride` in tests).
2. Call `const itemType = detectCurrentItemType()`.
3. Route by `itemType`:
   - `quiz_or_assignment`, `peer_assignment`, `code_lab` → return `{ ok: false, itemType, status: 'paused_for_user', message: 'Paused: Quiz, Peer Assignment, or Lab detected. Use Solve This Quiz (Ctrl+Shift+S).' }`.
   - `video` / `audio` → if `!settings.automateVideosAudio`, return `{ ok: false, itemType, status: 'disabled_by_setting', message: 'Video/Audio automation is disabled in Settings.' }`; else locate primary `<video>`/`<audio>` and call `completeMediaElement()`.
   - `reading` → if `!settings.automateReadings`, return `{ ok: false, itemType, status: 'disabled_by_setting', message: 'Reading automation is disabled in Settings.' }`; else call `completeReadingOrSupplement('reading')`.
   - `ungraded_plugin` / `dialogue` → if `!settings.automateUngradedPlugins`, return `{ ok: false, itemType, status: 'disabled_by_setting', message: 'Ungraded Plugin/Dialogue automation is disabled in Settings.' }`; else call `completeReadingOrSupplement(itemType)`.
   - `unknown` → return `{ ok: false, itemType, status: 'unsupported', message: 'No completable video, audio, or reading item detected on this page.' }`.

### 4.6 Feature 5: Safe Chained Auto-Advance Runner
Functions: `startAutoAdvance()`, `stopAutoAdvance(reason)`, `getAutoAdvanceStatus()`, `resumeAutoAdvanceIfEnabled()`, `cleanup()`.

**Lifecycle & Anti-Loop Guarantees:**
1. **Persistence:** `startAutoAdvance()` sets `autoAdvanceEnabled: true` in `chrome.storage.local`, renders the floating on-page **Stop Auto-Advance** pill (`#cqs-auto-pill`), and triggers the runner step.
2. **On-Page Floating Control (`#cqs-auto-pill`):**
   - Built strictly with `document.createElement` + `.textContent` (zero `.innerHTML`).
   - Fixed bottom-right (`z-index: 2147483647`), dark glassmorphic pill showing status (`Auto-Advance: Running...`) + a red-tinted **Stop** `<button>` that calls `stopAutoAdvance('Stopped by user.')`.
3. **Step Execution (`runAutoAdvanceStep()`):**
   - Guard against re-entrancy (`isStepRunning`) and duplicate URL processing (`lastProcessedUrl === window.location.href`).
   - Run `const res = await completeCurrentItem()`.
   - **Hard-Stop Conditions** (call `stopAutoAdvance(res.message)` and show `#cqs-toast`):
     - `res.status === 'paused_for_user'` (Quiz, Peer Assignment, or Lab reached).
     - `res.status === 'disabled_by_setting'` (User disabled this item type in Options).
     - `res.status === 'unsupported'` or repeated failure on the same URL.
   - **Advance to Next Item:**
     - Wait `settings.autoAdvanceDelayMs` (default `2000ms`, clamped `1000–10000ms`).
     - Re-check `autoAdvanceRunning` flag (in case user clicked Stop during the delay).
     - Find Coursera's "Next" navigation button (`button[data-testid="next-item-button"]`, `a[data-testid="next-item-link"]`, or visible button/link matching `/^go to next item$/i` or `/^next$/i`, excluding disabled buttons).
     - If no Next button exists → call `stopAutoAdvance('Reached end of module/course.')`.
     - Otherwise record `lastProcessedUrl = window.location.href` and click Next.
4. **SPA Route Watcher:**
   - Coursera transitions between lectures and readings without a full page reload.
   - While `autoAdvanceRunning === true`, run a lightweight URL watcher (`setInterval(..., 800)` comparing `window.location.href !== lastProcessedUrl`) that waits `1200ms` for the new Coursera React view to mount and then invokes `runAutoAdvanceStep()`.
5. **Clean Teardown (`cleanup()`):**
   - Called automatically by `window.__cqsCleanup()` in `content.js` on extension reload.
   - Clears all active timers/intervals, sets `autoAdvanceRunning = false`, and removes `#cqs-auto-pill` from the DOM.

---

## 5. IPC Message Contracts (`popup.js` ↔ `content.js`)

Add these 4 message handlers to `handleMessage` in `content.js`:

| Message `type` | Request Payload | Success Response | Error / Pause Response |
| :--- | :--- | :--- | :--- |
| `GET_SHAREABLE_LINK` | `{ type: 'GET_SHAREABLE_LINK' }` | `{ ok: true, url: string, submissionId: string }` | `{ ok: false, error: string }` |
| `COMPLETE_CURRENT_ITEM` | `{ type: 'COMPLETE_CURRENT_ITEM' }` | `{ ok: true, itemType: string, status: string, message: string }` | `{ ok: false, itemType: string, status: string, error: string }` |
| `SET_AUTO_ADVANCE` | `{ type: 'SET_AUTO_ADVANCE', enabled: boolean }` | `{ ok: true, enabled: boolean, message: string }` | `{ ok: false, error: string }` |
| `GET_AUTO_ADVANCE_STATUS` | `{ type: 'GET_AUTO_ADVANCE_STATUS' }` | `{ ok: true, enabled: boolean, currentItemType: string }` | `{ ok: false, error: string }` |

---

## 6. UI Specifications (`popup.*` & `options.*`)

### 6.1 `popup.html` & `popup.js`
- Bump header version pill from `v4.1.1` to **`v4.2`**.
- Sync `CONTENT_SCRIPT_FILES` to the exact 5-file array.
- Add a compact, cohesive **Course Tools** card directly below the **Solve This Quiz** button with 3 buttons:
  1. **`#completeItemBtn` (`Complete Item`):** Calls `COMPLETE_CURRENT_ITEM` via `sendTabMessageWithInject()`, shows result in `#statusBox`.
  2. **`#toggleAutoAdvanceBtn` (`Auto-Advance: OFF` / `Auto-Advance: ON`):** Queries `GET_AUTO_ADVANCE_STATUS` on popup init (silently, no injection on passive open) to sync visual active state; clicking toggles `SET_AUTO_ADVANCE` with `{ enabled: !isCurrentlyEnabled }`.
  3. **`#shareableLinkBtn` (`Shareable Link`):** Calls `GET_SHAREABLE_LINK` via `sendTabMessageWithInject()`; on `{ ok: true, url }`, copies `url` via `copyText(url)` and displays `"Shareable link copied to clipboard!"` in `#statusBox`.
- All DOM updates use `.textContent` / `.classList` / `document.createElement` (zero `.innerHTML`).

### 6.2 `options.html` & `options.js`
- Add a new **Course Automation** `.section-card` right below **Advanced / Performance**:
  - Numeric input `#autoAdvanceDelayMs` (`min="1000"`, `max="10000"`, `step="250"`, default `2000`) — label: *"Auto-Advance Delay (ms)"*.
  - Checkbox `#automateVideosAudio` (default `true`) — label: *"Complete Videos & Audio Lectures"*.
  - Checkbox `#automateReadings` (default `true`) — label: *"Complete Readings & Supplements"*.
  - Checkbox `#automateUngradedPlugins` (default `true`) — label: *"Complete Ungraded Plugins & Dialogues"*.
- In `options.js`:
  - Load all 14 `DEFAULT_SETTINGS` keys cleanly.
  - Validate `#autoAdvanceDelayMs` with `parseBoundedInteger(val, 1000, 10000)` on Save.
  - Save all settings and ensure the two-click inline **Reset to Defaults** restores all 14 keys cleanly.

---

## 7. Phased Implementation Roadmap

### Phase 1: Core Engine, Manifest, Defaults & IPC Wiring
- **Branch:** Create `v4.2-course-automator` from `main`.
- **Files:** `defaults.js`, `manifest.json`, `content/course_automator.js`, `content.js`, `background.js`.
- **Verification:** `node --check` on all `.js` files, `JSON.parse` on `manifest.json`, zero forbidden patterns scan, re-injection test (`__cqsCleanup` tears down automator timers/pill cleanly).

### Phase 2: Popup Course Tools & Options UI
- **Files:** `popup.html`, `popup.js`, `options.html`, `options.js`.
- **Verification:** `node --check popup.js options.js`, verify every `document.getElementById()` exists in HTML, verify 5-file `CONTENT_SCRIPT_FILES` parity across `manifest.json`, `popup.js`, and `background.js`, zero forbidden patterns scan.

### Phase 3: Offline Sandbox, Automated Test Suite & Release Packager
- **Files:** `tests/mock_course_items.html`, `tests/verify_core.js`, `tests/verify_ui.js`, `scripts/package_release.js`.
- **Test Coverage Required:**
  - `defaults.js`: 14 keys, backward compatibility with all 9 `v4.1.1` keys.
  - `getShareableLink()`: URL + DOM link extraction, `performance.getEntriesByType('resource')` `peerSubmissionId=...~<id>` extraction, and non-peer error message.
  - `detectCurrentItemType()`: Accurate classification of `video`, `audio`, `reading`, `ungraded_plugin`, `dialogue`, and Hard-Stop priority for `quiz_or_assignment`, `peer_assignment`, `code_lab`.
  - `completeMediaElement()`: Seeks to `duration - 0.5`, restores `muted`, fires completion.
  - `completeReadingOrSupplement()`: Clicks "Mark as completed", skips already-completed items, NEVER clicks Submit buttons.
  - `Auto-Advance`: Hard-stops on quizzes, respects per-type Options toggles, cleans up `#cqs-auto-pill` and timers on `window.__cqsCleanup()`.
  - `verify_ui.js`: All new popup & options IDs, 5-file parity, `Auto-Advance` toggle state, `Shareable Link` copy flow, `autoAdvanceDelayMs` validation & two-click reset.
  - `scripts/package_release.js`: Builds `dist/coursera-quiz-solver-v4.2.0.zip` containing `content/course_automator.js` (22 runtime files).

### Phase 4: Final Audit, Documentation, Merge & Release
- Update `README.md` with `v4.2.0` features.
- Run full verification suite (`node --check`, security scan, `verify_core.js`, `verify_ui.js`, `package_release.js`).
- Commit on `v4.2-course-automator`, merge cleanly into `main` (`--no-ff`), re-run tests on `main`, create annotated tag `v4.2.0`, and push `main` + `v4.2.0` to `origin` (NEVER force-push).

---

## 8. Live Chrome Manual QA Checklist (`v4.2.0`)

1. **Reload Unpacked Extension:** Confirm version **`4.2.0`** loads with zero errors in `chrome://extensions/`.
2. **Offline Sandbox:** Open `tests/mock_course_items.html` in Chrome and verify Shareable Link, Video, Audio, Reading, Ungraded Plugin, and Auto-Advance Hard-Stop locally.
3. **Live Video Lecture:** Open a Coursera video lecture → click **Complete Item** → confirm video completes and green checkmark appears in the sidebar.
4. **Live Reading / Supplement:** Open a Coursera reading → click **Complete Item** → confirm page scrolls and **Mark as completed** is clicked.
5. **Live Auto-Advance:** Turn **Auto-Advance: ON** on a module with videos + readings followed by a quiz → confirm it completes videos/readings automatically, displays the floating **Stop** pill, and **automatically pauses** when it reaches the quiz.
6. **Live Shareable Link:** Open a peer-graded assignment → switch to **My Submission** → click **Shareable Link** → paste the copied URL into a new tab and confirm it opens the direct peer-review page.
7. **Regression Check:** Press **`Ctrl+Shift+S`** on a Coursera quiz and confirm all `v4.1.1` solving, Draft & Review, and Diagnostics features work identically.