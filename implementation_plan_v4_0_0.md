# Coursera Quiz Solver (`v4.0.0`) — Master Implementation Plan (Agent-Ready Spec)

> **Target Upgrade:** `v3.2.0` → `v4.0.0`  
> **Architecture:** Zero-Build Chrome Extension (Manifest V3), Pure Vanilla ES2020+ JS, HTML5, CSS3  
> **Primary Objective:** Expand from 2–3 basic quiz types (`single_choice`, `multi_choice`, single-input `text`) to structured support for **all 8 Coursera graded quiz & assignment types**, while modularizing the codebase, hardening API/network reliability, and fixing all known `v3.2.0` architectural bugs.

---

## 1. Architectural Strategy & Target File Tree

### 1.1 Why Modularize (Zero-Build MV3 Pattern)
Adding 6 new question/assignment types into monolithic `content.js` and `background.js` files will make DOM selector maintenance and JSON parsing fragile. Because this project uses **zero build tools** (no Webpack/Vite/TypeScript), modularization is achieved natively via:
- **Content Scripts:** Listing helper scripts in load order inside `manifest.json` → `content_scripts[0].js` (all share the same Isolated World `window` namespace via a single `window.CQS` namespace object).
- **Service Worker:** Loading helper scripts synchronously at the top of `background.js` via `importScripts(...)` (all attach to `globalThis.CQS_BG`).

### 1.2 Target Repository Structure (`v4.0.0`)

```text
Coursera Automation/
├── manifest.json                 # [MODIFY] Bump to 4.0.0, register modular content scripts & scripting fallback
├── defaults.js                   # [MODIFY] Add v4 settings (requestTimeoutMs, maxBatchSize, includeDrafts)
├── background.js                 # [MODIFY] Orchestrator: onInstalled, onMessage, selective failover, AbortController
├── bg/
│   ├── prompt_builder.js         # [NEW] Typed v4 prompt generator for all 8 question/assignment types
│   └── response_parser.js        # [NEW] Strict JSON extractor, truncation detector, & schema validator
├── content.js                    # [MODIFY] Orchestrator: lifecycle cleanup hook, message handler, toast, workflow
├── content/
│   ├── dom_utils.js              # [NEW] cleanText, extractMathText (KaTeX/MathJax), CSS.escape helpers
│   ├── extractors.js             # [NEW] Multi-field container scanner for all 8 Coursera types
│   └── injectors.js              # [NEW] React-compatible setters, dropdown/listbox handlers, contenteditable injector
├── popup.html                    # [MODIFY] Add "Drafts & Review" collapsible panel + Copy buttons + Backup Test btn
├── popup.js                      # [MODIFY] Render auto-filled vs. draft/review results, strict URL check, backup test
├── options.html                  # [MODIFY] Add timeout/batching settings & confirmation on reset
├── options.js                    # [MODIFY] Persist new settings, preserve keys option on reset
└── icons/                        # [UNCHANGED]
```

### 1.3 Execution Mode Matrix (Auto-Fill vs. Draft & Review)
To prevent broken DOM state, corrupted rich-text editors, or cross-origin iframe failures, each of the 8 Coursera types is assigned an explicit execution mode:

| # | Coursera Question / Assignment Type | Internal `type` Enum | Execution Mode | Rationale |
| :- | :--- | :--- | :--- | :--- |
| 1 | Single-choice (Radio) | `single_choice` | **Auto-Fill** | Deterministic native radio selection. |
| 2 | Multiple-choice (Checkbox) | `multi_choice` | **Auto-Fill** | Deterministic checkbox sync (checks wanted, unchecks unwanted). |
| 3 | Short Answer (Single & Multi-Blank) | `short_answer` | **Auto-Fill** | Deterministic via `setNativeValue()` per blank index. |
| 4 | Drop-down (Native `<select>` & ARIA Listbox) | `dropdown` | **Auto-Fill** | Deterministic option matching + synthetic `change` event. |
| 5 | Ordering / Ranking | `ordering` | **Hybrid (Auto-Fill if buttons/selects exist, else Draft & Review)** | Drag-and-drop libraries often block synthetic mouse events; fallback displays exact ordered list in Popup. |
| 6 | Math Questions | `math` | **Hybrid (Auto-Fill standard inputs, Draft & Review for custom MathQuill)** | Extracts LaTeX from KaTeX/MathJax; fills `<input>` directly or provides copyable LaTeX/value for custom math keypads. |
| 7 | Long Answer / Essay & Graded Discussions | `essay` / `discussion` | **Draft & Review (+ Optional Click-to-Insert)** | Rich-text editors (`contenteditable`/ProseMirror) require human review for tone, originality, and rubric alignment. |
| 8 | Code Blocks & Programming Labs | `code_block` / `lab` | **Draft & Review (+ Optional Insert for in-page `<textarea>`)** | External labs (Jupyter, VS Code, RStudio) run in cross-origin iframes/subdomains; Popup renders syntax-ready copyable code. |

---

## 2. Phase-by-Phase Implementation Specification

---

### PHASE 0: Bug Fixes & Architectural Hardening (Pre-Requisites)
*Fix all known `v3.2.0` defects before adding new features.*

#### Task 0.1 — Fix Extension Reload Guard Conflict (`content.js` & `popup.js`)
- **Problem in `v3.2.0`:** `if (window.__courseraQuizSolverLoaded) return;` blocks re-registering `chrome.runtime.onMessage` when the extension is reloaded while a Coursera tab stays open.
- **Implementation in `content.js`:**
  1. Remove the early `return` guard.
  2. Before registering `chrome.runtime.onMessage.addListener(handleMessage)`, check:
     ```js
     if (typeof window.__cqsCleanup === 'function') {
       window.__cqsCleanup();
     }
     ```
  3. Define `window.__cqsCleanup = () => { chrome.runtime.onMessage.removeListener(handleMessage); };`.
- **Implementation in `popup.js`:**
  - When `chrome.tabs.sendMessage` fails, inject **all** content modules in exact order:
    ```js
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: [
        'content/dom_utils.js',
        'content/extractors.js',
        'content/injectors.js',
        'content.js'
      ]
    });
    ```

#### Task 0.2 — Strict Hostname Validation (`popup.js`)
- **Problem in `v3.2.0`:** `tab.url.includes('coursera.org')` is a loose substring check.
- **Implementation:** Add helper `isCourseraUrl(url)`:
  ```js
  function isCourseraUrl(url) {
    try {
      const { protocol, hostname } = new URL(url);
      return protocol === 'https:' && (hostname === 'coursera.org' || hostname.endsWith('.coursera.org'));
    } catch {
      return false;
    }
  }
  ```

#### Task 0.3 — Network Timeouts & Selective Gemini Failover (`background.js`)
- **Implementation:**
  1. Add `fetchWithTimeout(url, options, timeoutMs = 30000)` using `AbortController` and `setTimeout(() => controller.abort(), timeoutMs)`. Clear timer in `finally`.
  2. In `callGemini()` and `callGroq()`, attach `err.status = response.status` to thrown HTTP errors.
  3. In `callGeminiWithFailover()`, define `isFailoverEligible(err)`:
     - Return `true` **only** if `err.status` is `429`, `401`, `403`, `500`, `502`, `503`, `504`, or `err.name === 'AbortError'`.
     - For `400` (Bad Request) or JSON parse errors, throw immediately without wasting the backup key.

---

### PHASE 1: Modular Content Utilities & Multi-Field Extraction (`content/dom_utils.js`, `content/extractors.js`)

#### Task 1.1 — Create `content/dom_utils.js`
Attach all helpers to `window.CQS = window.CQS || {}; window.CQS.dom = { ... };`.

Required functions:
1. **`cleanText(el)`**:
   - Returns `(el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim()`.
2. **`extractMathAwareText(rootEl)`**:
   - Clones `rootEl` (`rootEl.cloneNode(true)`).
   - Finds all KaTeX/MathJax nodes:
     - `annotation[encoding="application/x-tex"]` → replace parent `.katex` or `math` node with ` $${latex}$$ ` (or `$${latex}$` inline).
     - `[data-latex]` → replace node text with ` $${el.getAttribute('data-latex')}$$ `.
     - `script[type^="math/tex"]` → replace with ` $${el.textContent.trim()}$$ `.
   - Runs `cleanText(clone)` and returns the normalized string so formulas are preserved cleanly for the LLM.
3. **`getFieldLabel(input, container)`**:
   - Priority order:
     1. `input.closest('label')`
     2. `input.id ? document.querySelector(\`label[for="${CSS.escape(input.id)}"]\`) : null`
     3. `input.getAttribute('aria-label')`
     4. `input.getAttribute('aria-labelledby')` → resolve referenced element(s) by ID
     5. `input.getAttribute('placeholder')`
     6. Nearest preceding sibling text or `input.parentElement`
   - Always pass DOM elements through `extractMathAwareText()`.

#### Task 1.2 — Create `content/extractors.js`
Attach to `window.CQS.extractors = { findQuestionContainers, extractQuestions };`.

1. **`findQuestionContainers()`**:
   - Expand priority selector cascade to cover quizzes, peer/staff assignments, discussions, and embedded code blocks:
     1. `[data-testid^="part-Submission_"]`
     2. `.rc-FormPartsQuestion`
     3. `[data-testid="assessment-question"], [data-testid="quiz-question"]`
     4. `[role="group"][aria-labelledby]`
     5. `fieldset`
     6. `[data-testid="discussion-prompt"], .rc-DiscussionPrompt` (for graded discussions)
     7. `.rc-CodeBlock, [data-testid="code-block-container"]` (for embedded code blocks)
   - Filter to containers that hold at least one interactive widget (`input`, `textarea`, `select`, `[role="combobox"]`, `[role="listbox"]`, `[contenteditable="true"]`, `.monaco-editor`, `.CodeMirror`, `.mq-editable-field`).
   - Deduplicate nested containers: `!found.some((other) => other !== el && other.contains(el))`.

2. **`extractQuestions()`**:
   - **CRITICAL CHANGE from `v3.2.0`:** Do **not** use mutually exclusive `if / else if` that drops secondary widgets. Instead, inspect each container and classify its primary type (or split mixed containers into sub-items if needed):
     - **`single_choice`**: `input[type="radio"]` found → `{ type: 'single_choice', prompt, options: radios.map(...), elements: radios }`.
     - **`multi_choice`**: `input[type="checkbox"]` found → `{ type: 'multi_choice', prompt, options: checkboxes.map(...), elements: checkboxes }`.
     - **`dropdown`**: `<select>` or `[role="combobox"]` / `[role="listbox"]` found → extract each dropdown's `{ fieldIndex, label, options: [{ index, value, text }] }`, `elements: selects`.
     - **`ordering`**: Container has sortable/reorderable list items (`[data-testid*="order"]`, `[aria-roledescription="sortable"]`, or multiple items with up/down reorder buttons) → extract `{ type: 'ordering', prompt, items: [{ index, text }], elements }`.
     - **`math`**: Container contains `.mq-editable-field`, `[data-testid*="math"]`, or math input alongside KaTeX/MathJax prompt → extract `{ type: 'math', prompt, fields: [{ fieldIndex, label, isCustomMathWidget }], elements }`.
     - **`short_answer`**: One or more `input[type="text"], input[type="number"], textarea` (non-essay, short height or standard input) → extract **ALL** inputs as `fields: [{ fieldIndex, label, placeholder, inputType }]`, `elements: textInputs`.
     - **`essay` / `discussion`**: Container has `[contenteditable="true"]`, `.ProseMirror`, `.ql-editor`, or large `<textarea>` inside an assignment/discussion page → extract `{ type: 'essay' | 'discussion', prompt, rubricHint, wordLimitHint, elements }`.
     - **`code_block` / `lab`**: Container has `.monaco-editor`, `.CodeMirror`, `pre code` + editor, or Coursera Lab iframe (`iframe[src*="labs.coursera.org"]` / `iframe[src*="jupyter"]`) → extract `{ type: 'code_block' | 'lab', prompt, languageHint, starterCode, elements }`.

3. **Serialization Helper `serializeForBackground(questions)`**:
   - Strips all DOM `elements` references and returns pure JSON-serializable objects with `questionIndex` (`0..N-1`), `type`, `prompt`, and type-specific metadata (`options`, `fields`, `items`, `starterCode`, `languageHint`).

---

### PHASE 2: Typed Prompting, Batching & Strict Validation (`bg/prompt_builder.js`, `bg/response_parser.js`, `background.js`)

#### Task 2.1 — Create `bg/prompt_builder.js`
Attach to `globalThis.CQS_BG.promptBuilder = { buildQuizPrompt, estimateTokenCount, chunkQuestions };`.

1. **`estimateTokenCount(questions)`**:
   - Fast heuristic: `Math.ceil(JSON.stringify(questions).length / 3.5)`.
2. **`chunkQuestions(questions, maxCharsPerBatch = 14000)`**:
   - Splits large quizzes or heavy essay/code assignments into safe batches so free-tier TPM (e.g., Groq 8,000 TPM) and output token limits are never exceeded.
   - Guarantees every question keeps its original `questionIndex` across batches.
3. **`buildQuizPrompt(questions)`**:
   - Formats each question block with its `questionIndex`, `type`, `prompt`, and type-specific context (`[0] Option`, `Field [0] (label: ...)`, `Items to order`, `Starter code`).
   - Enforces the exact v4 JSON response schema (defined in `AGENT_CONTEXT_AND_CONTRACTS.md`).
   - Instructs the model to keep answers concise, accurate, and strictly valid JSON with zero markdown fences.

#### Task 2.2 — Create `bg/response_parser.js`
Attach to `globalThis.CQS_BG.responseParser = { extractJsonFromText, validateAnswersPayload };`.

1. **`extractJsonFromText(raw)`**:
   - Strips optional ```` ```json ... ``` ```` fences.
   - Attempts `JSON.parse()`.
   - Fallback: slices from first `{` to last `}`.
   - **Truncation Detection:** If parsing fails and the raw text starts with `{` but lacks a closing `}`, throw a specific error: `'AI response was truncated (output token limit reached). Try a smaller batch or different model.'`.
2. **`validateAnswersPayload(parsed)`**:
   - Asserts `parsed && Array.isArray(parsed.answers)`.
   - Normalizes each answer item so missing optional fields default safely (`selectedIndices: []`, `fieldValues: []`, `orderedIndices: []`, `draftText: ''`, `codeText: ''`).

#### Task 2.3 — Update `background.js`
- Load modules at top:
  ```js
  importScripts('defaults.js', 'bg/prompt_builder.js', 'bg/response_parser.js');
  ```
- In `solveQuestions(questions)`:
  - Run `chunkQuestions(questions)`.
  - Execute batches sequentially (respecting rate limits; if a batch returns HTTP `429` with `Retry-After`, wait up to 5s or fail over on Gemini).
  - Merge all batch `answers` arrays into a single combined `answers` array ordered by `questionIndex`.
  - Return `{ answers, provider, model, batchCount }`.

---

### PHASE 3: React-Compatible Injectors & Draft/Review Handoff (`content/injectors.js`, `content.js`)

#### Task 3.1 — Create `content/injectors.js`
Attach to `window.CQS.injectors = { applyAnswers, insertDraftIntoElement };`.

Required functions:
1. **`setNativeValue(el, value)`**: Same proven prototype descriptor setter (`HTMLInputElement` / `HTMLTextAreaElement`) + bubbling `input` and `change` events.
2. **`selectInput(input, shouldCheck)`**: Same proven `click()` + fallback `checked` & `input`/`change` events.
3. **`setNativeSelect(selectEl, targetOption)`**:
   - Matches by `optionIndex`, `value`, or case-insensitive trimmed `textContent`.
   - Sets `selectEl.selectedIndex = matchedIndex`, calls native `HTMLSelectElement.prototype` `value` setter, and dispatches bubbling `input` and `change` events.
4. **`selectCustomDropdown(triggerEl, optionText)`**:
   - Clicks `triggerEl` to open listbox, waits one microtask/frame (`await new Promise(r => setTimeout(r, 120))`), queries `[role="option"], li[role="menuitem"]`, finds case-insensitive match for `optionText`, and clicks it.
5. **`setContentEditableValue(el, text)`**:
   - Focuses `el`, selects existing contents if needed, dispatches `beforeinput` (`insertText`) or sets paragraph `<p>` text nodes safely via `document.createTextNode` (never raw `.innerHTML` from untrusted strings), then dispatches bubbling `input` and `change` events.
6. **`applyAnswers(questions, answers)`**:
   - Returns `{ appliedCount, draftItems, skippedCount }`:
     - **`single_choice`**: Auto-fills radio via `selectInput(q.elements[idx], true)`.
     - **`multi_choice`**: Auto-fills all checkboxes against `new Set(ans.selectedIndices)`.
     - **`short_answer`**: Iterates `ans.fieldValues` (or falls back to `ans.textAnswer` for index 0) and calls `setNativeValue(q.elements[f.fieldIndex], f.value)` for **every** blank.
     - **`dropdown`**: Iterates `ans.dropdownSelections` and calls `setNativeSelect()` or `selectCustomDropdown()`.
     - **`math`**: If `!field.isCustomMathWidget`, calls `setNativeValue()`. If custom math widget, pushes `{ questionIndex, type: 'math', title: q.prompt, content: ans.mathAnswer || ans.draftText }` into `draftItems`.
     - **`ordering`**: Pushes `{ questionIndex, type: 'ordering', title: q.prompt, content: formattedOrderedList }` into `draftItems` (never corrupts drag-and-drop state).
     - **`essay` / `discussion` / `code_block` / `lab`**: Pushes `{ questionIndex, type: q.type, title: q.prompt, content: ans.draftText || ans.codeText, canInsert: Boolean(q.elements[0] && q.type !== 'lab') }` into `draftItems`.

#### Task 3.2 — Update `content.js`
- Add message handler for `INSERT_DRAFT`:
  - Allows the user to click **"Insert into Page"** from the Popup's Draft & Review panel for a specific `questionIndex` (for essays, discussions, or in-page code textareas) after reviewing the draft.
- Update `#cqs-toast` completion message:
  - Example: `"Filled 8/10 items. 2 draft(s) ready in popup. Review before submitting."`

---

### PHASE 4: Popup & Options UI Upgrades (`popup.html`, `popup.js`, `options.html`, `options.js`, `defaults.js`)

#### Task 4.1 — `defaults.js` Updates
Add to `DEFAULT_SETTINGS`:
```js
requestTimeoutMs: 30000,
maxCharsPerBatch: 14000
```

#### Task 4.2 — `popup.html` & `popup.js` Upgrades
1. **Backup Gemini Key Test Button:** Add `#testBackupKeyBtn` next to `#saveBackupKeyBtn` so users can verify `geminiBackupApiKey` live via `TEST_API_KEY`.
2. **Draft & Review Panel (`#draftsPanel`):**
   - Hidden by default (`display: none`).
   - Shown automatically whenever `SOLVE_CURRENT_QUIZ` returns `draftItems.length > 0`.
   - Renders each draft card using `.textContent` (strict XSS safety) with:
     - Type badge (`ESSAY`, `DISCUSSION`, `ORDERING`, `MATH`, `CODE`, `LAB`)
     - Truncated question prompt preview
     - Scrollable `<pre>` block with the generated answer/code/order
     - **Copy** button (`navigator.clipboard.writeText`)
     - **Insert** button (shown only if `item.canInsert === true`, sends `INSERT_DRAFT` to `content.js`)

#### Task 4.3 — `options.html` & `options.js` Upgrades
1. Add numeric inputs for `Request Timeout (ms)` (`10000`–`120000`) and `Max Batch Size (chars)` (`4000`–`30000`).
2. Update **Reset to Defaults** (`#resetBtn`) to confirm via `window.confirm()` and offer keeping existing API keys untouched while resetting models/provider/limits.

---

### PHASE 5: Verification & QA Checklist

The agent MUST verify all of the following before marking `v4.0.0` complete:
1. `manifest.json` passes Chrome MV3 load unpacked with zero console warnings/errors.
2. Reloading the extension while a Coursera tab is open still resolves quizzes without refreshing the tab (`__cqsCleanup` works).
3. All 8 types serialize cleanly with zero DOM nodes crossing `chrome.runtime.sendMessage`.
4. `single_choice`, `multi_choice`, `short_answer` (single & multi-blank), and `<select>` `dropdown` auto-fill cleanly and trigger React state updates.
5. `ordering`, `math` (custom widget), `essay`, `discussion`, `code_block`, and `lab` render cleanly in `#draftsPanel` with working **Copy** (and **Insert** where applicable).
6. Zero `.innerHTML` usage anywhere in `popup.js`, `options.js`, `content.js`, or `content/*.js`.
7. `background.js` aborts hung requests after `requestTimeoutMs` and only fails over Gemini keys on `429`/`401`/`403`/`5xx`/timeout.