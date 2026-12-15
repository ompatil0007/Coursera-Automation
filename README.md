<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:4f46e5,50:7c3aed,100:0ea5e9&height=170&section=header&text=Coursera%20Quiz%20Solver&fontSize=42&fontColor=ffffff&fontAlignY=38&animation=fadeIn" width="100%" alt="Coursera Quiz Solver Banner" />

<br />

<img src="icons/icon128.png" width="96" height="96" alt="Coursera Quiz Solver Logo" />

<br /><br />

<a href="https://github.com/ompatil0007">
  <img src="https://readme-typing-svg.demolab.com?font=Inter&weight=600&size=20&duration=2800&pause=900&color=A5B4FC&center=true&vCenter=true&width=600&lines=Modern+Glassmorphic+Chrome+Extension+(Manifest+V3);Supports+All+8+Coursera+Quiz+%26+Assignment+Types;Draft+%26+Review+Panel+%2B+Automatic+Key+Failover;Zero-Build+Vanilla+JS+%7C+Built+by+Om+Patil" alt="Animated Typing Subtitle" />
</a>

<br /><br />

![Manifest V3](https://img.shields.io/badge/Manifest-V3-4f46e5?style=for-the-badge&logo=googlechrome&logoColor=white)
![Version](https://img.shields.io/badge/Version-4.1.0-0ea5e9?style=for-the-badge)
![Gemini AI](https://img.shields.io/badge/Google-Gemini-7c3aed?style=for-the-badge&logo=googlegemini&logoColor=white)
![Groq](https://img.shields.io/badge/Groq-Cloud_AI-10b981?style=for-the-badge)
![License](https://img.shields.io/badge/License-MIT-f59e0b?style=for-the-badge)

</div>

---

## ✨ Highlights (`v4.1.0`)

| Feature | Description |
| :--- | :--- |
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

## 🧠 Modular Architecture (`v4.1.0`)

```mermaid
flowchart LR
    A["Coursera Page"] -->|Extract 8 Types / Diagnostics| B["content/dom_utils.js + extractors.js"]
    B -->|Pure JSON Payload| C["content.js"]
    C -->|SOLVE_QUESTIONS| D["background.js"]
    K["Ctrl+Shift+S / Cmd+Shift+S"] -->|chrome.commands| D
    D -->|Batch & Prompt| E["bg/prompt_builder.js"]
    D -->|Gemini / Groq + Timeout & Failover| F["AI Model"]
    F -->|Strict JSON| G["bg/response_parser.js"]
    G -->|Normalized Answers| C
    C -->|Auto-Fill / Drafts| H["content/injectors.js"]
    C -->|Persist & Render Drafts + Diagnostics| I["popup.js (#draftsPanel)"]
```

```text
Coursera Automation/
├── manifest.json               # MV3 manifest (v4.1.0), commands shortcut & scripting permission
├── defaults.js                 # Shared model lists, default settings (9 keys), API key validators
├── background.js               # Classic service worker: batching, timeout, failover, keyboard commands
├── bg/
│   ├── prompt_builder.js       # Character-budget batching & typed prompt builder (optional reasoning)
│   └── response_parser.js      # Strict JSON extractor, truncation detector, & schema normalizer
├── content.js                  # Page orchestrator: __cqsCleanup reload hook, draft cache, diagnostics, toast
├── content/
│   ├── dom_utils.js            # Math-aware text extraction (KaTeX/MathJax), label resolution, CSS.escape
│   ├── extractors.js           # Multi-field container scanner, JSON serializer, & DOM diagnostic snapshot
│   └── injectors.js            # React-compatible setters, dropdown/ordering/math handlers, Draft & Review
├── popup.html / popup.js       # Glassmorphic popup, Draft & Review panel, Diagnostics button, strict URL check
├── options.html / options.js   # Embedded settings: API keys, models, timeout/batching, reasoning toggle
├── scripts/
│   └── package_release.js      # Release validator & clean ZIP packager (dist/coursera-quiz-solver-v4.1.0.zip)
├── tests/
│   ├── mock_coursera_quiz.html # Offline 8-type Coursera quiz sandbox
│   ├── mock_harness.js         # Mock Chrome runtime & sample answers for offline sandbox testing
│   ├── verify_core.js          # Core unit & E2E mock DOM verification suite
│   └── verify_ui.js            # UI, security pattern scan, diagnostics, & options validation suite
└── icons/                      # Extension icons
```

---

## 📝 Draft & Review Workflow

1. Click **Solve This Quiz** on a Coursera quiz, discussion, or assignment page.
2. Deterministic questions (`single_choice`, `multi_choice`, `short_answer`, `<select>` `dropdown`, rank-based `ordering`, standard `math`) are auto-filled on the page.
3. Complex or subjective items (`essay`, `discussion`, `code_block`, `lab`, draggable `ordering`, custom MathQuill `math`) appear in the popup's **Drafts & Manual Review** panel (`#draftsPanel`).
4. Drafts **persist across closing and reopening the popup** while you stay on the tab (`GET_LAST_DRAFTS`). Use **Copy**, click **Insert** (when an editable in-page target is supported), or click **Clear** (`CLEAR_DRAFTS`) when finished.
5. **Human-in-the-Loop:** The extension never clicks Coursera's Submit/Post button automatically — always review answers before submitting.

---

## ⚙️ Advanced Settings (`options.html`)

- **Request Timeout (`requestTimeoutMs`):** `5,000` – `120,000` ms (default: `30,000` ms). Aborts hung provider requests via `AbortController`.
- **Max Characters per Batch (`maxCharsPerBatch`):** `2,000` – `60,000` chars (default: `14,000` chars). Splits long quizzes into sequential batches while preserving `questionIndex`.
- **Brief Reasoning Mode (`includeReasoning`):** Checkbox toggle (default: **OFF**) — when enabled, asks the AI for a 1-sentence rationale per item and displays it in Draft cards; when disabled, adds zero prompt token overhead.
- **Reset to Defaults:** Uses a two-click inline confirmation in the embedded settings modal (click once for warning, click again within 4 seconds to reset).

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

To run the local verification suite, offline 8-type sandbox, or release packager (requires Node.js):
```bash
node tests/verify_core.js
node tests/verify_ui.js
node scripts/package_release.js
```
Open `tests/mock_coursera_quiz.html` directly in Chrome to test all 8 question types offline with `tests/mock_harness.js`.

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
