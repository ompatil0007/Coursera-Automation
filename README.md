<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:4f46e5,50:7c3aed,100:0ea5e9&height=170&section=header&text=Coursera%20Quiz%20Solver&fontSize=42&fontColor=ffffff&fontAlignY=38&animation=fadeIn" width="100%" alt="Coursera Quiz Solver Banner" />

<br />

<img src="icons/icon128.png" width="96" height="96" alt="Coursera Quiz Solver Logo" />

<br /><br />

<a href="https://github.com/ompatil0007">
  <img src="https://readme-typing-svg.demolab.com?font=Inter&weight=600&size=20&duration=2800&pause=900&color=A5B4FC&center=true&vCenter=true&width=640&lines=3-Tier+Hybrid+Autonomous+Coursera+Assistant+(MV3);Co-Pilot+Default+%2B+Opt-In+Full+Autopilot+FSM;Google+Antigravity+Light+%26+AI+Studio+Dark+UI;Zero-Build+Vanilla+JS+%7C+Built+by+Om+Patil" alt="Animated Typing Subtitle" />
</a>

<br /><br />

![Manifest V3](https://img.shields.io/badge/Manifest-V3-4f46e5?style=for-the-badge&logo=googlechrome&logoColor=white)
![Version](https://img.shields.io/badge/Version-5.0.0-0ea5e9?style=for-the-badge)
![Gemini AI](https://img.shields.io/badge/Google-Gemini-7c3aed?style=for-the-badge&logo=googlegemini&logoColor=white)
![Groq](https://img.shields.io/badge/Groq-Cloud_AI-10b981?style=for-the-badge)
![License](https://img.shields.io/badge/License-MIT-f59e0b?style=for-the-badge)

</div>

---

## ✨ What's New in `v5.0.0` ("Full Autopilot — Safe Hybrid Edition")

| Layer | Capabilities |
| :--- | :--- |
| ⚡ **Tier 1 — Fast DOM + 16x Muted Fallback (0 Tokens)** | Completes **Videos**, **Audio Supplements**, **Readings**, and **Ungraded Plugins**. Attempts instant muted seek-to-end first and automatically escalates to **muted `16x` playback fallback** (`enablePlaybackFallback16x`) if a player rejects seek completion. |
| 🧠 **Tier 2 — Persistent FSM & Structured Agents** | Survives MV3 service-worker sleep via `bg/autopilot_fsm.js` + `chrome.alarms` + `chrome.storage.local`. Automates **Practice/Graded/Honors Quizzes** (all 8 question types), **In-Video Quizzes**, **Coach Dialogues & AI Role Play** (real-UI Text Chat), **Discussions**, **Peer-Graded Assignments** (text drafts, in-browser Blob file attachments, Peer Review grading), **Embedded Code Blocks** (Monaco/CodeMirror `MAIN`-world injection + `stderr` self-debugging), and **JupyterLab Notebooks** via the authenticated lab REST API. |
| 🖥️ **Tier 3 — Gemini Computer Use + Chrome Debugger CDP** | Optional visual fallback (`bg/cdp_controller.js` + `bg/computer_use_agent.js`) with OS-level trusted CDP inputs for drag-and-drop ordering widgets, VS Code / RStudio / Terminal labs, and third-party **LTI Launch Apps** tracked across spawned child tabs. |
| 🎨 **Google Antigravity & AI Studio Dual-Theme UI** | Separated `popup.css` and `options.css` with instant Light/Dark toggle (`#themeToggleBtn`), `v5.0` status badge (`Co-Pilot` vs. `Full Autopilot` + live FSM state & API usage), 2x2 Course Tools grid, collapsible **Live Execution Logs** drawer, **Archive Vault (`.zip`)**, **Clean Shareable Link**, and a **29-key** Settings page. |

---

## 🛡️ Safe Co-Pilot Default vs. Opt-In Full Autopilot

**Co-Pilot Mode (`autopilotMode: 'copilot'`) is the default.** In Co-Pilot mode, the extension **never** clicks `Submit`, `Honor Code`, `Start Assignment`, `Resume Assignment`, `Try Again`, or `Reattempt` on graded items.

Opting into **Full Autopilot (`autopilotMode: 'full_autopilot'` + `autoSubmitQuizzes: true`)** enforces strict anti-spike and safety guardrails:

1. **Confidence Gate (`minConfidenceToSubmit`):** Auto-submit triggers only when 100% of questions are answered and average confidence meets the threshold (`0.50–1.00`, default `0.85`).
2. **Minimum Graded Dwell Time (`minQuizDwellSec`):** Enforces realistic minimum dwell time (`0–180s`, default `25s`) between starting a quiz and submitting.
3. **Randomized Inter-Item Pacing Jitter (`minItemDelayMs`–`maxItemDelayMs`):** Paces sequential item transitions (`2500–6000 ms` default) instead of parallel bursts.
4. **Hard Circuit Breakers:** Caps API calls per run (`maxApiCallsPerRun`, default `60`), quiz retakes (`maxRetriesPerQuiz`, default `1`), and Tier-3 visual turns (`maxComputerUseTurns`, default `20`) with `enable_prompt_injection_detection: true`.
5. **Zero Raw Internal API Blasting:** Never forges Coursera REST/GraphQL watch-time sync payloads or spoofs internal AI Coach endpoints — all progress runs on real loaded pages.

---

## 🔐 Chrome MV3 Permissions Transparency

| Permission | Why It Is Needed & How It Is Scoped |
| :--- | :--- |
| `activeTab`, `storage`, `scripting`, `tabs` | Read/fill active HTTPS Coursera tabs (`https://*.coursera.org/*`), inject modular content scripts, track spawned LTI child tabs, and persist the 29 settings + FSM state locally. |
| `alarms` | Keeps the persistent Autopilot FSM heartbeats alive across MV3 service-worker sleep/wake cycles. |
| `debugger` | Used **only on demand** when opt-in Tier-3 automation runs on visual drag-ordering widgets, IDE labs, or Launch Apps; always detached in `finally` when the step finishes or stops. |
| Optional `https://*/*` (`optional_host_permissions`) | **Not granted at install.** Requested only on explicit user click (**Grant Lab Access** in Popup or **Grant Lab Host Access** in Options) when automating JupyterLab subdomains or external LTI Launch Apps. |

---

## 📊 Supported Question, Item & Utility Workflows

- **All 8 Quiz & Assignment Types:** `single_choice`, `multi_choice`, `short_answer` (multi-blank), `dropdown` (`<select>` + ARIA listbox), `ordering`, `math` (KaTeX/MathJax/MathQuill), `essay` / `discussion`, and `code_block` / `lab`.
- **Archive Vault (`.zip`):** Zero-dependency in-browser ZIP builder (`content/archive_exporter.js`) exporting the current course's outline, readings, and transcripts for offline study.
- **Clean Shareable Link:** Copies Peer Assignment `/review/<id>` URLs (stripping UTM/tracking parameters).
- **Live Execution Logs & Diagnostics:** Inspect live FSM transitions and API usage inside the popup's collapsible terminal drawer, or copy privacy-safe DOM diagnostics JSON from the footer.

---

## 🧠 Repository Structure (`v5.0.0`)

```text
Coursera Automation/
├── manifest.json                         # MV3 manifest (v5.0.0), 8-file content script order, alarms/debugger + optional host permissions
├── defaults.js                           # Shared Gemini/Groq model lists, 29 DEFAULT_SETTINGS keys, validators & clamps
├── background.js                         # Service worker: AI batching/failover, FSM alarms, child-tab tracking, Tier-2/3 IPC
├── bg/
│   ├── autopilot_fsm.js                  # Persistent per-tab Finite State Machine & execution log buffer
│   ├── prompt_builder.js                 # Typed prompt builder & character-budget batcher
│   ├── response_parser.js                # Strict JSON extractor, confidence parser & truncation recovery
│   ├── jupyter_solver.js                 # Authenticated JupyterLab REST API cell solver & stderr self-debugger
│   ├── cdp_controller.js                 # On-demand chrome.debugger wrapper with viewport scaling & finally detach
│   └── computer_use_agent.js             # Tier-3 Gemini Computer Use loop with turn caps & prompt-injection detection
├── content.js                            # Page orchestrator (__cqsCleanup hook, quiz/drafts & Tier-1/2/3 IPC)
├── content/
│   ├── dom_utils.js                      # Math-aware text extraction, label resolution & CSS.escape helpers
│   ├── extractors.js                     # 8-type DOM scanner & privacy-safe DOM diagnostics snapshot
│   ├── injectors.js                      # React-compatible setters, Draft & Review cards & insert handlers
│   ├── main_world_bridge.js              # Dynamic world:"MAIN" bridge for Monaco, CodeMirror, MathQuill & rich editors
│   ├── dialogue_agent.js                 # Multi-turn real-UI Coach Dialogue / AI Role Play & Discussion agent
│   ├── peer_agent.js                     # Peer assignment drafts, Blob file attachments, Peer Review & Clean URL export
│   ├── archive_exporter.js               # Zero-dependency offline Study Backup ZIP exporter
│   └── course_automator.js               # Tier-1 Video/Audio (16x fallback), Reading & Plugin completer + Auto-Advance
├── popup.html / popup.css / popup.js     # Dual-theme popup, Course Tools grid, Drafts panel, Logs drawer & Archive Vault
├── options.html / options.css / options.js # Dual-theme 29-key Settings UI, guardrails & optional lab permission controls
├── scripts/
│   └── package_release.js                # Validates manifest/assets and builds clean 32-file dist/coursera-quiz-solver-v5.0.0.zip
├── .github/workflows/release.yml         # CI verification & automated release ZIP attachment on v* tags
└── tests/
    ├── verify_core.js                    # Core unit & E2E verification suite (12 checks)
    ├── verify_ui.js                      # UI, 23-file forbidden-pattern scan, 32 popup + 36 options IDs & state checks
    └── mock_*                            # Offline HTML/JS test sandboxes
```

---

<details open>
<summary><b>🚀 Load Unpacked in Chrome</b></summary>

<br />

1. Clone or download this repository (or extract `coursera-quiz-solver-v5.0.0.zip` from Releases).
2. Open Chrome and navigate to `chrome://extensions/`.
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the extension folder.
5. Pin **Coursera Quiz Solver** from the Chrome toolbar and open **Settings** (`options.html`) to add your Gemini (`AIza...` / `AQ....`) or Groq (`gsk_...`) API key.

</details>

<details>
<summary><b>⚡ Verification & Release Packaging</b></summary>

<br />

Run the full local verification suite and clean release packager (Node.js 20+):

```bash
node tests/verify_core.js
node tests/verify_ui.js
node scripts/package_release.js
```

Offline browser sandboxes (0 API tokens required):
- [`tests/mock_coursera_quiz.html`](tests/mock_coursera_quiz.html) — 8-type quiz sandbox (`tests/mock_harness.js`).
- [`tests/mock_course_items.html`](tests/mock_course_items.html) — Course automation & safety decoy sandbox (`tests/mock_course_items_harness.js`).

</details>

---

## 👤 Author & License

- **Author:** **Om Patil** ([@ompatil0007](https://github.com/ompatil0007))
- **License:** [MIT License](LICENSE)

<div align="center">
  <img src="https://capsule-render.vercel.app/api?type=waving&color=0:4f46e5,50:7c3aed,100:0ea5e9&height=90&section=footer" width="100%" alt="Footer Wave" />
</div>
