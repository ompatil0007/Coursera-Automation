# Coursera Quiz Solver (`v3.2.0`) — Complete Reverse Engineering, Architecture, Workflow & Analysis

> **Repository:** `Coursera Automation`  
> **Artifact Type:** Google Chrome Extension (Manifest V3)  
> **Version:** `3.2.0`  
> **Author / License:** Om Patil (`@ompatil0007`) · MIT License  
> **Stack:** Pure Vanilla JavaScript (ES2020+), HTML5, CSS3, Chrome Extensions MV3 APIs (Zero external runtime dependencies, zero build/transpile step)

---

## 1. Executive Summary & Project Analysis

**Coursera Quiz Solver** is a lightweight, transparent, client-side Chrome extension that automates answering Coursera quizzes using **Google Gemini** and **Groq Cloud** LLMs. It scrapes quiz questions directly from Coursera's React-rendered DOM, builds a strict JSON-schema prompt in an MV3 service worker, queries the configured AI provider (with automatic primary-to-backup key failover for Gemini), parses the structured JSON response, and injects the answers back into Coursera's form controls using React-compatible native property setters and synthetic events.

### Core Design Philosophy
1. **Zero Backend / Zero Telemetry:** No external license server, analytics, or proxy. API keys live strictly in `chrome.storage.local` and requests go directly from the service worker to `api.groq.com` or `generativelanguage.googleapis.com`.
2. **Human-in-the-Loop Safety:** The extension never clicks Coursera's submit button. It fills answers and displays an on-page toast instructing: `"Review before submitting."`
3. **Zero Build Pipeline:** Pure vanilla HTML/CSS/JS—no webpack, Vite, TypeScript, or `node_modules`. The repository can be loaded directly via `chrome://extensions` -> **Load unpacked**.
4. **Dual-Provider Resilience:** Supports live switching between Google Gemini (`AIza...` / `AQ....`) and Groq Cloud (`gsk_...`), with automatic backup key failover on Gemini.

---

## 2. Complete Repository Inventory & Runtime Contexts

The project contains **11 text files** (1,741 lines in initial commit) and **7 PNG icon assets**.

| File | Size | Lines | Runtime Context | Exact Role & Responsibilities |
| :--- | ---: | ---: | :--- | :--- |
| [manifest.json](file:///p:/Coursera%20Automation/manifest.json) | 1,165 B | 53 | Chrome Extension Loader | Declares MV3 metadata, permissions, host permissions, service worker, content script injection rules, action popup, and embedded options page. |
| [defaults.js](file:///p:/Coursera%20Automation/defaults.js) | 2,227 B | 61 | UMD (`Service Worker`, `Popup`, `Options`, `CommonJS`) | Exports `GROQ_MODELS`, `GEMINI_MODELS`, `DEFAULT_SETTINGS`, and `validateApiKey(provider, key)`. |
| [background.js](file:///p:/Coursera%20Automation/background.js) | 7,305 B | 220 | MV3 Service Worker | Seeds defaults on `onInstalled`, constructs prompts, calls Groq/Gemini REST APIs, executes Gemini failover, extracts JSON, and validates live API keys. |
| [content.js](file:///p:/Coursera%20Automation/content.js) | 7,793 B | 228 | Content Script (Isolated World on `https://*.coursera.org/*`) | Discovers quiz containers, extracts prompts & options, applies answers via React-compatible DOM/event APIs, and renders `#cqs-toast`. |
| [popup.html](file:///p:/Coursera%20Automation/popup.html) | 13,042 B | 461 | Extension Popup (`380px` width) | Dark glassmorphic UI with header, status chip, shimmer CTA button, segmented provider switcher, model dropdown, key inputs + eye toggles, backup key field, status box, and footer. |
| [popup.js](file:///p:/Coursera%20Automation/popup.js) | 7,255 B | 200 | Extension Popup | Hydrates UI from `chrome.storage.local`, persists changes, tests API keys via `TEST_API_KEY`, and triggers `SOLVE_CURRENT_QUIZ` (with `scripting` fallback). |
| [options.html](file:///p:/Coursera%20Automation/options.html) | 8,409 B | 277 | Embedded Options UI (`open_in_tab: false`) | Centered `560px` max-width settings card for General, Google Gemini (primary + backup + model), and Groq Cloud (key + model). |
| [options.js](file:///p:/Coursera%20Automation/options.js) | 3,281 B | 97 | Embedded Options UI | Loads all 6 settings, binds `.eye-btn[data-target]` toggles, bulk-validates/saves settings, and resets storage to `DEFAULT_SETTINGS`. |
| [README.md](file:///p:/Coursera%20Automation/README.md) | 4,678 B | 117 | Documentation | Project overview, Mermaid diagram, supported models, Chrome installation, usage guide, and troubleshooting. |
| [LICENSE](file:///p:/Coursera%20Automation/LICENSE) | 1,100 B | 21 | Legal | MIT License (Copyright 2026 Om Patil). |
| [.gitignore](file:///p:/Coursera%20Automation/.gitignore) | 52 B | 6 | Git | Ignores `.DS_Store`, `Thumbs.db`, `*.log`, `.env`, `.env.*`, `node_modules/`. |
| `icons/` | 235,880 B | — | Static Assets | `icon16.png` (976 B), `icon32.png` (3,051 B), `icon48.png` (6,245 B), `icon64.png` (10,490 B), `icon128.png` (37,600 B), `logo.png` (37,600 B), `logo1.png` (139,898 B). |

---

## 3. Full System Architecture

### 3.1 Manifest V3 Configuration (`manifest.json`)

- **Identity:** `manifest_version: 3`, `name: "Coursera Quiz Solver"`, `version: "3.2.0"`, `author: "Om Patil (ompatil0007)"`.
- **Icons:** Maps `16`, `32`, `48`, `64`, `128` to `icons/icon*.png`. Note that `logo.png` and `logo1.png` exist in `icons/` as unused/source assets (`icon64.png` is used in `popup.html` and `options.html`; `icon128.png` is used in `README.md`).
- **Browser Action (`action`):** Opens `popup.html` on toolbar icon click, with title `"Coursera Quiz Solver"` and icons `16`, `32`, `48`, `128`.
- **Background (`background`):** Registers `background.js` as an MV3 service worker (ephemeral event-driven worker; no `"type": "module"`, uses `importScripts('defaults.js')`).
- **Content Scripts (`content_scripts`):** Automatically injects `content.js` on `https://*.coursera.org/*` at `run_at: "document_idle"`.
- **Permissions (`permissions`):**
  - `activeTab`: Temporary access to the active tab when invoked.
  - `storage`: Read/write access to `chrome.storage.local`.
  - `scripting`: Required by `popup.js` for `chrome.scripting.executeScript` fallback injection into already-open Coursera tabs.
  - `tabs`: Required by `popup.js` to read `tab.url` from `chrome.tabs.query({ active: true, currentWindow: true })`.
- **Host Permissions (`host_permissions`):**
  - `https://*.coursera.org/*`: Content script injection and programmatic `scripting.executeScript`.
  - `https://api.groq.com/*`: Outbound `fetch()` from `background.js` without CORS restrictions.
  - `https://generativelanguage.googleapis.com/*`: Outbound `fetch()` from `background.js` without CORS restrictions.
- **Options UI (`options_ui`):** `page: "options.html"`, `open_in_tab: false` (renders embedded inside `chrome://extensions` details modal).

### 3.2 Execution Context Isolation & Dependency Graph

```mermaid
flowchart TB
    subgraph Browser["Chrome Browser Process"]
        Manifest["manifest.json"]
        Storage[("chrome.storage.local\n6 keys")]
        TabsAPI["chrome.tabs & chrome.scripting"]
    end

    subgraph ExtOrigin["Extension Origin (chrome-extension://...)"]
        PopupHTML["popup.html (380px)"]
        PopupJS["popup.js"]
        OptionsHTML["options.html (560px max)"]
        OptionsJS["options.js"]
        Defaults["defaults.js (UMD)"]
        BG["background.js (MV3 Service Worker)"]
    end

    subgraph CourseraTab["Coursera Tab (https://*.coursera.org/*)"]
        DOM["Coursera React DOM"]
        ContentJS["content.js (Isolated World)"]
        Toast["#cqs-toast (Fixed Overlay)"]
    end

    subgraph ExternalAPIs["External Cloud AI APIs"]
        Groq["api.groq.com/openai/v1/*"]
        Gemini["generativelanguage.googleapis.com/v1beta/*"]
    end

    Manifest --> BG
    Manifest --> ContentJS
    Manifest --> PopupHTML
    Manifest --> OptionsHTML

    Defaults -->|importScripts| BG
    Defaults -->|script tag| PopupHTML --> PopupJS
    Defaults -->|script tag| OptionsHTML --> OptionsJS

    PopupJS <-->|read/write| Storage
    OptionsJS <-->|read/write| Storage
    BG <-->|read/seed| Storage

    PopupJS -->|tabs.query / executeScript| TabsAPI
    PopupJS <-->|SOLVE_CURRENT_QUIZ| ContentJS
    PopupJS <-->|TEST_API_KEY| BG
    ContentJS <-->|SOLVE_QUESTIONS| BG
    ContentJS <-->|scrape & mutate| DOM
    ContentJS -->|render| Toast

    BG <-->|HTTPS POST/GET| Groq
    BG <-->|HTTPS POST/GET| Gemini
```

### 3.3 Storage Schema & UMD Shared Layer (`defaults.js`)

`defaults.js` wraps all exports in an IIFE `(function (root) { ... })(typeof globalThis !== 'undefined' ? globalThis : this)`:
- If `typeof module !== 'undefined' && module.exports` is true, assigns `module.exports = exported` (Node/CommonJS testability).
- Otherwise attaches `root.CourseraSolverDefaults = exported` (Service Worker `globalThis` and Browser `window`).

**Model Catalogs:**
- `GROQ_MODELS`:
  1. `openai/gpt-oss-20b` — `"GPT-OSS 20B (Best Free Quota & Speed)"` *(default)*
  2. `openai/gpt-oss-120b` — `"GPT-OSS 120B (Higher Accuracy)"`
  3. `qwen/qwen3.8-27b` — `"Qwen 3.8 27B"`
- `GEMINI_MODELS`:
  1. `gemini-3.5-flash-lite` — `"Gemini 3.5 Flash-Lite (Best Free Quota)"` *(default)*
  2. `gemini-flash-lite-latest` — `"Gemini Flash-Lite Latest (Auto-Updated Free)"`
  3. `gemini-3.5-flash` — `"Gemini 3.5 Flash (Free)"`
  4. `gemini-3.6-flash` — `"Gemini 3.6 Flash (Free)"`
  5. `gemini-3.8-flash` — `"Gemini 3.8 Flash (Free)"`

**`DEFAULT_SETTINGS` (`chrome.storage.local` keys):**
```js
{
  llmProvider: 'gemini',
  groqApiKey: '',
  groqModel: 'openai/gpt-oss-20b',
  geminiApiKey: '',
  geminiBackupApiKey: '',
  geminiModel: 'gemini-3.5-flash-lite'
}
```

**`validateApiKey(provider, key)` Rules:**
1. Trims `(key || '').trim()`. If empty -> `{ valid: false, error: 'Please enter an API key.' }`.
2. If `provider === 'groq'`: must start with `'gsk_'`, else `{ valid: false, error: 'Groq API keys must start with "gsk_".' }`.
3. If `provider === 'gemini'`: must start with `'AIza'` or `'AQ.'`, else `{ valid: false, error: 'Gemini API keys must start with "AIza" or "AQ.".' }`.
4. Otherwise -> `{ valid: false, error: \`Unknown provider: \${provider}\` }`.

---

## 4. Granular Step-by-Step Workflows

### 4.1 Extension Install / Update Workflow (`background.js`)
1. Chrome fires `chrome.runtime.onInstalled`.
2. Service worker reads all 6 keys of `DEFAULT_SETTINGS` from `chrome.storage.local`.
3. Iterates `Object.entries(DEFAULT_SETTINGS)`: if `current[key] === undefined || current[key] === ''`, queues `toSet[key] = value`.
4. If `Object.keys(toSet).length > 0`, writes `chrome.storage.local.set(toSet)`.
   - *Note:* Existing non-empty user keys and model choices are preserved across updates.

### 4.2 Popup Initialization & Live Configuration Workflow (`popup.html` + `popup.js`)
1. User clicks the extension icon -> Chrome opens `popup.html` (`width: 380px`).
2. `defaults.js` executes first, defining `window.CourseraSolverDefaults`.
3. `popup.js` executes its IIFE:
   - Caches 15 DOM element references (`solveQuizBtn`, `solveBtnLabel`, `providerButtons`, `modelSelectEl`, `apiKeyLabelEl`, `apiKeyInputEl`, `toggleKeyBtn`, `saveKeyBtn`, `testKeyBtn`, `backupKeyFieldEl`, `backupApiKeyInputEl`, `toggleBackupKeyBtn`, `saveBackupKeyBtn`, `statusBoxEl`, `openOptionsBtn`).
   - Wires `wirePasswordToggle()` on both eye buttons (`toggleKeyBtn` -> `apiKeyInputEl`, `toggleBackupKeyBtn` -> `backupApiKeyInputEl`): toggles `input.type` between `'password'` and `'text'` and sets icon color to `'#a5b4fc'` when visible.
   - Calls `loadSettings()`:
     - Reads all 6 keys from `chrome.storage.local` and merges `{ ...DEFAULT_SETTINGS, ...stored }`.
     - Calls `syncUiFromSettings()`:
       - Sets `.active` class on `.seg-btn[data-provider]` matching `settings.llmProvider`.
       - **If `'groq'`:** sets label `'Groq API Key'`, placeholder `'gsk_...'`, input value `settings.groqApiKey || ''`, hides `#backupKeyField` (`display: none`), populates `#modelSelect` with `GROQ_MODELS`.
       - **If `'gemini'`:** sets label `'Primary Gemini API Key'`, placeholder `'AIza... or AQ....'`, input value `settings.geminiApiKey || ''`, shows `#backupKeyField` (`display: block`), sets backup input value `settings.geminiBackupApiKey || ''`, populates `#modelSelect` with `GEMINI_MODELS`.
       - In `populateModels()`, if the stored model ID is not found in the array, falls back to `models[0].id`.
4. **Live User Interactions:**
   - **Provider Switch (`.seg-btn` click):** If `nextProvider !== settings.llmProvider`, updates `settings.llmProvider`, writes `{ llmProvider: nextProvider }` to `chrome.storage.local` immediately, and calls `syncUiFromSettings()`.
   - **Model Change (`#modelSelect` `change`):** Updates `settings.groqModel` or `settings.geminiModel`, writes immediately to `chrome.storage.local`, and shows `Model set to <model>` in `#statusBox` (`info`).
   - **Save Primary Key (`#saveKeyBtn` click):** Trims input, runs `validateApiKey(provider, key)`. On failure, shows error in `#statusBox` and aborts. On success, saves `groqApiKey` or `geminiApiKey` to `chrome.storage.local` and shows `'API key saved.'` (`success`).
   - **Save Backup Key (`#saveBackupKeyBtn` click):** Trims input. If non-empty, runs `validateApiKey('gemini', key)` (aborts on failure). If empty, allows saving `''` to clear the backup key. Shows `'Backup Gemini key saved.'` or `'Backup Gemini key cleared.'` (`success`).
   - **Open Full Settings (`#openOptionsBtn` click):** Calls `chrome.runtime.openOptionsPage()`.

### 4.3 API Key Verification Workflow (`TEST_API_KEY`)
1. User clicks **Test** (`#testKeyBtn`) in `popup.html`.
2. `popup.js` disables `#testKeyBtn`, sets its text to `'...'`, and sets `#statusBox` to `'Testing API key...'` (`info`).
3. Sends `{ type: 'TEST_API_KEY', provider, apiKey: apiKeyInputEl.value.trim() }` via `chrome.runtime.sendMessage`.
4. `background.js` receives `TEST_API_KEY`, calls `testApiKey(provider, apiKey)`:
   - Runs `validateApiKey(provider, apiKey)`. If invalid, returns `{ ok: false, message: check.error }`.
   - **If `'groq'`:** `GET https://api.groq.com/openai/v1/models` with header `Authorization: Bearer <key>`. If `!res.ok` -> `{ ok: false, message: 'Groq rejected the key (HTTP <status>).' }`; else `{ ok: true, message: 'Groq API key is valid and active.' }`.
   - **If `'gemini'`:** `GET https://generativelanguage.googleapis.com/v1beta/models?key=<encodedKey>`. If `!res.ok` -> `{ ok: false, message: 'Gemini rejected the key (HTTP <status>).' }`; else `{ ok: true, message: 'Gemini API key is valid and active.' }`.
5. `popup.js` displays `result.message` in `#statusBox` (`success` or `error`), then in `finally` re-enables `#testKeyBtn` and restores text `'Test'`.

### 4.4 End-to-End Quiz Solving Workflow (Every Micro-Step)

```mermaid
sequenceDiagram
    actor User
    participant Popup as popup.js
    participant Tabs as chrome.tabs / scripting
    participant Content as content.js
    participant BG as background.js
    participant Store as chrome.storage.local
    participant API as Groq / Gemini API

    User->>Popup: Click #solveQuizBtn
    Popup->>Popup: Disable btn, add .loading, text="Solving Quiz..."
    Popup->>Tabs: chrome.tabs.query({ active: true, currentWindow: true })
    alt No tab or !tab.url.includes('coursera.org')
        Popup-->>User: Status error & restore button
    else Valid Coursera tab
        Popup->>Content: chrome.tabs.sendMessage(tab.id, { type: 'SOLVE_CURRENT_QUIZ' })
        opt sendMessage throws (tab opened before extension load)
            Popup->>Tabs: chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] })
            Popup->>Content: Retry chrome.tabs.sendMessage(tab.id, { type: 'SOLVE_CURRENT_QUIZ' })
        end
        Content->>Content: findQuestionContainers() -> extractQuestions()
        alt questions.length === 0
            Content->>Content: showToast('No quiz questions detected on this page.', 'error')
            Content-->>Popup: { ok: false, error: 'No quiz questions detected on this page.' }
        else questions.length > 0
            Content->>Content: showToast('Solving N question(s)...', 'info')
            Content->>Content: Strip DOM elements -> payload = [{ type, prompt, options }]
            Content->>BG: chrome.runtime.sendMessage({ type: 'SOLVE_QUESTIONS', questions: payload })
            BG->>Store: getSettings()
            BG->>BG: buildQuizPrompt(questions)
            alt provider === 'groq'
                BG->>BG: validateApiKey('groq', groqApiKey)
                BG->>API: POST /openai/v1/chat/completions
            else provider === 'gemini'
                BG->>BG: Filter [geminiApiKey, geminiBackupApiKey] via validateApiKey
                BG->>API: POST /v1beta/models/{model}:generateContent (Primary)
                opt Primary throws error & backup exists
                    BG->>API: POST /v1beta/models/{model}:generateContent (Backup)
                end
            end
            API-->>BG: JSON response text
            BG->>BG: extractJsonFromText(content) & check Array.isArray(parsed.answers)
            BG-->>Content: { ok: true, answers, provider, model }
            Content->>Content: applyAnswers(questions, response.answers)
            Content->>Content: showToast('Filled X/Y answers... Review before submitting.', 'success')
            Content-->>Popup: { ok: true, applied, total, provider, model }
            Popup-->>User: Status success: "Filled X/Y answers (model)."
        end
    end
```

**Detailed Step Breakdown:**
1. **UI Lock (`popup.js`):** Disables `#solveQuizBtn`, adds `.loading` class (hides `.solve-icon`, shows CSS `.spinner`), sets `#solveBtnLabel` to `'Solving Quiz...'`, sets `#statusBox` to `'Reading quiz questions from Coursera tab...'` (`info`).
2. **Tab Validation (`popup.js`):** Queries `{ active: true, currentWindow: true }`. Rejects if `!tab || !tab.id` (`'No active browser tab found.'`) or `!tab.url || !tab.url.includes('coursera.org')` (`'Open a Coursera quiz page first.'`).
3. **Content Script Dispatch & Fallback (`popup.js`):** Sends `SOLVE_CURRENT_QUIZ`. On failure, executes `chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] })` and retries `sendMessage`.
4. **DOM Container Discovery (`content.js` -> `findQuestionContainers`):**
   - Tests 4 selectors in priority order, stopping at the **first** selector that finds >= 1 container with inputs:
     1. `[data-testid^="part-Submission_"]`
     2. `.rc-FormPartsQuestion`
     3. `[role="group"][aria-labelledby]`
     4. `fieldset`
   - A container is valid only if it contains at least one `input[type="radio"], input[type="checkbox"], input[type="text"], input[type="number"], textarea`.
   - Deduplicates nested matches: `!found.some((other) => other !== el && other.contains(el))`.
5. **Question Extraction (`content.js` -> `extractQuestions`):**
   - For each container, queries `radios`, `checkboxes`, and `textInputs`.
   - Mutually exclusive classification:
     - `radios.length > 0` -> `type: 'single_choice'`, `options: radios.map(getOptionLabel)`, `elements: radios`
     - `else if checkboxes.length > 0` -> `type: 'multi_choice'`, `options: checkboxes.map(getOptionLabel)`, `elements: checkboxes`
     - `else if textInputs.length > 0` -> `type: 'text'`, `options: []`, `elements: textInputs`
   - **Prompt extraction (`extractPrompt`):** Clones container, removes `input, label, [role="radiogroup"], [role="group"]` nodes that contain an `input`, normalizes whitespace via `cleanText()`. Fallbacks: `[data-testid="cml-viewer"], .rc-CML, h3, h4, p, legend` -> `inputs[0].getAttribute('aria-label')` -> `'Question'`.
   - **Option label resolution (`getOptionLabel`):** `input.closest('label')` -> `document.querySelector(\`label[for="\${CSS.escape(input.id)}"]\`)` -> `input.parentElement`, then `cleanText()`.
6. **Serialization Boundary (`content.js` -> `background.js`):**
   - `elements` (DOM nodes) are stripped; only `{ type, prompt, options }` objects are sent in `SOLVE_QUESTIONS`.
7. **Prompt Construction (`background.js` -> `buildQuizPrompt`):**
   - Maps `q.type === 'text'` to `type: text_input`; formats choice options as `  [0] <option>`.
   - Requests strictly valid JSON matching `{ "answers": [{ "questionIndex": <int>, "selectedIndices": [<int>, ...], "textAnswer": "<string>" }] }` with no markdown fences.
8. **LLM Request & JSON Parsing (`background.js`):**
   - **Groq (`callGroq`):** `POST https://api.groq.com/openai/v1/chat/completions`, `Authorization: Bearer <key>`, `temperature: 0.1`, system role `'You output strictly valid JSON with no extra commentary.'`. Reads `data?.choices?.[0]?.message?.content`.
   - **Gemini (`callGemini` + `callGeminiWithFailover`):** `POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent?key=<key>`, `generationConfig: { temperature: 0.1, responseMimeType: 'application/json' }`. Reads `data?.candidates?.[0]?.content?.parts?.[0]?.text`. Iterates `[geminiApiKey, geminiBackupApiKey]` sequentially, failing over on any thrown error.
   - **Parser (`extractJsonFromText`):** Strips optional `` ```(?:json)? ... ``` `` fences, tries `JSON.parse()`, falls back to substring from first `{` to last `}`. Asserts `Array.isArray(parsed.answers)`.
9. **Answer Injection (`content.js` -> `applyAnswers`):**
   - Looks up `q = questions[ans.questionIndex]`. Skips if `!q`.
   - **`single_choice`:** Checks `Array.isArray(ans.selectedIndices) && ans.selectedIndices.length > 0`, targets `q.elements[ans.selectedIndices[0]]`, calls `selectInput(target, true)`, increments `appliedCount`.
   - **`multi_choice`:** Builds `wanted = new Set(ans.selectedIndices)`, calls `selectInput(el, wanted.has(idx))` for **every** checkbox in `q.elements` (actively unchecking unwanted pre-checked boxes). Increments `appliedCount` if `ans.selectedIndices.length > 0`.
   - **`text`:** Checks `typeof ans.textAnswer === 'string' && ans.textAnswer.trim()`, calls `setNativeValue(q.elements[0], ans.textAnswer.trim())`, increments `appliedCount`.
10. **React Bypass Details (`selectInput` & `setNativeValue`):**
    - `selectInput(input, shouldCheck)`: If `input.checked === shouldCheck`, returns early. Otherwise calls `input.click()`. If `input.checked !== shouldCheck` afterward, forces `input.checked = shouldCheck` and dispatches bubbling `input` and `change` events.
    - `setNativeValue(el, value)`: Looks up `Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype | HTMLInputElement.prototype, 'value').set`, calls it on `el` so React's internal `_valueTracker` detects the mutation, then dispatches bubbling `input` and `change` events.
11. **Completion & Toast (`content.js` + `popup.js`):**
    - `content.js` shows `#cqs-toast` (`success`, 5000ms auto-hide): `'Filled <applied>/<total> answers using <provider> (<model>). Review before submitting.'`
    - `popup.js` updates `#statusBox` (`success`): `'Filled <applied>/<total> answers (<model>).'` and restores `#solveQuizBtn` in `finally`.

### 4.5 Options Page Workflow (`options.html` + `options.js`)
1. Embedded in `chrome://extensions` (`open_in_tab: false`).
2. `load()` reads all 6 keys from `chrome.storage.local`, populates `#defaultProvider`, `#geminiKey`, `#geminiBackupKey`, `#groqKey`, and dropdowns `#geminiModel` / `#groqModel`.
3. Eye buttons (`.eye-btn[data-target]`) toggle `password`/`text` on the target input ID.
4. **Save Settings (`#saveBtn`):** Validates `geminiKey`, `geminiBackupKey`, and `groqKey` **only if non-empty** (allowing users to clear a key or configure only one provider). Saves all 6 fields to `chrome.storage.local` and shows `'Settings saved successfully.'`.
5. **Reset to Defaults (`#resetBtn`):** Writes `{ ...DEFAULT_SETTINGS }` to `chrome.storage.local`, calls `load()`, and shows `'Reset to default keys and models.'`.

---

## 5. Technical, Security & Edge-Case Audit

### 5.1 Security & Privacy Posture
- **XSS Safety:** All user-facing status/toast/option text uses `.textContent` (never `.innerHTML`). Dynamic attribute selectors use `CSS.escape(input.id)`.
- **Credential Storage:** Keys are stored unencrypted in `chrome.storage.local` (isolated to the extension origin and not synced to Google cloud, unlike `chrome.storage.sync`).
- **Credential Transport:** Groq uses `Authorization: Bearer` header; Gemini uses URL query parameter `?key=...` (standard for Google Generative Language REST API).
- **Prompt Injection Surface:** Arbitrary Coursera DOM text is interpolated into `buildQuizPrompt()`. Risk is mitigated because LLM output is strictly parsed with `JSON.parse()` and only used to index existing form elements or set input `.value` (never `eval`ed or inserted as HTML).

### 5.2 Identified Bugs, Edge Cases & Architectural Limitations

| Severity | Component | Finding |
| :--- | :--- | :--- |
| **Medium** | [content.js:2-3](file:///p:/Coursera%20Automation/content.js#L2-L3) & [popup.js:173-178](file:///p:/Coursera%20Automation/popup.js#L173-L178) | **Extension Reload Breaks Fallback Injection:** `content.js` exits early if `window.__courseraQuizSolverLoaded` is truthy. When the extension is reloaded while a Coursera tab stays open, the old script's `chrome.runtime` port dies, `sendMessage` throws, and `executeScript` re-injects `content.js` into the *same* isolated world where `window.__courseraQuizSolverLoaded` is already `true`—causing the new listener to never register until the user refreshes the tab. |
| **Medium** | [background.js:135-149](file:///p:/Coursera%20Automation/background.js#L135-L149) | **Unconditional Failover Trigger:** `callGeminiWithFailover()` catches *all* errors (including network offline, HTTP `400`, or invalid JSON) rather than only quota/auth errors (`429`, `401`, `403`), causing redundant requests on non-key failures. |
| **Low** | [background.js:72-133](file:///p:/Coursera%20Automation/background.js#L72-L133) | **No Request Timeout:** `fetch()` calls to Groq and Gemini have no `AbortController` timeout. A hung upstream connection keeps the popup spinner locked until browser/service-worker timeout. |
| **Low** | [popup.js:164](file:///p:/Coursera%20Automation/popup.js#L164) | **Substring URL Check:** `tab.url.includes('coursera.org')` is a loose substring check (e.g., `https://evil.com/?coursera.org` passes the check), though `host_permissions` (`https://*.coursera.org/*`) still blocks `executeScript` on non-Coursera domains. |
| **Low** | [content.js:183-185](file:///p:/Coursera%20Automation/content.js#L183-L185) | **Single Text Input Assumption:** `text` questions write only to `q.elements[0]`, ignoring additional inputs if a single question container has multiple blanks. |
| **Low** | [content.js:112-133](file:///p:/Coursera%20Automation/content.js#L112-L133) | **Mutually Exclusive Container Types & Unsupported Widgets:** Mixed containers (e.g., radio + text input) drop the secondary input type. `<select>` dropdowns, drag-and-drop, and code/file-upload questions are not supported. |
| **Low** | [options.js:90-94](file:///p:/Coursera%20Automation/options.js#L90-L94) | **Reset Clears API Keys:** Clicking **Reset to Defaults** overwrites `geminiApiKey`, `geminiBackupApiKey`, and `groqApiKey` with `''` in `chrome.storage.local`. |
| **Info** | [popup.html](file:///p:/Coursera%20Automation/popup.html) & [options.html](file:///p:/Coursera%20Automation/options.html) | **No Backup Key Test Button:** Both UIs provide a **Test** button in the popup only for the primary key, not for `geminiBackupApiKey`. |
