# Agent Context, Data Contracts & Guardrails (`v4.0.0`)

> **Audience:** Autonomous Coding Agent (Antigravity IDE)
>
> **Purpose:** Single source of truth for exact schemas, IPC message formats, namespace rules, and non-negotiable engineering constraints. Follow these contracts literally to avoid breaking MV3 isolation or regressing `v3.2.0`.

## 1. Non-Negotiable Engineering Guardrails

1. **Zero Build Step:** Do **NOT** introduce `package.json` runtime dependencies, TypeScript, JSX, Webpack, Vite, or ES `import`/`export` syntax in content scripts or classic service workers.

2. **Manifest V3 Classic Worker:** `background.js` is NOT `"type": "module"`. Load helper scripts via `importScripts('defaults.js', 'bg/prompt_builder.js', 'bg/response_parser.js')` at line 1.

3. **Isolated World Safety:** Content scripts share `window.CQS` inside the Isolated World. Never assume access to Coursera's React fiber internals on `window`. Always use `setNativeValue()` and bubbling `input`/`change` events.

4. **Strict XSS Prevention:** NEVER use `.innerHTML`, `.outerHTML`, or `insertAdjacentHTML()` with dynamic data (quiz prompts, option labels, LLM responses, API errors). Always use `.textContent` or `document.createTextNode()`.

5. **Selector Escaping:** Always wrap dynamic IDs in `CSS.escape(id)` before using them in `querySelector()`.

6. **Human-in-the-Loop:** NEVER programmatically click Coursera's "Submit", "Submit Assignment", or "Post" buttons.

7. **Storage Compatibility:** Preserve all 6 existing `chrome.storage.local` keys (`llmProvider`, `groqApiKey`, `groqModel`, `geminiApiKey`, `geminiBackupApiKey`, `geminiModel`) so upgrading from `v3.2.0` does not wipe user keys.

## 2. Global Namespace Contracts

| Context | Global Namespace | Files Attaching To It | 
| ----- | ----- | ----- | 
| **Shared (UMD)** | `globalThis.CourseraSolverDefaults` | `defaults.js` | 
| **Service Worker** | `globalThis.CQS_BG` | `bg/prompt_builder.js` (`CQS_BG.promptBuilder`), `bg/response_parser.js` (`CQS_BG.responseParser`) | 
| **Content Script** | `window.CQS` | `content/dom_utils.js` (`CQS.dom`), `content/extractors.js` (`CQS.extractors`), `content/injectors.js` (`CQS.injectors`) | 

## 3. IPC Message Contracts (`chrome.runtime` / `chrome.tabs`)

### 3.1 `SOLVE_CURRENT_QUIZ` (`popup.js` → `content.js`)

* **Request:** `{ type: 'SOLVE_CURRENT_QUIZ' }`

* **Success Response:**

  ```json
  {
    "ok": true,
    "applied": 6,
    "total": 8,
    "skipped": 0,
    "provider": "gemini",
    "model": "gemini-3.5-flash-lite",
    "draftItems": [
      {
        "questionIndex": 7,
        "type": "essay",
        "title": "Explain the bias-variance tradeoff...",
        "content": "The bias-variance tradeoff describes...",
        "canInsert": true
      }
    ]
  }
  ```

* **Error Response:** `{ "ok": false, "error": "Human-readable error message" }`

### 3.2 `SOLVE_QUESTIONS` (`content.js` → `background.js`)

* **Request:**

  ```json
  {
    "type": "SOLVE_QUESTIONS",
    "questions": [
      {
        "questionIndex": 0,
        "type": "single_choice",
        "prompt": "Which HTTP status code indicates rate limiting?",
        "options": ["200 OK", "403 Forbidden", "429 Too Many Requests"]
      },
      {
        "questionIndex": 1,
        "type": "short_answer",
        "prompt": "Fill in the two blanks below.",
        "fields": [
          { "fieldIndex": 0, "label": "Protocol", "inputType": "text" },
          { "fieldIndex": 1, "label": "Default Port", "inputType": "number" }
        ]
      },
      {
        "questionIndex": 2,
        "type": "dropdown",
        "prompt": "Select the correct time complexity.",
        "fields": [
          {
            "fieldIndex": 0,
            "label": "Binary Search",
            "options": [
              { "index": 0, "text": "O(1)" },
              { "index": 1, "text": "O(log n)" },
              { "index": 2, "text": "O(n)" }
            ]
          }
        ]
      }
    ]
  }
  ```

* **Success Response:**

  ```json
  {
    "ok": true,
    "provider": "gemini",
    "model": "gemini-3.5-flash-lite",
    "batchCount": 1,
    "answers": [ /* matches Section 4 schema */ ]
  }
  ```

### 3.3 `INSERT_DRAFT` (`popup.js` → `content.js`)

* **Request:** `{ type: 'INSERT_DRAFT', questionIndex: 7, content: "..." }`

* **Response:** `{ ok: true }` or `{ ok: false, error: "Target editor no longer found on page." }`

### 3.4 `TEST_API_KEY` (`popup.js` → `background.js`)

* **Request:** `{ type: 'TEST_API_KEY', provider: 'gemini' | 'groq', apiKey: '...' }`

* **Response:** `{ ok: true | false, message: '...' }`

## 4. Strict LLM JSON Response Schema (`v4.0.0`)

`bg/prompt_builder.js` MUST instruct the LLM to return **only** this JSON structure, and `bg/response_parser.js` MUST validate it:

```json
{
  "answers": [
    {
      "questionIndex": 0,
      "type": "single_choice",
      "selectedIndices": [2]
    },
    {
      "questionIndex": 1,
      "type": "multi_choice",
      "selectedIndices": [0, 3]
    },
    {
      "questionIndex": 2,
      "type": "short_answer",
      "fieldValues": [
        { "fieldIndex": 0, "value": "HTTPS" },
        { "fieldIndex": 1, "value": "443" }
      ]
    },
    {
      "questionIndex": 3,
      "type": "dropdown",
      "dropdownSelections": [
        { "fieldIndex": 0, "optionIndex": 1, "optionText": "O(log n)" }
      ]
    },
    {
      "questionIndex": 4,
      "type": "ordering",
      "orderedIndices": [2, 0, 1]
    },
    {
      "questionIndex": 5,
      "type": "math",
      "fieldValues": [
        { "fieldIndex": 0, "value": "2*x + 5" }
      ],
      "mathAnswer": "2x + 5"
    },
    {
      "questionIndex": 6,
      "type": "essay",
      "draftText": "Concise, well-structured response addressing all prompt points..."
    },
    {
      "questionIndex": 7,
      "type": "code_block",
      "codeText": "def solve(nums):\n    return sum(nums)"
    }
  ]
}
```

## 5. Manifest `content_scripts` Load Order (`manifest.json`)

Ensure `manifest.json` loads scripts in this exact dependency order:

```json
"content_scripts": [
  {
    "matches": ["https://*.coursera.org/*"],
    "js": [
      "content/dom_utils.js",
      "content/extractors.js",
      "content/injectors.js",
      "content.js"
    ],
    "run_at": "document_idle"
  }
]
```

## 6. Recommended Execution Order for the Agent

1. Update `defaults.js` and `manifest.json` (`version: "4.0.0"` + modular script list).

2. Create `content/dom_utils.js`, `content/extractors.js`, and `content/injectors.js`.

3. Refactor `content.js` to use `window.CQS.*`, add `__cqsCleanup`, and add `INSERT_DRAFT`.

4. Create `bg/prompt_builder.js` and `bg/response_parser.js`.

5. Refactor `background.js` to use `importScripts`, `fetchWithTimeout`, selective failover, and batching.

6. Update `popup.html`, `popup.js`, `options.html`, and `options.js` with the Draft & Review panel, backup key test button, and strict URL check.

7. Run the Phase 5 QA checklist from `IMPLEMENTATION_PLAN_V4.md`.