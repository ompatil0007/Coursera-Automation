# Coursera Quiz Solver (`v3.2.0`) — Full Project Analysis

## 1. Project Overview

**Coursera Quiz Solver** is a Manifest V3 Chrome extension built by Om Patil (`@ompatil0007`, MIT License) that automates answering Coursera quizzes using **Google Gemini** and **Groq Cloud** LLMs. It extracts quiz questions directly from the Coursera DOM, sends structured prompts to the configured AI provider from a background service worker, parses the returned JSON answers, and fills in the form inputs on the page for user review prior to submission.

### Directory & File Inventory

| File | Role |
| :--- | :--- |
| [manifest.json](file:///p:/Coursera%20Automation/manifest.json) | Chrome Extension Manifest V3 configuration, permissions, host permissions, content script rules, and UI entry points. |
| [defaults.js](file:///p:/Coursera%20Automation/defaults.js) | Shared constants (`GROQ_MODELS`, `GEMINI_MODELS`, `DEFAULT_SETTINGS`) and `validateApiKey()` helper, exported as UMD (`module.exports` or `globalThis.CourseraSolverDefaults`). |
| [background.js](file:///p:/Coursera%20Automation/background.js) | Manifest V3 service worker handling storage initialization, prompt construction, Groq/Gemini API requests, Gemini backup key failover, JSON extraction, and API key testing. |
| [content.js](file:///p:/Coursera%20Automation/content.js) | Page-level script injected on `https://*.coursera.org/*` to scrape questions, fill radio/checkbox/text inputs (React-compatible), and render on-page toast notifications. |
| [popup.html](file:///p:/Coursera%20Automation/popup.html) | Extension toolbar popup UI (380px dark glassmorphic layout). |
| [popup.js](file:///p:/Coursera%20Automation/popup.js) | Popup controller managing provider/model selection, API key saving/testing, and triggering quiz solving on the active tab. |
| [options.html](file:///p:/Coursera%20Automation/options.html) | Embedded full settings page (`open_in_tab: false`). |
| [options.js](file:///p:/Coursera%20Automation/options.js) | Options page controller for bulk saving and resetting all settings to defaults. |
| [README.md](file:///p:/Coursera%20Automation/README.md) | Project documentation, model list, installation steps, usage guide, and troubleshooting. |
| `icons/` | Extension icon assets (`icon16.png`, `icon32.png`, `icon48.png`, `icon64.png`, `icon128.png`, `logo.png`, `logo1.png`). |

---

## 2. Architecture & End-to-End Execution Flow

The extension is split across three isolated Chrome extension contexts that communicate via `chrome.runtime` / `chrome.tabs` messaging and share state through `chrome.storage.local`:

```mermaid
flowchart LR
    Popup["popup.js (Extension Popup)"] -->|"1. SOLVE_CURRENT_QUIZ (chrome.tabs.sendMessage)"| Content["content.js (Coursera Tab)"]
    Popup -.->|"Fallback if not injected: chrome.scripting.executeScript"| Content
    Content -->|"2. Extract DOM questions"| Content
    Content -->|"3. SOLVE_QUESTIONS (chrome.runtime.sendMessage)"| BG["background.js (Service Worker)"]
    BG -->|"4. Read settings"| Storage["chrome.storage.local"]
    BG -->|"5. POST prompt"| AI["Gemini / Groq API"]
    AI -->|"6. JSON answers"| BG
    BG -->|"7. Return { ok, answers, provider, model }"| Content
    Content -->|"8. Apply answers to DOM + Toast"| Page["Coursera Quiz Page"]
    Content -->|"9. Return { ok, applied, total, provider, model }"| Popup
```

### Message Passing Protocol

1. **`SOLVE_CURRENT_QUIZ`** (`popup.js` -> `content.js` via `chrome.tabs.sendMessage`):
   - Triggered when the user clicks **Solve This Quiz** in the popup.
   - If the tab was already open before the extension was installed/reloaded, `popup.js` catches the connection error, injects `content.js` dynamically using `chrome.scripting.executeScript`, and retries sending `SOLVE_CURRENT_QUIZ`.
2. **`SOLVE_QUESTIONS`** (`content.js` -> `background.js` via `chrome.runtime.sendMessage`):
   - Carries `{ type: 'SOLVE_QUESTIONS', questions: [{ type, prompt, options }, ...] }`.
   - Returns `{ ok: true, answers, provider, model }` or `{ ok: false, error }`.
3. **`TEST_API_KEY`** (`popup.js` -> `background.js` via `chrome.runtime.sendMessage`):
   - Carries `{ type: 'TEST_API_KEY', provider, apiKey }`.
   - Returns `{ ok: boolean, message: string }`.

---

## 3. Detailed Component Breakdown

### 3.1. Manifest & Permissions ([manifest.json](file:///p:/Coursera%20Automation/manifest.json))

- **Manifest Version:** 3 (`Coursera Quiz Solver`, v`3.2.0`).
- **Permissions:**
  - `activeTab`: Access the currently active tab when invoked from the popup.
  - `storage`: Persist provider, model, and API key settings in `chrome.storage.local`.
  - `scripting`: Dynamically inject `content.js` into already-open Coursera tabs if needed.
  - `tabs`: Query the active tab and verify its URL contains `coursera.org`.
- **Host Permissions:**
  - `https://*.coursera.org/*` (Coursera quiz pages)
  - `https://api.groq.com/*` (Groq Cloud API)
  - `https://generativelanguage.googleapis.com/*` (Google Gemini API)
- **Content Script:** Automatically runs `content.js` at `document_idle` on `https://*.coursera.org/*`.
- **Options UI:** Configured with `"open_in_tab": false` (embedded modal/pane in `chrome://extensions`).

---

### 3.2. Shared Defaults & Key Validation ([defaults.js](file:///p:/Coursera%20Automation/defaults.js))

`defaults.js` exposes `CourseraSolverDefaults` via an IIFE that supports both `module.exports` (CommonJS) and `globalThis.CourseraSolverDefaults` (browser/service worker):

- **Supported Groq Models (`GROQ_MODELS`):**
  - `openai/gpt-oss-20b` — *GPT-OSS 20B (Best Free Quota & Speed)* (default)
  - `openai/gpt-oss-120b` — *GPT-OSS 120B (Higher Accuracy)*
  - `qwen/qwen3.8-27b` — *Qwen 3.8 27B*
- **Supported Gemini Models (`GEMINI_MODELS`):**
  - `gemini-3.5-flash-lite` — *Gemini 3.5 Flash-Lite (Best Free Quota)* (default)
  - `gemini-flash-lite-latest` — *Gemini Flash-Lite Latest (Auto-Updated Free)*
  - `gemini-3.5-flash` — *Gemini 3.5 Flash (Free)*
  - `gemini-3.6-flash` — *Gemini 3.6 Flash (Free)*
  - `gemini-3.8-flash` — *Gemini 3.8 Flash (Free)*
- **Default Settings (`DEFAULT_SETTINGS`):**
  - `llmProvider`: `'gemini'`
  - `groqApiKey`: `''`
  - `groqModel`: `'openai/gpt-oss-20b'`
  - `geminiApiKey`: `''`
  - `geminiBackupApiKey`: `''`
  - `geminiModel`: `'gemini-3.5-flash-lite'`
- **`validateApiKey(provider, key)`:**
  - Trims whitespace and rejects empty keys.
  - For `groq`: requires prefix `gsk_`.
  - For `gemini`: requires prefix `AIza` or `AQ.`.

---

### 3.3. Background Service Worker ([background.js](file:///p:/Coursera%20Automation/background.js))

Loads `defaults.js` via `importScripts('defaults.js')` and manages all external API communication and storage initialization:

1. **Install/Update Seeding (`chrome.runtime.onInstalled`):**
   - Reads all keys in `DEFAULT_SETTINGS` from `chrome.storage.local` and populates any key that is `undefined` or `''` with its default value.
2. **Prompt Engineering (`buildQuizPrompt(questions)`):**
   - Formats each extracted question with its 0-based index:
     - `text` type is labeled `type: text_input`.
     - `single_choice` and `multi_choice` include options prefixed with `[0]`, `[1]`, etc.
   - Instructs the LLM to act as an expert academic tutor and return **strictly valid JSON** matching:
     ```json
     {
       "answers": [
         {
           "questionIndex": 0,
           "selectedIndices": [1],
           "textAnswer": ""
         }
       ]
     }
     ```
3. **Resilient JSON Parsing (`extractJsonFromText(raw)`):**
   - Strips optional markdown code fences (` ```json ... ``` `).
   - Attempts `JSON.parse(candidate)`.
   - Falls back to slicing from the first `{` to the last `}` if extra prose surrounds the JSON object.
4. **Provider Integrations:**
   - **Groq (`callGroq`):** Sends a `POST` request to `https://api.groq.com/openai/v1/chat/completions` with `Bearer` authorization, `temperature: 0.1`, a system prompt enforcing strictly valid JSON, and the user prompt.
   - **Gemini (`callGemini` & `callGeminiWithFailover`):** Sends a `POST` request to `https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={apiKey}` with `temperature: 0.1` and `responseMimeType: 'application/json'`.
   - **Automatic Failover:** `solveQuestions()` collects `[settings.geminiApiKey, settings.geminiBackupApiKey]`, filters to keys passing `validateApiKey('gemini', k)`, and tries them sequentially in `callGeminiWithFailover()`. If the primary key fails (e.g., quota limit, HTTP error, or empty response), it logs a warning and retries with the backup key.
5. **Live API Key Testing (`testApiKey(provider, apiKey)`):**
   - Validates key format first via `validateApiKey()`.
   - Probes `GET https://api.groq.com/openai/v1/models` (Groq) or `GET https://generativelanguage.googleapis.com/v1beta/models?key=...` (Gemini) and reports HTTP status success or rejection.

---

### 3.4. Content Script & DOM Automation ([content.js](file:///p:/Coursera%20Automation/content.js))

Wrapped in an IIFE guarded by `window.__courseraQuizSolverLoaded` to prevent duplicate listeners if injected multiple times.

1. **Question Container Discovery (`findQuestionContainers()`):**
   - Queries selectors in priority order, stopping at the first selector that yields containers with form inputs (`radio`, `checkbox`, `text`, `number`, `textarea`):
     1. `[data-testid^="part-Submission_"]`
     2. `.rc-FormPartsQuestion`
     3. `[role="group"][aria-labelledby]`
     4. `fieldset`
   - Deduplicates nested matches so only outermost containers are kept.
2. **Prompt & Option Extraction (`extractPrompt()`, `getOptionLabel()`, `extractQuestions()`):**
   - Clones the container and removes nested `input`, `label`, `[role="radiogroup"]`, and `[role="group"]` elements that contain inputs, then normalizes whitespace via `cleanText()`.
   - Fallbacks if the cloned text is empty: queries `[data-testid="cml-viewer"], .rc-CML, h3, h4, p, legend`, then `inputs[0].getAttribute('aria-label')`, then `'Question'`.
   - Option labels are resolved via `input.closest('label')`, `label[for="${CSS.escape(input.id)}"]`, or `input.parentElement`.
   - Classifies each container by input type priority: `single_choice` (radios) -> `multi_choice` (checkboxes) -> `text` (text/number/textarea).
3. **React-Compatible Answer Injection (`applyAnswers()`, `selectInput()`, `setNativeValue()`):**
   - **Radio & Checkbox (`selectInput`):** Avoids toggling already-correct inputs (`if (input.checked === shouldCheck) return`). Calls `input.click()`, and if React/DOM state did not update, directly sets `input.checked = shouldCheck` and dispatches bubbling `input` and `change` events.
   - **Text / Numeric / Textarea (`setNativeValue`):** Uses `Object.getOwnPropertyDescriptor` on `HTMLInputElement.prototype` or `HTMLTextAreaElement.prototype` for `value` so React's controlled input value tracker detects the change, followed by bubbling `input` and `change` events.
4. **On-Page Toast Notifications (`showToast(text, type)`):**
   - Injects a fixed bottom-right `#cqs-toast` element (`z-index: 2147483647`) styled with glassmorphism (`backdrop-filter: blur(14px)`) and color-coded gradients for `info`, `success`, and `error`, auto-hiding after 5 seconds.

---

### 3.5. Extension Popup UI ([popup.html](file:///p:/Coursera%20Automation/popup.html), [popup.js](file:///p:/Coursera%20Automation/popup.js))

- **Visual Design:** 380px dark-themed glassmorphic popup (`v3.2`) with gradient accents, animated status dot (`Ready`), shimmer CTA button (`#solveQuizBtn`), and loading spinner.
- **Live Controls:**
  - **Solve This Quiz (`#solveQuizBtn`):** Validates that the active tab URL includes `coursera.org`, sends `SOLVE_CURRENT_QUIZ` (with `chrome.scripting.executeScript` fallback), and displays the filled count and model in `#statusBox`.
  - **AI Provider Switcher (`.seg-btn[data-provider]`):** Toggles between `gemini` and `groq`, persists `llmProvider` immediately to `chrome.storage.local`, updates the model dropdown, and shows/hides `#backupKeyField`.
  - **Model Selector (`#modelSelect`):** Populates from `GEMINI_MODELS` or `GROQ_MODELS` and saves selection immediately on `change`.
  - **API Key Management:** Password-masked input with visibility toggle (`wirePasswordToggle`), `Save` button (validates format before saving), and `Test` button (calls `TEST_API_KEY` on `background.js`).
  - **Backup Gemini Key:** Shown only when `gemini` is active; validates non-empty keys (`AIza` / `AQ.`) or clears the backup key when saved empty.
  - **Footer Action:** `Open Full Settings` button calls `chrome.runtime.openOptionsPage()`.

---

### 3.6. Full Settings / Options Page ([options.html](file:///p:/Coursera%20Automation/options.html), [options.js](file:///p:/Coursera%20Automation/options.js))

- **Sections:**
  - **General:** Default AI provider (`gemini` or `groq`).
  - **Google Gemini:** Primary API key, Backup API key (failover), and Gemini model selector.
  - **Groq Cloud:** Groq API key and Groq model selector.
- **Features:**
  - Password visibility eye toggles (`data-target`) on all three key fields.
  - **Save Settings (`#saveBtn`):** Validates any non-empty keys with `validateApiKey()` and saves all 6 fields to `chrome.storage.local`.
  - **Reset to Defaults (`#resetBtn`):** Restores `DEFAULT_SETTINGS` into `chrome.storage.local` and reloads the UI.

---

## 4. Technical Observations & Edge Cases

- **No Automatic Quiz Submission:** By design, `content.js` only selects/fills answers and prompts the user (`"Review before submitting."`); it never clicks Coursera's submit button.
- **Single-Input Assumption for Text Questions:** In `applyAnswers()`, `text` questions write `ans.textAnswer.trim()` to `q.elements[0]`, assuming one text/numeric input per question container.
- **Unchecked Checkbox Clearing:** For `multi_choice` questions, `applyAnswers()` calls `selectInput(el, wanted.has(idx))` on every checkbox in the container, which actively unchecks any previously selected options that are not in `selectedIndices`.
- **Zero External Dependencies / Build Step:** Pure vanilla HTML, CSS, and JavaScript—no bundler, transpiler, or third-party runtime packages are used.
