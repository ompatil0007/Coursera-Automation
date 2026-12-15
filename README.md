<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:4f46e5,50:7c3aed,100:0ea5e9&height=170&section=header&text=Coursera%20Quiz%20Solver&fontSize=42&fontColor=ffffff&fontAlignY=38&animation=fadeIn" width="100%" alt="Coursera Quiz Solver Banner" />

<br />

<img src="icons/icon128.png" width="96" height="96" alt="Coursera Quiz Solver Logo" />

<br /><br />

<a href="https://github.com/ompatil0007">
  <img src="https://readme-typing-svg.demolab.com?font=Inter&weight=600&size=20&duration=2800&pause=900&color=A5B4FC&center=true&vCenter=true&width=600&lines=Modern+Glassmorphic+Chrome+Extension+(Manifest+V3);Supports+All+8+Quiz+Types+%2B+0-Token+Course+Automator;Draft+%26+Review+Panel+%2B+Auto-Advance+%2B+Shareable+Link;Zero-Build+Vanilla+JS+%7C+Built+by+Om+Patil" alt="Animated Typing Subtitle" />
</a>

<br /><br />

![Manifest V3](https://img.shields.io/badge/Manifest-V3-4f46e5?style=for-the-badge&logo=googlechrome&logoColor=white)
![Version](https://img.shields.io/badge/Version-4.2.0-0ea5e9?style=for-the-badge)
![Gemini AI](https://img.shields.io/badge/Google-Gemini-7c3aed?style=for-the-badge&logo=googlegemini&logoColor=white)
![Groq](https://img.shields.io/badge/Groq-Cloud_AI-10b981?style=for-the-badge)
![License](https://img.shields.io/badge/License-MIT-f59e0b?style=for-the-badge)

</div>

---

## ✨ Highlights (`v4.2.0`)

| Feature | Description |
| :--- | :--- |
| ⚡ **Course Tools Bar (0 API Tokens)** | One-click **Complete Item**, **Auto-Advance**, and **Shareable Link** directly inside the popup — requiring **zero new permissions** (`activeTab`, `storage`, `scripting`, `tabs` only). |
| 🎬 **Smart Item Completer** | Auto-detects and completes **Video Lectures**, **Audio Supplements** (mutes, seeks near end, triggers `timeupdate` + `ended`, restores mute state), **Readings/Supplements**, and **Ungraded Plugins/Dialogues**. |
| 🔁 **Safe Chained Auto-Advance** | Persists across Coursera SPA/page navigation with a floating on-page **Stop** pill (`#cqs-auto-pill`), configurable delay (`1000–10000 ms`), and per-item-type toggles in Settings. |
| 🛑 **Automatic Hard-Stop & Submit Guard** | Automatically pauses Auto-Advance when reaching **Quizzes**, **Peer Assignments**, **Code Labs**, disabled item types, or End of Module — and **never** clicks `Submit`, `Honor Code`, `Start Assignment`, `Resume Assignment`, `Try Again`, or `Reattempt`. |
| 🔗 **Peer Assignment Shareable Link** | Extracts your peer-review submission ID from the **"My Submission"** tab (URL, DOM attributes/links, or Performance Timing resource entries) and copies the direct `/review/<id>` URL to clipboard. |
| ⌨️ **Global Keyboard Shortcut (`Ctrl+Shift+S` / `Cmd+Shift+S`)** | Trigger `solve-current-quiz` directly from any HTTPS Coursera tab without opening the popup; displays an on-page `#cqs-toast` and caches drafts for later popup review. |
| 🩺 **1-Click DOM Diagnostic Snapshot** | Click **Diagnostics** in the popup footer to copy a privacy-safe JSON snapshot (path only, detected containers, type breakdown, and unmatched input counts — zero PII/values). |
| 💡 **Optional Brief Reasoning Mode** | Toggle **Include brief reasoning notes** in Settings (default **OFF** for zero extra token cost) to render a concise 1-sentence rationale on draft cards. |
| 🎨 **Modern Glassmorphic UI** | Dark Material/Meta-inspired popup & embedded settings UI with segmented provider tabs, shimmer CTA, loading spinners, backup key testing, and password visibility toggles. |
| 🧩 **All 8 Question & Assignment Types** | Handles single-choice, multi-choice, multi-blank short answer, dropdowns, ordering/ranking, math expressions, essays/discussions, and code blocks/labs. |
| 📋 **Draft & Review Panel** | Renders copy-ready and click-to-insert drafts for essays, discussions, code blocks, labs, ordering lists, and custom math editors — and persists drafts across popup close/reopen. |
| 🤖 **Dual AI Providers + Smart Batching** | Switch live between **Google Gemini** and **Groq**, with character-budget batching (`maxCharsPerBatch`) and `AbortController` timeouts (`requestTimeoutMs`). |
| 🔁 **Selective Gemini Failover** | Supports both `AIza...` and `AQ....` Gemini keys with automatic failover to a backup key only on eligible errors (`429`, `401`, `403`, `5xx`, or timeout). |
| 🔒 **Zero-Build & Security-Hardened** | Pure Vanilla ES2020+ JS/HTML/CSS, strict `isCourseraUrl()` origin validation, `__cqsCleanup` reload hook, zero `.innerHTML`, and human-in-the-loop (never auto-submits). |

---

## 📊 Supported Coursera Question & Assignment Types

| # | Question / Assignment Type | Internal Type(s) | Execution Mode |
| :- | :--- | :--- | :--- |
| 1 | **Single-Choice (Radio)** | `single_choice` | **Auto-Fill** (deterministic radio selection + React events) |
| 2 | **Multiple-Choice (Checkbox)** | `multi_choice` | **Auto-Fill** (checks wanted options, unchecks unwanted) |
| 3 | **Short Answer (Single & Multi-Blank)** | `short_answer` | **Auto-Fill** (fills every blank via `fieldIndex`) |
| 4 | **Drop-Down (`<select>` & ARIA Listbox)** | `dropdown` | **Auto-Fill** (falls back to **Draft & Review** if custom widget fails) |
| 5 | **Ordering / Ranking** | `ordering` | **Hybrid** (auto-fills rank `<select>` / up-down buttons; otherwise **Draft & Review**) |
| 6 | **Math Questions (KaTeX / MathJax / MathQuill)** | `math` | **Hybrid** (auto-fills standard inputs; **Draft & Review** for custom MathQuill widgets) |
| 7 | **Long Answer / Essay & Graded Discussions** | `essay`, `discussion` | **Draft & Review** (+ one-click **Insert** for `contenteditable` / `<textarea>` + **Copy**) |
| 8 | **Code Blocks & Programming Labs** | `code_block`, `lab` | **Draft & Review** (+ **Insert** for in-page code `<textarea>`; **Copy** for Monaco/CodeMirror/Lab iframes) |

---

## 🧠 Modular Architecture (`v4.2.0`)

```mermaid
flowchart LR
    A["Coursera Page"] -->|Extract 8 Types / Diagnostics| B["content/dom_utils.js + extractors.js"]
    A -->|0-Token Course Automation| CA["content/course_automator.js"]
    B -->|Pure JSON Payload| C["content.js"]
    CA <-->|Complete Item / Auto-Advance / Shareable Link| C
    C -->|SOLVE_QUESTIONS| D["background.js"]
    K["Ctrl+Shift+S / Cmd+Shift+S"] -->|chrome.commands| D
    D -->|Batch & Prompt| E["bg/prompt_builder.js"]
    D -->|Gemini / Groq + Timeout & Failover| F["AI Model"]
    F -->|Strict JSON| G["bg/response_parser.js"]
    G -->|Normalized Answers| C
    C -->|Auto-Fill / Drafts| H["content/injectors.js"]
    C -->|Course Tools + Drafts + Diagnostics| I["popup.js"]
```

```text
Coursera Automation/
├── manifest.json                         # MV3 manifest (v4.2.0), 5-file content script order, zero new permissions
├── defaults.js                           # Shared model lists, 14 default settings keys, API key & delay validators
├── background.js                         # Service worker: batching, timeout, failover, Ctrl+Shift+S 5-file fallback
├── bg/
│   ├── prompt_builder.js                 # Character-budget batching & typed prompt builder (optional reasoning)
│   └── response_parser.js                # Strict JSON extractor, truncation detector, & schema normalizer
├── content.js                            # Page orchestrator: __cqsCleanup hook, quiz/drafts IPC, Course Automator IPC
├── content/
│   ├── dom_utils.js                      # Math-aware text extraction (KaTeX/MathJax), label resolution, CSS.escape
│   ├── extractors.js                     # Multi-field container scanner, JSON serializer, & DOM diagnostic snapshot
│   ├── injectors.js                      # React-compatible setters, dropdown/ordering/math handlers, Draft & Review
│   └── course_automator.js               # 0-token Video/Audio/Reading/Plugin completer, Shareable Link & Auto-Advance
├── popup.html / popup.js                 # Glassmorphic popup, Course Tools card, Draft & Review panel, Diagnostics
├── options.html / options.js             # Settings: API keys, models, timeout/batching, reasoning, Course Automation
├── scripts/
│   └── package_release.js                # Release validator & clean ZIP packager (dist/coursera-quiz-solver-v4.2.0.zip)
├── tests/
│   ├── mock_coursera_quiz.html           # Offline 8-type Coursera quiz sandbox
│   ├── mock_harness.js                   # Mock Chrome runtime & sample answers for quiz sandbox
│   ├── mock_course_items.html            # Offline 0-token Course Automation sandbox (Video/Audio/Reading/Peer/Quiz)
│   ├── mock_course_items_harness.js      # Local chrome.* shim & event logger for Course Automation sandbox
│   ├── verify_core.js                    # Core unit & E2E mock DOM verification suite (8 checks)
│   └── verify_ui.js                      # UI, security pattern scan (13 files), Course Tools, & options suite
└── icons/                                # Extension icons
```

---

## 📝 Draft & Review Workflow

1. Click **Solve This Quiz** on a Coursera quiz, discussion, or assignment page.
2. Deterministic questions (`single_choice`, `multi_choice`, `short_answer`, `<select>` `dropdown`, rank-based `ordering`, standard `math`) are auto-filled on the page.
3. Complex or subjective items (`essay`, `discussion`, `code_block`, `lab`, draggable `ordering`, custom MathQuill `math`) appear in the popup's **Drafts & Manual Review** panel (`#draftsPanel`).
4. Drafts **persist across closing and reopening the popup** while you stay on the tab (`GET_LAST_DRAFTS`). Use **Copy**, click **Insert** (when an editable in-page target is supported), or click **Clear** (`CLEAR_DRAFTS`) when finished.
5. **Human-in-the-Loop:** The extension never clicks Coursera's Submit/Post button automatically — always review answers before submitting.

---

## ⚙️ Advanced & Course Automation Settings (`options.html`)

- **Request Timeout (`requestTimeoutMs`):** `5,000` – `120,000` ms (default: `30,000` ms). Aborts hung provider requests via `AbortController`.
- **Max Characters per Batch (`maxCharsPerBatch`):** `2,000` – `60,000` chars (default: `14,000` chars). Splits long quizzes into sequential batches while preserving `questionIndex`.
- **Brief Reasoning Mode (`includeReasoning`):** Checkbox toggle (default: **OFF**) — when enabled, asks the AI for a 1-sentence rationale per item and displays it in Draft cards; when disabled, adds zero prompt token overhead.
- **Course Automation (`v4.2.0`):**
  - **Auto-Advance Delay (`autoAdvanceDelayMs`):** `1,000` – `10,000` ms (default: `2,000` ms) pacing wait before clicking Next.
  - **Per-Item-Type Toggles:** Individually enable/disable **Videos & Audio** (`automateVideosAudio`), **Readings & Supplements** (`automateReadings`), and **Ungraded Plugins & Dialogues** (`automateUngradedPlugins`) — all default **ON**. Auto-Advance pauses automatically if it encounters a disabled item type.
- **Reset to Defaults:** Uses a two-click inline confirmation in the embedded settings modal (click once for warning, click again within 4 seconds to reset all 14 keys).

---

<details>
<summary><b>📦 Supported AI Models & Keys</b></summary>

<br />

### Google Gemini (`AIza...` or `AQ....`)
- `gemini-3.5-flash-lite` — Best Free Quota *(default)*
- `gemini-flash-lite-latest` — Auto-Updated Free
- `gemini-3.5-flash` — Free
- `gemini-3.6-flash` — Free
- `gemini-3.8-flash` — Free

### Groq Cloud (`gsk_...`)
- `openai/gpt-oss-20b` — Best Free Quota & Speed *(default)*
- `openai/gpt-oss-120b` — Higher Accuracy
- `qwen/qwen3.8-27b` — Qwen 3.8 27B

</details>

<details open>
<summary><b>🚀 Load Unpacked in Chrome</b></summary>

<br />

1. Clone or download this repository.
2. Open Chrome and navigate to `chrome://extensions/`.
3. Enable **Developer mode** using the toggle in the top-right corner.
4. Click **Load unpacked** and select this repository folder (`Coursera Automation`).
5. Pin **Coursera Quiz Solver** from the Chrome toolbar puzzle icon.

</details>

<details>
<summary><b>⚡ Usage Guide & Verification</b></summary>

<br />

1. Open any HTTPS Coursera quiz or assignment page (`https://*.coursera.org/*`).
2. Click the **Coursera Quiz Solver** icon in your toolbar (or press `Ctrl+Shift+S` / `Cmd+Shift+S` directly on the Coursera tab).
3. Choose **Gemini** or **Groq**, select a model, enter your key (and optional **Backup Gemini Key**), and verify with **Test**.
4. Click **Solve This Quiz** — review auto-filled answers on the page and any items in **Drafts & Manual Review** before submitting.
5. Need to debug Coursera DOM selectors? Click **Diagnostics** in the popup footer to copy a privacy-safe JSON diagnostic snapshot.

To run the local verification suite, offline sandboxes, or release packager (requires Node.js):
```bash
node tests/verify_core.js
node tests/verify_ui.js
node scripts/package_release.js
```
Open both offline sandboxes directly in Chrome (0 API tokens required):
- [`tests/mock_coursera_quiz.html`](tests/mock_coursera_quiz.html) — tests all 8 quiz & assignment types with `tests/mock_harness.js`.
- [`tests/mock_course_items.html`](tests/mock_course_items.html) — tests Video, Audio, Reading (with Honor Code/Submit safety decoys), Ungraded Plugin, Peer Assignment Shareable Link, and Auto-Advance hard-stop at a Graded Quiz with `tests/mock_course_items_harness.js`.

</details>

<details>
<summary><b>🛠️ Troubleshooting</b></summary>

<br />

- **"Open an HTTPS Coursera quiz page first."** — Make sure the active tab URL is on `https://*.coursera.org/*` and the quiz questions are visible on screen.
- **API Key Errors** — Verify your `AIza...` / `AQ....` (Gemini) or `gsk_...` (Groq) key with **Test** in the popup or **Open Full Settings**.
- **Rate Limits / Timeouts** — Add a **Backup Gemini Key** for automatic failover, lower **Max Characters per Batch**, or increase **Request Timeout (ms)** in **Open Full Settings**.
- **Truncated JSON Errors** — Lower `maxCharsPerBatch` in Settings so fewer heavy essay/code questions are sent per API call.

</details>

---

## 👤 Author & License

- **Author:** **Om Patil** ([@ompatil0007](https://github.com/ompatil0007))
- **License:** [MIT License](LICENSE)

<div align="center">
  <img src="https://capsule-render.vercel.app/api?type=waving&color=0:4f46e5,50:7c3aed,100:0ea5e9&height=90&section=footer" width="100%" alt="Footer Wave" />
</div>
