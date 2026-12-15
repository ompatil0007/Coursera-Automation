'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');

const CONTENT_SCRIPT_FILES = [
  'content/dom_utils.js',
  'content/extractors.js',
  'content/injectors.js',
  'content/dialogue_agent.js',
  'content/peer_agent.js',
  'content/archive_exporter.js',
  'content/course_automator.js',
  'content.js'
];

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function test(name, fn) {
  return { name, fn };
}

async function waitUntil(pred, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return pred();
}

// ============================================================================
// Lightweight DOM Mock for Content Script & Injector Tests
// ============================================================================
function createMockDomEnv() {
  class MockEvent {
    constructor(type, opts = {}) {
      this.type = type;
      this.bubbles = Boolean(opts.bubbles);
      this.cancelable = Boolean(opts.cancelable);
    }
  }

  class MockInputEvent extends MockEvent {
    constructor(type, opts = {}) {
      super(type, opts);
      this.inputType = opts.inputType || '';
      this.data = opts.data || '';
    }
  }

  class MockNode {
    constructor(nodeType, doc) {
      this.nodeType = nodeType;
      this.ownerDocument = doc;
      this.parentNode = null;
      this.parentElement = null;
      this.childNodes = [];
    }
    get firstChild() {
      return this.childNodes[0] || null;
    }
    get previousSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx > 0 ? this.parentNode.childNodes[idx - 1] : null;
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      child.parentElement = this.nodeType === 1 ? this : null;
      this.childNodes.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx !== -1) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
        child.parentElement = null;
      }
      return child;
    }
    replaceChild(newChild, oldChild) {
      const idx = this.childNodes.indexOf(oldChild);
      if (idx === -1) return oldChild;
      if (newChild.parentNode) newChild.parentNode.removeChild(newChild);
      newChild.parentNode = this;
      newChild.parentElement = this.nodeType === 1 ? this : null;
      oldChild.parentNode = null;
      oldChild.parentElement = null;
      this.childNodes[idx] = newChild;
      return oldChild;
    }
    replaceChildren(...nodes) {
      for (const ch of this.childNodes.slice()) {
        this.removeChild(ch);
      }
      for (const node of nodes) {
        if (typeof node === 'string') {
          this.appendChild(new MockTextNode(node, this.ownerDocument));
        } else if (node) {
          this.appendChild(node);
        }
      }
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get textContent() {
      if (this.nodeType === 3) return this._text || '';
      return this.childNodes.map((c) => c.textContent).join('');
    }
    set textContent(val) {
      if (this.nodeType === 3) {
        this._text = String(val);
        return;
      }
      this.childNodes = [];
      if (val !== '' && val !== null && val !== undefined) {
        this.appendChild(new MockTextNode(String(val), this.ownerDocument));
      }
    }
  }

  class MockTextNode extends MockNode {
    constructor(text, doc) {
      super(3, doc);
      this._text = String(text);
    }
  }

  class MockClassList {
    constructor(el) {
      this._el = el;
    }
    _getSet() {
      const raw = this._el.getAttribute('class') || '';
      return new Set(raw.split(/\s+/).filter(Boolean));
    }
    _save(set) {
      this._el.setAttribute('class', Array.from(set).join(' '));
    }
    add(...cls) {
      const s = this._getSet();
      cls.forEach((c) => s.add(c));
      this._save(s);
    }
    contains(c) {
      return this._getSet().has(c);
    }
  }

  class MockElement extends MockNode {
    constructor(tagName, doc) {
      super(1, doc);
      this.tagName = String(tagName).toUpperCase();
      this.attributes = new Map();
      this.style = {};
      this.events = [];
      this._listeners = new Map();
      this.classList = new MockClassList(this);
      this.isConnected = true;
    }
    get id() {
      return this.getAttribute('id') || '';
    }
    set id(v) {
      this.setAttribute('id', v);
    }
    get className() {
      return this.getAttribute('class') || '';
    }
    set className(v) {
      this.setAttribute('class', v);
    }
    get children() {
      return this.childNodes.filter((c) => c.nodeType === 1);
    }
    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }
    setAttribute(name, val) {
      this.attributes.set(name, String(val));
    }
    hasAttribute(name) {
      return this.attributes.has(name);
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      if (!this._listeners.has(type)) return;
      const list = this._listeners.get(type);
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    }
    dispatchEvent(evt) {
      this.events.push(evt.type);
      const list = this._listeners.get(evt.type) || [];
      for (const fn of list) fn(evt);
      if (evt.bubbles && this.parentElement) {
        this.parentElement.dispatchEvent(evt);
      }
      return true;
    }
    focus() {
      this.focused = true;
    }
    click() {
      this.clicked = (this.clicked || 0) + 1;
      if (this.tagName === 'INPUT') {
        const t = (this.getAttribute('type') || 'text').toLowerCase();
        if (t === 'radio') {
          this.checked = true;
        } else if (t === 'checkbox') {
          this.checked = !this.checked;
        }
      }
      this.dispatchEvent(new MockEvent('click', { bubbles: true }));
    }
    cloneNode(deep) {
      const copy = this.ownerDocument.createElement(this.tagName.toLowerCase());
      for (const [k, v] of this.attributes.entries()) copy.setAttribute(k, v);
      if ('value' in this) copy.value = this.value;
      if ('checked' in this) copy.checked = this.checked;
      if ('disabled' in this) copy.disabled = this.disabled;
      if (deep) {
        for (const ch of this.childNodes) {
          copy.appendChild(
            ch.nodeType === 3
              ? new MockTextNode(ch.textContent, this.ownerDocument)
              : ch.cloneNode(true)
          );
        }
      }
      return copy;
    }
    matches(selector) {
      return selector.split(',').some((part) => matchesSingleSelector(this, part.trim()));
    }
    closest(selector) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(selector) {
      const results = [];
      const walk = (node) => {
        for (const ch of node.children) {
          if (ch.matches(selector)) results.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return results;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
    compareDocumentPosition(other) {
      if (this === other) return 0;
      const root = this.ownerDocument && this.ownerDocument.body;
      if (!root) return 0;
      const order = [];
      const walk = (n) => {
        order.push(n);
        for (const ch of n.childNodes) walk(ch);
      };
      walk(root);
      const aIdx = order.indexOf(this);
      const bIdx = order.indexOf(other);
      if (aIdx === -1 || bIdx === -1) return 0;
      return aIdx < bIdx ? 4 : 2;
    }
  }

  class MockHTMLInputElement extends MockElement {
    constructor(doc) {
      super('input', doc);
      this._value = '';
      this.checked = false;
    }
    get name() {
      return this.getAttribute('name') || '';
    }
    set name(v) {
      this.setAttribute('name', v);
    }
    get type() {
      return (this.getAttribute('type') || 'text').toLowerCase();
    }
    set type(v) {
      this.setAttribute('type', v);
    }
    get value() {
      return this._value;
    }
    set value(v) {
      this._value = String(v);
    }
  }

  class MockHTMLTextAreaElement extends MockElement {
    constructor(doc) {
      super('textarea', doc);
      this._value = '';
    }
    get value() {
      return this._value;
    }
    set value(v) {
      this._value = String(v);
    }
  }

  class MockHTMLSelectElement extends MockElement {
    constructor(doc) {
      super('select', doc);
      this._value = '';
      this.selectedIndex = -1;
    }
    get options() {
      return this.children.filter((c) => c.tagName === 'OPTION');
    }
    get value() {
      return this._value;
    }
    set value(v) {
      this._value = String(v);
    }
  }

  class MockHTMLMediaElement extends MockElement {
    constructor(tagName, doc) {
      super(tagName, doc);
      this.readyState = 4;
      this.duration = 120;
      this.currentTime = 0;
      this.muted = false;
      this.ended = false;
      this.playCalls = 0;
    }
    async play() {
      this.playCalls++;
    }
  }

  function matchesSingleSelector(el, sel) {
    if (!sel) return false;
    // Handle descendant combinators like `[role="listbox"] [role="option"]` without splitting inside `[... i]`
    const parts = sel.trim().split(/\s+(?![^\[]*\])/);
    if (parts.length > 1) {
      const last = parts[parts.length - 1];
      if (!matchesCompound(el, last)) return false;
      let cur = el.parentElement;
      for (let i = parts.length - 2; i >= 0; i--) {
        while (cur && !matchesCompound(cur, parts[i])) {
          cur = cur.parentElement;
        }
        if (!cur) return false;
        cur = cur.parentElement;
      }
      return true;
    }
    return matchesCompound(el, sel);
  }

  function matchesCompound(el, sel) {
    let remaining = sel.trim();
    if (!remaining) return false;

    const notMatch = remaining.match(/:not\(([^)]+)\)/);
    if (notMatch) {
      if (matchesCompound(el, notMatch[1])) return false;
      remaining = remaining.replace(notMatch[0], '');
    }

    const tagMatch = remaining.match(/^[a-zA-Z][a-zA-Z0-9-]*/);
    if (tagMatch) {
      if (el.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false;
      remaining = remaining.slice(tagMatch[0].length);
    }

    while (remaining.length > 0) {
      if (remaining[0] === '#') {
        const m = remaining.match(/^#([a-zA-Z0-9_-]+)/);
        if (!m || el.id !== m[1]) return false;
        remaining = remaining.slice(m[0].length);
      } else if (remaining[0] === '.') {
        const m = remaining.match(/^\.([a-zA-Z0-9_-]+)/);
        if (!m || !el.classList.contains(m[1])) return false;
        remaining = remaining.slice(m[0].length);
      } else if (remaining[0] === '[') {
        const m = remaining.match(/^\[([a-zA-Z0-9_-]+)(?:(\^=|\*=|=)"([^"]*)"(?:\s+i)?)?\]/);
        if (!m) return false;
        const attrName = m[1];
        const op = m[2];
        const expected = m[3];
        const actual = el.getAttribute(attrName);
        if (actual === null) return false;
        if (op === '=' && actual !== expected) return false;
        if (op === '^=' && !actual.startsWith(expected)) return false;
        if (op === '*=' && !actual.toLowerCase().includes(expected.toLowerCase())) return false;
        remaining = remaining.slice(m[0].length);
      } else {
        return false;
      }
    }
    return true;
  }

  const document = {
    body: null,
    documentElement: null,
    createElement(tag) {
      const lower = String(tag).toLowerCase();
      if (lower === 'input') return new MockHTMLInputElement(document);
      if (lower === 'textarea') return new MockHTMLTextAreaElement(document);
      if (lower === 'select') return new MockHTMLSelectElement(document);
      if (lower === 'video' || lower === 'audio') return new MockHTMLMediaElement(lower, document);
      const el = new MockElement(lower, document);
      if (lower === 'option') el.value = '';
      return el;
    },
    createTextNode(text) {
      return new MockTextNode(text, document);
    },
    querySelector(sel) {
      return document.body ? document.body.querySelector(sel) : null;
    },
    querySelectorAll(sel) {
      return document.body ? document.body.querySelectorAll(sel) : [];
    },
    getElementById(id) {
      return document.querySelector(`#${id}`);
    }
  };
  document.documentElement = new MockElement('html', document);
  document.documentElement.scrollHeight = 1200;
  document.body = new MockElement('body', document);
  document.body.scrollHeight = 1200;

  const listeners = [];
  let runtimeHandler = null;
  let perfEntries = [];
  const storageData = {};
  const navListeners = new Map();
  const windowListeners = new Map();
  const activeObservers = new Set();

  let locHref = 'https://www.coursera.org/learn/ml/exam/mock-quiz?token=secret_query_token#secret-hash';
  let locPathname = '/learn/ml/exam/mock-quiz';
  let locSearch = '?token=secret_query_token';
  let locHash = '#secret-hash';

  class MockMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.observing = false;
    }
    observe() {
      this.observing = true;
      activeObservers.add(this);
    }
    disconnect() {
      this.observing = false;
      activeObservers.delete(this);
    }
  }

  const windowObj = {
    document,
    URL,
    TextEncoder,
    TextDecoder,
    Blob,
    File,
    location: {
      get href() {
        return locHref;
      },
      set href(val) {
        locHref = String(val);
        try {
          const parsed = new URL(locHref);
          locPathname = parsed.pathname;
          locSearch = parsed.search;
          locHash = parsed.hash;
        } catch {
          // Keep existing segments if URL is relative or synthetic
        }
      },
      get pathname() {
        return locPathname;
      },
      set pathname(val) {
        locPathname = String(val);
        locHref = `https://www.coursera.org${locPathname}${locSearch}${locHash}`;
      },
      get search() {
        return locSearch;
      },
      set search(val) {
        locSearch = String(val);
        locHref = `https://www.coursera.org${locPathname}${locSearch}${locHash}`;
      },
      get hash() {
        return locHash;
      },
      set hash(val) {
        locHash = String(val);
        locHref = `https://www.coursera.org${locPathname}${locSearch}${locHash}`;
      }
    },
    performance: {
      getEntriesByType(type) {
        return type === 'resource' ? perfEntries.slice() : [];
      }
    },
    navigation: {
      addEventListener(type, fn) {
        if (!navListeners.has(type)) navListeners.set(type, []);
        navListeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = navListeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx !== -1) list.splice(idx, 1);
      },
      dispatchEvent(evt) {
        const list = navListeners.get(evt && evt.type) || [];
        for (const fn of list.slice()) fn(evt);
      }
    },
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = windowListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
    dispatchEvent(evt) {
      const list = windowListeners.get(evt && evt.type) || [];
      for (const fn of list.slice()) fn(evt);
    },
    MutationObserver: MockMutationObserver,
    scrollTo() {},
    Node: {
      DOCUMENT_POSITION_PRECEDING: 2,
      DOCUMENT_POSITION_FOLLOWING: 4
    },
    Event: MockEvent,
    InputEvent: MockInputEvent,
    HTMLInputElement: MockHTMLInputElement,
    HTMLTextAreaElement: MockHTMLTextAreaElement,
    HTMLSelectElement: MockHTMLSelectElement,
    CSS: { escape: (s) => String(s) },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    chrome: {
      storage: {
        local: {
          async get(keys) {
            const keyList = Array.isArray(keys)
              ? keys
              : (keys && typeof keys === 'object' ? Object.keys(keys) : Object.keys(storageData));
            const out = {};
            for (const k of keyList) {
              if (Object.prototype.hasOwnProperty.call(storageData, k)) {
                out[k] = storageData[k];
              }
            }
            return out;
          },
          async set(obj) {
            Object.assign(storageData, obj);
          }
        }
      },
      runtime: {
        onMessage: {
          addListener(fn) {
            listeners.push(fn);
          },
          removeListener(fn) {
            const idx = listeners.indexOf(fn);
            if (idx !== -1) listeners.splice(idx, 1);
          }
        },
        async sendMessage(msg, cb) {
          const promise = runtimeHandler
            ? Promise.resolve(runtimeHandler(msg))
            : Promise.resolve({ ok: false, error: 'No mock runtime handler' });
          if (typeof cb === 'function') {
            promise.then(
              (res) => cb(res),
              (err) => {
                windowObj.chrome.runtime.lastError = { message: err && err.message ? err.message : String(err) };
                cb(undefined);
                windowObj.chrome.runtime.lastError = null;
              }
            );
            return undefined;
          }
          return promise;
        }
      }
    }
  };
  windowObj.window = windowObj;
  windowObj.globalThis = windowObj;
  document.defaultView = windowObj;

  return {
    document,
    window: windowObj,
    listeners,
    storageData,
    navListeners,
    windowListeners,
    activeObservers,
    setPerformanceEntries(entries) {
      perfEntries = Array.isArray(entries) ? entries.slice() : [];
    },
    setRuntimeHandler(fn) {
      runtimeHandler = fn;
    }
  };
}

// ============================================================================
// Test Suite
// ============================================================================
const tests = [
  test('defaults.js preserves all 15 v4.2.0 keys + adds 14 v5.0.0 keys (29 total) + clamps + normalizeSettings + validates API keys', () => {
    const defaults = require(path.join(ROOT, 'defaults.js'));
    const expectedKeys = [
      'llmProvider',
      'groqApiKey',
      'groqModel',
      'geminiApiKey',
      'geminiBackupApiKey',
      'geminiModel',
      'requestTimeoutMs',
      'maxCharsPerBatch',
      'includeReasoning',
      'autoAdvanceEnabled',
      'autoAdvanceDelayMs',
      'automateVideosAudio',
      'automateReadings',
      'automateUngradedPlugins',
      'pauseOnAssignments',
      'autopilotMode',
      'autoSubmitQuizzes',
      'minConfidenceToSubmit',
      'minQuizDwellSec',
      'maxRetriesPerQuiz',
      'minItemDelayMs',
      'maxItemDelayMs',
      'enablePlaybackFallback16x',
      'automateCoachDialogues',
      'automateDiscussions',
      'automatePeerAssignments',
      'automateLabsAndLti',
      'maxComputerUseTurns',
      'maxApiCallsPerRun'
    ];
    assert.strictEqual(Object.keys(defaults.DEFAULT_SETTINGS).length, 29);
    for (const k of expectedKeys) {
      assert.ok(Object.prototype.hasOwnProperty.call(defaults.DEFAULT_SETTINGS, k), `Missing key: ${k}`);
    }
    assert.strictEqual(defaults.DEFAULT_SETTINGS.llmProvider, 'gemini');
    assert.strictEqual(defaults.DEFAULT_SETTINGS.requestTimeoutMs, 30000);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.maxCharsPerBatch, 14000);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.includeReasoning, false);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.autoAdvanceEnabled, false);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.autoAdvanceDelayMs, 2000);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.automateVideosAudio, true);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.automateReadings, true);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.automateUngradedPlugins, true);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.pauseOnAssignments, false);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.autopilotMode, 'copilot');
    assert.strictEqual(defaults.DEFAULT_SETTINGS.autoSubmitQuizzes, false);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.minConfidenceToSubmit, 0.85);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.minQuizDwellSec, 25);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.maxRetriesPerQuiz, 1);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.minItemDelayMs, 2500);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.maxItemDelayMs, 6000);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.enablePlaybackFallback16x, true);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.automateCoachDialogues, true);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.automateDiscussions, true);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.automatePeerAssignments, false);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.automateLabsAndLti, false);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.maxComputerUseTurns, 20);
    assert.strictEqual(defaults.DEFAULT_SETTINGS.maxApiCallsPerRun, 60);
    assert.ok(Array.isArray(defaults.GROQ_MODELS) && defaults.GROQ_MODELS.length > 0);
    assert.ok(Array.isArray(defaults.GEMINI_MODELS) && defaults.GEMINI_MODELS.length > 0);

    assert.strictEqual(defaults.clampAutoAdvanceDelay(500), 1000);
    assert.strictEqual(defaults.clampAutoAdvanceDelay(2500), 2500);
    assert.strictEqual(defaults.clampAutoAdvanceDelay(99999), 10000);
    assert.strictEqual(defaults.clampAutoAdvanceDelay('bad'), 2000);

    assert.strictEqual(defaults.clampConfidence(0.1), 0.5);
    assert.strictEqual(defaults.clampConfidence(0.92345), 0.9235);
    assert.strictEqual(defaults.clampConfidence(1.5), 1);
    assert.strictEqual(defaults.clampConfidence('bad'), 0.85);
    assert.strictEqual(defaults.clampConfidence(null), 0.85);

    assert.strictEqual(defaults.clampDwellSec(-5), 0);
    assert.strictEqual(defaults.clampDwellSec(42), 42);
    assert.strictEqual(defaults.clampDwellSec(999), 180);
    assert.strictEqual(defaults.clampDwellSec('bad'), 25);

    assert.deepStrictEqual(defaults.clampItemDelayRange(500, 1000), { minItemDelayMs: 1000, maxItemDelayMs: 1000 });
    assert.deepStrictEqual(defaults.clampItemDelayRange(8000, 4000), { minItemDelayMs: 8000, maxItemDelayMs: 8000 });
    assert.deepStrictEqual(defaults.clampItemDelayRange(20000, 50000), { minItemDelayMs: 15000, maxItemDelayMs: 30000 });
    assert.deepStrictEqual(defaults.clampItemDelayRange('bad', 'bad'), { minItemDelayMs: 2500, maxItemDelayMs: 6000 });

    assert.strictEqual(defaults.clampIntRange(5, 1, 10, 3), 5);
    assert.strictEqual(defaults.clampIntRange(-2, 1, 10, 3), 1);
    assert.strictEqual(defaults.clampIntRange(99, 1, 10, 3), 10);
    assert.strictEqual(defaults.clampIntRange(4.6, 1, 10, 3), 5);
    assert.strictEqual(defaults.clampIntRange('bad', 1, 10, 3), 3);

    const normDefault = defaults.normalizeSettings(null);
    assert.strictEqual(Object.keys(normDefault).length, 29);
    assert.strictEqual(normDefault.autopilotMode, 'copilot');
    assert.strictEqual(normDefault.minItemDelayMs, 2500);
    assert.strictEqual(normDefault.maxItemDelayMs, 6000);

    const normCustom = defaults.normalizeSettings({
      llmProvider: 'groq',
      autopilotMode: 'full_autopilot',
      minConfidenceToSubmit: 0.2,
      minQuizDwellSec: 999,
      maxRetriesPerQuiz: 9,
      minItemDelayMs: 9000,
      maxItemDelayMs: 3000,
      maxComputerUseTurns: 2,
      maxApiCallsPerRun: 500,
      autoSubmitQuizzes: 1,
      enablePlaybackFallback16x: false
    });
    assert.strictEqual(normCustom.llmProvider, 'groq');
    assert.strictEqual(normCustom.autopilotMode, 'full_autopilot');
    assert.strictEqual(normCustom.minConfidenceToSubmit, 0.5);
    assert.strictEqual(normCustom.minQuizDwellSec, 180);
    assert.strictEqual(normCustom.maxRetriesPerQuiz, 3);
    assert.strictEqual(normCustom.minItemDelayMs, 9000);
    assert.strictEqual(normCustom.maxItemDelayMs, 9000);
    assert.strictEqual(normCustom.maxComputerUseTurns, 5);
    assert.strictEqual(normCustom.maxApiCallsPerRun, 300);
    assert.strictEqual(normCustom.autoSubmitQuizzes, true);
    assert.strictEqual(normCustom.enablePlaybackFallback16x, false);

    const normInvalidMode = defaults.normalizeSettings({ llmProvider: 'invalid', autopilotMode: 'rogue' });
    assert.strictEqual(normInvalidMode.llmProvider, 'gemini');
    assert.strictEqual(normInvalidMode.autopilotMode, 'copilot');

    assert.strictEqual(defaults.validateApiKey('gemini', 'AIzaSyTestKey123').valid, true);
    assert.strictEqual(defaults.validateApiKey('gemini', 'AQ.TestKey123').valid, true);
    assert.strictEqual(defaults.validateApiKey('gemini', 'bad_key').valid, false);
    assert.strictEqual(defaults.validateApiKey('groq', 'gsk_test123').valid, true);
    assert.strictEqual(defaults.validateApiKey('groq', 'AIzaBad').valid, false);
    assert.strictEqual(defaults.validateApiKey('groq', '').valid, false);
    assert.strictEqual(defaults.validateApiKey('other', 'xyz').valid, false);
  }),

  test('bg/prompt_builder.js handles all 8 question types and preserves questionIndex across batches', () => {
    const pb = require(path.join(ROOT, 'bg/prompt_builder.js'));
    const questions = [
      { questionIndex: 0, type: 'single_choice', prompt: 'Pick one', options: ['A', 'B'] },
      { questionIndex: 1, type: 'multi_choice', prompt: 'Pick many', options: ['X', 'Y', 'Z'] },
      {
        questionIndex: 2,
        type: 'short_answer',
        prompt: 'Fill blanks',
        fields: [
          { fieldIndex: 0, label: 'Protocol', inputType: 'text' },
          { fieldIndex: 1, label: 'Port', inputType: 'number' }
        ]
      },
      {
        questionIndex: 3,
        type: 'dropdown',
        prompt: 'Choose complexity',
        fields: [
          {
            fieldIndex: 0,
            label: 'Binary search',
            options: [{ index: 0, text: 'O(1)' }, { index: 1, text: 'O(log n)' }]
          }
        ]
      },
      {
        questionIndex: 4,
        type: 'ordering',
        prompt: 'Order steps',
        items: [{ index: 0, text: 'Deploy' }, { index: 1, text: 'Build' }]
      },
      {
        questionIndex: 5,
        type: 'math',
        prompt: 'Derivative of x^2',
        fields: [{ fieldIndex: 0, label: 'Answer', isCustomMathWidget: true }]
      },
      {
        questionIndex: 6,
        type: 'essay',
        prompt: 'Explain bias-variance tradeoff',
        rubricHint: 'Mention underfitting and overfitting',
        wordLimitHint: '200 words'
      },
      {
        questionIndex: 7,
        type: 'discussion',
        prompt: 'Reflect on ethics in AI'
      },
      {
        questionIndex: 8,
        type: 'code_block',
        prompt: 'Write sum function',
        languageHint: 'python',
        starterCode: 'def solve(nums):\n    pass'
      },
      {
        questionIndex: 9,
        type: 'lab',
        prompt: 'Implement gradient descent in notebook',
        languageHint: 'python'
      }
    ];

    const prompt = pb.buildQuizPrompt(questions);
    assert.ok(!prompt.includes('"reasoning"'), 'Default prompt must omit reasoning field');
    assert.ok(prompt.includes('"confidence": <float 0.0-1.0>'), 'Prompt must request optional confidence field');
    assert.ok(prompt.includes('"confidence": optional float between 0.0 and 1.0'), 'Prompt must document optional confidence');
    const promptWithReasoning = pb.buildQuizPrompt(questions, { includeReasoning: true });
    assert.ok(promptWithReasoning.includes('"reasoning": "<1 short sentence>"'), 'Reasoning prompt must include reasoning schema field');
    assert.ok(promptWithReasoning.includes('"confidence": <float 0.0-1.0>'), 'Reasoning prompt must also request confidence');
    for (let i = 0; i < questions.length; i++) {
      assert.ok(prompt.includes(`Question ${i} (type: ${questions[i].type}):`), `Missing header for Q${i}`);
    }
    assert.ok(prompt.includes('Field [1] (label: "Port", type: number)'));
    assert.ok(prompt.includes('[1] O(log n)'));
    assert.ok(prompt.includes('Items to order:'));
    assert.ok(prompt.includes('custom_math_widget'));
    assert.ok(prompt.includes('Rubric: Mention underfitting'));
    assert.ok(prompt.includes('Language: python'));
    assert.ok(prompt.includes('def solve(nums):'));

    // Batch splitting test with small maxCharsPerBatch
    const batches = pb.batchQuestions(questions, 350);
    assert.ok(batches.length >= 2, 'Expected multiple batches for small maxCharsPerBatch');
    const flattened = batches.flat();
    assert.strictEqual(flattened.length, questions.length);
    flattened.forEach((q, idx) => {
      assert.strictEqual(q.questionIndex, idx, `questionIndex ${q.questionIndex} mismatch at ${idx}`);
    });

    // Oversized single question still forms a 1-element batch
    const hugeQ = [{ questionIndex: 42, type: 'essay', prompt: 'x'.repeat(2000) }];
    const hugeBatches = pb.batchQuestions(hugeQ, 200);
    assert.strictEqual(hugeBatches.length, 1);
    assert.strictEqual(hugeBatches[0][0].questionIndex, 42);
  }),

  test('bg/response_parser.js extracts JSON, detects truncation, and normalizes all 7 fields', () => {
    const rp = require(path.join(ROOT, 'bg/response_parser.js'));

    // Raw JSON with backticks inside codeText
    const rawWithBackticks = JSON.stringify({
      answers: [
        { questionIndex: 0, type: 'code_block', codeText: 'const s = "`hello`";\n  return s;' }
      ]
    });
    const parsedDirect = rp.extractJsonFromText(rawWithBackticks);
    assert.strictEqual(parsedDirect.answers[0].codeText, 'const s = "`hello`";\n  return s;');

    // Fenced JSON
    const fenced = '```json\n{"answers":[{"questionIndex":0,"selectedIndices":[2]}]}\n```';
    assert.deepStrictEqual(rp.extractJsonFromText(fenced).answers[0].selectedIndices, [2]);

    // Text-wrapped JSON
    const wrapped = 'Sure, here is your JSON:\n{"answers":[{"questionIndex":1,"selectedIndices":[0,1]}]}\nHope that helps!';
    assert.deepStrictEqual(rp.extractJsonFromText(wrapped).answers[0].selectedIndices, [0, 1]);

    // Truncated JSON detection
    assert.throws(
      () => rp.extractJsonFromText('{"answers": [{"questionIndex": 0, "draftText": "incomplete'),
      /truncated/i
    );

    // Non-JSON detection
    assert.throws(
      () => rp.extractJsonFromText('No JSON here at all'),
      /valid JSON/i
    );

    // Full schema normalization
    const normalized = rp.validateAnswersPayload({
      answers: [
        { questionIndex: -1, selectedIndices: [0] }, // invalid index -> skipped
        { questionIndex: 'bad', selectedIndices: [0] }, // invalid index -> skipped
        {
          questionIndex: 0,
          type: 'short_answer',
          selectedIndices: [1, -2, 'x'],
          fieldValues: [{ fieldIndex: 0, value: 443 }, { fieldIndex: -1, value: 'ignore' }],
          dropdownSelections: [{ fieldIndex: 0, optionIndex: 2, optionText: '  O(log n)  ' }],
          orderedIndices: [2, 0, 1, 'bad'],
          mathAnswer: '  2x + 5  ',
          draftText: '  Essay draft  ',
          codeText: '```python\n    def f():\n        return 1\n```',
          reasoning: '  ' + 'R'.repeat(280) + '  '
        }
      ]
    });

    assert.strictEqual(normalized.length, 1);
    const item = normalized[0];
    assert.strictEqual(item.questionIndex, 0);
    assert.deepStrictEqual(item.selectedIndices, [1]);
    assert.deepStrictEqual(item.fieldValues, [{ fieldIndex: 0, value: '443' }]);
    assert.deepStrictEqual(item.dropdownSelections, [{ fieldIndex: 0, optionIndex: 2, optionText: 'O(log n)' }]);
    assert.deepStrictEqual(item.orderedIndices, [2, 0, 1]);
    assert.strictEqual(item.mathAnswer, '2x + 5');
    assert.strictEqual(item.draftText, 'Essay draft');
    assert.strictEqual(item.codeText, '    def f():\n        return 1');
    assert.strictEqual(item.reasoning.length, 240);
    assert.strictEqual(item.reasoning, 'R'.repeat(240));
    assert.strictEqual(item.confidence, null, 'Omitted confidence must normalize to null');

    const confNormalized = rp.validateAnswersPayload({
      answers: [
        { questionIndex: 0, selectedIndices: [0], confidence: 0.91234 },
        { questionIndex: 1, selectedIndices: [1], confidence: 1.8 },
        { questionIndex: 2, selectedIndices: [0], confidence: -0.25 },
        { questionIndex: 3, selectedIndices: [0], confidence: '0.75' },
        { questionIndex: 4, selectedIndices: [0], confidence: 'not-a-number' },
        { questionIndex: 5, selectedIndices: [0], confidence: true },
        { questionIndex: 6, selectedIndices: [0], confidence: null }
      ]
    });
    assert.strictEqual(confNormalized[0].confidence, 0.9123);
    assert.strictEqual(confNormalized[1].confidence, 1);
    assert.strictEqual(confNormalized[2].confidence, 0);
    assert.strictEqual(confNormalized[3].confidence, 0.75);
    assert.strictEqual(confNormalized[4].confidence, null);
    assert.strictEqual(confNormalized[5].confidence, null);
    assert.strictEqual(confNormalized[6].confidence, null);
  }),

  test('background.js handles selective failover, AbortController timeout, batching, commands, onInstalled (29 keys), FSM lifecycle, confidence gate, dwell, budget cap & optional permissions', async () => {
    // background.js tests: isFailoverEligible, selective failover, AbortController timeout, batching, commands, onInstalled, FSM & IPC
    const defaults = require(path.join(ROOT, 'defaults.js'));
    const storageData = {
      llmProvider: 'gemini',
      geminiApiKey: 'AIzaPrimaryKey123',
      geminiBackupApiKey: 'AIzaBackupKey456',
      geminiModel: 'gemini-3.5-flash-lite',
      requestTimeoutMs: 50,
      maxCharsPerBatch: 180,
      includeReasoning: false
    };
    let onInstalledCb = null;
    let onCommandCb = null;
    let onMessageCb = null;
    let onAlarmCb = null;
    let onTabCreatedCb = null;
    let onTabUpdatedCb = null;
    let onTabRemovedCb = null;
    let onDebuggerDetachCb = null;
    let debuggerCalls = [];
    let debuggerAttachImpl = null;
    let debuggerDetachImpl = null;
    let debuggerSendCommandImpl = null;
    let removedTabIds = [];
    let fetchImpl = null;
    let activeTab = { id: 77, url: 'https://www.coursera.org/learn/ml/exam/123' };
    const tabsById = new Map();
    let tabSendImpl = async () => ({ ok: true });
    let executedScripts = [];
    let executeScriptImpl = null;
    let captureVisibleTabCalls = [];
    let captureVisibleTabImpl = async () => 'data:image/png;base64,iVBORw0KGgo=';
    let mainWorldMonacoValue = '';
    const mainWorldContext = {
      Event: class MockMainWorldEvent {
        constructor(type, opts = {}) {
          this.type = type;
          this.bubbles = Boolean(opts.bubbles);
          this.cancelable = Boolean(opts.cancelable);
        }
      },
      document: {
        querySelectorAll() {
          return [];
        }
      },
      monaco: {
        editor: {
          getEditors() {
            return [];
          },
          getModels() {
            return [{
              getValue() { return mainWorldMonacoValue; },
              setValue(v) { mainWorldMonacoValue = String(v); }
            }];
          }
        }
      }
    };
    mainWorldContext.window = mainWorldContext;
    mainWorldContext.globalThis = mainWorldContext;
    vm.createContext(mainWorldContext);
    let alarmsCreated = [];
    let alarmsCleared = [];
    let permissionRequests = [];
    let permissionGrantResult = true;
    let permissionContainsCalls = [];
    let permissionContainsResult = true;
    let permissionContainsImpl = null;
    const importedBgFiles = [];

    const bgContext = {
      console,
      setTimeout,
      clearTimeout,
      AbortController,
      URL,
      URLSearchParams,
      encodeURIComponent,
      importScripts(...files) {
        for (const f of files) {
          importedBgFiles.push(f);
          const code = readRepoFile(f);
          vm.runInContext(code, bgContext, { filename: f });
        }
      },
      fetch(url, opts) {
        return fetchImpl(url, opts);
      },
      chrome: {
        storage: {
          local: {
            async get(keys) {
              const keyList = typeof keys === 'string'
                ? [keys]
                : (Array.isArray(keys)
                  ? keys
                  : (keys && typeof keys === 'object' ? Object.keys(keys) : Object.keys(storageData)));
              const out = {};
              for (const k of keyList) {
                if (Object.prototype.hasOwnProperty.call(storageData, k)) {
                  out[k] = storageData[k];
                }
              }
              return out;
            },
            async set(obj) {
              Object.assign(storageData, obj);
            }
          }
        },
        tabs: {
          async query() {
            return activeTab ? [activeTab] : [];
          },
          async get(tabId) {
            if (activeTab && activeTab.id === tabId) return activeTab;
            if (tabsById.has(tabId)) return tabsById.get(tabId);
            throw new Error(`Tab ${tabId} not found`);
          },
          async sendMessage(tabId, msg) {
            return tabSendImpl(tabId, msg);
          },
          async captureVisibleTab(windowId, opts) {
            captureVisibleTabCalls.push({ windowId, opts });
            return captureVisibleTabImpl(windowId, opts);
          },
          async remove(tabId) {
            removedTabIds.push(tabId);
            tabsById.delete(tabId);
          },
          onCreated: {
            addListener(cb) {
              onTabCreatedCb = cb;
            }
          },
          onUpdated: {
            addListener(cb) {
              onTabUpdatedCb = cb;
            }
          },
          onRemoved: {
            addListener(cb) {
              onTabRemovedCb = cb;
            }
          }
        },
        alarms: {
          async create(name, info) {
            alarmsCreated.push({ name, info });
          },
          async clear(name) {
            alarmsCleared.push(name);
            return true;
          },
          onAlarm: {
            addListener(cb) {
              onAlarmCb = cb;
            }
          }
        },
        permissions: {
          async contains(opts) {
            permissionContainsCalls.push(opts);
            if (typeof permissionContainsImpl === 'function') {
              return await permissionContainsImpl(opts);
            }
            return Boolean(permissionContainsResult);
          },
          async request(opts) {
            permissionRequests.push(opts);
            if (permissionGrantResult instanceof Error) {
              throw permissionGrantResult;
            }
            return permissionGrantResult;
          }
        },
        scripting: {
          async executeScript(arg) {
            executedScripts.push(arg);
            if (arg && arg.world === 'MAIN') {
              if (Array.isArray(arg.files)) {
                for (const f of arg.files) {
                  vm.runInContext(readRepoFile(f), mainWorldContext, { filename: f });
                }
                return [{ result: undefined }];
              }
              if (typeof arg.func === 'function') {
                const fnSrc = arg.func.toString();
                const argsJson = JSON.stringify(Array.isArray(arg.args) ? arg.args : []);
                const res = vm.runInContext(`(${fnSrc})(...${argsJson})`, mainWorldContext);
                return [{ result: res }];
              }
            }
            if (typeof executeScriptImpl === 'function') {
              return await executeScriptImpl(arg);
            }
            return [{ result: undefined }];
          }
        },
        commands: {
          onCommand: {
            addListener(cb) {
              onCommandCb = cb;
            }
          }
        },
        debugger: {
          async attach(target, version) {
            debuggerCalls.push({ method: 'attach', target, version });
            if (typeof debuggerAttachImpl === 'function') {
              return await debuggerAttachImpl(target, version);
            }
            return undefined;
          },
          async detach(target) {
            debuggerCalls.push({ method: 'detach', target });
            if (typeof debuggerDetachImpl === 'function') {
              return await debuggerDetachImpl(target);
            }
            return undefined;
          },
          async sendCommand(target, method, params) {
            debuggerCalls.push({ method: 'sendCommand', target, command: method, params });
            if (typeof debuggerSendCommandImpl === 'function') {
              return await debuggerSendCommandImpl(target, method, params);
            }
            if (method === 'Page.getLayoutMetrics') {
              return {
                cssLayoutViewport: { clientWidth: 1280, clientHeight: 720 },
                cssVisualViewport: { scale: 1 }
              };
            }
            if (method === 'Page.captureScreenshot') {
              return { data: 'iVBORw0KGgo=' };
            }
            return {};
          },
          onDetach: {
            addListener(cb) {
              onDebuggerDetachCb = cb;
            }
          }
        },
        runtime: {
          lastError: null,
          onInstalled: {
            addListener(cb) {
              onInstalledCb = cb;
            }
          },
          onMessage: {
            addListener(cb) {
              onMessageCb = cb;
            }
          }
        }
      }
    };
    bgContext.globalThis = bgContext;
    bgContext.__CQS_TEST_RETRY_DELAYS_MS__ = [1, 1];
    vm.createContext(bgContext);
    vm.runInContext(readRepoFile('background.js'), bgContext, { filename: 'background.js' });

    function sendBgMessage(msg, sender = null) {
      return new Promise((resolve) => {
        let settled = false;
        const isAsync = onMessageCb(msg, sender, (res) => {
          settled = true;
          resolve(res);
        });
        if (!isAsync && !settled) {
          resolve({ ok: false, error: 'Background listener did not respond asynchronously' });
        }
      });
    }

    // 1. isFailoverEligible checks
    assert.strictEqual(bgContext.isFailoverEligible({ status: 400 }), false);
    assert.strictEqual(bgContext.isFailoverEligible({ status: 404 }), false);
    assert.strictEqual(bgContext.isFailoverEligible(new Error('JSON parse failed')), false);
    for (const s of [429, 401, 403, 500, 502, 503, 504]) {
      assert.strictEqual(bgContext.isFailoverEligible({ status: s }), true, `Expected failover for HTTP ${s}`);
    }
    assert.strictEqual(bgContext.isFailoverEligible({ name: 'AbortError' }), true);

    // 2. HTTP 400 fails fast without calling backup key
    let calledUrls = [];
    fetchImpl = async (url) => {
      calledUrls.push(url);
      return { ok: false, status: 400, async text() { return 'Bad Request'; } };
    };
    await assert.rejects(
      () => bgContext.callGeminiWithFailover(['AIzaPrimaryKey123', 'AIzaBackupKey456'], 'gemini-3.5-flash-lite', 'prompt', 500),
      /400/
    );
    assert.strictEqual(calledUrls.length, 1, 'HTTP 400 must NOT fail over to backup key');

    // 3. HTTP 429 fails over to backup key and succeeds
    calledUrls = [];
    fetchImpl = async (url) => {
      calledUrls.push(url);
      if (url.includes('AIzaPrimaryKey123')) {
        return { ok: false, status: 429, async text() { return 'Rate limited'; } };
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [{ content: { parts: [{ text: '{"answers":[{"questionIndex":0,"selectedIndices":[1]}]}' }] } }]
          };
        }
      };
    };
    const failoverRes = await bgContext.callGeminiWithFailover(
      ['AIzaPrimaryKey123', 'AIzaBackupKey456'],
      'gemini-3.5-flash-lite',
      'prompt',
      500
    );
    assert.strictEqual(calledUrls.filter((u) => u.includes('AIzaPrimaryKey123')).length, 3, 'Primary key should retry 3 times on HTTP 429');
    assert.strictEqual(calledUrls.filter((u) => u.includes('AIzaBackupKey456')).length, 1, 'HTTP 429 should fail over to backup key');
    assert.deepStrictEqual(Array.from(failoverRes.answers[0].selectedIndices), [1]);

    // 4. fetchWithTimeout aborts hung request
    fetchImpl = (_url, opts) =>
      new Promise((_resolve, reject) => {
        opts.signal.addEventListener('abort', () => {
          const e = new Error('Aborted');
          e.name = 'AbortError';
          reject(e);
        });
      });
    await assert.rejects(
      () => bgContext.fetchWithTimeout('https://example.com', {}, 30),
      (err) => err.name === 'AbortError' && /timed out/i.test(err.message)
    );

    // 5. solveQuestions multi-batch execution & deduplication
    let batchCallCount = 0;
    fetchImpl = async () => {
      const idx = batchCallCount++;
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [
              {
                content: {
                  parts: [
                    { text: JSON.stringify({ answers: [{ questionIndex: idx, selectedIndices: [0] }] }) }
                  ]
                }
              }
            ]
          };
        }
      };
    };
    const solved = await bgContext.solveQuestions([
      { questionIndex: 0, type: 'single_choice', prompt: 'Q0 ' + 'a'.repeat(80), options: ['A', 'B'] },
      { questionIndex: 1, type: 'single_choice', prompt: 'Q1 ' + 'b'.repeat(80), options: ['C', 'D'] }
    ]);
    assert.strictEqual(solved.batchCount, 2);
    assert.strictEqual(solved.answers.length, 2);
    assert.strictEqual(solved.answers[0].questionIndex, 0);
    assert.strictEqual(solved.answers[1].questionIndex, 1);

    // 6. onInstalled preserves existing keys & explicit false booleans while seeding all 29 missing keys
    storageData.geminiApiKey = 'AIzaKeepMe';
    storageData.automateReadings = false;
    storageData.enablePlaybackFallback16x = false;
    delete storageData.requestTimeoutMs;
    delete storageData.autoAdvanceDelayMs;
    delete storageData.automateVideosAudio;
    await onInstalledCb();
    for (const key of Object.keys(defaults.DEFAULT_SETTINGS)) {
      assert.ok(Object.prototype.hasOwnProperty.call(storageData, key), `onInstalled must seed missing key: ${key}`);
    }
    assert.strictEqual(storageData.geminiApiKey, 'AIzaKeepMe');
    assert.strictEqual(storageData.automateReadings, false, 'Explicit false boolean must be preserved');
    assert.strictEqual(storageData.enablePlaybackFallback16x, false, 'Explicit false v5.0 boolean must be preserved');
    assert.strictEqual(storageData.includeReasoning, false);
    assert.strictEqual(storageData.requestTimeoutMs, 30000);
    assert.strictEqual(storageData.autoAdvanceDelayMs, 2000);
    assert.strictEqual(storageData.automateVideosAudio, true);
    assert.strictEqual(storageData.pauseOnAssignments, false);
    assert.strictEqual(storageData.autopilotMode, 'copilot');
    assert.strictEqual(storageData.minItemDelayMs, 2500);
    assert.strictEqual(storageData.maxItemDelayMs, 6000);
    assert.strictEqual(storageData.maxApiCallsPerRun, 60);

    // 7. manifest.json v5.0.0 contract + chrome.commands.onCommand 8-file fallback
    const manifest = JSON.parse(readRepoFile('manifest.json'));
    const expectedContentScripts = CONTENT_SCRIPT_FILES.slice();
    assert.strictEqual(manifest.version, '5.0.0');
    assert.deepStrictEqual(manifest.content_scripts[0].js, expectedContentScripts);
    assert.deepStrictEqual(manifest.permissions, ['activeTab', 'storage', 'scripting', 'tabs', 'alarms', 'debugger']);
    assert.deepStrictEqual(manifest.optional_host_permissions, ['https://*/*']);
    assert.strictEqual(manifest.web_accessible_resources, undefined);

    assert.strictEqual(typeof onCommandCb, 'function');
    assert.strictEqual(bgContext.isCourseraUrl('https://www.coursera.org/learn/ml'), true);
    assert.strictEqual(bgContext.isCourseraUrl('http://www.coursera.org/learn/ml'), false);
    assert.strictEqual(bgContext.isCourseraUrl('https://evil.com/?coursera.org'), false);

    let tabSendCalls = 0;
    tabSendImpl = async () => {
      tabSendCalls++;
      return { ok: true };
    };
    activeTab = { id: 77, url: 'https://evil.com/quiz' };
    await onCommandCb('solve-current-quiz');
    assert.strictEqual(tabSendCalls, 0, 'Non-Coursera tab must be ignored cleanly');

    activeTab = { id: 77, url: 'https://www.coursera.org/learn/ml/exam/123' };
    await onCommandCb('unrelated-command');
    assert.strictEqual(tabSendCalls, 0, 'Unrelated commands must be ignored');

    let attempt = 0;
    const sentCmdMsgs = [];
    tabSendImpl = async (tabId, msg) => {
      attempt++;
      sentCmdMsgs.push({ tabId, msg });
      if (attempt === 1) throw new Error('Receiving end does not exist');
      return { ok: true };
    };
    await onCommandCb('solve-current-quiz');
    assert.strictEqual(executedScripts.length, 1);
    assert.strictEqual(executedScripts[0].target.tabId, 77);
    assert.deepStrictEqual(
      Array.from(executedScripts[0].files),
      expectedContentScripts
    );
    assert.strictEqual(sentCmdMsgs.length, 2);
    assert.strictEqual(sentCmdMsgs[1].tabId, 77);
    assert.strictEqual(sentCmdMsgs[1].msg.type, 'SOLVE_CURRENT_QUIZ');

    // 8. solveQuestions passes includeReasoning when enabled
    storageData.includeReasoning = true;
    let capturedPromptText = '';
    fetchImpl = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      capturedPromptText = body.contents[0].parts[0].text;
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [
              {
                content: {
                  parts: [
                    { text: JSON.stringify({ answers: [{ questionIndex: 0, selectedIndices: [0], reasoning: '  Because A is right.  ' }] }) }
                  ]
                }
              }
            ]
          };
        }
      };
    };
    const reasoned = await bgContext.solveQuestions([
      { questionIndex: 0, type: 'single_choice', prompt: 'Q0', options: ['A', 'B'] }
    ]);
    assert.ok(capturedPromptText.includes('"reasoning": "<1 short sentence>"'));
    assert.strictEqual(reasoned.answers[0].reasoning, 'Because A is right.');

    // 9. bg/autopilot_fsm.js unit checks & background.js Autopilot IPC lifecycle
    const fsm = bgContext.CQS_BG.autopilotFsm;
    assert.ok(fsm, 'bg/autopilot_fsm.js must be loaded into background context');
    assert.strictEqual(typeof onAlarmCb, 'function');
    assert.strictEqual(typeof onTabRemovedCb, 'function');

    // 9a. evaluateConfidenceGate() unit tests
    const gatePass = fsm.evaluateConfidenceGate(
      [
        { questionIndex: 0, selectedIndices: [0], confidence: 0.9 },
        { questionIndex: 1, selectedIndices: [1], confidence: 0.85 }
      ],
      2,
      { minConfidenceToSubmit: 0.85 }
    );
    assert.strictEqual(gatePass.pass, true);
    assert.strictEqual(gatePass.answeredCount, 2);
    assert.strictEqual(gatePass.avgConfidence, 0.875);

    const gateLow = fsm.evaluateConfidenceGate(
      [
        { questionIndex: 0, selectedIndices: [0], confidence: 0.7 },
        { questionIndex: 1, selectedIndices: [1], confidence: 0.8 }
      ],
      2,
      { minConfidenceToSubmit: 0.85 }
    );
    assert.strictEqual(gateLow.pass, false);
    assert.ok(gateLow.reason.includes('below threshold'));

    const gateMissing = fsm.evaluateConfidenceGate(
      [
        { questionIndex: 0, selectedIndices: [0], confidence: 0.95 },
        { questionIndex: 1, selectedIndices: [1], confidence: null }
      ],
      2,
      { minConfidenceToSubmit: 0.85 }
    );
    assert.strictEqual(gateMissing.pass, true, 'Omitted optional confidence on 100%-answered quiz must pass');
    assert.strictEqual(gateMissing.answeredCount, 2);

    const gateAllOmitted = fsm.evaluateConfidenceGate(
      [
        { questionIndex: 0, selectedIndices: [0] },
        { questionIndex: 1, selectedIndices: [1] }
      ],
      2,
      { minConfidenceToSubmit: 0.85 }
    );
    assert.strictEqual(gateAllOmitted.pass, true);
    assert.strictEqual(gateAllOmitted.answeredCount, 2);

    const gateOneLow = fsm.evaluateConfidenceGate(
      [
        { questionIndex: 0, selectedIndices: [0], confidence: 0.99 },
        { questionIndex: 1, selectedIndices: [1], confidence: 0.7 }
      ],
      2,
      { minConfidenceToSubmit: 0.85 }
    );
    assert.strictEqual(gateOneLow.pass, false, 'Any explicit confidence below threshold must still fail strictly');
    assert.ok(gateOneLow.reason.includes('below threshold'));

    const gateSkipped = fsm.evaluateConfidenceGate(
      [
        { questionIndex: 0, selectedIndices: [0], confidence: 0.95 },
        { questionIndex: 1, selectedIndices: [], confidence: 0.95 }
      ],
      2,
      { minConfidenceToSubmit: 0.85 }
    );
    assert.strictEqual(gateSkipped.pass, false);
    assert.strictEqual(gateSkipped.answeredCount, 1);

    // 9b. getRemainingDwellMs() unit tests
    const fixedNow = 100000;
    assert.strictEqual(
      fsm.getRemainingDwellMs({ itemEnteredAt: fixedNow - 5000 }, { minQuizDwellSec: 25 }, fixedNow),
      20000
    );
    assert.strictEqual(
      fsm.getRemainingDwellMs({ itemEnteredAt: fixedNow - 30000 }, { minQuizDwellSec: 25 }, fixedNow),
      0
    );
    assert.strictEqual(
      fsm.getRemainingDwellMs({ itemEnteredAt: fixedNow - 1000 }, { minQuizDwellSec: 0 }, fixedNow),
      0
    );

    // 9c. START_AUTOPILOT -> GET_AUTOPILOT_STATE -> FSM_STEP_REPORT -> GET_EXECUTION_LOGS (200-entry ring buffer) -> STOP_AUTOPILOT
    alarmsCreated = [];
    alarmsCleared = [];
    const tabMsgs = [];
    tabSendImpl = async (tabId, msg) => {
      tabMsgs.push({ tabId, msg });
      return { ok: true };
    };
    storageData.autopilotMode = 'full_autopilot';
    storageData.autoSubmitQuizzes = true;
    storageData.minConfidenceToSubmit = 0.85;

    const startAutopilotRes = await sendBgMessage({
      type: 'START_AUTOPILOT',
      mode: 'full_autopilot',
      tabId: 77
    });
    assert.strictEqual(startAutopilotRes.ok, true);
    assert.strictEqual(startAutopilotRes.session.state, 'INSPECTING');
    assert.strictEqual(startAutopilotRes.session.mode, 'full_autopilot');
    assert.ok(alarmsCreated.some((a) => a.name === 'cqs-autopilot-heartbeat'));
    assert.ok(tabMsgs.some((m) => m.tabId === 77 && m.msg.type === 'SET_AUTO_ADVANCE' && m.msg.enabled === true));

    const getStateRes = await sendBgMessage({ type: 'GET_AUTOPILOT_STATE', tabId: 77 });
    assert.strictEqual(getStateRes.ok, true);
    assert.strictEqual(getStateRes.session.parentTabId, 77);
    assert.strictEqual(getStateRes.session.state, 'INSPECTING');

    const stepLanding = await sendBgMessage({
      type: 'FSM_STEP_REPORT',
      tabId: 77,
      report: {
        event: 'QUIZ_LANDING',
        itemType: 'quiz_or_assignment',
        url: 'https://www.coursera.org/learn/ml/exam/123',
        hasEntryButton: true
      }
    });
    assert.strictEqual(stepLanding.ok, true);
    assert.strictEqual(stepLanding.nextAction, 'ENTER_QUIZ');
    assert.strictEqual(stepLanding.session.state, 'ENTERING_ITEM');

    const stepAttempt = await sendBgMessage({
      type: 'FSM_STEP_REPORT',
      tabId: 77,
      report: {
        event: 'QUIZ_ATTEMPT',
        itemType: 'quiz_or_assignment',
        url: 'https://www.coursera.org/learn/ml/exam/123/attempt',
        hasQuizQuestions: true
      }
    });
    assert.strictEqual(stepAttempt.ok, true);
    assert.strictEqual(stepAttempt.nextAction, 'SOLVE_QUIZ');
    assert.strictEqual(stepAttempt.session.state, 'SOLVING');

    const stepSolved = await sendBgMessage({
      type: 'FSM_STEP_REPORT',
      tabId: 77,
      report: {
        event: 'QUIZ_SOLVED',
        itemType: 'quiz_or_assignment',
        url: 'https://www.coursera.org/learn/ml/exam/123/attempt',
        totalQuestions: 1,
        skipped: 0,
        draftCount: 0,
        answers: [{ questionIndex: 0, selectedIndices: [1], confidence: 0.92 }]
      }
    });
    assert.strictEqual(stepSolved.ok, true);
    assert.strictEqual(stepSolved.nextAction, 'WAIT_DWELL_AND_SUBMIT');
    assert.strictEqual(stepSolved.session.state, 'SUBMITTING');

    const stepSubmitted = await sendBgMessage({
      type: 'FSM_STEP_REPORT',
      tabId: 77,
      report: {
        event: 'QUIZ_SUBMITTED',
        itemType: 'quiz_or_assignment',
        url: 'https://www.coursera.org/learn/ml/exam/123/attempt'
      }
    });
    assert.strictEqual(stepSubmitted.ok, true);
    assert.strictEqual(stepSubmitted.nextAction, 'CHECK_RESULT_OR_RETRY');
    assert.strictEqual(stepSubmitted.session.state, 'POST_RESULT');

    const stepResult = await sendBgMessage({
      type: 'FSM_STEP_REPORT',
      tabId: 77,
      report: {
        event: 'QUIZ_RESULT',
        itemType: 'quiz_or_assignment',
        url: 'https://www.coursera.org/learn/ml/exam/123/result',
        quizPassed: true
      }
    });
    assert.strictEqual(stepResult.ok, true);
    assert.strictEqual(stepResult.nextAction, 'ADVANCE_NEXT');
    assert.strictEqual(stepResult.session.state, 'ADVANCING');

    // Ring buffer cap check: 230 appended logs must cap at MAX_LOGS (200)
    const ringSession = await fsm.getSession(77);
    for (let i = 0; i < 230; i++) {
      fsm.appendLog(ringSession, 'info', `ring-entry-${i}`);
    }
    await fsm.saveSession(ringSession);
    const logsRes = await sendBgMessage({ type: 'GET_EXECUTION_LOGS', tabId: 77 });
    assert.strictEqual(logsRes.ok, true);
    assert.strictEqual(logsRes.logs.length, 200, 'Execution logs must be capped at 200 entries');
    assert.strictEqual(logsRes.logs[0].message, 'ring-entry-30');
    assert.strictEqual(logsRes.logs[199].message, 'ring-entry-229');

    const stopRes = await sendBgMessage({ type: 'STOP_AUTOPILOT', tabId: 77, reason: 'Manual pause' });
    assert.strictEqual(stopRes.ok, true);
    assert.strictEqual(stopRes.session.state, 'PAUSED');
    assert.ok(alarmsCleared.includes('cqs-autopilot-heartbeat'));
    assert.ok(tabMsgs.some((m) => m.tabId === 77 && m.msg.type === 'SET_AUTO_ADVANCE' && m.msg.enabled === false));

    // 9d. maxApiCallsPerRun budget cap halts further LLM calls and pauses session
    storageData.maxApiCallsPerRun = 10;
    storageData.maxCharsPerBatch = 180;
    await sendBgMessage({ type: 'START_AUTOPILOT', mode: 'full_autopilot', tabId: 77 });
    const budgetSess = await fsm.getSession(77);
    budgetSess.apiCallsUsed = 9;
    await fsm.saveSession(budgetSess);

    let budgetFetchCalls = 0;
    fetchImpl = async () => {
      budgetFetchCalls++;
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [{
              content: {
                parts: [{ text: JSON.stringify({ answers: [{ questionIndex: 0, selectedIndices: [0], confidence: 0.95 }] }) }]
              }
            }]
          };
        }
      };
    };
    await assert.rejects(
      () => bgContext.solveQuestions([
        { questionIndex: 0, type: 'single_choice', prompt: 'Q0 ' + 'a'.repeat(80), options: ['A', 'B'] },
        { questionIndex: 1, type: 'single_choice', prompt: 'Q1 ' + 'b'.repeat(80), options: ['C', 'D'] }
      ], 77),
      /budget/i
    );
    assert.strictEqual(budgetFetchCalls, 1, 'Second batch must halt before calling fetch when budget exceeded');
    const pausedBudgetSess = await fsm.getSession(77);
    assert.strictEqual(pausedBudgetSess.state, 'PAUSED');

    // Re-activating session at limit (>= maxApiCallsPerRun) halts immediately with 0 fetch calls
    pausedBudgetSess.state = 'SOLVING';
    pausedBudgetSess.apiCallsUsed = 10;
    await fsm.saveSession(pausedBudgetSess);
    budgetFetchCalls = 0;
    await assert.rejects(
      () => bgContext.solveQuestions([
        { questionIndex: 0, type: 'single_choice', prompt: 'Q0', options: ['A', 'B'] }
      ], 77),
      /budget/i
    );
    assert.strictEqual(budgetFetchCalls, 0, 'Already-exhausted budget must make 0 LLM fetch calls');
    assert.strictEqual((await fsm.getSession(77)).state, 'PAUSED');

    // 9e. REQUEST_OPTIONAL_PERMISSIONS IPC handler
    permissionRequests = [];
    permissionGrantResult = true;
    const permGrantRes = await sendBgMessage({
      type: 'REQUEST_OPTIONAL_PERMISSIONS',
      origins: ['https://*.lti.example.com/*']
    });
    assert.strictEqual(permGrantRes.ok, true);
    assert.strictEqual(permGrantRes.granted, true);
    assert.deepStrictEqual(Array.from(permissionRequests[0].origins), ['https://*.lti.example.com/*']);

    permissionGrantResult = false;
    const permDenyRes = await sendBgMessage({ type: 'REQUEST_OPTIONAL_PERMISSIONS' });
    assert.strictEqual(permDenyRes.ok, true);
    assert.strictEqual(permDenyRes.granted, false);
    assert.deepStrictEqual(Array.from(permissionRequests[1].origins), ['https://*/*']);

    // 9f. GENERATE_AGENT_COMPLETION plain text, expectJson: true, Gemini selective failover & maxApiCallsPerRun budget cap
    storageData.llmProvider = 'gemini';
    storageData.geminiApiKey = 'AIzaPrimaryKey123';
    storageData.geminiBackupApiKey = 'AIzaBackupKey456';
    storageData.geminiModel = 'gemini-3.5-flash-lite';
    storageData.maxApiCallsPerRun = 60;

    // Plain text completion
    let capturedAgentBody = null;
    fetchImpl = async (_url, opts) => {
      capturedAgentBody = JSON.parse(opts.body);
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [{ content: { parts: [{ text: 'Thoughtful coach reply.' }] } }]
          };
        }
      };
    };
    const agentTextRes = await sendBgMessage({
      type: 'GENERATE_AGENT_COMPLETION',
      systemPrompt: 'Act as a student.',
      userPrompt: 'Respond to the coach.',
      expectJson: false,
      maxTokens: 250
    });
    assert.strictEqual(agentTextRes.ok, true);
    assert.strictEqual(agentTextRes.text, 'Thoughtful coach reply.');
    assert.strictEqual(agentTextRes.parsed, null);
    assert.strictEqual(agentTextRes.provider, 'gemini');
    assert.strictEqual(agentTextRes.model, 'gemini-3.5-flash-lite');
    assert.strictEqual(capturedAgentBody.systemInstruction.parts[0].text, 'Act as a student.');
    assert.strictEqual(capturedAgentBody.generationConfig.maxOutputTokens, 250);
    assert.strictEqual(capturedAgentBody.generationConfig.responseMimeType, undefined);

    // JSON completion + Gemini 429 failover to backup key
    const agentFailoverUrls = [];
    fetchImpl = async (url, opts) => {
      agentFailoverUrls.push(url);
      capturedAgentBody = JSON.parse(opts.body);
      if (url.includes('AIzaPrimaryKey123')) {
        return { ok: false, status: 429, async text() { return 'Rate limit'; } };
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [{ content: { parts: [{ text: '```json\n{"status":"ready","score":5}\n```' }] } }]
          };
        }
      };
    };
    const agentJsonRes = await sendBgMessage({
      type: 'GENERATE_AGENT_COMPLETION',
      userPrompt: 'Return structured JSON.',
      expectJson: true
    });
    assert.strictEqual(agentFailoverUrls.filter((u) => u.includes('AIzaPrimaryKey123')).length, 3, 'Primary key should retry 3 times on HTTP 429');
    assert.strictEqual(agentFailoverUrls.filter((u) => u.includes('AIzaBackupKey456')).length, 1, 'GENERATE_AGENT_COMPLETION must fail over to backup key on HTTP 429');
    assert.strictEqual(capturedAgentBody.generationConfig.responseMimeType, 'application/json');
    assert.strictEqual(agentJsonRes.ok, true);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(agentJsonRes.parsed)), { status: 'ready', score: 5 });
    assert.strictEqual(agentJsonRes.provider, 'gemini');
    assert.strictEqual(agentJsonRes.model, 'gemini-3.5-flash-lite');

    // Gemini HTTP 400 must fail fast without calling backup key
    const agentFastFailUrls = [];
    fetchImpl = async (url) => {
      agentFastFailUrls.push(url);
      return { ok: false, status: 400, async text() { return 'Invalid prompt'; } };
    };
    const agentBadReqRes = await sendBgMessage({
      type: 'GENERATE_AGENT_COMPLETION',
      userPrompt: 'Bad request test'
    });
    assert.strictEqual(agentBadReqRes.ok, false);
    assert.strictEqual(agentFastFailUrls.length, 1, 'HTTP 400 must NOT fail over to backup key');

    // Budget enforcement on active FSM session: blocks once maxApiCallsPerRun is reached
    storageData.maxApiCallsPerRun = 10;
    await sendBgMessage({ type: 'START_AUTOPILOT', mode: 'full_autopilot', tabId: 77 });
    const agentSess = await fsm.getSession(77);
    agentSess.apiCallsUsed = 10;
    await fsm.saveSession(agentSess);

    let agentBudgetFetchCalls = 0;
    fetchImpl = async () => {
      agentBudgetFetchCalls++;
      return { ok: true, status: 200, async json() { return {}; } };
    };
    const agentBudgetRes = await sendBgMessage({
      type: 'GENERATE_AGENT_COMPLETION',
      userPrompt: 'Should be blocked by budget.',
      tabId: 77
    });
    assert.strictEqual(agentBudgetRes.ok, false);
    assert.strictEqual(agentBudgetRes.budgetExceeded, true);
    assert.strictEqual(agentBudgetFetchCalls, 0, 'Budget-exhausted GENERATE_AGENT_COMPLETION must make 0 fetch calls');
    assert.strictEqual((await fsm.getSession(77)).state, 'PAUSED');

    // 9g. INJECT_MAIN_WORLD_EDITOR: validates HTTPS Coursera URL, loads main_world_bridge.js in MAIN world & rejects non-Coursera
    executedScripts = [];
    mainWorldMonacoValue = '';
    activeTab = { id: 77, url: 'https://www.coursera.org/learn/ml/programming/lab1' };
    const mwOkRes = await sendBgMessage(
      {
        type: 'INJECT_MAIN_WORLD_EDITOR',
        editorType: 'monaco',
        codeOrText: 'def solve():\n    return 42\n'
      },
      { tab: { id: 77, url: 'https://www.coursera.org/learn/ml/programming/lab1' } }
    );
    assert.strictEqual(mwOkRes.ok, true);
    assert.strictEqual(mwOkRes.injected, true);
    assert.strictEqual(mwOkRes.editorType, 'monaco');
    assert.strictEqual(mwOkRes.method, 'monaco.model.setValue');
    assert.strictEqual(mainWorldMonacoValue, 'def solve():\n    return 42\n');
    assert.strictEqual(executedScripts.length, 2);
    assert.strictEqual(executedScripts[0].world, 'MAIN');
    assert.deepStrictEqual(Array.from(executedScripts[0].files), ['content/main_world_bridge.js']);
    assert.strictEqual(executedScripts[1].world, 'MAIN');
    assert.strictEqual(typeof executedScripts[1].func, 'function');

    executedScripts = [];
    const mwEvilRes = await sendBgMessage(
      {
        type: 'INJECT_MAIN_WORLD_EDITOR',
        editorType: 'monaco',
        codeOrText: 'bad()'
      },
      { tab: { id: 77, url: 'https://evil.example.com/coursera.org' } }
    );
    assert.strictEqual(mwEvilRes.ok, false);
    assert.strictEqual(mwEvilRes.injected, false);
    assert.ok(/coursera/i.test(mwEvilRes.error || ''));
    assert.strictEqual(executedScripts.length, 0, 'Non-Coursera URL must never call executeScript');

    executedScripts = [];
    const mwHttpRes = await sendBgMessage(
      {
        type: 'INJECT_MAIN_WORLD_EDITOR',
        editorType: 'monaco',
        codeOrText: 'bad()'
      },
      { tab: { id: 77, url: 'http://www.coursera.org/learn/ml/programming/lab1' } }
    );
    assert.strictEqual(mwHttpRes.ok, false);
    assert.strictEqual(mwHttpRes.injected, false);
    assert.strictEqual(executedScripts.length, 0, 'Non-HTTPS Coursera URL must never call executeScript');

    // 9h. SOLVE_QUESTIONS Gemini Vision fallback (captureVisibleTab + inline_data, error fallback & Groq skip)
    await sendBgMessage({ type: 'STOP_AUTOPILOT', tabId: 77, reason: 'Reset for vision tests' });
    storageData.llmProvider = 'gemini';
    storageData.geminiApiKey = 'AIzaPrimaryKey123';
    storageData.geminiModel = 'gemini-3.5-flash-lite';
    storageData.maxCharsPerBatch = 14000;
    storageData.maxApiCallsPerRun = 60;
    captureVisibleTabCalls = [];
    captureVisibleTabImpl = async () => 'data:image/png;base64,iVBORw0KGgo=';

    let capturedVisionBody = null;
    fetchImpl = async (_url, opts) => {
      capturedVisionBody = JSON.parse(opts.body);
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [{
              content: {
                parts: [{ text: JSON.stringify({ answers: [{ questionIndex: 0, selectedIndices: [1] }] }) }]
              }
            }]
          };
        }
      };
    };

    const visionRes = await sendBgMessage(
      {
        type: 'SOLVE_QUESTIONS',
        questions: [
          { questionIndex: 0, type: 'single_choice', prompt: 'Inspect chart', options: ['10', '20'], hasVisualMedia: true }
        ]
      },
      { tab: { id: 77, windowId: 11, url: 'https://www.coursera.org/learn/ml/exam/123' } }
    );
    assert.strictEqual(visionRes.ok, true, visionRes.error || 'SOLVE_QUESTIONS vision check failed');
    assert.strictEqual(captureVisibleTabCalls.length, 1);
    assert.strictEqual(captureVisibleTabCalls[0].windowId, 11);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(captureVisibleTabCalls[0].opts)), { format: 'png' });
    const visionParts = capturedVisionBody.contents[0].parts;
    assert.ok(visionParts[0].text.includes('[Visual Media Attached]'));
    assert.deepStrictEqual(
      JSON.parse(JSON.stringify(visionParts[1])),
      { inline_data: { mime_type: 'image/png', data: 'iVBORw0KGgo=' } }
    );

    // Graceful text-only fallback if captureVisibleTab throws
    captureVisibleTabCalls = [];
    captureVisibleTabImpl = async () => {
      throw new Error('Tabs permission denied');
    };
    capturedVisionBody = null;
    const visionFallbackRes = await sendBgMessage(
      {
        type: 'SOLVE_QUESTIONS',
        questions: [
          { questionIndex: 0, type: 'single_choice', prompt: 'Inspect diagram', options: ['A', 'B'], hasVisualMedia: true }
        ]
      },
      { tab: { id: 77, windowId: 11, url: 'https://www.coursera.org/learn/ml/exam/123' } }
    );
    assert.strictEqual(visionFallbackRes.ok, true);
    assert.strictEqual(captureVisibleTabCalls.length, 1);
    assert.strictEqual(capturedVisionBody.contents[0].parts.length, 1, 'Failed screenshot capture must fall back to text-only');

    // Groq provider must skip captureVisibleTab and proceed text-only
    storageData.llmProvider = 'groq';
    storageData.groqApiKey = 'gsk_TestGroqVisionSkip123';
    storageData.groqModel = 'openai/gpt-oss-20b';
    captureVisibleTabCalls = [];
    captureVisibleTabImpl = async () => 'data:image/png;base64,iVBORw0KGgo=';
    let capturedGroqUrl = '';
    fetchImpl = async (url) => {
      capturedGroqUrl = url;
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            choices: [{ message: { content: JSON.stringify({ answers: [{ questionIndex: 0, selectedIndices: [0] }] }) } }]
          };
        }
      };
    };
    const groqVisionSkipRes = await sendBgMessage(
      {
        type: 'SOLVE_QUESTIONS',
        questions: [
          { questionIndex: 0, type: 'single_choice', prompt: 'Inspect plot', options: ['X', 'Y'], hasVisualMedia: true }
        ]
      },
      { tab: { id: 77, windowId: 11, url: 'https://www.coursera.org/learn/ml/exam/123' } }
    );
    assert.strictEqual(groqVisionSkipRes.ok, true);
    assert.ok(capturedGroqUrl.includes('groq.com'));
    assert.strictEqual(captureVisibleTabCalls.length, 0, 'Groq provider must NOT call captureVisibleTab');

    // 9i. bg/jupyter_solver.js, bg/cdp_controller.js & bg/computer_use_agent.js load check & Child-Tab Lifecycle
    assert.deepStrictEqual(
      importedBgFiles,
      [
        'defaults.js',
        'bg/prompt_builder.js',
        'bg/response_parser.js',
        'bg/autopilot_fsm.js',
        'bg/jupyter_solver.js',
        'bg/cdp_controller.js',
        'bg/computer_use_agent.js'
      ],
      'background.js must importScripts all 7 background modules including bg/cdp_controller.js and bg/computer_use_agent.js'
    );
    assert.ok(
      bgContext.CQS_BG.cdpController && typeof bgContext.CQS_BG.cdpController.dragAndDrop === 'function',
      'bg/cdp_controller.js must be loaded into background context'
    );
    assert.ok(
      bgContext.CQS_BG.computerUseAgent && typeof bgContext.CQS_BG.computerUseAgent.runTask === 'function',
      'bg/computer_use_agent.js must be loaded into background context'
    );
    assert.ok(
      bgContext.CQS_BG.jupyterSolver && typeof bgContext.CQS_BG.jupyterSolver.solveNotebook === 'function',
      'bg/jupyter_solver.js must be loaded into background context'
    );
    assert.strictEqual(typeof onTabCreatedCb, 'function');
    assert.strictEqual(typeof onTabUpdatedCb, 'function');

    tabSendImpl = async () => ({ ok: true });
    alarmsCleared = [];
    const childStartRes = await sendBgMessage({
      type: 'START_AUTOPILOT',
      mode: 'full_autopilot',
      tabId: 77
    });
    assert.strictEqual(childStartRes.ok, true);
    assert.strictEqual(childStartRes.session.childTabId, null);

    // onCreated binds childTabId on matching openerTabId
    await onTabCreatedCb({
      id: 88,
      openerTabId: 77,
      pendingUrl: 'https://abc.labs.coursera.org/notebooks/work/W1.ipynb'
    });
    const sessAfterCreate = await fsm.getSession(77);
    assert.strictEqual(sessAfterCreate.childTabId, 88);
    assert.strictEqual(storageData.cqsAutopilotSessions['77'].childTabId, 88);

    // Closing child tab clears childTabId without deleting parent session
    await onTabRemovedCb(88);
    const sessAfterChildClose = await fsm.getSession(77);
    assert.ok(sessAfterChildClose, 'Closing child tab must NOT delete parent session');
    assert.strictEqual(sessAfterChildClose.childTabId, null);

    // onUpdated binds childTabId when openerTabId matches and session.childTabId is null
    await onTabUpdatedCb(
      89,
      { url: 'https://xyz.coursera-apps.org/lab/tree/assign.ipynb', status: 'complete' },
      { id: 89, openerTabId: 77, url: 'https://xyz.coursera-apps.org/lab/tree/assign.ipynb' }
    );
    const sessAfterUpdate = await fsm.getSession(77);
    assert.strictEqual(sessAfterUpdate.childTabId, 89);
    assert.ok(sessAfterUpdate.logs.some((l) => l.message.includes('Child tab 89 URL:')));

    await onTabRemovedCb(89);
    const sessAfterChild89Close = await fsm.getSession(77);
    assert.ok(sessAfterChild89Close);
    assert.strictEqual(sessAfterChild89Close.childTabId, null);

    // 9j. RUN_JUPYTER_SOLVER IPC: permission check & valid JupyterLab tab execution + parent close cleanup
    await onTabCreatedCb({
      id: 88,
      openerTabId: 77,
      url: 'https://abc.labs.coursera.org/notebooks/work/W1.ipynb?token=abc'
    });
    tabsById.set(88, { id: 88, url: 'https://abc.labs.coursera.org/notebooks/work/W1.ipynb?token=abc' });

    permissionContainsCalls = [];
    permissionContainsResult = false;
    const jupyterPermDeniedRes = await sendBgMessage(
      { type: 'RUN_JUPYTER_SOLVER' },
      { tab: { id: 77, url: 'https://www.coursera.org/learn/ml/ungradedLti/1' } }
    );
    assert.strictEqual(jupyterPermDeniedRes.ok, false);
    assert.strictEqual(jupyterPermDeniedRes.permissionRequired, true);
    assert.strictEqual(jupyterPermDeniedRes.origin, 'https://abc.labs.coursera.org');
    assert.ok(
      permissionContainsCalls.some((c) => Array.isArray(c.origins) && c.origins[0] === 'https://abc.labs.coursera.org/*')
    );

    permissionContainsResult = true;
    storageData.llmProvider = 'gemini';
    storageData.geminiApiKey = 'AIzaPrimaryKey123';
    storageData.geminiModel = 'gemini-3.5-flash-lite';
    storageData.automateLabsAndLti = false;
    storageData.autoSubmitQuizzes = false;
    storageData.maxApiCallsPerRun = 60;

    fetchImpl = async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          candidates: [{
            content: {
              parts: [{ text: JSON.stringify({ cells: [{ cellIndex: 1, code: 'def add(a, b):\n    return a + b' }] }) }]
            }
          }]
        };
      }
    });

    const sampleIpcNotebook = {
      metadata: { kernelspec: { name: 'python3' } },
      cells: [
        { cell_type: 'markdown', source: 'Implement add(a, b).' },
        { cell_type: 'code', source: 'def add(a, b):\n    # YOUR CODE HERE\n    raise NotImplementedError()\n' },
        { cell_type: 'code', source: 'assert add(2, 3) == 5' }
      ]
    };
    const ipcScriptCalls = [];
    executeScriptImpl = async (arg) => {
      ipcScriptCalls.push(arg);
      const firstArg = Array.isArray(arg.args) ? String(arg.args[0] || '') : '';
      const method = Array.isArray(arg.args) ? String(arg.args[1] || '') : '';
      if (firstArg.startsWith('wss://')) {
        return [{
          result: {
            executed: true,
            skippedExecution: false,
            results: [{ cellIndex: 2, stdout: '', stderr: '', error: null }]
          }
        }];
      }
      if (firstArg.includes('/api/contents/work/W1.ipynb/checkpoints') && method === 'POST') {
        return [{ result: { ok: true, status: 201, json: {}, text: '' } }];
      }
      if (firstArg.includes('/api/contents/work/W1.ipynb') && method === 'GET') {
        return [{ result: { ok: true, status: 200, json: { type: 'notebook', content: sampleIpcNotebook }, text: '' } }];
      }
      if (firstArg.includes('/api/contents/work/W1.ipynb') && method === 'PUT') {
        return [{ result: { ok: true, status: 200, json: {}, text: '' } }];
      }
      if (firstArg.includes('/api/kernels') && method === 'GET') {
        return [{ result: { ok: true, status: 200, json: [{ id: 'kernel-ipc-1', execution_state: 'idle' }], text: '' } }];
      }
      return [{ result: { ok: true, status: 200, json: {}, text: '' } }];
    };

    const jupyterSolvedRes = await sendBgMessage(
      { type: 'RUN_JUPYTER_SOLVER' },
      { tab: { id: 77, url: 'https://www.coursera.org/learn/ml/ungradedLti/1' } }
    );
    assert.strictEqual(jupyterSolvedRes.ok, true);
    assert.strictEqual(jupyterSolvedRes.status, 'solved_unsubmitted');
    assert.strictEqual(jupyterSolvedRes.passed, true);
    assert.strictEqual(jupyterSolvedRes.solvedCells, 1);
    assert.strictEqual(jupyterSolvedRes.attemptsUsed, 1);
    assert.ok(ipcScriptCalls.every((c) => c.target && c.target.tabId === 88), 'Solver must target bound childTabId 88');

    const jupyterLogsRes = await sendBgMessage({ type: 'GET_EXECUTION_LOGS', tabId: 77 });
    assert.strictEqual(jupyterLogsRes.ok, true);
    assert.ok(jupyterLogsRes.logs.some((l) => l.message.includes('Starting JupyterLab solver on tab 88')));
    assert.ok(jupyterLogsRes.logs.some((l) => l.message.includes('JupyterLab solver finished (solved_unsubmitted, solvedCells=1, attempts=1)')));

    // Closing parentTabId deletes the entire session as before
    alarmsCleared = [];
    await onTabRemovedCb(77);
    assert.strictEqual(await fsm.getSession(77), null, 'Closing parentTabId must delete session');
    assert.ok(alarmsCleared.includes('cqs-autopilot-heartbeat'));
    executeScriptImpl = null;
    permissionContainsImpl = null;
    permissionContainsResult = true;

    // 9k. CDP_DRAG_ORDERING IPC: origin guard, stepped drag moves & guaranteed finally detach
    const cdpCtrl = bgContext.CQS_BG.cdpController;
    const cuAgent = bgContext.CQS_BG.computerUseAgent;
    assert.strictEqual(typeof onDebuggerDetachCb, 'function');

    debuggerCalls = [];
    const cdpEvilRes = await sendBgMessage(
      { type: 'CDP_DRAG_ORDERING', moves: [{ fromX: 10, fromY: 20, toX: 10, toY: 80 }] },
      { tab: { id: 77, url: 'https://evil.example.com/quiz' } }
    );
    assert.strictEqual(cdpEvilRes.ok, false);
    assert.strictEqual(cdpEvilRes.movesExecuted, 0);
    assert.strictEqual(debuggerCalls.filter((c) => c.method === 'attach').length, 0, 'Non-Coursera tab must never attach CDP');

    debuggerCalls = [];
    const cdpHttpRes = await sendBgMessage(
      { type: 'CDP_DRAG_ORDERING', moves: [{ fromX: 10, fromY: 20, toX: 10, toY: 80 }] },
      { tab: { id: 77, url: 'http://www.coursera.org/learn/ml/exam/123' } }
    );
    assert.strictEqual(cdpHttpRes.ok, false);
    assert.strictEqual(debuggerCalls.filter((c) => c.method === 'attach').length, 0, 'HTTP Coursera tab must never attach CDP');

    debuggerCalls = [];
    const cdpOkRes = await sendBgMessage(
      { type: 'CDP_DRAG_ORDERING', moves: [{ fromX: 100, fromY: 200, toX: 100, toY: 80, steps: 4 }] },
      { tab: { id: 77, url: 'https://www.coursera.org/learn/ml/exam/123' } }
    );
    assert.strictEqual(cdpOkRes.ok, true, cdpOkRes.error || 'Valid CDP_DRAG_ORDERING should succeed');
    assert.strictEqual(cdpOkRes.movesExecuted, 1);
    assert.strictEqual(debuggerCalls[0].method, 'attach');
    assert.strictEqual(debuggerCalls[debuggerCalls.length - 1].method, 'detach');
    const dragMouseMoves = debuggerCalls.filter(
      (c) => c.method === 'sendCommand' && c.command === 'Input.dispatchMouseEvent' && c.params.type === 'mouseMoved'
    );
    assert.strictEqual(dragMouseMoves.length, 5, 'Expected initial mouseMoved + 4 stepped drag moves');
    assert.strictEqual(cdpCtrl.isAttached(77), false, 'CDP must detach in finally after drag ordering');

    // Error during sendCommand still triggers detach in finally
    debuggerCalls = [];
    debuggerSendCommandImpl = async (_target, method) => {
      if (method === 'Input.dispatchMouseEvent') {
        throw new Error('Synthetic CDP mouse dispatch failure');
      }
      return {};
    };
    const cdpErrRes = await sendBgMessage(
      { type: 'CDP_DRAG_ORDERING', moves: [{ fromX: 10, fromY: 20, toX: 10, toY: 80, steps: 3 }] },
      { tab: { id: 77, url: 'https://www.coursera.org/learn/ml/exam/123' } }
    );
    assert.strictEqual(cdpErrRes.ok, false);
    assert.ok(/Synthetic CDP mouse dispatch failure/i.test(cdpErrRes.error || ''));
    assert.strictEqual(debuggerCalls.some((c) => c.method === 'detach' && c.target.tabId === 77), true);
    assert.strictEqual(cdpCtrl.isAttached(77), false, 'CDP must detach in finally even when drag command throws');
    debuggerSendCommandImpl = null;

    // 9l. RUN_COMPUTER_USE_TASK IPC: missing key, optional origin permission, failover + budget + childTab close, STOP_AUTOPILOT & onRemoved
    storageData.geminiApiKey = '';
    storageData.geminiBackupApiKey = '';
    debuggerCalls = [];
    const cuMissingKeyRes = await sendBgMessage(
      { type: 'RUN_COMPUTER_USE_TASK', goal: 'Complete lab' },
      { tab: { id: 77, url: 'https://www.coursera.org/learn/ml/gradedLti/1' } }
    );
    assert.strictEqual(cuMissingKeyRes.ok, false);
    assert.strictEqual(cuMissingKeyRes.status, 'failed');
    assert.ok(/gemini api key/i.test(cuMissingKeyRes.error || ''));
    assert.strictEqual(debuggerCalls.filter((c) => c.method === 'attach').length, 0);

    // Non-Coursera origin permission check BEFORE attaching debugger
    storageData.geminiApiKey = 'AIzaPrimaryKey123';
    storageData.geminiBackupApiKey = 'AIzaBackupKey456';
    storageData.geminiModel = 'gemini-3.5-flash-lite';
    storageData.maxApiCallsPerRun = 10;
    tabsById.set(88, { id: 88, url: 'https://external-lti.example.org/launch' });
    await sendBgMessage({ type: 'START_AUTOPILOT', mode: 'full_autopilot', tabId: 77 });
    await onTabCreatedCb({ id: 88, openerTabId: 77, url: 'https://external-lti.example.org/launch' });

    permissionContainsCalls = [];
    permissionContainsResult = false;
    debuggerCalls = [];
    const cuPermDeniedRes = await sendBgMessage(
      { type: 'RUN_COMPUTER_USE_TASK', goal: 'Complete LTI lab' },
      { tab: { id: 77, url: 'https://www.coursera.org/learn/ml/gradedLti/1' } }
    );
    assert.strictEqual(cuPermDeniedRes.ok, false);
    assert.strictEqual(cuPermDeniedRes.permissionRequired, true);
    assert.strictEqual(cuPermDeniedRes.origin, 'https://external-lti.example.org');
    assert.ok(permissionContainsCalls.some((c) => Array.isArray(c.origins) && c.origins[0] === 'https://external-lti.example.org/*'));
    assert.strictEqual(debuggerCalls.filter((c) => c.method === 'attach').length, 0, 'Permission denied must not attach debugger');

    // Bounded run with Gemini 429 failover, FSM budget tracking & closeChildTabOnDone
    permissionContainsResult = true;
    removedTabIds = [];
    debuggerCalls = [];
    let cuFetchTurn = 0;
    const cuFetchUrls = [];
    fetchImpl = async (url) => {
      cuFetchUrls.push(url);
      if (url.includes('AIzaPrimaryKey123') && cuFetchTurn === 0) {
        return { ok: false, status: 429, async text() { return 'Rate limited'; } };
      }
      cuFetchTurn++;
      if (cuFetchTurn === 1) {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              candidates: [{
                content: {
                  parts: [{ functionCall: { name: 'click_at', args: { x: 500, y: 500 } } }]
                }
              }]
            };
          }
        };
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [{
              content: {
                parts: [{ functionCall: { name: 'task_complete', args: { summary: 'LTI task submitted.' } } }]
              }
            }]
          };
        }
      };
    };

    const cuSuccessRes = await sendBgMessage(
      { type: 'RUN_COMPUTER_USE_TASK', goal: 'Complete LTI lab', closeChildTabOnDone: true, maxTurns: 5 },
      { tab: { id: 77, url: 'https://www.coursera.org/learn/ml/gradedLti/1' } }
    );
    assert.strictEqual(cuSuccessRes.ok, true, cuSuccessRes.error || 'RUN_COMPUTER_USE_TASK should succeed');
    assert.strictEqual(cuSuccessRes.status, 'completed');
    assert.strictEqual(cuSuccessRes.completed, true);
    assert.strictEqual(cuSuccessRes.turnsUsed, 2);
    assert.strictEqual(cuFetchUrls.some((u) => u.includes('AIzaPrimaryKey123')), true);
    assert.strictEqual(cuFetchUrls.some((u) => u.includes('AIzaBackupKey456')), true);
    assert.ok(removedTabIds.includes(88), 'closeChildTabOnDone must remove childTabId 88 on completion');
    assert.strictEqual(cdpCtrl.isAttached(88), false);
    const sessAfterCu = await fsm.getSession(77);
    assert.strictEqual(sessAfterCu.childTabId, null);
    assert.strictEqual(sessAfterCu.apiCallsUsed, 2, 'FSM budget must count Computer Use turns');

    // STOP_AUTOPILOT triggers abortTask + detach for both tabId (77) and childTabId (88)
    tabsById.set(88, { id: 88, url: 'https://external-lti.example.org/launch' });
    await onTabCreatedCb({ id: 88, openerTabId: 77, url: 'https://external-lti.example.org/launch' });
    await cdpCtrl.attach(77);
    let releaseCuFetch1 = null;
    let cuFetchStarted1 = false;
    fetchImpl = () => new Promise((resolve) => {
      cuFetchStarted1 = true;
      releaseCuFetch1 = () => resolve({
        ok: true,
        status: 200,
        async json() {
          return { candidates: [{ content: { parts: [{ functionCall: { name: 'click_at', args: { x: 100, y: 100 } } }] } }] };
        }
      });
    });
    debuggerCalls = [];
    const pendingStopCuPromise = sendBgMessage(
      { type: 'RUN_COMPUTER_USE_TASK', goal: 'Wait for stop', maxTurns: 3 },
      { tab: { id: 77, url: 'https://www.coursera.org/learn/ml/gradedLti/1' } }
    );
    const stopFetchReady = await waitUntil(() => cuFetchStarted1 && cdpCtrl.isAttached(88), 3000);
    assert.strictEqual(stopFetchReady, true);

    const stopCuRes = await sendBgMessage({ type: 'STOP_AUTOPILOT', tabId: 77, reason: 'User paused' });
    assert.strictEqual(stopCuRes.ok, true);
    assert.strictEqual(cuAgent.isAborted(77), true);
    assert.strictEqual(cuAgent.isAborted(88), true);
    assert.strictEqual(cdpCtrl.isAttached(77), false);
    assert.strictEqual(cdpCtrl.isAttached(88), false);
    assert.strictEqual(debuggerCalls.some((c) => c.method === 'detach' && c.target.tabId === 77), true);
    assert.strictEqual(debuggerCalls.some((c) => c.method === 'detach' && c.target.tabId === 88), true);
    releaseCuFetch1();
    const stoppedCuTaskRes = await pendingStopCuPromise;
    assert.strictEqual(stoppedCuTaskRes.ok, false);
    assert.strictEqual(stoppedCuTaskRes.status, 'aborted');

    // chrome.tabs.onRemoved triggers abortTask + detach for both tabId (77) and childTabId (88)
    await sendBgMessage({ type: 'START_AUTOPILOT', mode: 'full_autopilot', tabId: 77 });
    tabsById.set(88, { id: 88, url: 'https://external-lti.example.org/launch' });
    await onTabCreatedCb({ id: 88, openerTabId: 77, url: 'https://external-lti.example.org/launch' });
    await cdpCtrl.attach(77);
    let releaseCuFetch2 = null;
    let cuFetchStarted2 = false;
    fetchImpl = () => new Promise((resolve) => {
      cuFetchStarted2 = true;
      releaseCuFetch2 = () => resolve({
        ok: true,
        status: 200,
        async json() {
          return { candidates: [{ content: { parts: [{ functionCall: { name: 'click_at', args: { x: 100, y: 100 } } }] } }] };
        }
      });
    });
    debuggerCalls = [];
    const pendingRemoveCuPromise = sendBgMessage(
      { type: 'RUN_COMPUTER_USE_TASK', goal: 'Wait for tab removal', maxTurns: 3 },
      { tab: { id: 77, url: 'https://www.coursera.org/learn/ml/gradedLti/1' } }
    );
    const removeFetchReady = await waitUntil(() => cuFetchStarted2 && cdpCtrl.isAttached(88), 3000);
    assert.strictEqual(removeFetchReady, true);

    await onTabRemovedCb(77);
    assert.strictEqual(cuAgent.isAborted(77), true);
    assert.strictEqual(cuAgent.isAborted(88), true);
    assert.strictEqual(cdpCtrl.isAttached(77), false);
    assert.strictEqual(cdpCtrl.isAttached(88), false);
    assert.strictEqual(debuggerCalls.some((c) => c.method === 'detach' && c.target.tabId === 77), true);
    assert.strictEqual(debuggerCalls.some((c) => c.method === 'detach' && c.target.tabId === 88), true);
    releaseCuFetch2();
    const removedCuTaskRes = await pendingRemoveCuPromise;
    assert.strictEqual(removedCuTaskRes.ok, false);
    assert.strictEqual(removedCuTaskRes.status, 'aborted');
    assert.strictEqual(await fsm.getSession(77), null);
  }),

  test('Content scripts re-inject cleanly twice with __cqsCleanup leaving 1 listener and clearing Auto-Advance pill/observers without clobbering storage', async () => {
    const env = createMockDomEnv();
    env.window.location.href = 'https://www.coursera.org/learn/ml/supplement/reading-1';
    // Force MutationObserver branch so we also verify observer disconnect on cleanup
    env.window.navigation = null;
    vm.createContext(env.window);

    const files = CONTENT_SCRIPT_FILES;

    // Inject pass 1
    for (const f of files) {
      vm.runInContext(readRepoFile(f), env.window, { filename: f });
    }
    assert.strictEqual(env.listeners.length, 1);
    assert.strictEqual(typeof env.window.__cqsCleanup, 'function');
    assert.ok(env.window.CQS.dialogueAgent, 'dialogueAgent must be registered');
    assert.ok(env.window.CQS.peerAgent, 'peerAgent must be registered');
    assert.ok(env.window.CQS.archiveExporter, 'archiveExporter must be registered');
    assert.ok(env.window.CQS.automator, 'automator must be registered');

    // Start Auto-Advance via IPC so #cqs-auto-pill, observer, and storage.autoAdvanceEnabled are active
    const setRes = await new Promise((resolve) => {
      env.listeners[0]({ type: 'SET_AUTO_ADVANCE', enabled: true }, null, resolve);
    });
    assert.strictEqual(setRes.ok, true);
    assert.strictEqual(setRes.enabled, true);
    assert.strictEqual(env.storageData.autoAdvanceEnabled, true);
    assert.ok(env.document.getElementById('cqs-auto-pill'), 'Active Auto-Advance must render #cqs-auto-pill');
    assert.strictEqual(env.activeObservers.size, 2, 'Active SPA + in-video quiz MutationObservers expected');

    // Verify explicit __cqsCleanup() tears down pill, observer, and listener without clobbering storage
    env.window.__cqsCleanup();
    assert.strictEqual(env.listeners.length, 0);
    assert.strictEqual(env.document.getElementById('cqs-auto-pill'), null, 'Cleanup must remove #cqs-auto-pill');
    assert.strictEqual(env.activeObservers.size, 0, 'Cleanup must disconnect MutationObserver');
    assert.strictEqual(env.storageData.autoAdvanceEnabled, true, 'Cleanup must NOT clobber autoAdvanceEnabled');

    // Re-start and inject pass 2 (simulates extension reload + re-injection while active)
    for (const f of files) {
      vm.runInContext(readRepoFile(f), env.window, { filename: f });
    }
    assert.strictEqual(env.listeners.length, 1, 'Re-injection must leave exactly 1 listener');
    assert.strictEqual(env.storageData.autoAdvanceEnabled, true, 'Re-injection must preserve autoAdvanceEnabled');

    // Clean up timers before test ends
    env.window.__cqsCleanup();
    assert.strictEqual(env.document.getElementById('cqs-auto-pill'), null);
  }),

  test('E2E content extraction, applyAnswers, SOLVE_CURRENT_QUIZ, and INSERT_DRAFT across all 8 types', async () => {
    // Full E2E content extraction + applyAnswers + SOLVE_CURRENT_QUIZ + INSERT_DRAFT across all 8 types
    const env = createMockDomEnv();
    const { document } = env;
    vm.createContext(env.window);

    for (const f of CONTENT_SCRIPT_FILES) {
      vm.runInContext(readRepoFile(f), env.window, { filename: f });
    }

    function makeContainer(testId) {
      const div = document.createElement('div');
      div.setAttribute('data-testid', testId);
      document.body.appendChild(div);
      return div;
    }

    // Q0: single_choice
    const c0 = makeContainer('part-Submission_0');
    const p0 = document.createElement('p');
    p0.textContent = 'Q0: Capital of France?';
    c0.appendChild(p0);
    const radios = ['London', 'Paris'].map((labelText, idx) => {
      const lbl = document.createElement('label');
      const r = document.createElement('input');
      r.type = 'radio';
      r.id = `r_${idx}`;
      lbl.appendChild(r);
      lbl.appendChild(document.createTextNode(labelText));
      c0.appendChild(lbl);
      return r;
    });

    // Q1: multi_choice (pre-check wrong item 0 to ensure uncheck sync)
    const c1 = makeContainer('part-Submission_1');
    const p1 = document.createElement('p');
    p1.textContent = 'Q1: Prime numbers?';
    c1.appendChild(p1);
    const checkboxes = ['4', '2', '3'].map((labelText, idx) => {
      const lbl = document.createElement('label');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.id = `cb_${idx}`;
      if (idx === 0) cb.checked = true; // Should be unchecked!
      lbl.appendChild(cb);
      lbl.appendChild(document.createTextNode(labelText));
      c1.appendChild(lbl);
      return cb;
    });

    // Q2: multi-blank short_answer
    const c2 = makeContainer('part-Submission_2');
    const p2 = document.createElement('p');
    p2.textContent = 'Q2: HTTPS protocol and port';
    c2.appendChild(p2);
    const blank0 = document.createElement('input');
    blank0.type = 'text';
    blank0.setAttribute('aria-label', 'Protocol');
    const blank1 = document.createElement('input');
    blank1.type = 'number';
    blank1.setAttribute('aria-label', 'Port');
    c2.appendChild(blank0);
    c2.appendChild(blank1);

    // Q3: native <select> dropdown with disabled placeholder
    const c3 = makeContainer('part-Submission_3');
    const p3 = document.createElement('p');
    p3.textContent = 'Q3: Binary search complexity';
    c3.appendChild(p3);
    const sel = document.createElement('select');
    sel.setAttribute('aria-label', 'Complexity');
    const optPlaceholder = document.createElement('option');
    optPlaceholder.disabled = true;
    optPlaceholder.value = '';
    optPlaceholder.textContent = 'Select an option';
    const opt0 = document.createElement('option');
    opt0.value = 'o1';
    opt0.textContent = 'O(1)';
    const opt1 = document.createElement('option');
    opt1.value = 'ologn';
    opt1.textContent = 'O(log n)';
    sel.appendChild(optPlaceholder);
    sel.appendChild(opt0);
    sel.appendChild(opt1);
    c3.appendChild(sel);

    // Q4: ordering (draggable -> hybrid Draft & Review)
    const c4 = makeContainer('part-Submission_4');
    const p4 = document.createElement('p');
    p4.textContent = 'Q4: Order SDLC phases';
    c4.appendChild(p4);
    const sortZone = document.createElement('ul');
    sortZone.setAttribute('data-testid', 'order-list');
    ['Test', 'Design', 'Code'].forEach((t) => {
      const li = document.createElement('li');
      li.setAttribute('draggable', 'true');
      li.textContent = t;
      sortZone.appendChild(li);
    });
    c4.appendChild(sortZone);

    // Q5: ordering with <select> rank pickers -> Auto-Fill
    const c5 = makeContainer('part-Submission_5');
    const p5 = document.createElement('p');
    p5.textContent = 'Q5: Rank steps';
    c5.appendChild(p5);
    const rankZone = document.createElement('ul');
    rankZone.setAttribute('data-testid', 'order-ranks');
    const rankSelects = ['Second', 'First'].map((label) => {
      const li = document.createElement('li');
      li.appendChild(document.createTextNode(label));
      const rSel = document.createElement('select');
      ['1', '2'].forEach((n) => {
        const o = document.createElement('option');
        o.value = n;
        o.textContent = n;
        rSel.appendChild(o);
      });
      li.appendChild(rSel);
      rankZone.appendChild(li);
      return rSel;
    });
    c5.appendChild(rankZone);

    // Q6: math custom widget (.mq-editable-field -> Draft & Review)
    const c6 = makeContainer('part-Submission_6');
    const p6 = document.createElement('p');
    p6.textContent = 'Q6: Simplify 2x + 3x';
    c6.appendChild(p6);
    const mq = document.createElement('div');
    mq.setAttribute('class', 'mq-editable-field');
    c6.appendChild(mq);

    // Q7: math standard input -> Auto-Fill
    const c7 = makeContainer('part-Submission_7');
    const p7 = document.createElement('p');
    p7.textContent = 'Q7: Evaluate 3 + 4';
    c7.appendChild(p7);
    const mathWrap = document.createElement('div');
    mathWrap.setAttribute('data-testid', 'math-input');
    const mathInput = document.createElement('input');
    mathInput.type = 'text';
    mathWrap.appendChild(mathInput);
    c7.appendChild(mathWrap);

    // Q8: essay (contenteditable -> Draft & Review + Insert)
    const c8 = makeContainer('part-Submission_8');
    const p8 = document.createElement('p');
    p8.textContent = 'Q8: Discuss overfitting';
    c8.appendChild(p8);
    const richEditor = document.createElement('div');
    richEditor.setAttribute('contenteditable', 'true');
    c8.appendChild(richEditor);

    // Q9: code_block with in-page textarea -> Draft & Review + Insert
    const c9 = makeContainer('code-block-container');
    c9.classList.add('rc-CodeBlock');
    const p9 = document.createElement('p');
    p9.textContent = 'Q9: Write Python add';
    c9.appendChild(p9);
    const codeTa = document.createElement('textarea');
    c9.appendChild(codeTa);

    // Q10: lab iframe -> Draft & Review (canInsert: false)
    const c10 = makeContainer('part-Submission_10');
    const p10 = document.createElement('p');
    p10.textContent = 'Q10: Jupyter Lab exercise';
    c10.appendChild(p10);
    const labFrame = document.createElement('iframe');
    labFrame.setAttribute('src', 'https://labs.coursera.org/notebook/123');
    c10.appendChild(labFrame);

    // Mock background response
    env.setRuntimeHandler(async (msg) => {
      assert.strictEqual(msg.type, 'SOLVE_QUESTIONS');
      assert.strictEqual(msg.questions.length, 11);
      // Verify zero DOM elements serialized across IPC
      const serialized = JSON.stringify(msg.questions);
      assert.ok(!serialized.includes('tagName'));

      return {
        ok: true,
        provider: 'gemini',
        model: 'gemini-3.5-flash-lite',
        batchCount: 1,
        answers: [
          { questionIndex: 0, selectedIndices: [1] },
          { questionIndex: 1, selectedIndices: [1, 2] },
          { questionIndex: 2, fieldValues: [{ fieldIndex: 0, value: 'HTTPS' }, { fieldIndex: 1, value: '443' }] },
          { questionIndex: 3, dropdownSelections: [{ fieldIndex: 0, optionIndex: 1, optionText: 'O(log n)' }] },
          { questionIndex: 4, orderedIndices: [1, 2, 0] },
          { questionIndex: 5, orderedIndices: [1, 0] },
          { questionIndex: 6, mathAnswer: '5x' },
          { questionIndex: 7, fieldValues: [{ fieldIndex: 0, value: '7' }], mathAnswer: '7' },
          { questionIndex: 8, draftText: 'Line one\nLine two', reasoning: 'Explains variance clearly.' },
          { questionIndex: 9, codeText: 'def add(a, b):\n    return a + b' },
          { questionIndex: 10, codeText: 'print("lab")' }
        ]
      };
    });

    // Add unmatched inputs outside containers (including PII value & hidden inputs) to test diagnostics privacy
    const unmatchedVisible = document.createElement('input');
    unmatchedVisible.type = 'text';
    unmatchedVisible.value = 'SECRET_USER_PII_VALUE';
    unmatchedVisible.setAttribute('placeholder', 'Sensitive Placeholder');
    unmatchedVisible.setAttribute('data-testid', 'extra-search');
    document.body.appendChild(unmatchedVisible);

    const unmatchedHidden = document.createElement('input');
    unmatchedHidden.type = 'hidden';
    unmatchedHidden.value = 'HIDDEN_TOKEN';
    document.body.appendChild(unmatchedHidden);

    const unmatchedAriaHidden = document.createElement('input');
    unmatchedAriaHidden.type = 'text';
    unmatchedAriaHidden.setAttribute('aria-hidden', 'true');
    document.body.appendChild(unmatchedAriaHidden);

    // Trigger SOLVE_CURRENT_QUIZ via registered message listener
    const listener = env.listeners[0];
    const solveResponse = await new Promise((resolve) => {
      listener({ type: 'SOLVE_CURRENT_QUIZ' }, null, resolve);
    });

    assert.strictEqual(solveResponse.ok, true);
    assert.strictEqual(solveResponse.total, 11);
    assert.strictEqual(solveResponse.applied, 6, 'Q0, Q1, Q2, Q3, Q5, Q7 should auto-fill');
    assert.strictEqual(solveResponse.skipped, 0);
    assert.strictEqual(solveResponse.draftItems.length, 5, 'Q4, Q6, Q8, Q9, Q10 should produce draftItems');

    // Verify DOM mutations from Auto-Fill
    assert.strictEqual(radios[1].checked, true);
    assert.strictEqual(checkboxes[0].checked, false);
    assert.strictEqual(checkboxes[1].checked, true);
    assert.strictEqual(checkboxes[2].checked, true);
    assert.strictEqual(blank0.value, 'HTTPS');
    assert.strictEqual(blank1.value, '443');
    assert.ok(blank0.events.includes('input') && blank0.events.includes('change'));
    assert.strictEqual(sel.selectedIndex, 2); // Index 2 in DOM (skipping disabled placeholder at 0)
    assert.strictEqual(sel.value, 'ologn');
    assert.strictEqual(rankSelects[1].value, '1'); // 'First' -> rank 1
    assert.strictEqual(rankSelects[0].value, '2'); // 'Second' -> rank 2
    assert.strictEqual(mathInput.value, '7');

    // Verify draftItems contract shape
    const q4Draft = solveResponse.draftItems.find((d) => d.questionIndex === 4);
    assert.strictEqual(q4Draft.type, 'ordering');
    assert.strictEqual(q4Draft.content, '1. Design\n2. Code\n3. Test');
    assert.strictEqual(q4Draft.canInsert, false);
    assert.ok(q4Draft.promptPreview && q4Draft.note);

    const q6Draft = solveResponse.draftItems.find((d) => d.questionIndex === 6);
    assert.strictEqual(q6Draft.type, 'math');
    assert.strictEqual(q6Draft.content, '5x');
    assert.strictEqual(q6Draft.canInsert, false);

    const q8Draft = solveResponse.draftItems.find((d) => d.questionIndex === 8);
    assert.strictEqual(q8Draft.type, 'essay');
    assert.strictEqual(q8Draft.canInsert, true);
    assert.strictEqual(q8Draft.reasoning, 'Explains variance clearly.');

    const q9Draft = solveResponse.draftItems.find((d) => d.questionIndex === 9);
    assert.strictEqual(q9Draft.type, 'code_block');
    assert.strictEqual(q9Draft.canInsert, true);

    const q10Draft = solveResponse.draftItems.find((d) => d.questionIndex === 10);
    assert.strictEqual(q10Draft.type, 'lab');
    assert.strictEqual(q10Draft.canInsert, false);

    // Verify toast contains "Review before submitting."
    const toast = document.getElementById('cqs-toast');
    assert.ok(toast && toast.textContent.includes('Review before submitting.'));

    // Verify INSERT_DRAFT for Q8 (contenteditable)
    let insertRes = await new Promise((resolve) => {
      listener({ type: 'INSERT_DRAFT', questionIndex: 8, content: 'Line one\nLine two' }, null, resolve);
    });
    assert.strictEqual(insertRes.ok, true);
    assert.strictEqual(richEditor.children.length, 2);
    assert.strictEqual(richEditor.children[0].tagName, 'P');
    assert.strictEqual(richEditor.children[0].textContent, 'Line one');
    assert.strictEqual(richEditor.children[1].textContent, 'Line two');
    assert.ok(richEditor.events.includes('beforeinput') && richEditor.events.includes('input'));

    // Verify INSERT_DRAFT for Q9 (code_block textarea)
    insertRes = await new Promise((resolve) => {
      listener({ type: 'INSERT_DRAFT', questionIndex: 9, content: 'def add(a, b):\n    return a + b' }, null, resolve);
    });
    assert.strictEqual(insertRes.ok, true);
    assert.strictEqual(codeTa.value, 'def add(a, b):\n    return a + b');

    // Verify INSERT_DRAFT rejects Q10 (lab iframe) safely
    insertRes = await new Promise((resolve) => {
      listener({ type: 'INSERT_DRAFT', questionIndex: 10, content: 'print("lab")' }, null, resolve);
    });
    assert.strictEqual(insertRes.ok, false);
    assert.ok(insertRes.error.includes('manual paste'));

    // Verify custom ARIA dropdown fallback to draftItems when no options open
    const ariaTrigger = document.createElement('div');
    ariaTrigger.setAttribute('role', 'combobox');
    const ariaRes = await env.window.CQS.injectors.applyAnswers(
      [{ questionIndex: 0, type: 'dropdown', prompt: 'Pick item', fields: [{ fieldIndex: 0, label: 'Choice' }], elements: [ariaTrigger] }],
      [{ questionIndex: 0, dropdownSelections: [{ fieldIndex: 0, optionIndex: 0, optionText: 'Alpha' }] }]
    );
    assert.strictEqual(ariaRes.applied, 0);
    assert.strictEqual(ariaRes.draftItems.length, 1);
    assert.strictEqual(ariaRes.draftItems[0].type, 'dropdown');
    assert.strictEqual(ariaRes.draftItems[0].content, 'Choice: Alpha');

    // Verify GET_LAST_DRAFTS and CLEAR_DRAFTS persistence IPC
    let draftsRes = null;
    listener({ type: 'GET_LAST_DRAFTS' }, null, (r) => {
      draftsRes = r;
    });
    assert.strictEqual(draftsRes.ok, true);
    assert.strictEqual(draftsRes.draftItems.length, 5, 'GET_LAST_DRAFTS should return last solved drafts');

    let clearRes = null;
    listener({ type: 'CLEAR_DRAFTS' }, null, (r) => {
      clearRes = r;
    });
    assert.strictEqual(clearRes.ok, true);

    listener({ type: 'GET_LAST_DRAFTS' }, null, (r) => {
      draftsRes = r;
    });
    assert.strictEqual(draftsRes.ok, true);
    assert.strictEqual(draftsRes.draftItems.length, 0, 'CLEAR_DRAFTS must clear stored drafts');

    // Verify GET_DOM_DIAGNOSTICS synchronous IPC + privacy guarantees
    let diagRes = null;
    const isAsyncDiag = listener({ type: 'GET_DOM_DIAGNOSTICS' }, null, (r) => {
      diagRes = r;
    });
    assert.strictEqual(isAsyncDiag, false, 'GET_DOM_DIAGNOSTICS must reply synchronously');
    assert.strictEqual(diagRes.ok, true);
    assert.strictEqual(diagRes.snapshot.urlPath, '/learn/ml/exam/mock-quiz');
    assert.strictEqual(diagRes.snapshot.detectedCount, 11);
    assert.strictEqual(diagRes.snapshot.typeBreakdown.ordering, 2);
    assert.strictEqual(diagRes.snapshot.typeBreakdown.math, 2);
    assert.strictEqual(diagRes.snapshot.containers.length, 11);
    assert.strictEqual(diagRes.snapshot.containers[0].inputCounts.radio, 2);
    assert.strictEqual(diagRes.snapshot.unmatchedInputs.count, 1);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(diagRes.snapshot.unmatchedInputs.samples)), [
      { tagName: 'input', type: 'text', role: '', testId: 'extra-search' }
    ]);
    const diagJson = JSON.stringify(diagRes.snapshot);
    assert.ok(!diagJson.includes('SECRET_USER_PII_VALUE'), 'Diagnostics must never leak input values');
    assert.ok(!diagJson.includes('Sensitive Placeholder'), 'Diagnostics must never leak placeholders/text');
    assert.ok(!diagJson.includes('secret_query_token'), 'Diagnostics must strip query params and hashes');
  }),

  test('Regression: rich-text AI-graded essays with prompt lists, toolbar buttons/selects, and hidden inputs are never misclassified', async () => {
    const env = createMockDomEnv();
    const { document } = env;
    vm.createContext(env.window);

    for (const f of CONTENT_SCRIPT_FILES) {
      vm.runInContext(readRepoFile(f), env.window, { filename: f });
    }

    // Q0: Rich-text essay with bullet list in prompt, toolbar buttons ("Superscript", "Remove", "Dropdown"),
    // a toolbar <select>, a hidden backing <textarea>, and contenteditable="" editor
    const q0 = document.createElement('div');
    q0.setAttribute('data-testid', 'part-Submission_RichTextQuestion_0');
    const q0Prompt = document.createElement('p');
    q0Prompt.textContent = 'Explain the rationale for versioning these files:';
    q0.appendChild(q0Prompt);
    const q0Ul = document.createElement('ul');
    ['train.py (Code)', 'conda.yml (Dependencies)', 'train_admissions_dataset.csv (Data)'].forEach((txt) => {
      const li = document.createElement('li');
      li.textContent = txt;
      q0Ul.appendChild(li);
    });
    q0.appendChild(q0Ul);

    const editorWrap = document.createElement('div');
    const ceDiv = document.createElement('div');
    ceDiv.setAttribute('contenteditable', '');
    editorWrap.appendChild(ceDiv);

    const hiddenTa = document.createElement('textarea');
    hiddenTa.style.display = 'none';
    editorWrap.appendChild(hiddenTa);

    const hiddenInput = document.createElement('input');
    hiddenInput.type = 'text';
    hiddenInput.setAttribute('aria-hidden', 'true');
    editorWrap.appendChild(hiddenInput);

    const toolbar = document.createElement('div');
    toolbar.setAttribute('role', 'toolbar');
    ['Superscript', 'Subscript', 'Upload image', 'Remove formatting', 'Dropdown'].forEach((label) => {
      const btn = document.createElement('button');
      btn.setAttribute('aria-label', label);
      btn.textContent = label;
      toolbar.appendChild(btn);
    });
    const styleSelect = document.createElement('select');
    styleSelect.setAttribute('aria-label', 'Heading style');
    const optNormal = document.createElement('option');
    optNormal.value = 'p';
    optNormal.textContent = 'Normal';
    styleSelect.appendChild(optNormal);
    toolbar.appendChild(styleSelect);
    editorWrap.appendChild(toolbar);
    q0.appendChild(editorWrap);
    document.body.appendChild(q0);

    // Q0b: Exact live-bug mirror — part-Submission_RichTextQuestion, role="group", prompt <ol>+<ul>,
    // [role="toolbar"] with "Ordered list" & "Math" buttons, placeholder "Enter text here", and [contenteditable="true"]
    const q0b = document.createElement('div');
    q0b.setAttribute('data-testid', 'part-Submission_RichTextQuestion');
    q0b.setAttribute('role', 'group');
    const q0bPrompt = document.createElement('div');
    q0bPrompt.setAttribute('data-testid', 'cml-viewer');
    const q0bP = document.createElement('p');
    q0bP.textContent = 'Justify separating CI and CD stages.';
    q0bPrompt.appendChild(q0bP);
    const q0bOl = document.createElement('ol');
    ['Run tests in CI', 'Gate deployment in CD'].forEach((itemTxt) => {
      const li = document.createElement('li');
      li.textContent = itemTxt;
      q0bOl.appendChild(li);
    });
    q0bPrompt.appendChild(q0bOl);
    q0b.appendChild(q0bPrompt);

    const q0bBar = document.createElement('div');
    q0bBar.setAttribute('role', 'toolbar');
    const olBtn = document.createElement('button');
    olBtn.setAttribute('data-testid', 'ordered-list');
    olBtn.setAttribute('aria-label', 'Ordered list');
    olBtn.textContent = 'Ordered list';
    const mathBtn = document.createElement('button');
    mathBtn.setAttribute('data-testid', 'math-toolbar-btn');
    mathBtn.setAttribute('aria-label', 'Math');
    mathBtn.textContent = 'Σ Math';
    const ulBtn = document.createElement('button');
    ulBtn.setAttribute('data-testid', 'unordered-list');
    ulBtn.setAttribute('aria-label', 'Unordered list');
    q0bBar.appendChild(olBtn);
    q0bBar.appendChild(mathBtn);
    q0bBar.appendChild(ulBtn);
    q0b.appendChild(q0bBar);

    const q0bClassBar = document.createElement('div');
    q0bClassBar.className = 'RichText-Toolbar';
    const tbInput = document.createElement('input');
    tbInput.type = 'text';
    q0bClassBar.appendChild(tbInput);
    q0b.appendChild(q0bClassBar);

    const q0bEditorWrap = document.createElement('div');
    q0bEditorWrap.setAttribute('data-testid', 'rich-text-editor');
    const q0bPlaceholder = document.createElement('div');
    q0bPlaceholder.className = 'editor-placeholder';
    q0bPlaceholder.textContent = 'Enter text here';
    const q0bCe = document.createElement('div');
    q0bCe.setAttribute('contenteditable', 'true');
    q0bCe.setAttribute('role', 'textbox');
    const q0bFile = document.createElement('input');
    q0bFile.type = 'file';
    const q0bDisabled = document.createElement('input');
    q0bDisabled.type = 'text';
    q0bDisabled.disabled = true;
    const q0bReadOnly = document.createElement('input');
    q0bReadOnly.type = 'text';
    q0bReadOnly.readOnly = true;
    q0bEditorWrap.appendChild(q0bPlaceholder);
    q0bEditorWrap.appendChild(q0bCe);
    q0bEditorWrap.appendChild(q0bFile);
    q0bEditorWrap.appendChild(q0bDisabled);
    q0bEditorWrap.appendChild(q0bReadOnly);
    q0b.appendChild(q0bEditorWrap);
    document.body.appendChild(q0b);

    // Unmatched Honor Code checkbox outside question containers MUST remain excluded
    const honorCodeCb = document.createElement('input');
    honorCodeCb.type = 'checkbox';
    honorCodeCb.setAttribute('data-testid', 'honor-code-checkbox');
    document.body.appendChild(honorCodeCb);

    // Q1: Genuine ordering question with explicit "Move up" / "Move down" buttons outside toolbar
    const q1 = document.createElement('div');
    q1.setAttribute('data-testid', 'part-Submission_OrderButtons');
    const q1Prompt = document.createElement('p');
    q1Prompt.textContent = 'Order the steps chronologically:';
    q1.appendChild(q1Prompt);
    const orderUl = document.createElement('ul');
    orderUl.setAttribute('data-testid', 'order-buttons');
    ['Step B', 'Step A'].forEach((stepText) => {
      const li = document.createElement('li');
      li.appendChild(document.createTextNode(stepText));
      const upBtn = document.createElement('button');
      upBtn.setAttribute('aria-label', `Move up ${stepText}`);
      li.appendChild(upBtn);
      orderUl.appendChild(li);
    });
    q1.appendChild(orderUl);
    document.body.appendChild(q1);

    const extracted = env.window.CQS.extractors.extractQuestions();
    assert.strictEqual(extracted.length, 3);
    assert.strictEqual(extracted[0].type, 'essay', 'Rich-text question with prompt <ul> and toolbar must be essay');
    assert.ok(extracted[0].prompt.includes('train.py (Code)'), 'Essay prompt must preserve prompt list items');
    assert.ok(!extracted[0].prompt.includes('Superscript'), 'Essay prompt must strip toolbar text');
    assert.strictEqual(extracted[1].type, 'essay', 'part-Submission_RichTextQuestion with ordered-list/math toolbar must be essay');
    assert.ok(extracted[1].prompt.includes('Run tests in CI'), 'Prompt <ol> items must be preserved');
    assert.ok(!extracted[1].prompt.includes('Enter text here'), 'Placeholder text must not pollute prompt');
    assert.ok(!extracted[1].prompt.includes('Ordered list'), 'Toolbar button text must not pollute prompt');
    assert.strictEqual(extracted[2].type, 'ordering', 'Genuine Move up button list must still detect as ordering');

    const diag = env.window.CQS.extractors.buildDiagnosticSnapshot();
    assert.strictEqual(diag.typeBreakdown.essay, 2);
    assert.strictEqual(diag.typeBreakdown.ordering, 1);
    assert.strictEqual(diag.unmatchedInputs.count, 1, 'Honor code checkbox must remain unmatched & excluded');
    assert.strictEqual(diag.unmatchedInputs.samples[0].type, 'checkbox');

    env.setRuntimeHandler(async (msg) => ({
      ok: true,
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
      batchCount: 1,
      answers: [
        { questionIndex: 0, type: 'essay', draftText: 'Versioning code, conda.yml, and data ensures full reproducibility.' },
        { questionIndex: 1, type: 'essay', draftText: 'Separating CI and CD ensures Responsible AI gates run before deployment.' },
        { questionIndex: 2, type: 'ordering', orderedIndices: [1, 0] }
      ]
    }));

    const listener = env.listeners[0];
    const solveRes = await new Promise((resolve) => {
      listener({ type: 'SOLVE_CURRENT_QUIZ' }, null, resolve);
    });

    assert.strictEqual(solveRes.ok, true);
    assert.strictEqual(solveRes.applied, 0, 'Rich-text essays and non-mutated ordering must produce applied: 0');
    assert.strictEqual(solveRes.skipped, 0);
    assert.strictEqual(solveRes.draftItems.length, 3);
    const essayDraft = solveRes.draftItems.find((d) => d.questionIndex === 0);
    assert.strictEqual(essayDraft.type, 'essay');
    assert.strictEqual(essayDraft.canInsert, true);
    const q0bDraft = solveRes.draftItems.find((d) => d.questionIndex === 1);
    assert.strictEqual(q0bDraft.type, 'essay');
    assert.strictEqual(q0bDraft.canInsert, true);

    let insertRes = await new Promise((resolve) => {
      listener({ type: 'INSERT_DRAFT', questionIndex: 0, content: essayDraft.content }, null, resolve);
    });
    assert.strictEqual(insertRes.ok, true);
    assert.strictEqual(ceDiv.textContent, 'Versioning code, conda.yml, and data ensures full reproducibility.');

    // Verify applyOrdering() with empty / single / non-movable items NEVER returns applied
    const emptyOrderRes = await env.window.CQS.injectors.applyOrdering({ items: [], elements: [] }, [0]);
    assert.strictEqual(emptyOrderRes.status, 'skipped');
    const singleOrderRes = await env.window.CQS.injectors.applyOrdering(
      { items: [{ index: 0, text: 'Only one' }], elements: [document.createElement('select')] },
      [0]
    );
    assert.strictEqual(singleOrderRes.status, 'skipped');
    const nonMovableRes = await env.window.CQS.injectors.applyOrdering(
      {
        items: [{ index: 0, text: 'A' }, { index: 1, text: 'B' }],
        elements: [document.createElement('li'), document.createElement('li')]
      },
      [1, 0]
    );
    assert.strictEqual(nonMovableRes.status, 'draft');

    // Verify insertDraftContent() Method A (ClipboardEvent paste) and rejection verification
    env.window.DataTransfer = class MockDataTransfer {
      constructor() { this.data = new Map(); }
      setData(t, v) { this.data.set(t, v); }
      getData(t) { return this.data.get(t) || ''; }
    };
    env.window.ClipboardEvent = class MockClipboardEvent {
      constructor(type, opts = {}) {
        this.type = type;
        this.bubbles = Boolean(opts.bubbles);
        this.cancelable = Boolean(opts.cancelable);
        this.clipboardData = opts.clipboardData || null;
      }
    };
    const pasteCe = document.createElement('div');
    pasteCe.setAttribute('contenteditable', 'true');
    pasteCe.setAttribute('data-lexical-editor', 'true');
    document.body.appendChild(pasteCe);
    pasteCe.addEventListener('paste', (evt) => {
      pasteCe.textContent = evt.clipboardData.getData('text/plain');
    });
    const pasteRes = await env.window.CQS.injectors.insertDraftContent({ elements: [pasteCe] }, 'Pasted via Lexical mock');
    assert.strictEqual(pasteRes.ok, true);
    assert.strictEqual(pasteCe.textContent, 'Pasted via Lexical mock');

    // Editor that rejects/clears writes must return ok: false
    const stubbornCe = document.createElement('div');
    stubbornCe.setAttribute('contenteditable', 'true');
    document.body.appendChild(stubbornCe);
    stubbornCe.addEventListener('input', () => {
      stubbornCe.childNodes = [];
    });
    const rejectedRes = await env.window.CQS.injectors.insertDraftContent({ elements: [stubbornCe] }, 'Should fail verification');
    assert.strictEqual(rejectedRes.ok, false);
    assert.ok(rejectedRes.error.includes('Ctrl+V'));
  }),

  test('Course Automator (content/course_automator.js) unit & E2E suite: all 8 item types, Shareable Link, Media/Reading completion, safety guards, Auto-Advance & IPC', async () => {
    const env = createMockDomEnv();
    const { document } = env;
    vm.createContext(env.window);

    const files = CONTENT_SCRIPT_FILES;
    for (const f of files) {
      vm.runInContext(readRepoFile(f), env.window, { filename: f });
    }

    const automator = env.window.CQS.automator;
    const listener = env.listeners[0];
    assert.ok(automator, 'window.CQS.automator must be registered');

    function sendIpc(msg) {
      return new Promise((resolve) => {
        let settled = false;
        const isAsync = listener(msg, null, (res) => {
          settled = true;
          resolve(res);
        });
        if (!isAsync && !settled) {
          resolve({ ok: false, error: 'Listener did not respond synchronously' });
        }
      });
    }

    function clearDom(preserveOverlay = false) {
      for (const ch of document.body.childNodes.slice()) {
        if (preserveOverlay && (ch.id === 'cqs-auto-pill' || ch.id === 'cqs-toast')) {
          continue;
        }
        document.body.removeChild(ch);
      }
      env.setPerformanceEntries([]);
    }

    // ------------------------------------------------------------------
    // A. detectCurrentCourseItem() across all 8 item types
    // ------------------------------------------------------------------
    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/lecture/v1/intro';
    const videoEl = document.createElement('video');
    document.body.appendChild(videoEl);
    assert.strictEqual(automator.detectCurrentCourseItem().itemType, 'video');

    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/item/audio-1';
    const audioEl = document.createElement('audio');
    document.body.appendChild(audioEl);
    assert.strictEqual(automator.detectCurrentCourseItem().itemType, 'audio');

    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/supplement/r1/notes';
    const readingBox = document.createElement('div');
    readingBox.className = 'rc-ReadingItem';
    document.body.appendChild(readingBox);
    assert.strictEqual(automator.detectCurrentCourseItem().itemType, 'reading');

    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/ungradedWidget/u1/practice';
    const widgetBox = document.createElement('div');
    widgetBox.setAttribute('data-testid', 'ungraded-widget');
    document.body.appendChild(widgetBox);
    assert.strictEqual(automator.detectCurrentCourseItem().itemType, 'ungraded_plugin');

    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/exam/q1/midterm';
    assert.strictEqual(automator.detectCurrentCourseItem().itemType, 'quiz_or_assignment');

    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/peer/p1/project/submit';
    assert.strictEqual(automator.detectCurrentCourseItem().itemType, 'peer_assignment');

    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/ungradedLab/l1/notebook';
    assert.strictEqual(automator.detectCurrentCourseItem().itemType, 'code_lab');

    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/home/welcome';
    assert.strictEqual(automator.detectCurrentCourseItem().itemType, 'unsupported');

    // ------------------------------------------------------------------
    // B. getShareableLink() across all 3 strategies + error handling
    // ------------------------------------------------------------------
    // Off peer page -> error
    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/lecture/v1/intro';
    const offPeerRes = automator.getShareableLink();
    assert.strictEqual(offPeerRes.ok, false);
    assert.ok(offPeerRes.error.length > 0);

    // Strategy A: URL /review/<id>
    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/peer/item42/capstone/review/SUB_URL_1';
    const stratARes = automator.getShareableLink();
    assert.strictEqual(stratARes.ok, true);
    assert.strictEqual(stratARes.submissionId, 'SUB_URL_1');
    assert.strictEqual(stratARes.url, 'https://www.coursera.org/learn/ml/peer/item42/capstone/review/SUB_URL_1');

    // Strategy B1: DOM a[href*="/peer/"][href*="/review/"]
    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/peer/item42/capstone/submit';
    const domLink = document.createElement('a');
    domLink.setAttribute('href', '/learn/ml/peer/item42/capstone/review/SUB_LINK_2');
    document.body.appendChild(domLink);
    const stratB1Res = automator.getShareableLink();
    assert.strictEqual(stratB1Res.ok, true);
    assert.strictEqual(stratB1Res.submissionId, 'SUB_LINK_2');

    // Strategy B2: DOM [data-submission-id]
    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/peer/item42/capstone/submit';
    const subNode = document.createElement('div');
    subNode.setAttribute('data-submission-id', 'user123~SUB_DOM_3');
    document.body.appendChild(subNode);
    const stratB2Res = automator.getShareableLink();
    assert.strictEqual(stratB2Res.ok, true);
    assert.strictEqual(stratB2Res.submissionId, 'SUB_DOM_3');

    // Strategy C: performance.getEntriesByType('resource')
    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/peer/item42/capstone/submit';
    env.setPerformanceEntries([
      { name: 'https://www.coursera.org/api/onDemandPeerComments?peerSubmissionId=abc~SUB_789' }
    ]);
    const stratCRes = await sendIpc({ type: 'GET_SHAREABLE_LINK' });
    assert.strictEqual(stratCRes.ok, true);
    assert.strictEqual(stratCRes.submissionId, 'SUB_789');
    assert.strictEqual(stratCRes.url, 'https://www.coursera.org/learn/ml/peer/item42/capstone/review/SUB_789');

    // On peer page with no submission ID anywhere -> error
    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/peer/item42/capstone/submit';
    const noIdRes = automator.getShareableLink();
    assert.strictEqual(noIdRes.ok, false);
    assert.ok(noIdRes.error.length > 0);

    // ------------------------------------------------------------------
    // C. completeMediaElement() for <video> and <audio>
    // ------------------------------------------------------------------
    clearDom();
    const vid = document.createElement('video');
    vid.readyState = 4;
    vid.duration = 90;
    vid.muted = false;
    let observedMutedDuringPlay = null;
    vid.play = async () => {
      observedMutedDuringPlay = vid.muted;
    };
    const vidRes = await automator.completeMediaElement(vid);
    assert.strictEqual(vidRes.ok, true);
    assert.strictEqual(vidRes.itemType, 'video');
    assert.strictEqual(vidRes.status, 'completed');
    assert.strictEqual(observedMutedDuringPlay, true, 'Media must be muted before playback');
    assert.strictEqual(vid.muted, false, 'Original muted=false must be restored');
    assert.strictEqual(vid.currentTime, 90);
    assert.ok(vid.events.includes('timeupdate'), 'Must dispatch timeupdate');
    assert.ok(vid.events.includes('ended'), 'Must dispatch ended');

    const aud = document.createElement('audio');
    aud.readyState = 4;
    aud.duration = 45;
    aud.muted = true;
    aud.play = async () => {
      aud.dispatchEvent(new env.window.Event('ended', { bubbles: true }));
    };
    const audRes = await automator.completeMediaElement(aud);
    assert.strictEqual(audRes.ok, true);
    assert.strictEqual(audRes.itemType, 'audio');
    assert.strictEqual(aud.muted, true, 'Original muted=true must be preserved');
    assert.ok(aud.events.includes('timeupdate'));
    assert.ok(aud.events.includes('ended'));

    // ------------------------------------------------------------------
    // D. completeReadingOrSupplement() + Safety Blocklist
    // ------------------------------------------------------------------
    // 1. Clicks mark-complete and completes embedded audio first
    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/supplement/r1/notes';
    const embeddedAudio = document.createElement('audio');
    embeddedAudio.readyState = 4;
    embeddedAudio.duration = 20;
    embeddedAudio.play = async () => {
      embeddedAudio.dispatchEvent(new env.window.Event('ended', { bubbles: true }));
    };
    document.body.appendChild(embeddedAudio);
    const markBtn = document.createElement('button');
    markBtn.setAttribute('data-testid', 'mark-complete');
    markBtn.textContent = 'Mark as completed';
    document.body.appendChild(markBtn);

    const readRes = await automator.completeReadingOrSupplement('reading');
    assert.strictEqual(readRes.ok, true);
    assert.strictEqual(readRes.status, 'completed');
    assert.strictEqual(markBtn.clicked, 1);
    assert.ok(embeddedAudio.events.includes('ended'), 'Embedded audio must be completed first');

    // 2. Returns already_completed when badge exists (and no enabled Mark Complete button exists)
    clearDom();
    const doneBadge = document.createElement('span');
    doneBadge.setAttribute('data-testid', 'completed-icon');
    document.body.appendChild(doneBadge);
    const disabledMarkBtn = document.createElement('button');
    disabledMarkBtn.setAttribute('data-testid', 'mark-complete');
    disabledMarkBtn.disabled = true;
    disabledMarkBtn.textContent = 'Mark as completed';
    document.body.appendChild(disabledMarkBtn);
    const alreadyRes = await automator.completeReadingOrSupplement('reading');
    assert.strictEqual(alreadyRes.ok, true);
    assert.strictEqual(alreadyRes.status, 'already_completed');
    assert.strictEqual(disabledMarkBtn.clicked || 0, 0);

    // 3. Safety Blocklist: REFUSES to click Submit, Honor Code, Start/Resume Assignment, Try Again, Reattempt
    clearDom();
    const dangerousLabels = [
      'Submit',
      'Honor Code',
      'Start Assignment',
      'Resume Assignment',
      'Try Again',
      'Reattempt'
    ];
    const dangerousButtons = dangerousLabels.map((label) => {
      const b = document.createElement('button');
      b.setAttribute('data-testid', 'mark-complete');
      b.textContent = label;
      document.body.appendChild(b);
      return b;
    });
    const safeGuardRes = await automator.completeReadingOrSupplement('reading');
    assert.strictEqual(safeGuardRes.ok, true);
    assert.strictEqual(safeGuardRes.status, 'scrolled');
    for (const b of dangerousButtons) {
      assert.strictEqual(b.clicked || 0, 0, `Safety guard must NEVER click "${b.textContent}"`);
    }

    // ------------------------------------------------------------------
    // E. completeCurrentItem() pauses cleanly on Hard-Stop targets + IPC
    // ------------------------------------------------------------------
    for (const [url, expectedType] of [
      ['https://www.coursera.org/learn/ml/exam/q1/midterm', 'quiz_or_assignment'],
      ['https://www.coursera.org/learn/ml/peer/p1/project/submit', 'peer_assignment'],
      ['https://www.coursera.org/learn/ml/ungradedLab/l1/notebook', 'code_lab'],
      ['https://www.coursera.org/learn/ml/home/welcome', 'unsupported']
    ]) {
      clearDom();
      env.window.location.href = url;
      const pauseRes = await sendIpc({ type: 'COMPLETE_CURRENT_ITEM' });
      assert.strictEqual(pauseRes.ok, false, `Expected pause for ${expectedType}`);
      assert.strictEqual(pauseRes.itemType, expectedType);
      assert.strictEqual(pauseRes.status, 'paused');
      assert.ok(typeof pauseRes.message === 'string' && pauseRes.message.length > 0);
      assert.ok(typeof pauseRes.error === 'string' && pauseRes.error.length > 0);
    }

    // ------------------------------------------------------------------
    // F. Auto-Advance Runner, Stop Pill, Safety Stops & IPC
    // ------------------------------------------------------------------
    // 1. Reading -> Auto-Advance completes -> clicks Next -> navigates to Quiz -> pauses + persists false
    clearDom();
    Object.assign(env.storageData, {
      autoAdvanceEnabled: false,
      autoAdvanceDelayMs: 1000,
      minItemDelayMs: 1000,
      maxItemDelayMs: 1000,
      automateVideosAudio: true,
      automateReadings: true,
      automateUngradedPlugins: true,
      pauseOnAssignments: true
    });
    env.window.location.href = 'https://www.coursera.org/learn/ml/supplement/r1/intro';
    const rMarkBtn = document.createElement('button');
    rMarkBtn.setAttribute('data-testid', 'mark-complete');
    rMarkBtn.textContent = 'Mark as completed';
    document.body.appendChild(rMarkBtn);

    const nextBtn = document.createElement('button');
    nextBtn.setAttribute('data-testid', 'next-item-button');
    nextBtn.textContent = 'Next';
    nextBtn.addEventListener('click', () => {
      clearDom(true);
      env.window.location.href = 'https://www.coursera.org/learn/ml/exam/q2/final';
      env.window.navigation.dispatchEvent(new env.window.Event('currententrychange'));
    });
    document.body.appendChild(nextBtn);

    const startRes = await sendIpc({ type: 'SET_AUTO_ADVANCE', enabled: true });
    assert.strictEqual(startRes.ok, true);
    assert.strictEqual(startRes.enabled, true);
    assert.strictEqual(env.storageData.autoAdvanceEnabled, true);
    assert.ok(document.getElementById('cqs-auto-pill'), 'Expected #cqs-auto-pill while running');

    const midStatus = await sendIpc({ type: 'GET_AUTO_ADVANCE_STATUS' });
    assert.strictEqual(midStatus.ok, true);
    assert.strictEqual(midStatus.enabled, true);
    assert.strictEqual(midStatus.currentItemType, 'reading');

    // Wait for reading completion + confirmation poll (up to 4500ms) + delay (1000ms) + SPA navigation & quiz pause
    const pausedAtQuiz = await waitUntil(
      () => env.storageData.autoAdvanceEnabled === false && nextBtn.clicked === 1,
      8000
    );
    assert.strictEqual(pausedAtQuiz, true, 'Auto-Advance must advance from reading and pause at quiz');
    assert.strictEqual(rMarkBtn.clicked, 1);
    assert.strictEqual(document.getElementById('cqs-auto-pill'), null, 'Pill must be removed on pause');
    const afterQuizStatus = await sendIpc({ type: 'GET_AUTO_ADVANCE_STATUS' });
    assert.strictEqual(afterQuizStatus.enabled, false);
    assert.strictEqual(afterQuizStatus.currentItemType, 'quiz_or_assignment');

    // 2. Auto-Advance stops when encountering disabled item type (automateReadings: false)
    clearDom();
    env.storageData.automateReadings = false;
    env.window.location.href = 'https://www.coursera.org/learn/ml/supplement/r2/disabled';
    const disabledMark = document.createElement('button');
    disabledMark.setAttribute('data-testid', 'mark-complete');
    disabledMark.textContent = 'Mark as completed';
    document.body.appendChild(disabledMark);
    await sendIpc({ type: 'SET_AUTO_ADVANCE', enabled: true });
    const pausedDisabled = await waitUntil(() => env.storageData.autoAdvanceEnabled === false, 2000);
    assert.strictEqual(pausedDisabled, true, 'Auto-Advance must pause when item type is disabled');
    assert.strictEqual(disabledMark.clicked || 0, 0);

    // 3. Auto-Advance stops at End of Module when no Next button exists
    clearDom();
    env.storageData.automateReadings = true;
    env.window.location.href = 'https://www.coursera.org/learn/ml/supplement/r3/last-item';
    const lastMark = document.createElement('button');
    lastMark.setAttribute('data-testid', 'mark-complete');
    lastMark.textContent = 'Mark as completed';
    document.body.appendChild(lastMark);
    await sendIpc({ type: 'SET_AUTO_ADVANCE', enabled: true });
    const pausedEndOfModule = await waitUntil(
      () => env.storageData.autoAdvanceEnabled === false && lastMark.clicked === 1,
      7500
    );
    assert.strictEqual(pausedEndOfModule, true, 'Auto-Advance must stop at end of module when no Next button exists');

    // 4. Clicking Stop button on #cqs-auto-pill stops Auto-Advance immediately
    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/supplement/r4/pill-stop';
    const pillMark = document.createElement('button');
    pillMark.setAttribute('data-testid', 'mark-complete');
    pillMark.textContent = 'Mark as completed';
    document.body.appendChild(pillMark);
    await sendIpc({ type: 'SET_AUTO_ADVANCE', enabled: true });
    const stopBtn = document.getElementById('cqs-auto-pill-stop');
    assert.ok(stopBtn, 'Expected #cqs-auto-pill-stop inside #cqs-auto-pill');
    stopBtn.click();
    const stoppedByPill = await waitUntil(() => env.storageData.autoAdvanceEnabled === false, 1500);
    assert.strictEqual(stoppedByPill, true, 'Clicking pill Stop button must persist autoAdvanceEnabled=false');
    assert.strictEqual(document.getElementById('cqs-auto-pill'), null);

    // ------------------------------------------------------------------
    // G. Regression: hidden quiz containers, file:// hash routing, & hashchange cleanup
    // ------------------------------------------------------------------
    // 1. Hidden quiz containers alongside visible Reading Material MUST detect 'reading'
    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/item/reading-dom-only';
    const hiddenQuizAttr = document.createElement('div');
    hiddenQuizAttr.setAttribute('data-testid', 'part-Submission_0');
    hiddenQuizAttr.setAttribute('hidden', '');
    const hiddenQuizRadio = document.createElement('input');
    hiddenQuizRadio.type = 'radio';
    hiddenQuizAttr.appendChild(hiddenQuizRadio);
    document.body.appendChild(hiddenQuizAttr);

    const hiddenQuizDisplayWrap = document.createElement('div');
    hiddenQuizDisplayWrap.style.display = 'none';
    const hiddenQuizInner = document.createElement('div');
    hiddenQuizInner.setAttribute('data-testid', 'part-Submission_1');
    const hiddenQuizCb = document.createElement('input');
    hiddenQuizCb.type = 'checkbox';
    hiddenQuizInner.appendChild(hiddenQuizCb);
    hiddenQuizDisplayWrap.appendChild(hiddenQuizInner);
    document.body.appendChild(hiddenQuizDisplayWrap);

    const visibleReadingWrap = document.createElement('div');
    visibleReadingWrap.className = 'rc-ReadingItem';
    const visibleReadingMarkBtn = document.createElement('button');
    visibleReadingMarkBtn.setAttribute('data-testid', 'mark-complete');
    visibleReadingMarkBtn.textContent = 'Mark as completed';
    visibleReadingWrap.appendChild(visibleReadingMarkBtn);
    document.body.appendChild(visibleReadingWrap);

    assert.strictEqual(
      automator.detectCurrentCourseItem().itemType,
      'reading',
      'Hidden quiz containers must NEVER override visible Reading Material'
    );
    const hiddenQuizReadingRes = await automator.completeCurrentItem({
      automateReadings: true,
      automateVideosAudio: true,
      automateUngradedPlugins: true
    });
    assert.strictEqual(hiddenQuizReadingRes.ok, true);
    assert.strictEqual(hiddenQuizReadingRes.itemType, 'reading');
    assert.strictEqual(visibleReadingMarkBtn.clicked, 1);

    // 2. Hidden quiz container alongside visible <video> MUST detect 'video'
    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/item/video-dom-only';
    const hiddenQuizCqs = document.createElement('div');
    hiddenQuizCqs.className = 'cqs-hidden';
    const hiddenQuizCqsPart = document.createElement('div');
    hiddenQuizCqsPart.setAttribute('data-testid', 'part-Submission_2');
    const hiddenQuizCqsRadio = document.createElement('input');
    hiddenQuizCqsRadio.type = 'radio';
    hiddenQuizCqsPart.appendChild(hiddenQuizCqsRadio);
    hiddenQuizCqs.appendChild(hiddenQuizCqsPart);
    document.body.appendChild(hiddenQuizCqs);

    const visibleVideo = document.createElement('video');
    document.body.appendChild(visibleVideo);

    assert.strictEqual(
      automator.detectCurrentCourseItem().itemType,
      'video',
      'Hidden quiz container must NEVER override visible <video>'
    );

    // 3. Explicit /supplement/ route also returns 'reading' even if hidden quiz exists
    env.window.location.href = 'https://www.coursera.org/learn/ml/supplement/r99/notes';
    assert.strictEqual(automator.detectCurrentCourseItem().itemType, 'reading');

    // 4. Chrome file:// virtual hash routing for course detection + GET_SHAREABLE_LINK (Strategies B & C)
    clearDom();
    env.window.location.href =
      'file:///C:/Users/Demo/mock_course_items.html#/learn/demo-course/supplement/r1/regularization';
    assert.strictEqual(automator.detectCurrentCourseItem().itemType, 'reading');

    env.window.location.href =
      'file:///C:/Users/Demo/mock_course_items.html#/learn/demo-course/peer/abc12/final-project/submit';
    assert.strictEqual(automator.detectCurrentCourseItem().itemType, 'peer_assignment');

    const peerDomEl = document.createElement('div');
    peerDomEl.setAttribute('data-submission-id', 'SUB_LIVE_9981');
    document.body.appendChild(peerDomEl);
    const filePeerStratB = automator.getShareableLink();
    assert.strictEqual(filePeerStratB.ok, true);
    assert.strictEqual(filePeerStratB.submissionId, 'SUB_LIVE_9981');
    assert.strictEqual(
      filePeerStratB.url,
      'https://www.coursera.org/learn/demo-course/peer/abc12/final-project/review/SUB_LIVE_9981'
    );

    // Hidden Strategy B node must be ignored; Strategy C fallback resolves SUB_PERF_7788
    peerDomEl.setAttribute('hidden', '');
    env.setPerformanceEntries([
      { name: 'https://www.coursera.org/api/onDemandPeerComments?peerSubmissionId=demo~SUB_PERF_7788' }
    ]);
    const filePeerStratC = automator.getShareableLink();
    assert.strictEqual(filePeerStratC.ok, true);
    assert.strictEqual(filePeerStratC.submissionId, 'SUB_PERF_7788');

    // Evil non-Coursera origin still rejected by getShareableLink()
    env.window.location.href = 'https://evil.com/learn/demo-course/peer/abc12/final-project/submit';
    assert.strictEqual(automator.getShareableLink().ok, false);

    // 5. hashchange listener attaches on startAutoAdvance and detaches cleanly on __cqsCleanup
    clearDom();
    env.window.location.href =
      'file:///C:/Users/Demo/mock_course_items.html#/learn/demo-course/supplement/r5/hash-test';
    const hashMarkBtn = document.createElement('button');
    hashMarkBtn.setAttribute('data-testid', 'mark-complete');
    hashMarkBtn.textContent = 'Mark as completed';
    document.body.appendChild(hashMarkBtn);
    await sendIpc({ type: 'SET_AUTO_ADVANCE', enabled: true });
    assert.strictEqual(
      (env.windowListeners.get('hashchange') || []).length,
      1,
      'SPA watcher must register hashchange listener'
    );

    env.window.__cqsCleanup();
    assert.strictEqual(
      (env.windowListeners.get('hashchange') || []).length,
      0,
      'Cleanup must remove hashchange listener'
    );

    // ------------------------------------------------------------------
    // H. Regression: main-content scoping, delayed video metadata, & Auto-Advance assignment skipping
    // ------------------------------------------------------------------
    // 1. Sidebar <aside>/<nav> Completed badges must NOT trick completeReadingOrSupplement()
    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/supplement/r-sidebar/notes';

    const asideSidebar = document.createElement('aside');
    const asideCheck = document.createElement('span');
    asideCheck.setAttribute('data-testid', 'completed-icon');
    asideSidebar.appendChild(asideCheck);
    const asideDoneBtn = document.createElement('button');
    asideDoneBtn.setAttribute('data-testid', 'item-completed-badge');
    asideDoneBtn.disabled = true;
    asideDoneBtn.textContent = 'Completed';
    asideSidebar.appendChild(asideDoneBtn);
    document.body.appendChild(asideSidebar);

    const navSidebar = document.createElement('nav');
    navSidebar.setAttribute('aria-label', 'Course Outline');
    const navCheck = document.createElement('span');
    navCheck.setAttribute('data-testid', 'mark-complete-completed');
    navCheck.textContent = 'Completed';
    navSidebar.appendChild(navCheck);
    const navDoneBtn = document.createElement('button');
    navDoneBtn.setAttribute('data-testid', 'mark-complete-completed');
    navDoneBtn.disabled = true;
    navDoneBtn.textContent = 'Completed';
    navSidebar.appendChild(navDoneBtn);
    document.body.appendChild(navSidebar);

    const mainRoot = document.createElement('main');
    const mainReadingBox = document.createElement('div');
    mainReadingBox.className = 'rc-ReadingItem';
    const mainMarkBtn = document.createElement('button');
    mainMarkBtn.setAttribute('data-testid', 'mark-complete');
    mainMarkBtn.textContent = 'Mark as completed';
    mainReadingBox.appendChild(mainMarkBtn);
    mainRoot.appendChild(mainReadingBox);
    document.body.appendChild(mainRoot);

    assert.strictEqual(
      automator.isItemCompleted(),
      false,
      'Completed badges inside <aside>/<nav> must NOT mark <main> Reading item as completed'
    );
    const mainReadingRes = await automator.completeReadingOrSupplement('reading');
    assert.strictEqual(mainReadingRes.ok, true);
    assert.strictEqual(mainReadingRes.status, 'completed');
    assert.strictEqual(mainMarkBtn.clicked, 1, 'Visible Mark as completed button in <main> must be clicked');

    mainReadingBox.removeChild(mainMarkBtn);
    assert.strictEqual(
      automator.isItemCompleted(),
      false,
      'Sidebar badges alone must still yield isItemCompleted() === false'
    );

    // 2. Delayed <video> metadata (readyState: 0 -> 1 after 400ms) is awaited cleanly by completeCurrentItem()
    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/lecture/v-delayed/intro';
    const delayedMain = document.createElement('main');
    const delayedVideo = document.createElement('video');
    delayedVideo.readyState = 0;
    delayedVideo.duration = NaN;
    delayedVideo.muted = false;
    let delayedPlayMuted = null;
    delayedVideo.play = async () => {
      delayedPlayMuted = delayedVideo.muted;
    };
    delayedMain.appendChild(delayedVideo);
    document.body.appendChild(delayedMain);

    setTimeout(() => {
      delayedVideo.readyState = 1;
      delayedVideo.duration = 60;
      delayedVideo.dispatchEvent(new env.window.Event('loadedmetadata', { bubbles: true }));
    }, 400);

    const delayedVideoRes = await automator.completeCurrentItem({ automateVideosAudio: true });
    assert.strictEqual(delayedVideoRes.ok, true, 'Delayed <video> metadata must resolve cleanly');
    assert.strictEqual(delayedVideoRes.itemType, 'video');
    assert.strictEqual(delayedVideoRes.status, 'completed');
    assert.strictEqual(delayedPlayMuted, true, 'Delayed video must be muted during seek/play');
    assert.strictEqual(delayedVideo.muted, false, 'Original muted=false must be restored');
    assert.strictEqual(delayedVideo.currentTime, 60);
    assert.ok(delayedVideo.events.includes('ended'));

    // 3a. Auto-Advance with pauseOnAssignments: false (default) skips quiz_or_assignment & peer_assignment,
    //     completes subsequent reading, and stops cleanly when no Next button remains (End of Course)
    clearDom();
    delete env.storageData.pauseOnAssignments;
    Object.assign(env.storageData, {
      autoAdvanceEnabled: false,
      autoAdvanceDelayMs: 1000,
      minItemDelayMs: 1000,
      maxItemDelayMs: 1000,
      automateVideosAudio: true,
      automateReadings: true,
      automateUngradedPlugins: true
    });

    env.window.location.href = 'https://www.coursera.org/learn/ml/exam/q-skip/quiz-1';
    const skipMain1 = document.createElement('main');
    const skipH1 = document.createElement('h1');
    skipH1.textContent = 'Graded Quiz 1';
    skipMain1.appendChild(skipH1);

    const skipQuizPart = document.createElement('div');
    skipQuizPart.setAttribute('data-testid', 'part-Submission_0');
    const skipQuizRadio = document.createElement('input');
    skipQuizRadio.type = 'radio';
    skipQuizPart.appendChild(skipQuizRadio);
    skipMain1.appendChild(skipQuizPart);

    const skipQuizSubmit = document.createElement('button');
    skipQuizSubmit.textContent = 'Submit Quiz';
    skipMain1.appendChild(skipQuizSubmit);

    let skipPeerSubmit = null;
    let skipPeerNextBtn = null;
    let skipFinalMarkBtn = null;

    const skipQuizNextBtn = document.createElement('button');
    skipQuizNextBtn.setAttribute('data-testid', 'next-item-button');
    skipQuizNextBtn.textContent = 'Next';
    skipQuizNextBtn.addEventListener('click', () => {
      clearDom(true);
      env.window.location.href = 'https://www.coursera.org/learn/ml/peer/p-skip/proj/submit';

      const skipMain2 = document.createElement('main');
      const skipH2 = document.createElement('h1');
      skipH2.textContent = 'Peer Assignment 1';
      skipMain2.appendChild(skipH2);

      skipPeerSubmit = document.createElement('button');
      skipPeerSubmit.textContent = 'Submit Assignment';
      skipMain2.appendChild(skipPeerSubmit);

      skipPeerNextBtn = document.createElement('button');
      skipPeerNextBtn.setAttribute('data-testid', 'next-item-button');
      skipPeerNextBtn.textContent = 'Next';
      skipPeerNextBtn.addEventListener('click', () => {
        clearDom(true);
        env.window.location.href = 'https://www.coursera.org/learn/ml/supplement/r-final/summary';

        const skipMain3 = document.createElement('main');
        const skipH3 = document.createElement('h1');
        skipH3.textContent = 'Final Reading';
        skipMain3.appendChild(skipH3);

        const skipReadDiv = document.createElement('div');
        skipReadDiv.className = 'rc-ReadingItem';
        skipFinalMarkBtn = document.createElement('button');
        skipFinalMarkBtn.setAttribute('data-testid', 'mark-complete');
        skipFinalMarkBtn.textContent = 'Mark as completed';
        skipReadDiv.appendChild(skipFinalMarkBtn);
        skipMain3.appendChild(skipReadDiv);
        document.body.appendChild(skipMain3);

        env.window.navigation.dispatchEvent(new env.window.Event('currententrychange'));
      });
      skipMain2.appendChild(skipPeerNextBtn);
      document.body.appendChild(skipMain2);

      env.window.navigation.dispatchEvent(new env.window.Event('currententrychange'));
    });
    skipMain1.appendChild(skipQuizNextBtn);
    document.body.appendChild(skipMain1);

    await sendIpc({ type: 'SET_AUTO_ADVANCE', enabled: true });
    const skippedAndCompleted = await waitUntil(
      () =>
        env.storageData.autoAdvanceEnabled === false &&
        Boolean(skipFinalMarkBtn && skipFinalMarkBtn.clicked === 1),
      15000
    );
    assert.strictEqual(
      skippedAndCompleted,
      true,
      'Auto-Advance with default pauseOnAssignments:false must skip quiz & peer assignment, complete reading, and stop at End of Course'
    );
    assert.strictEqual(skipQuizNextBtn.clicked, 1);
    assert.strictEqual(skipQuizRadio.checked, false);
    assert.strictEqual(skipQuizSubmit.clicked || 0, 0);
    assert.strictEqual(skipPeerNextBtn && skipPeerNextBtn.clicked, 1);
    assert.strictEqual((skipPeerSubmit && skipPeerSubmit.clicked) || 0, 0);
    assert.strictEqual(skipFinalMarkBtn && skipFinalMarkBtn.clicked, 1);
    assert.strictEqual(document.getElementById('cqs-auto-pill'), null);

    // 3b. Auto-Advance with pauseOnAssignments: true pauses on quiz_or_assignment without clicking Next
    clearDom();
    env.storageData.pauseOnAssignments = true;
    env.window.location.href = 'https://www.coursera.org/learn/ml/exam/q-pause/quiz-2';
    const pauseMain = document.createElement('main');
    const pauseH1 = document.createElement('h1');
    pauseH1.textContent = 'Graded Quiz 2';
    pauseMain.appendChild(pauseH1);
    const pauseQuizPart = document.createElement('div');
    pauseQuizPart.setAttribute('data-testid', 'part-Submission_0');
    pauseMain.appendChild(pauseQuizPart);
    const pauseNextBtn = document.createElement('button');
    pauseNextBtn.setAttribute('data-testid', 'next-item-button');
    pauseNextBtn.textContent = 'Next';
    pauseMain.appendChild(pauseNextBtn);
    document.body.appendChild(pauseMain);

    await sendIpc({ type: 'SET_AUTO_ADVANCE', enabled: true });
    const pausedWhenEnabled = await waitUntil(() => env.storageData.autoAdvanceEnabled === false, 2500);
    assert.strictEqual(pausedWhenEnabled, true, 'Auto-Advance must pause on quiz_or_assignment when pauseOnAssignments: true');
    assert.strictEqual(pauseNextBtn.clicked || 0, 0, 'Must NOT click Next when pauseOnAssignments: true');
    assert.strictEqual(document.getElementById('cqs-auto-pill'), null);
    const pauseStatus = await sendIpc({ type: 'GET_AUTO_ADVANCE_STATUS' });
    assert.strictEqual(pauseStatus.enabled, false);
    assert.strictEqual(pauseStatus.currentItemType, 'quiz_or_assignment');

    // ------------------------------------------------------------------
    // I. v5.0.0 Phase 1A Regressions: /gradedLti/, 16x playback fallback,
    //    Full Autopilot quiz loop, and In-Video Quiz Overlay Observer
    // ------------------------------------------------------------------
    // 1. /gradedLti/ classifies as 'external_app' (never 'quiz_or_assignment'),
    //    returns paused guidance manually, and skips cleanly in Auto-Advance when automateLabsAndLti: false
    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/gradedLti/lti-99/external-tool';
    assert.strictEqual(
      automator.detectCurrentCourseItem().itemType,
      'external_app',
      '/gradedLti/ must classify as external_app, never quiz_or_assignment'
    );
    const ltiManualRes = await automator.completeCurrentItem({ automateLabsAndLti: false });
    assert.strictEqual(ltiManualRes.ok, false);
    assert.strictEqual(ltiManualRes.itemType, 'external_app');
    assert.strictEqual(ltiManualRes.status, 'paused');

    Object.assign(env.storageData, {
      autoAdvanceEnabled: false,
      autoAdvanceDelayMs: 1000,
      minItemDelayMs: 1000,
      maxItemDelayMs: 1000,
      automateLabsAndLti: false,
      pauseOnAssignments: false,
      automateReadings: true
    });
    const ltiMain = document.createElement('main');
    let ltiFollowupMark = null;
    const ltiNextBtn = document.createElement('button');
    ltiNextBtn.setAttribute('data-testid', 'next-item-button');
    ltiNextBtn.textContent = 'Next';
    ltiNextBtn.addEventListener('click', () => {
      clearDom(true);
      env.window.location.href = 'https://www.coursera.org/learn/ml/supplement/post-lti/reading';
      const postLtiMain = document.createElement('main');
      const postLtiRead = document.createElement('div');
      postLtiRead.className = 'rc-ReadingItem';
      ltiFollowupMark = document.createElement('button');
      ltiFollowupMark.setAttribute('data-testid', 'mark-complete');
      ltiFollowupMark.textContent = 'Mark as completed';
      postLtiRead.appendChild(ltiFollowupMark);
      postLtiMain.appendChild(postLtiRead);
      document.body.appendChild(postLtiMain);
      env.window.navigation.dispatchEvent(new env.window.Event('currententrychange'));
    });
    ltiMain.appendChild(ltiNextBtn);
    document.body.appendChild(ltiMain);

    await sendIpc({ type: 'SET_AUTO_ADVANCE', enabled: true });
    const ltiSkippedCleanly = await waitUntil(
      () => env.storageData.autoAdvanceEnabled === false && Boolean(ltiFollowupMark && ltiFollowupMark.clicked === 1),
      8500
    );
    assert.strictEqual(ltiSkippedCleanly, true, 'Auto-Advance must skip /gradedLti/ when automateLabsAndLti:false');
    assert.strictEqual(ltiNextBtn.clicked, 1);

    // 2. Muted 16x playback fallback engages when instant seek does not trigger ended,
    //    and restores original playbackRate and muted state
    clearDom();
    const fbVid = document.createElement('video');
    fbVid.readyState = 4;
    fbVid.duration = 40;
    fbVid.muted = false;
    fbVid.playbackRate = 1;
    const fbPlayObservations = [];
    fbVid.play = async () => {
      fbPlayObservations.push({ muted: fbVid.muted, playbackRate: fbVid.playbackRate });
      if (fbPlayObservations.length === 2) {
        setTimeout(() => {
          fbVid.dispatchEvent(new env.window.Event('ended', { bubbles: true }));
        }, 30);
      }
    };
    const fbRes = await automator.completeMediaElement(fbVid, 'video', {
      settings: { enablePlaybackFallback16x: true },
      fallbackTimeoutMs: 500
    });
    assert.strictEqual(fbRes.ok, true);
    assert.strictEqual(fbRes.status, 'completed');
    assert.strictEqual(fbRes.used16xFallback, true, '16x fallback must engage when seek does not fire ended');
    assert.strictEqual(fbPlayObservations.length, 2);
    assert.strictEqual(fbPlayObservations[1].muted, true, '16x fallback must stay muted');
    assert.strictEqual(fbPlayObservations[1].playbackRate, 16, '16x fallback must set playbackRate=16');
    assert.strictEqual(fbVid.playbackRate, 1, 'Original playbackRate must be restored');
    assert.strictEqual(fbVid.muted, false, 'Original muted=false must be restored');

    // When enablePlaybackFallback16x: false, 16x fallback must NOT run
    const noFbVid = document.createElement('video');
    noFbVid.readyState = 4;
    noFbVid.duration = 20;
    noFbVid.muted = false;
    noFbVid.playbackRate = 1.25;
    let noFbPlays = 0;
    noFbVid.play = async () => {
      noFbPlays++;
    };
    const noFbRes = await automator.completeMediaElement(noFbVid, 'video', {
      settings: { enablePlaybackFallback16x: false }
    });
    assert.strictEqual(noFbRes.ok, true);
    assert.strictEqual(noFbRes.used16xFallback, false);
    assert.strictEqual(noFbPlays, 1);
    assert.strictEqual(noFbVid.playbackRate, 1.25);
    assert.strictEqual(noFbVid.muted, false);

    // 3. Full Autopilot Quiz Loop vs Co-Pilot safety rules
    function buildQuizAttemptDom(targetMain) {
      const qPart = document.createElement('div');
      qPart.setAttribute('data-testid', 'part-Submission_0');
      const qPrompt = document.createElement('p');
      qPrompt.textContent = 'What is 2 + 2?';
      qPart.appendChild(qPrompt);
      const qRadios = ['3', '4'].map((txt, idx) => {
        const lbl = document.createElement('label');
        const r = document.createElement('input');
        r.type = 'radio';
        r.id = `auto_r_${idx}`;
        lbl.appendChild(r);
        lbl.appendChild(document.createTextNode(txt));
        qPart.appendChild(lbl);
        return r;
      });
      targetMain.appendChild(qPart);

      const honorLbl = document.createElement('label');
      const honorBox = document.createElement('input');
      honorBox.type = 'checkbox';
      honorBox.setAttribute('aria-label', 'I agree to the Coursera Honor Code');
      honorLbl.appendChild(honorBox);
      honorLbl.appendChild(document.createTextNode('I agree to the Coursera Honor Code'));
      targetMain.appendChild(honorLbl);

      const submitBtn = document.createElement('button');
      submitBtn.setAttribute('data-testid', 'submit-button');
      submitBtn.textContent = 'Submit';
      targetMain.appendChild(submitBtn);

      return { qRadios, honorBox, submitBtn };
    }

    // 3a. Co-Pilot mode (default) NEVER clicks Start Assignment, Honor Code, or Submit
    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/exam/q-copilot/quiz';
    const copilotMain = document.createElement('main');
    const copilotStartBtn = document.createElement('button');
    copilotStartBtn.setAttribute('data-testid', 'start-assignment-button');
    copilotStartBtn.textContent = 'Start Assignment';
    copilotMain.appendChild(copilotStartBtn);
    document.body.appendChild(copilotMain);

    const copilotLandingRes = await automator.completeCurrentItem({
      autopilotMode: 'copilot',
      autoSubmitQuizzes: true
    });
    assert.strictEqual(copilotLandingRes.ok, false);
    assert.strictEqual(copilotLandingRes.status, 'paused');
    assert.strictEqual(copilotStartBtn.clicked || 0, 0, 'Co-Pilot must NEVER click Start Assignment');

    clearDom();
    const copilotAttemptMain = document.createElement('main');
    const copilotControls = buildQuizAttemptDom(copilotAttemptMain);
    document.body.appendChild(copilotAttemptMain);
    const copilotAttemptRes = await automator.completeCurrentItem({
      autopilotMode: 'copilot',
      autoSubmitQuizzes: true
    });
    assert.strictEqual(copilotAttemptRes.ok, false);
    assert.strictEqual(copilotAttemptRes.status, 'paused');
    assert.strictEqual(copilotControls.honorBox.checked, false, 'Co-Pilot must NEVER check Honor Code');
    assert.strictEqual(copilotControls.submitBtn.clicked || 0, 0, 'Co-Pilot must NEVER click Submit');

    // 3b. Full Autopilot + autoSubmitQuizzes: true -> Start Assignment -> Solve -> Dwell -> Honor Code -> Submit
    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/exam/q-full-pass/quiz';
    Object.assign(env.storageData, {
      autopilotMode: 'full_autopilot',
      autoSubmitQuizzes: true,
      minConfidenceToSubmit: 0.85,
      minQuizDwellSec: 1
    });

    let fullPassControls = null;
    const fsmEvents = [];
    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'FSM_STEP_REPORT') {
        fsmEvents.push(msg.report && msg.report.event);
        const ev = msg.report && msg.report.event;
        const nextActionMap = {
          QUIZ_LANDING: 'ENTER_QUIZ',
          QUIZ_ATTEMPT: 'SOLVE_QUIZ',
          QUIZ_SOLVED: 'WAIT_DWELL_AND_SUBMIT',
          QUIZ_SUBMITTED: 'CHECK_RESULT_OR_RETRY'
        };
        return { ok: true, nextAction: nextActionMap[ev] || 'PAUSE', session: {} };
      }
      if (msg.type === 'SOLVE_QUESTIONS') {
        return {
          ok: true,
          answers: [{ questionIndex: 0, type: 'single_choice', selectedIndices: [1], confidence: 0.94 }]
        };
      }
      return { ok: true };
    });

    const fullPassMain = document.createElement('main');
    const fullStartBtn = document.createElement('button');
    fullStartBtn.setAttribute('data-testid', 'start-assignment-button');
    fullStartBtn.textContent = 'Start Assignment';
    fullStartBtn.addEventListener('click', () => {
      for (const ch of fullPassMain.childNodes.slice()) {
        fullPassMain.removeChild(ch);
      }
      env.window.location.href = 'https://www.coursera.org/learn/ml/exam/q-full-pass/quiz/attempt';
      fullPassControls = buildQuizAttemptDom(fullPassMain);
      fullPassControls.submitBtn.addEventListener('click', () => {
        env.window.location.href = 'https://www.coursera.org/learn/ml/exam/q-full-pass/quiz/submitted';
      });
    });
    fullPassMain.appendChild(fullStartBtn);
    document.body.appendChild(fullPassMain);

    const quizStartMs = Date.now();
    const fullPassRes = await automator.completeCurrentItem();
    const quizElapsedMs = Date.now() - quizStartMs;
    assert.strictEqual(fullPassRes.ok, true);
    assert.strictEqual(fullPassRes.status, 'submitted');
    assert.strictEqual(fullStartBtn.clicked, 1, 'Full Autopilot must click Start Assignment');
    assert.ok(fullPassControls, 'Attempt DOM must be mounted');
    assert.strictEqual(fullPassControls.qRadios[1].checked, true, 'Full Autopilot must select solved option');
    assert.ok(quizElapsedMs >= 900, `Full Autopilot must enforce minQuizDwellSec (elapsed ${quizElapsedMs}ms)`);
    assert.strictEqual(fullPassControls.honorBox.checked, true, 'Full Autopilot must check Honor Code');
    assert.strictEqual(fullPassControls.submitBtn.clicked, 1, 'Full Autopilot must click Submit when gate passes');
    assert.deepStrictEqual(fsmEvents, ['QUIZ_LANDING', 'QUIZ_ATTEMPT', 'QUIZ_SOLVED', 'QUIZ_SUBMITTED']);

    // 3c. Full Autopilot pauses without clicking Submit if confidence < minConfidenceToSubmit
    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/exam/q-low-conf/quiz/attempt';
    Object.assign(env.storageData, {
      autopilotMode: 'full_autopilot',
      autoSubmitQuizzes: true,
      minConfidenceToSubmit: 0.85,
      minQuizDwellSec: 0
    });
    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'FSM_STEP_REPORT') {
        const ev = msg.report && msg.report.event;
        return {
          ok: true,
          nextAction: ev === 'QUIZ_SOLVED' ? 'PAUSE' : 'SOLVE_QUIZ',
          session: { lastError: 'Confidence below threshold' }
        };
      }
      if (msg.type === 'SOLVE_QUESTIONS') {
        return {
          ok: true,
          answers: [{ questionIndex: 0, type: 'single_choice', selectedIndices: [0], confidence: 0.62 }]
        };
      }
      return { ok: true };
    });
    const lowConfMain = document.createElement('main');
    const lowConfControls = buildQuizAttemptDom(lowConfMain);
    document.body.appendChild(lowConfMain);

    const lowConfRes = await automator.completeCurrentItem();
    assert.strictEqual(lowConfRes.ok, false);
    assert.strictEqual(lowConfRes.status, 'paused');
    assert.strictEqual(lowConfControls.qRadios[0].checked, true);
    assert.strictEqual(lowConfControls.honorBox.checked, false, 'Low confidence must NOT check Honor Code');
    assert.strictEqual(lowConfControls.submitBtn.clicked || 0, 0, 'Low confidence must NOT click Submit');

    // 4. In-Video Quiz Overlay Observer detects overlay MCQ inside /lecture/ in Full Autopilot mode
    //    and cleans up cleanly on cleanup()
    clearDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/lecture/v-invideo/neural-nets';
    Object.assign(env.storageData, {
      autopilotMode: 'full_autopilot',
      autoAdvanceEnabled: false,
      autoAdvanceDelayMs: 1000,
      minItemDelayMs: 1000,
      maxItemDelayMs: 1000,
      automateVideosAudio: false,
      pauseOnAssignments: false
    });

    let overlaySolveCount = 0;
    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'SOLVE_QUESTIONS') {
        overlaySolveCount++;
        return {
          ok: true,
          answers: [{ questionIndex: 0, type: 'single_choice', selectedIndices: [1], confidence: 0.96 }]
        };
      }
      return { ok: true };
    });

    const lectureMain = document.createElement('main');
    const lectureVid = document.createElement('video');
    lectureVid.readyState = 4;
    lectureVid.duration = 60;
    lectureMain.appendChild(lectureVid);
    document.body.appendChild(lectureMain);

    await sendIpc({ type: 'SET_AUTO_ADVANCE', enabled: true });
    assert.ok(env.activeObservers.size >= 1, 'In-video quiz MutationObserver must be active');

    const overlayBox = document.createElement('div');
    overlayBox.setAttribute('data-testid', 'in-video-quiz');
    const overlayPrompt = document.createElement('p');
    overlayPrompt.textContent = 'Which activation outputs probabilities?';
    overlayBox.appendChild(overlayPrompt);
    const overlayRadios = ['ReLU', 'Softmax'].map((optText, idx) => {
      const lbl = document.createElement('label');
      const r = document.createElement('input');
      r.type = 'radio';
      r.id = `ivq_${idx}`;
      lbl.appendChild(r);
      lbl.appendChild(document.createTextNode(optText));
      overlayBox.appendChild(lbl);
      return r;
    });
    const overlaySubmitBtn = document.createElement('button');
    overlaySubmitBtn.textContent = 'Submit';
    overlayBox.appendChild(overlaySubmitBtn);
    lectureMain.appendChild(overlayBox);

    // Notify attached MutationObserver(s) of DOM insertion
    for (const obs of Array.from(env.activeObservers)) {
      obs.cb([]);
    }

    const overlayHandled = await waitUntil(
      () => overlaySolveCount === 1 && overlaySubmitBtn.clicked === 1,
      2500
    );
    assert.strictEqual(overlayHandled, true, 'In-video quiz overlay must be solved and submitted in Full Autopilot');
    assert.strictEqual(overlayRadios[1].checked, true, 'Solved overlay radio option must be checked');

    automator.cleanup();
    assert.strictEqual(env.activeObservers.size, 0, 'cleanup() must disconnect in-video quiz observer');
    assert.strictEqual(document.getElementById('cqs-auto-pill'), null, 'cleanup() must remove Auto-Advance pill');
  }),

  test('Section J: Phase 2 Agents (dialogue_agent, peer_agent, archive_exporter) + course_automator & content.js integration', async () => {
    const env = createMockDomEnv();
    const { document } = env;
    vm.createContext(env.window);

    // Provide DataTransfer supporting both file uploads (items.add/files) and clipboard drafts
    env.window.DataTransfer = class MockDataTransfer {
      constructor() {
        const fileList = [];
        this.files = fileList;
        this.items = {
          add(file) {
            fileList.push(file);
          }
        };
        this.data = new Map();
      }
      setData(t, v) {
        this.data.set(t, v);
      }
      getData(t) {
        return this.data.get(t) || '';
      }
    };

    for (const f of CONTENT_SCRIPT_FILES) {
      vm.runInContext(readRepoFile(f), env.window, { filename: f });
    }

    const { dialogueAgent, peerAgent, archiveExporter, automator } = env.window.CQS;
    const listener = env.listeners[0];
    assert.ok(dialogueAgent, 'window.CQS.dialogueAgent must be registered');
    assert.ok(peerAgent, 'window.CQS.peerAgent must be registered');
    assert.ok(archiveExporter, 'window.CQS.archiveExporter must be registered');
    assert.ok(automator, 'window.CQS.automator must be registered');

    function sendIpc(msg) {
      return new Promise((resolve) => {
        let settled = false;
        const isAsync = listener(msg, null, (res) => {
          settled = true;
          resolve(res);
        });
        if (!isAsync && !settled) {
          resolve({ ok: false, error: 'Listener did not respond' });
        }
      });
    }

    function resetDom() {
      for (const ch of document.body.childNodes.slice()) {
        document.body.removeChild(ch);
      }
      env.setPerformanceEntries([]);
    }

    // ------------------------------------------------------------------
    // J1. content/dialogue_agent.js — detection, text chat switch, Co-Pilot vs Full Autopilot, maxTurns, abort/cleanup, discussion
    // ------------------------------------------------------------------
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/dialogue/d1/roleplay';
    assert.strictEqual(dialogueAgent.isCoachDialoguePage(), false, 'No <main> must return false');

    const dlgMain = document.createElement('main');
    const dlgHeading = document.createElement('h1');
    dlgHeading.textContent = 'Stakeholder Role-Play';
    dlgMain.appendChild(dlgHeading);

    const textModeBtn = document.createElement('button');
    textModeBtn.textContent = 'Use text chat';
    dlgMain.appendChild(textModeBtn);

    const logBox = document.createElement('div');
    logBox.setAttribute('role', 'log');
    const coachMsg1 = document.createElement('div');
    coachMsg1.setAttribute('data-testid', 'coach-message-1');
    coachMsg1.textContent = 'Coach: What metric matters most here?';
    logBox.appendChild(coachMsg1);
    dlgMain.appendChild(logBox);

    const chatInput = document.createElement('textarea');
    chatInput.setAttribute('placeholder', 'Type your response');
    dlgMain.appendChild(chatInput);

    const sendBtn = document.createElement('button');
    sendBtn.textContent = 'Send';
    dlgMain.appendChild(sendBtn);
    document.body.appendChild(dlgMain);

    assert.strictEqual(dialogueAgent.isCoachDialoguePage(), true);
    assert.strictEqual(dialogueAgent.isDiscussionPromptPage(), false);

    // Co-Pilot mode (autoSend: false): switches to text chat, drafts reply, never clicks Send
    let agentCallCount = 0;
    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'GENERATE_AGENT_COMPLETION') {
        agentCallCount++;
        return { ok: true, text: `Turn ${agentCallCount}: Focus on recall for safety-critical predictions.` };
      }
      return { ok: false };
    });

    const copilotDlgRes = await dialogueAgent.runCoachDialogue({ autoSend: false });
    assert.strictEqual(copilotDlgRes.ok, true);
    assert.strictEqual(copilotDlgRes.status, 'drafted');
    assert.strictEqual(textModeBtn.clicked, 1, 'selectTextChatMode() must click Use text chat button');
    assert.ok(chatInput.value.includes('Turn 1:'));
    assert.strictEqual(sendBtn.clicked || 0, 0, 'Co-Pilot must NEVER click Send');

    // Full Autopilot mode (autoSend: true): paced multi-turn completion via MutationObserver
    let sendTurnCounter = 0;
    sendBtn.addEventListener('click', () => {
      sendTurnCounter++;
      setTimeout(() => {
        if (sendTurnCounter === 1) {
          const coachMsg2 = document.createElement('div');
          coachMsg2.setAttribute('data-testid', 'coach-message-2');
          coachMsg2.textContent = 'Coach: Good, now explain precision tradeoff.';
          logBox.appendChild(coachMsg2);
        } else {
          const doneBanner = document.createElement('div');
          doneBanner.setAttribute('role', 'status');
          doneBanner.textContent = 'All tasks completed';
          dlgMain.appendChild(doneBanner);
        }
        for (const obs of Array.from(env.activeObservers)) {
          obs.cb([]);
        }
      }, 10);
    });

    const autoDlgRes = await dialogueAgent.runCoachDialogue({
      autoSend: true,
      maxTurns: 5,
      paceDelayMs: 0,
      replyTimeoutMs: 500
    });
    assert.strictEqual(autoDlgRes.ok, true);
    assert.strictEqual(autoDlgRes.status, 'completed');
    assert.strictEqual(autoDlgRes.turnsUsed, 2);
    assert.strictEqual(sendBtn.clicked, 2);

    // maxTurns enforcement when completion banner never appears
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/dialogue/d2/practice';
    const maxMain = document.createElement('main');
    const maxInput = document.createElement('textarea');
    const maxSend = document.createElement('button');
    maxSend.textContent = 'Send';
    const maxLog = document.createElement('div');
    maxSend.addEventListener('click', () => {
      setTimeout(() => {
        const reply = document.createElement('div');
        reply.setAttribute('data-testid', 'coach-message-next');
        reply.textContent = 'Coach: Continue.';
        maxLog.appendChild(reply);
        for (const obs of Array.from(env.activeObservers)) {
          obs.cb([]);
        }
      }, 10);
    });
    maxMain.appendChild(maxLog);
    maxMain.appendChild(maxInput);
    maxMain.appendChild(maxSend);
    document.body.appendChild(maxMain);

    const maxTurnsRes = await dialogueAgent.runCoachDialogue({
      autoSend: true,
      maxTurns: 2,
      paceDelayMs: 0,
      replyTimeoutMs: 500
    });
    assert.strictEqual(maxTurnsRes.ok, true);
    assert.strictEqual(maxTurnsRes.status, 'max_turns_reached');
    assert.strictEqual(maxTurnsRes.turnsUsed, 2);

    // abort() / cleanup() cancels active run cleanly
    env.setRuntimeHandler(
      () => new Promise((resolve) => setTimeout(() => resolve({ ok: true, text: 'Late reply' }), 25))
    );
    const abortedPromise = dialogueAgent.runCoachDialogue({ autoSend: true, maxTurns: 3, paceDelayMs: 0 });
    await new Promise((r) => setTimeout(r, 5));
    dialogueAgent.abort();
    const abortedRes = await abortedPromise;
    assert.strictEqual(abortedRes.ok, false);
    assert.strictEqual(abortedRes.aborted, true);
    assert.strictEqual(abortedRes.status, 'aborted');
    dialogueAgent.cleanup();
    assert.strictEqual(env.activeObservers.size, 0);

    // Discussion Prompt: Mark as completed (no composer) -> completed
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/discussionPrompt/disc1/reflect';
    const discMarkMain = document.createElement('main');
    const discPromptP = document.createElement('p');
    discPromptP.textContent = 'Reflect on overfitting in real-world deployments.';
    const discMarkBtn = document.createElement('button');
    discMarkBtn.textContent = 'Mark as completed';
    discMarkMain.appendChild(discPromptP);
    discMarkMain.appendChild(discMarkBtn);
    document.body.appendChild(discMarkMain);

    assert.strictEqual(dialogueAgent.isDiscussionPromptPage(), true);
    const discMarkRes = await dialogueAgent.runDiscussionPrompt({ autoPost: false });
    assert.strictEqual(discMarkRes.ok, true);
    assert.strictEqual(discMarkRes.status, 'completed');
    assert.strictEqual(discMarkBtn.clicked, 1);

    // Discussion Prompt: composer present -> autoPost: false drafts without clicking Post; autoPost: true posts
    resetDom();
    const discPostMain = document.createElement('main');
    const discH1 = document.createElement('h1');
    discH1.textContent = 'Ethics Discussion';
    const discP = document.createElement('p');
    discP.textContent = 'Discuss dataset bias mitigation strategies in production.';
    const discTextarea = document.createElement('textarea');
    const discPostBtn = document.createElement('button');
    discPostBtn.textContent = 'Post';
    discPostMain.appendChild(discH1);
    discPostMain.appendChild(discP);
    discPostMain.appendChild(discTextarea);
    discPostMain.appendChild(discPostBtn);
    document.body.appendChild(discPostMain);

    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'GENERATE_AGENT_COMPLETION') {
        return { ok: true, text: 'Stratified auditing and representative sampling reduce dataset bias.' };
      }
      return { ok: false };
    });

    const discDraftRes = await dialogueAgent.runDiscussionPrompt({ autoPost: false });
    assert.strictEqual(discDraftRes.ok, true);
    assert.strictEqual(discDraftRes.status, 'drafted');
    assert.ok(discTextarea.value.includes('Stratified auditing'));
    assert.strictEqual(discPostBtn.clicked || 0, 0, 'autoPost: false must NOT click Post');

    const discAutoPostRes = await dialogueAgent.runDiscussionPrompt({
      autoPost: true,
      paceDelayMs: 0,
      postConfirmDelayMs: 0
    });
    assert.strictEqual(discAutoPostRes.ok, true);
    assert.strictEqual(discAutoPostRes.status, 'posted');
    assert.strictEqual(discPostBtn.clicked, 1, 'autoPost: true must click Post');

    // ------------------------------------------------------------------
    // J2. content/peer_agent.js — getCleanUrl, attachments, submission & review flows
    // ------------------------------------------------------------------
    const dirtyUrl =
      'http://www.coursera.org/learn/ml/peer/item1/proj?tab=review&submissionId=42&utm_source=mail&utm_medium=cpc&fbclid=fb1&gclid=g1&trk=t1&trkCampaign=c1&ref=home&source=share';
    const cleanedUrl = peerAgent.getCleanUrl(dirtyUrl);
    assert.strictEqual(
      cleanedUrl,
      'https://www.coursera.org/learn/ml/peer/item1/proj?tab=review&submissionId=42',
      'getCleanUrl() must upgrade to HTTPS, strip tracking params, and preserve functional params'
    );

    // generateAttachmentFile() for .txt, .md, .py, and pure-JS .pdf
    const txtFile = peerAgent.generateAttachmentFile({ filename: 'notes.txt', content: 'Plain text notes' });
    assert.strictEqual(txtFile.name, 'notes.txt');
    assert.ok(txtFile.type.includes('text/plain'));
    assert.strictEqual(await txtFile.text(), 'Plain text notes');

    const mdFile = peerAgent.generateAttachmentFile({ filename: 'summary.md', content: '# Summary\nDone' });
    assert.strictEqual(mdFile.name, 'summary.md');
    assert.ok(mdFile.type.includes('text/markdown'));
    assert.strictEqual(await mdFile.text(), '# Summary\nDone');

    const pyFile = peerAgent.generateAttachmentFile({ filename: 'solution.py', content: 'def solve():\n    return 42\n' });
    assert.strictEqual(pyFile.name, 'solution.py');
    assert.ok(pyFile.type.includes('python'));
    assert.ok((await pyFile.text()).includes('return 42'));

    const pdfFile = peerAgent.generateAttachmentFile({ filename: 'report.pdf', content: 'Coursera Capstone Report (ASCII)' });
    assert.strictEqual(pdfFile.name, 'report.pdf');
    assert.strictEqual(pdfFile.type, 'application/pdf');
    const pdfRaw = Buffer.from(await pdfFile.arrayBuffer()).toString('latin1');
    assert.ok(pdfRaw.startsWith('%PDF-1.4\n'), 'PDF must start with %PDF-1.4');
    assert.ok(pdfRaw.includes('\nxref\n'), 'PDF must contain xref table');
    assert.ok(pdfRaw.includes('\ntrailer\n'), 'PDF must contain trailer');
    assert.ok(pdfRaw.includes('\nstartxref\n'), 'PDF must contain startxref');
    assert.ok(pdfRaw.endsWith('%%EOF'), 'PDF must end with %%EOF');

    // attachFileToInput() populates input.files and dispatches input + change
    const attachInput = document.createElement('input');
    attachInput.type = 'file';
    const attachRes = peerAgent.attachFileToInput(attachInput, pdfFile);
    assert.strictEqual(attachRes.ok, true);
    assert.strictEqual(attachInput.files.length, 1);
    assert.strictEqual(attachInput.files[0].name, 'report.pdf');
    assert.ok(attachInput.events.includes('input'), 'attachFileToInput must dispatch input event');
    assert.ok(attachInput.events.includes('change'), 'attachFileToInput must dispatch change event');

    // runPeerSubmission(): Co-Pilot (autoSubmit: false) drafts vs Full Autopilot (autoSubmit: true) submits
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/peer/p1/capstone/submit?utm_source=email';
    const peerSubMain = document.createElement('main');
    const peerTitle = document.createElement('h1');
    peerTitle.textContent = 'Capstone Peer Submission';
    const peerPromptInput = document.createElement('textarea');
    peerPromptInput.setAttribute('aria-label', 'Project Summary');
    const peerFileInput = document.createElement('input');
    peerFileInput.type = 'file';
    peerFileInput.setAttribute('accept', '.pdf');
    const honorCb = document.createElement('input');
    honorCb.type = 'checkbox';
    honorCb.setAttribute('aria-label', 'Honor Code agreement');
    const honorName = document.createElement('input');
    honorName.type = 'text';
    honorName.setAttribute('aria-label', 'Type your full name for Honor Code');
    const peerSubmitBtn = document.createElement('button');
    peerSubmitBtn.textContent = 'Submit';
    peerSubMain.appendChild(peerTitle);
    peerSubMain.appendChild(peerPromptInput);
    peerSubMain.appendChild(peerFileInput);
    peerSubMain.appendChild(honorCb);
    peerSubMain.appendChild(honorName);
    peerSubMain.appendChild(peerSubmitBtn);
    document.body.appendChild(peerSubMain);

    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'GENERATE_AGENT_COMPLETION') {
        return {
          ok: true,
          parsed: {
            textResponses: [{ fieldIndex: 0, value: 'End-to-end ML pipeline analysis.' }],
            attachments: [{ fileIndex: 0, filename: 'capstone.pdf', extension: '.pdf', content: 'Capstone findings.' }]
          }
        };
      }
      return { ok: false };
    });

    const peerDraftRes = await peerAgent.runPeerSubmission({ autoSubmit: false });
    assert.strictEqual(peerDraftRes.ok, true);
    assert.strictEqual(peerDraftRes.status, 'drafted');
    assert.strictEqual(peerDraftRes.filledTextCount, 1);
    assert.deepStrictEqual(Array.from(peerDraftRes.attachedFiles), ['capstone.pdf']);
    assert.strictEqual(peerPromptInput.value, 'End-to-end ML pipeline analysis.');
    assert.strictEqual(peerFileInput.files.length, 1);
    assert.strictEqual(honorCb.checked, false, 'autoSubmit: false must NOT check Honor Code');
    assert.strictEqual(peerSubmitBtn.clicked || 0, 0, 'autoSubmit: false must NOT click Submit');
    assert.ok(!peerDraftRes.shareUrl.includes('utm_source'), 'shareUrl must be cleaned');

    const peerAutoSubmitRes = await peerAgent.runPeerSubmission({
      autoSubmit: true,
      paceDelayMs: 0,
      confirmDelayMs: 0,
      learnerName: 'Ada Lovelace'
    });
    assert.strictEqual(peerAutoSubmitRes.ok, true);
    assert.strictEqual(peerAutoSubmitRes.status, 'submitted');
    assert.strictEqual(honorCb.checked, true, 'autoSubmit: true must check Honor Code');
    assert.strictEqual(honorName.value, 'Ada Lovelace');
    assert.strictEqual(peerSubmitBtn.clicked, 1, 'autoSubmit: true must click Submit');

    // runPeerReviews(): rubric radios + feedback box (drafted vs submitted)
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/peer/p1/capstone/give-feedback';
    const revMain = document.createElement('main');
    const subArticle = document.createElement('article');
    subArticle.textContent = 'Peer submission explains cross-validation clearly.';
    const fieldset = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent = 'Clarity of explanation';
    fieldset.appendChild(legend);
    const revRadios = ['Needs work', 'Good', 'Excellent'].map((lblText, idx) => {
      const r = document.createElement('input');
      r.type = 'radio';
      r.name = 'criterion_0';
      r.setAttribute('aria-label', lblText);
      r.value = String(idx);
      fieldset.appendChild(r);
      return r;
    });
    const revFeedback = document.createElement('textarea');
    revFeedback.setAttribute('aria-label', 'Constructive feedback');
    const revSubmitBtn = document.createElement('button');
    revSubmitBtn.textContent = 'Submit review';
    revMain.appendChild(subArticle);
    revMain.appendChild(fieldset);
    revMain.appendChild(revFeedback);
    revMain.appendChild(revSubmitBtn);
    document.body.appendChild(revMain);

    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'GENERATE_AGENT_COMPLETION') {
        return {
          ok: true,
          parsed: {
            selections: [{ criterionIndex: 0, optionIndex: 2 }],
            feedbacks: [{ fieldIndex: 0, text: 'Well-structured cross-validation explanation.' }]
          }
        };
      }
      return { ok: false };
    });

    const revDraftRes = await peerAgent.runPeerReviews({ autoSubmit: false });
    assert.strictEqual(revDraftRes.ok, true);
    assert.strictEqual(revDraftRes.status, 'drafted');
    assert.strictEqual(revRadios[2].checked, true);
    assert.strictEqual(revFeedback.value, 'Well-structured cross-validation explanation.');
    assert.strictEqual(revSubmitBtn.clicked || 0, 0);

    const revAutoRes = await peerAgent.runPeerReviews({
      autoSubmit: true,
      reviewCount: 1,
      paceDelayMs: 0
    });
    assert.strictEqual(revAutoRes.ok, true);
    assert.strictEqual(revAutoRes.status, 'completed');
    assert.strictEqual(revAutoRes.reviewsCompleted, 1);
    assert.strictEqual(revSubmitBtn.clicked, 1);

    // ------------------------------------------------------------------
    // J3. content/archive_exporter.js — STORE ZIP binary format, CRC-32, DOM scraping & exportArchiveVault()
    // ------------------------------------------------------------------
    const utf8Text = 'Coursera Archive café 🚀\nLine 2';
    const zipBlob = archiveExporter.buildZipBlob([
      { name: 'notes/readme.txt', content: utf8Text }
    ]);
    const zipBuf = Buffer.from(await zipBlob.arrayBuffer());

    // Local File Header (PK\x03\x04)
    assert.strictEqual(zipBuf.readUInt32LE(0), 0x04034b50, 'ZIP must start with PK\\x03\\x04 local header');
    assert.strictEqual(zipBuf.readUInt16LE(8), 0, 'ZIP compression method must be 0 (STORE)');
    const expectedCrc = zlib.crc32(Buffer.from(utf8Text, 'utf8')) >>> 0;
    const expectedBytes = Buffer.from(utf8Text, 'utf8');
    assert.strictEqual(zipBuf.readUInt32LE(14), expectedCrc, 'Local header CRC-32 must match UTF-8 bytes');
    assert.strictEqual(zipBuf.readUInt32LE(18), expectedBytes.length, 'Compressed size must match UTF-8 byte length');
    assert.strictEqual(zipBuf.readUInt32LE(22), expectedBytes.length, 'Uncompressed size must match UTF-8 byte length');
    const nameLen = zipBuf.readUInt16LE(26);
    assert.strictEqual(zipBuf.subarray(30, 30 + nameLen).toString('utf8'), 'notes/readme.txt');
    const dataStart = 30 + nameLen;
    assert.strictEqual(zipBuf.subarray(dataStart, dataStart + expectedBytes.length).toString('utf8'), utf8Text);

    // Central Directory Header (PK\x01\x02)
    const cdOffset = dataStart + expectedBytes.length;
    assert.strictEqual(zipBuf.readUInt32LE(cdOffset), 0x02014b50, 'Central directory must have PK\\x01\\x02 signature');
    assert.strictEqual(zipBuf.readUInt32LE(cdOffset + 16), expectedCrc, 'Central dir CRC-32 must match');
    assert.strictEqual(zipBuf.readUInt32LE(cdOffset + 42), 0, 'Central dir local header offset must be 0');

    // End of Central Directory (PK\x05\x06)
    const eocdOffset = zipBuf.length - 22;
    assert.strictEqual(zipBuf.readUInt32LE(eocdOffset), 0x06054b50, 'EOCD must have PK\\x05\\x06 signature');
    assert.strictEqual(zipBuf.readUInt16LE(eocdOffset + 8), 1, 'EOCD disk entry count must be 1');
    assert.strictEqual(zipBuf.readUInt16LE(eocdOffset + 10), 1, 'EOCD total entry count must be 1');
    assert.strictEqual(zipBuf.readUInt32LE(eocdOffset + 16), cdOffset, 'EOCD central dir offset must match');

    // collectCourseArtifacts() & exportArchiveVault()
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/deep-learning/lecture/lec1/intro?utm_source=nav';
    document.title = 'Intro Lecture - Coursera';
    const navOutline = document.createElement('nav');
    navOutline.setAttribute('aria-label', 'Course Outline');
    const modH2 = document.createElement('h2');
    modH2.textContent = 'Module 1: Foundations';
    const itemA = document.createElement('a');
    itemA.textContent = 'Intro Lecture';
    navOutline.appendChild(modH2);
    navOutline.appendChild(itemA);
    document.body.appendChild(navOutline);

    const artMain = document.createElement('main');
    const artH1 = document.createElement('h1');
    artH1.textContent = 'Neural Networks Overview';
    const artP = document.createElement('p');
    artP.textContent = 'Backpropagation computes gradients efficiently.';
    const artLink = document.createElement('a');
    artLink.setAttribute('href', 'https://example.org/paper?utm_campaign=ml&id=7');
    artLink.textContent = 'Reference Paper';
    artMain.appendChild(artH1);
    artMain.appendChild(artP);
    artMain.appendChild(artLink);
    document.body.appendChild(artMain);

    const artifacts = archiveExporter.collectCourseArtifacts();
    assert.deepStrictEqual(
      Array.from(artifacts, (a) => a.name),
      ['00_metadata.json', '01_course_outline.md', '02_current_item_notes.md', '03_resources_links.md']
    );
    const metaParsed = JSON.parse(artifacts[0].content);
    assert.strictEqual(metaParsed.url, 'https://www.coursera.org/learn/deep-learning/lecture/lec1/intro');
    assert.strictEqual(metaParsed.itemType, 'lecture');
    assert.ok(artifacts[1].content.includes('Module 1: Foundations'));
    assert.ok(artifacts[2].content.includes('Backpropagation computes gradients efficiently.'));
    assert.ok(artifacts[3].content.includes('https://example.org/paper?id=7'));

    const dryExportRes = archiveExporter.exportArchiveVault({ dryRun: true });
    assert.strictEqual(dryExportRes.ok, true);
    assert.ok(dryExportRes.filename.startsWith('coursera-archive-deep-learning-'));
    assert.ok(dryExportRes.filename.endsWith('.zip'));
    assert.strictEqual(dryExportRes.fileCount, 4);
    assert.ok(dryExportRes.byteLength > 200);

    // Non-dryRun export exercises createObjectURL + anchor download + cleanup() revokeObjectURL
    const origCreateObjectURL = env.window.URL.createObjectURL;
    const origRevokeObjectURL = env.window.URL.revokeObjectURL;
    let createdBlobUrls = 0;
    let revokedBlobUrls = 0;
    env.window.URL.createObjectURL = () => {
      createdBlobUrls++;
      return `blob:mock-${createdBlobUrls}`;
    };
    env.window.URL.revokeObjectURL = () => {
      revokedBlobUrls++;
    };
    const realExportRes = archiveExporter.exportArchiveVault();
    assert.strictEqual(realExportRes.ok, true);
    assert.strictEqual(createdBlobUrls, 1);
    archiveExporter.cleanup();
    assert.strictEqual(revokedBlobUrls, 1);
    env.window.URL.createObjectURL = origCreateObjectURL;
    env.window.URL.revokeObjectURL = origRevokeObjectURL;

    // ------------------------------------------------------------------
    // J4. course_automator.js + content.js Phase 2 integration
    // ------------------------------------------------------------------
    // Item classification: /dialogue/ -> coach_dialogue, /discussionPrompt/ -> discussion
    resetDom();
    const clsMain = document.createElement('main');
    document.body.appendChild(clsMain);
    env.window.location.href = 'https://www.coursera.org/learn/ml/dialogue/d9/coach';
    assert.strictEqual(automator.detectCurrentCourseItem().itemType, 'coach_dialogue');
    env.window.location.href = 'https://www.coursera.org/learn/ml/discussionPrompt/dp9/forum';
    assert.strictEqual(automator.detectCurrentCourseItem().itemType, 'discussion');

    // getShareableLink() strips tracking params via peerAgent.getCleanUrl
    env.window.location.href =
      'https://www.coursera.org/learn/ml/peer/p1/proj/review/SUB_CLEAN?utm_source=share&fbclid=abc';
    const cleanShareRes = automator.getShareableLink();
    assert.strictEqual(cleanShareRes.ok, true);
    assert.strictEqual(cleanShareRes.url, 'https://www.coursera.org/learn/ml/peer/p1/proj/review/SUB_CLEAN');

    // content.js IPC handlers: RUN_DIALOGUE_AGENT, RUN_PEER_AGENT, EXPORT_ARCHIVE_VAULT
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/dialogue/d3/coach';
    const ipcDlgMain = document.createElement('main');
    const ipcDlgInput = document.createElement('textarea');
    const ipcDlgSend = document.createElement('button');
    ipcDlgSend.textContent = 'Send';
    ipcDlgMain.appendChild(ipcDlgInput);
    ipcDlgMain.appendChild(ipcDlgSend);
    document.body.appendChild(ipcDlgMain);

    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'GENERATE_AGENT_COMPLETION') {
        return { ok: true, text: 'IPC dialogue draft.' };
      }
      return { ok: true };
    });
    const ipcDlgRes = await sendIpc({ type: 'RUN_DIALOGUE_AGENT', itemType: 'coach_dialogue', autoSend: false });
    assert.strictEqual(ipcDlgRes.ok, true);
    assert.strictEqual(ipcDlgRes.status, 'drafted');
    assert.strictEqual(ipcDlgSend.clicked || 0, 0);

    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/peer/p3/proj/submit';
    const ipcPeerMain = document.createElement('main');
    const ipcPeerTa = document.createElement('textarea');
    const ipcPeerSubmit = document.createElement('button');
    ipcPeerSubmit.textContent = 'Submit';
    ipcPeerMain.appendChild(ipcPeerTa);
    ipcPeerMain.appendChild(ipcPeerSubmit);
    document.body.appendChild(ipcPeerMain);

    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'GENERATE_AGENT_COMPLETION') {
        return { ok: true, parsed: { textResponses: [{ fieldIndex: 0, value: 'IPC peer draft.' }] } };
      }
      return { ok: true };
    });
    const ipcPeerRes = await sendIpc({ type: 'RUN_PEER_AGENT', mode: 'submit', autoSubmit: false });
    assert.strictEqual(ipcPeerRes.ok, true);
    assert.strictEqual(ipcPeerRes.status, 'drafted');
    assert.strictEqual(ipcPeerSubmit.clicked || 0, 0);

    const ipcArchiveRes = await sendIpc({ type: 'EXPORT_ARCHIVE_VAULT', dryRun: true });
    assert.strictEqual(ipcArchiveRes.ok, true);
    assert.strictEqual(ipcArchiveRes.fileCount, 4);
    assert.ok(ipcArchiveRes.byteLength > 0);
    archiveExporter.cleanup();

    // Co-Pilot vs Full Autopilot delegation in completeCurrentItem() / runAutoAdvanceStep()
    // 1) Co-Pilot mode never auto-sends coach_dialogue, never auto-posts discussion, never auto-submits peer_assignment
    Object.assign(env.storageData, {
      autopilotMode: 'copilot',
      automateCoachDialogues: true,
      automateDiscussions: true,
      automatePeerAssignments: true,
      pauseOnAssignments: true,
      autoAdvanceEnabled: false
    });

    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/dialogue/d4/coach';
    const cpDlgMain = document.createElement('main');
    const cpDlgTa = document.createElement('textarea');
    const cpDlgSend = document.createElement('button');
    cpDlgSend.textContent = 'Send';
    cpDlgMain.appendChild(cpDlgTa);
    cpDlgMain.appendChild(cpDlgSend);
    document.body.appendChild(cpDlgMain);

    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'GENERATE_AGENT_COMPLETION') {
        return { ok: true, text: 'Co-Pilot dialogue draft.' };
      }
      return { ok: true };
    });

    const cpDlgComplete = await automator.completeCurrentItem();
    assert.strictEqual(cpDlgComplete.ok, true);
    assert.strictEqual(cpDlgComplete.status, 'drafted');
    assert.strictEqual(cpDlgSend.clicked || 0, 0, 'Co-Pilot completeCurrentItem must never click Send');

    const cpDlgAutoStep = await automator.completeCurrentItem({ fromAutoAdvance: true });
    assert.strictEqual(cpDlgAutoStep.ok, false);
    assert.strictEqual(cpDlgAutoStep.status, 'paused');
    assert.strictEqual(cpDlgSend.clicked || 0, 0, 'Co-Pilot Auto-Advance must pause without sending');

    // Co-Pilot Auto-Advance via runAutoAdvanceStep() pauses on coach_dialogue without sending
    await sendIpc({ type: 'SET_AUTO_ADVANCE', enabled: true });
    const pausedStep = await waitUntil(() => env.storageData.autoAdvanceEnabled === false, 2000);
    assert.strictEqual(pausedStep, true, 'Co-Pilot runAutoAdvanceStep() must pause on coach_dialogue');
    assert.strictEqual(cpDlgSend.clicked || 0, 0, 'Co-Pilot runAutoAdvanceStep() must NEVER click Send');

    // Co-Pilot discussion & peer_assignment
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/discussionPrompt/dp4/forum';
    const cpDiscMain = document.createElement('main');
    const cpDiscTa = document.createElement('textarea');
    const cpDiscPost = document.createElement('button');
    cpDiscPost.textContent = 'Post';
    cpDiscMain.appendChild(cpDiscTa);
    cpDiscMain.appendChild(cpDiscPost);
    document.body.appendChild(cpDiscMain);

    const cpDiscComplete = await automator.completeCurrentItem();
    assert.strictEqual(cpDiscComplete.ok, true);
    assert.strictEqual(cpDiscComplete.status, 'drafted');
    assert.strictEqual(cpDiscPost.clicked || 0, 0, 'Co-Pilot completeCurrentItem must never click Post');

    const cpDiscAutoStep = await automator.completeCurrentItem({ fromAutoAdvance: true });
    assert.strictEqual(cpDiscAutoStep.ok, false);
    assert.strictEqual(cpDiscAutoStep.status, 'paused');
    assert.strictEqual(cpDiscPost.clicked || 0, 0);

    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/peer/p4/proj/submit';
    const cpPeerMain = document.createElement('main');
    const cpPeerTa = document.createElement('textarea');
    const cpPeerSubmit = document.createElement('button');
    cpPeerSubmit.textContent = 'Submit';
    cpPeerMain.appendChild(cpPeerTa);
    cpPeerMain.appendChild(cpPeerSubmit);
    document.body.appendChild(cpPeerMain);

    const cpPeerComplete = await automator.completeCurrentItem();
    assert.strictEqual(cpPeerComplete.ok, false);
    assert.strictEqual(cpPeerComplete.status, 'paused');
    assert.strictEqual(cpPeerSubmit.clicked || 0, 0, 'Co-Pilot must NEVER submit peer_assignment');

    // 2) Full Autopilot mode delegates with autoSend/autoPost/autoSubmit = true and reports FSM_STEP_REPORT
    Object.assign(env.storageData, {
      autopilotMode: 'full_autopilot',
      automateCoachDialogues: true,
      automateDiscussions: true,
      automatePeerAssignments: true
    });

    const fsmEvents = [];
    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'FSM_STEP_REPORT' && msg.report) {
        fsmEvents.push(msg.report.event);
        return { ok: true, nextAction: 'ADVANCE_NEXT' };
      }
      if (msg.type === 'GENERATE_AGENT_COMPLETION') {
        return {
          ok: true,
          text: 'Autopilot phase 2 response.',
          parsed: { textResponses: [{ fieldIndex: 0, value: 'Autopilot peer response.' }] }
        };
      }
      return { ok: true };
    });

    // Full Autopilot coach_dialogue
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/dialogue/d5/coach';
    const faDlgMain = document.createElement('main');
    const faDlgTa = document.createElement('textarea');
    const faDlgSend = document.createElement('button');
    faDlgSend.textContent = 'Send';
    faDlgSend.addEventListener('click', () => {
      setTimeout(() => {
        const done = document.createElement('div');
        done.setAttribute('role', 'status');
        done.textContent = 'Dialogue completed';
        faDlgMain.appendChild(done);
        for (const obs of Array.from(env.activeObservers)) {
          obs.cb([]);
        }
      }, 10);
    });
    faDlgMain.appendChild(faDlgTa);
    faDlgMain.appendChild(faDlgSend);
    document.body.appendChild(faDlgMain);

    const faDlgRes = await automator.completeCurrentItem();
    assert.strictEqual(faDlgRes.ok, true);
    assert.strictEqual(faDlgRes.status, 'completed');
    assert.strictEqual(faDlgSend.clicked, 1);

    // Full Autopilot discussion
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/discussionPrompt/dp5/forum';
    const faDiscMain = document.createElement('main');
    const faDiscTa = document.createElement('textarea');
    const faDiscPost = document.createElement('button');
    faDiscPost.textContent = 'Post';
    faDiscMain.appendChild(faDiscTa);
    faDiscMain.appendChild(faDiscPost);
    document.body.appendChild(faDiscMain);

    const faDiscRes = await automator.completeCurrentItem();
    assert.strictEqual(faDiscRes.ok, true);
    assert.strictEqual(faDiscRes.status, 'posted');
    assert.strictEqual(faDiscPost.clicked, 1);

    // Full Autopilot peer_assignment
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/ml/peer/p5/proj/submit';
    const faPeerMain = document.createElement('main');
    const faPeerTa = document.createElement('textarea');
    const faPeerSubmit = document.createElement('button');
    faPeerSubmit.textContent = 'Submit';
    faPeerMain.appendChild(faPeerTa);
    faPeerMain.appendChild(faPeerSubmit);
    document.body.appendChild(faPeerMain);

    const faPeerRes = await automator.completeCurrentItem();
    assert.strictEqual(faPeerRes.ok, true);
    assert.strictEqual(faPeerRes.status, 'submitted');
    assert.strictEqual(faPeerSubmit.clicked, 1);

    assert.ok(fsmEvents.includes('DIALOGUE_COMPLETED'), 'Full Autopilot must report DIALOGUE_COMPLETED');
    assert.ok(fsmEvents.includes('DISCUSSION_COMPLETED'), 'Full Autopilot must report DISCUSSION_COMPLETED');
    assert.ok(fsmEvents.includes('PEER_COMPLETED'), 'Full Autopilot must report PEER_COMPLETED');

    automator.cleanup();
    dialogueAgent.cleanup();
    peerAgent.cleanup();
    archiveExporter.cleanup();
  }),

  test('Section K: Phase 3 — MAIN-world bridge, visual media, code_block/CM6 & embedded code self-debug loop', async () => {
    // ------------------------------------------------------------------
    // K1. content/main_world_bridge.js — double-load idempotency & all adapters
    // ------------------------------------------------------------------
    const mwEnv = createMockDomEnv();
    const mwWin = mwEnv.window;
    const mwDoc = mwEnv.document;
    vm.createContext(mwWin);

    const bridgeSrc = readRepoFile('content/main_world_bridge.js');
    vm.runInContext(bridgeSrc, mwWin, { filename: 'content/main_world_bridge.js' });
    vm.runInContext(bridgeSrc, mwWin, { filename: 'content/main_world_bridge.js' });
    const bridge = mwWin.__CQS_MAIN_WORLD__;
    assert.ok(bridge && typeof bridge.injectEditor === 'function' && typeof bridge.readEditor === 'function');

    // Monaco adapter
    let monacoText = 'starter';
    mwWin.monaco = {
      editor: {
        getEditors() { return []; },
        getModels() {
          return [{
            getValue() { return monacoText; },
            setValue(v) { monacoText = String(v); }
          }];
        }
      }
    };
    const mwMonacoInj = bridge.injectEditor({ editorType: 'monaco', codeOrText: 'print("monaco")' });
    assert.strictEqual(mwMonacoInj.ok, true);
    assert.strictEqual(mwMonacoInj.injected, true);
    assert.strictEqual(mwMonacoInj.method, 'monaco.model.setValue');
    assert.strictEqual(bridge.readEditor({ editorType: 'monaco' }).value, 'print("monaco")');

    // CodeMirror 5 adapter
    const cm5El = mwDoc.createElement('div');
    cm5El.className = 'CodeMirror';
    let cm5Val = '';
    cm5El.CodeMirror = {
      getValue() { return cm5Val; },
      setValue(v) { cm5Val = String(v); }
    };
    mwDoc.body.appendChild(cm5El);
    const mwCm5Inj = bridge.injectEditor({ editorType: 'codemirror', selector: '.CodeMirror', codeOrText: 'x = 10' });
    assert.strictEqual(mwCm5Inj.ok, true);
    assert.strictEqual(mwCm5Inj.injected, true);
    assert.strictEqual(mwCm5Inj.method, 'codemirror5.setValue');
    assert.strictEqual(bridge.readEditor({ editorType: 'codemirror', selector: '.CodeMirror' }).value, 'x = 10');

    // CodeMirror 6 adapter
    const cm6El = mwDoc.createElement('div');
    cm6El.className = 'cm-editor';
    let cm6Doc = 'old';
    cm6El.cmView = {
      view: {
        state: {
          doc: {
            get length() { return cm6Doc.length; },
            toString() { return cm6Doc; }
          }
        },
        dispatch(tr) {
          if (tr && tr.changes) {
            cm6Doc = cm6Doc.slice(0, tr.changes.from) + tr.changes.insert + cm6Doc.slice(tr.changes.to);
          }
        }
      }
    };
    mwDoc.body.appendChild(cm6El);
    const mwCm6Inj = bridge.injectEditor({ editorType: 'codemirror', selector: '.cm-editor', codeOrText: 'def cm6(): return 1' });
    assert.strictEqual(mwCm6Inj.ok, true);
    assert.strictEqual(mwCm6Inj.injected, true);
    assert.strictEqual(mwCm6Inj.method, 'codemirror6.dispatch');
    assert.strictEqual(bridge.readEditor({ editorType: 'codemirror', selector: '.cm-editor' }).value, 'def cm6(): return 1');

    // MathQuill adapter
    const mqFieldEl = mwDoc.createElement('span');
    mqFieldEl.className = 'mq-editable-field';
    mwDoc.body.appendChild(mqFieldEl);
    let mqLatex = '';
    mwWin.MathQuill = {
      getInterface(version) {
        assert.strictEqual(version, 2);
        return {
          MathField() {
            return {
              latex(val) {
                if (val !== undefined) mqLatex = String(val);
                return mqLatex;
              }
            };
          }
        };
      }
    };
    const mwMqInj = bridge.injectEditor({ editorType: 'mathquill', codeOrText: '\\frac{a}{b}' });
    assert.strictEqual(mwMqInj.ok, true);
    assert.strictEqual(mwMqInj.injected, true);
    assert.strictEqual(mwMqInj.method, 'mathquill.latex');
    assert.strictEqual(bridge.readEditor({ editorType: 'mathquill' }).value, '\\frac{a}{b}');

    // Quill rich-text adapter
    const qlEl = mwDoc.createElement('div');
    qlEl.className = 'ql-editor';
    qlEl.setAttribute('contenteditable', 'true');
    let qlText = '';
    qlEl.__quill = {
      setText(t) {
        qlText = String(t);
        qlEl.textContent = qlText;
      },
      getText() {
        return qlText;
      }
    };
    mwDoc.body.appendChild(qlEl);
    const mwQuillInj = bridge.injectEditor({ editorType: 'richtext', codeOrText: 'Essay via Quill adapter' });
    assert.strictEqual(mwQuillInj.ok, true);
    assert.strictEqual(mwQuillInj.injected, true);
    assert.strictEqual(mwQuillInj.method, 'quill.setText');
    assert.strictEqual(bridge.readEditor({ editorType: 'richtext' }).value, 'Essay via Quill adapter');

    // 'auto' mode detection & injection
    mwWin.monaco = null;
    const autoCmInj = bridge.injectEditor({ editorType: 'auto', selector: '.cm-editor', codeOrText: 'auto_cm6 = True' });
    assert.strictEqual(autoCmInj.ok, true);
    assert.strictEqual(autoCmInj.editorType, 'codemirror');
    assert.strictEqual(bridge.readEditor({ editorType: 'auto', selector: '.cm-editor' }).value, 'auto_cm6 = True');

    // ------------------------------------------------------------------
    // K2–K4. Full content script pipeline in mock DOM environment
    // ------------------------------------------------------------------
    const env = createMockDomEnv();
    const { document } = env;
    vm.createContext(env.window);
    for (const f of CONTENT_SCRIPT_FILES) {
      vm.runInContext(readRepoFile(f), env.window, { filename: f });
    }

    const { extractors, injectors, automator } = env.window.CQS;
    const listener = env.listeners[0];
    function sendIpc(msg) {
      return new Promise((resolve) => {
        let settled = false;
        const isAsync = listener(msg, null, (res) => {
          settled = true;
          resolve(res);
        });
        if (!isAsync && !settled) {
          resolve({ ok: false, error: 'Listener did not respond' });
        }
      });
    }
    function resetDom() {
      for (const ch of document.body.childNodes.slice()) {
        document.body.removeChild(ch);
      }
    }

    // ------------------------------------------------------------------
    // K2. content/extractors.js — hasVisualDiagramMedia & .cm-editor -> code_block
    // ------------------------------------------------------------------
    resetDom();
    const qImgBox = document.createElement('div');
    qImgBox.setAttribute('data-testid', 'assessment-question');
    const qImgPrompt = document.createElement('p');
    qImgPrompt.textContent = '1. What is the slope in the chart?';
    const diagramImg = document.createElement('img');
    diagramImg.setAttribute('width', '320');
    diagramImg.setAttribute('height', '180');
    const qImgR1 = document.createElement('input');
    qImgR1.type = 'radio';
    qImgR1.setAttribute('aria-label', 'Positive');
    qImgBox.appendChild(qImgPrompt);
    qImgBox.appendChild(diagramImg);
    qImgBox.appendChild(qImgR1);
    document.body.appendChild(qImgBox);
    assert.strictEqual(extractors.hasVisualDiagramMedia(qImgBox), true);
    const extractedImgQ = extractors.extractQuestions();
    assert.strictEqual(extractedImgQ.length, 1);
    assert.strictEqual(extractedImgQ[0].hasVisualMedia, true);

    // Canvas diagram (> 24px)
    const canvasBox = document.createElement('div');
    const diagCanvas = document.createElement('canvas');
    diagCanvas.setAttribute('width', '200');
    diagCanvas.setAttribute('height', '150');
    canvasBox.appendChild(diagCanvas);
    assert.strictEqual(extractors.hasVisualDiagramMedia(canvasBox), true);

    // Non-icon SVG diagram (> 24px via viewBox)
    const svgBox = document.createElement('div');
    const diagSvg = document.createElement('svg');
    diagSvg.setAttribute('viewBox', '0 0 120 80');
    svgBox.appendChild(diagSvg);
    assert.strictEqual(extractors.hasVisualDiagramMedia(svgBox), true);

    // Tiny <= 24px icons, icon-* classes, and hidden images must be ignored
    const ignoreBox = document.createElement('div');
    ignoreBox.setAttribute('data-testid', 'assessment-question');
    const tinyImg = document.createElement('img');
    tinyImg.setAttribute('width', '16');
    tinyImg.setAttribute('height', '16');
    const hiddenImg = document.createElement('img');
    hiddenImg.setAttribute('width', '300');
    hiddenImg.setAttribute('height', '200');
    hiddenImg.style.display = 'none';
    const iconSvg = document.createElement('svg');
    iconSvg.setAttribute('class', 'icon-info');
    iconSvg.setAttribute('viewBox', '0 0 64 64');
    const tinySvg = document.createElement('svg');
    tinySvg.setAttribute('width', '24');
    tinySvg.setAttribute('height', '24');
    const ignorePrompt = document.createElement('p');
    ignorePrompt.textContent = '2. Plain question without diagrams.';
    const ignoreRadio = document.createElement('input');
    ignoreRadio.type = 'radio';
    ignoreRadio.setAttribute('aria-label', 'Option A');
    ignoreBox.appendChild(ignorePrompt);
    ignoreBox.appendChild(tinyImg);
    ignoreBox.appendChild(hiddenImg);
    ignoreBox.appendChild(iconSvg);
    ignoreBox.appendChild(tinySvg);
    ignoreBox.appendChild(ignoreRadio);
    assert.strictEqual(extractors.hasVisualDiagramMedia(ignoreBox), false);
    resetDom();
    document.body.appendChild(ignoreBox);
    const extractedIgnoreQ = extractors.extractQuestions();
    assert.strictEqual(extractedIgnoreQ.length, 1);
    assert.strictEqual(extractedIgnoreQ[0].hasVisualMedia, undefined);

    // .cm-editor classifies as code_block
    resetDom();
    const cm6Q = document.createElement('div');
    cm6Q.setAttribute('data-testid', 'assessment-question');
    const cm6Prompt = document.createElement('p');
    cm6Prompt.textContent = 'Write a Python function.';
    const cm6Node = document.createElement('div');
    cm6Node.className = 'cm-editor';
    const cm6Content = document.createElement('div');
    cm6Content.className = 'cm-content';
    cm6Content.textContent = 'def f(): pass';
    cm6Node.appendChild(cm6Content);
    cm6Q.appendChild(cm6Prompt);
    cm6Q.appendChild(cm6Node);
    document.body.appendChild(cm6Q);
    const cm6Extracted = extractors.extractQuestions();
    assert.strictEqual(cm6Extracted.length, 1);
    assert.strictEqual(cm6Extracted[0].type, 'code_block');
    assert.strictEqual(cm6Extracted[0].elements[0], cm6Node);

    // ------------------------------------------------------------------
    // K3. content/injectors.js — applyMath & insertDraftContent MAIN-world routing
    // ------------------------------------------------------------------
    resetDom();
    const mqEl = document.createElement('span');
    mqEl.className = 'mq-editable-field';
    document.body.appendChild(mqEl);
    const monacoEl = document.createElement('div');
    monacoEl.className = 'monaco-editor';
    document.body.appendChild(monacoEl);
    const cm5Node = document.createElement('div');
    cm5Node.className = 'CodeMirror';
    document.body.appendChild(cm5Node);
    const cm6DomNode = document.createElement('div');
    cm6DomNode.className = 'cm-editor';
    document.body.appendChild(cm6DomNode);
    const stubbornRich = document.createElement('div');
    stubbornRich.setAttribute('contenteditable', 'true');
    stubbornRich.addEventListener('input', () => {
      stubbornRich.childNodes = [];
    });
    document.body.appendChild(stubbornRich);

    const mwRequests = [];
    let mwShouldSucceed = true;
    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'INJECT_MAIN_WORLD_EDITOR') {
        mwRequests.push(msg);
        if (!mwShouldSucceed) {
          return { ok: false, injected: false, editorType: msg.editorType, error: 'Bridge error' };
        }
        return { ok: true, injected: true, editorType: msg.editorType, method: `mock.${msg.editorType}` };
      }
      return { ok: false };
    });

    // applyMath -> MathQuill fallback (applied on success, draft on failure)
    const mqApplied = await injectors.applyMath(
      { type: 'math', fields: [{ fieldIndex: 0, isCustomMathWidget: true }], elements: [mqEl] },
      { mathAnswer: '\\sqrt{x}' }
    );
    assert.strictEqual(mqApplied.status, 'applied');
    assert.strictEqual(mwRequests[0].editorType, 'mathquill');
    assert.strictEqual(mwRequests[0].codeOrText, '\\sqrt{x}');

    mwShouldSucceed = false;
    const mqDraft = await injectors.applyMath(
      { type: 'math', fields: [{ fieldIndex: 0, isCustomMathWidget: true }], elements: [mqEl] },
      { mathAnswer: '\\sqrt{x}' }
    );
    assert.strictEqual(mqDraft.status, 'draft');
    assert.strictEqual(mqDraft.content, '\\sqrt{x}');

    // insertDraftContent -> Monaco, CM5, CM6 & failed isolated-world rich-text
    mwShouldSucceed = true;
    mwRequests.length = 0;
    const monacoDraftRes = await injectors.insertDraftContent({ type: 'code_block', elements: [monacoEl] }, 'return 1');
    assert.strictEqual(monacoDraftRes.ok, true);
    assert.strictEqual(mwRequests[0].editorType, 'monaco');

    const cm5DraftRes = await injectors.insertDraftContent({ type: 'code_block', elements: [cm5Node] }, 'return 2');
    assert.strictEqual(cm5DraftRes.ok, true);
    assert.strictEqual(mwRequests[1].editorType, 'codemirror');
    assert.strictEqual(mwRequests[1].editorIndex, 0);

    const cm6DraftRes = await injectors.insertDraftContent({ type: 'code_block', elements: [cm6DomNode] }, 'return 3');
    assert.strictEqual(cm6DraftRes.ok, true);
    assert.strictEqual(mwRequests[2].editorType, 'codemirror');
    assert.strictEqual(mwRequests[2].editorIndex, 1);

    const richFallbackRes = await injectors.insertDraftContent({ type: 'essay', elements: [stubbornRich] }, 'Fallback rich text');
    assert.strictEqual(richFallbackRes.ok, true);
    assert.strictEqual(mwRequests[3].editorType, 'richtext');

    // ------------------------------------------------------------------
    // K4. content/course_automator.js + content.js — runEmbeddedCodeLoop & RUN_EMBEDDED_CODE_LOOP IPC
    // ------------------------------------------------------------------
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/python/programming/lab-1';
    const labMain = document.createElement('main');
    const labPrompt = document.createElement('div');
    labPrompt.setAttribute('data-testid', 'cml-viewer');
    labPrompt.textContent = 'Implement add(a, b) returning a + b.';
    const labMonaco = document.createElement('div');
    labMonaco.className = 'monaco-editor';
    const labRunBtn = document.createElement('button');
    labRunBtn.setAttribute('data-testid', 'run-code-button');
    labRunBtn.textContent = 'Run';
    const labOutput = document.createElement('div');
    labOutput.setAttribute('data-testid', 'code-output');
    const labHonor = document.createElement('input');
    labHonor.type = 'checkbox';
    labHonor.setAttribute('aria-label', 'Honor Code agreement');
    const labSubmit = document.createElement('button');
    labSubmit.setAttribute('data-testid', 'submit-code-button');
    labSubmit.textContent = 'Submit';
    labMain.appendChild(labPrompt);
    labMain.appendChild(labMonaco);
    labMain.appendChild(labRunBtn);
    labMain.appendChild(labOutput);
    labMain.appendChild(labHonor);
    labMain.appendChild(labSubmit);
    document.body.appendChild(labMain);

    let injectedCodeHistory = [];
    let debugUserPrompts = [];
    let runClickCount = 0;
    labRunBtn.addEventListener('click', () => {
      runClickCount++;
      if (runClickCount === 1) {
        labOutput.textContent = 'AssertionError: expected 5, got -1 (1 failed)';
      } else {
        labOutput.textContent = 'All tests passed!';
      }
    });

    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'GENERATE_AGENT_COMPLETION') {
        debugUserPrompts.push(msg.userPrompt);
        if (debugUserPrompts.length === 1) {
          return { ok: true, parsed: { code: 'def add(a, b):\n    return a - b', language: 'python' } };
        }
        return { ok: true, parsed: { code: 'def add(a, b):\n    return a + b', language: 'python' } };
      }
      if (msg.type === 'INJECT_MAIN_WORLD_EDITOR') {
        injectedCodeHistory.push(msg.codeOrText);
        return { ok: true, injected: true, editorType: msg.editorType, method: 'monaco.model.setValue' };
      }
      return { ok: true };
    });

    // Co-Pilot default (autoSubmit: false): self-debugs from fail -> pass, never clicks Honor Code or Submit
    Object.assign(env.storageData, {
      autopilotMode: 'copilot',
      autoSubmitQuizzes: false
    });
    const copilotCodeRes = await automator.runEmbeddedCodeLoop({ autoSubmit: false, runWaitMs: 120 });
    assert.strictEqual(copilotCodeRes.ok, true);
    assert.strictEqual(copilotCodeRes.status, 'drafted');
    assert.strictEqual(copilotCodeRes.passed, true);
    assert.strictEqual(copilotCodeRes.attemptsUsed, 2);
    assert.strictEqual(injectedCodeHistory.length, 2);
    assert.ok(injectedCodeHistory[0].includes('a - b'));
    assert.ok(injectedCodeHistory[1].includes('a + b'));
    assert.ok(debugUserPrompts[1].includes('AssertionError'), 'Second attempt prompt must include failure stderr/output');
    assert.strictEqual(labHonor.checked, false, 'Co-Pilot must NEVER check Honor Code');
    assert.strictEqual(labSubmit.clicked || 0, 0, 'Co-Pilot must NEVER click Submit');

    // Full Autopilot with autoSubmit: true AND passed: true via RUN_EMBEDDED_CODE_LOOP IPC -> submits
    Object.assign(env.storageData, {
      autopilotMode: 'full_autopilot',
      autoSubmitQuizzes: true
    });
    runClickCount = 0;
    debugUserPrompts = [];
    injectedCodeHistory = [];
    labOutput.textContent = '';
    const autoCodeRes = await sendIpc({
      type: 'RUN_EMBEDDED_CODE_LOOP',
      autoSubmit: true,
      settings: { autopilotMode: 'full_autopilot', autoSubmitQuizzes: true },
      runWaitMs: 120
    });
    assert.strictEqual(autoCodeRes.ok, true);
    assert.strictEqual(autoCodeRes.status, 'submitted');
    assert.strictEqual(autoCodeRes.passed, true);
    assert.strictEqual(autoCodeRes.attemptsUsed, 2);
    assert.strictEqual(labHonor.checked, true, 'Full Autopilot + passed must check Honor Code');
    assert.strictEqual(labSubmit.clicked, 1, 'Full Autopilot + passed must click Submit');

    // Full Autopilot with autoSubmit: true MUST NOT submit when tests still fail (passed: false)
    labHonor.checked = false;
    labSubmit.clicked = 0;
    labOutput.textContent = '';
    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'GENERATE_AGENT_COMPLETION') {
        return { ok: true, parsed: { code: 'def add(a, b): return 0', language: 'python' } };
      }
      if (msg.type === 'INJECT_MAIN_WORLD_EDITOR') {
        return { ok: true, injected: true, editorType: msg.editorType, method: 'monaco.model.setValue' };
      }
      return { ok: true };
    });
    const origRunListeners = labRunBtn._listeners.get('click');
    if (origRunListeners) origRunListeners.length = 0;
    labRunBtn.addEventListener('click', () => {
      labOutput.textContent = 'AssertionError: still failing (1 failed)';
    });
    const failedAutoRes = await sendIpc({
      type: 'RUN_EMBEDDED_CODE_LOOP',
      autoSubmit: true,
      maxRetries: 2,
      settings: { autopilotMode: 'full_autopilot', autoSubmitQuizzes: true },
      runWaitMs: 120
    });
    assert.strictEqual(failedAutoRes.ok, true);
    assert.strictEqual(failedAutoRes.status, 'drafted');
    assert.strictEqual(failedAutoRes.passed, false);
    assert.strictEqual(failedAutoRes.attemptsUsed, 2);
    assert.strictEqual(labHonor.checked, false, 'Failed tests must NEVER check Honor Code');
    assert.strictEqual(labSubmit.clicked, 0, 'Failed tests must NEVER click Submit');

    // Cross-origin external lab iframe pauses/skips cleanly
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/python/ungradedLti/ext1/lab';
    const extMain = document.createElement('main');
    const extIframe = document.createElement('iframe');
    extIframe.setAttribute('src', 'https://labs.vocareum.com/lab1');
    extMain.appendChild(extIframe);
    document.body.appendChild(extMain);

    const extLabRes = await sendIpc({ type: 'RUN_EMBEDDED_CODE_LOOP', autoSubmit: true });
    assert.strictEqual(extLabRes.ok, false);
    assert.strictEqual(extLabRes.status, 'paused');
    assert.strictEqual(extLabRes.passed, false);
    assert.strictEqual(extLabRes.isExternalLab, true);

    automator.cleanup();
  }),

  test('Section L: Phase 4 — JupyterLab REST API solver & external lab automator trigger', async () => {
    // ------------------------------------------------------------------
    // L1. bg/jupyter_solver.js unit & orchestrator tests
    // ------------------------------------------------------------------
    let solverPermContains = true;
    let solverPermChecks = [];
    let solverExecuteCalls = 0;

    const solverContext = {
      console,
      URL,
      encodeURIComponent,
      decodeURIComponent,
      setTimeout,
      clearTimeout,
      chrome: {
        permissions: {
          async contains(opts) {
            solverPermChecks.push(opts);
            return solverPermContains;
          }
        },
        scripting: {
          async executeScript() {
            solverExecuteCalls++;
            return [{ result: null }];
          }
        }
      }
    };
    solverContext.globalThis = solverContext;
    vm.createContext(solverContext);
    vm.runInContext(readRepoFile('bg/jupyter_solver.js'), solverContext, { filename: 'bg/jupyter_solver.js' });
    const jupyterSolver = solverContext.CQS_BG.jupyterSolver;
    assert.ok(jupyterSolver, 'CQS_BG.jupyterSolver must be registered');

    // parseJupyterLabUrl
    const parsedNotebooks = jupyterSolver.parseJupyterLabUrl('https://abc.labs.coursera.org/notebooks/work/W1.ipynb?token=x#top');
    assert.strictEqual(parsedNotebooks.isJupyter, true);
    assert.strictEqual(parsedNotebooks.origin, 'https://abc.labs.coursera.org');
    assert.strictEqual(parsedNotebooks.baseUrl, 'https://abc.labs.coursera.org/');
    assert.strictEqual(parsedNotebooks.notebookPath, 'work/W1.ipynb');

    const parsedLabTree = jupyterSolver.parseJupyterLabUrl('https://xyz.coursera-apps.org/lab/tree/assign.ipynb#cell1');
    assert.strictEqual(parsedLabTree.isJupyter, true);
    assert.strictEqual(parsedLabTree.origin, 'https://xyz.coursera-apps.org');
    assert.strictEqual(parsedLabTree.baseUrl, 'https://xyz.coursera-apps.org/');
    assert.strictEqual(parsedLabTree.notebookPath, 'assign.ipynb');

    assert.strictEqual(jupyterSolver.parseJupyterLabUrl('http://abc.labs.coursera.org/notebooks/work/W1.ipynb').isJupyter, false);
    assert.strictEqual(jupyterSolver.parseJupyterLabUrl('https://www.coursera.org/learn/ml/home/welcome').isJupyter, false);
    assert.strictEqual(jupyterSolver.parseJupyterLabUrl('https://evil.example.com/quiz').isJupyter, false);
    assert.strictEqual(jupyterSolver.parseJupyterLabUrl('').isJupyter, false);

    // extractNotebookExercises
    const baseNotebook = {
      metadata: { kernelspec: { name: 'python3' } },
      cells: [
        { cell_type: 'code', source: 'import math\nSCALE = 2' },
        { cell_type: 'markdown', source: '### Exercise 1\nCompute scaled value.' },
        { cell_type: 'code', source: 'def scale_val(x):\n    # YOUR CODE HERE\n    return 0\n' },
        { cell_type: 'code', source: 'assert scale_val(3) == 6' },
        { cell_type: 'markdown', source: '### Exercise 2\nIncrement x by 1.' },
        { cell_type: 'code', source: ['def inc_val(x):\n', '    raise NotImplementedError\n'] },
        { cell_type: 'code', source: 'assert inc_val(4) == 5' },
        { cell_type: 'markdown', source: '### Exercise 3\nSet ANSWER = 42 in the cell below.' },
        { cell_type: 'code', source: '' }
      ]
    };
    const exercises = jupyterSolver.extractNotebookExercises(baseNotebook);
    assert.strictEqual(exercises.length, 3);
    assert.deepStrictEqual(Array.from(exercises.map((e) => e.cellIndex)), [2, 5, 8]);
    assert.ok(exercises[0].instructions.includes('Exercise 1'));
    assert.ok(exercises[0].contextCode.includes('import math'));
    assert.ok(exercises[0].testCode.includes('assert scale_val(3) == 6'));
    assert.ok(exercises[1].instructions.includes('Exercise 2'));
    assert.ok(exercises[1].starterCode.includes('NotImplementedError'));
    assert.ok(exercises[1].testCode.includes('assert inc_val(4) == 5'));
    assert.ok(exercises[2].instructions.includes('Exercise 3'));
    assert.strictEqual(exercises[2].starterCode, '');

    // applyCellSolutions immutability & selective code-cell patching
    const originalNotebookSnapshot = JSON.stringify(baseNotebook);
    const patchedNotebook = jupyterSolver.applyCellSolutions(baseNotebook, [
      { cellIndex: 1, code: '# should not overwrite markdown' },
      { cellIndex: 2, code: 'def scale_val(x):\n    return x * SCALE' },
      { cellIndex: 5, code: 'def inc_val(x):\n    return x + 1' }
    ]);
    assert.strictEqual(JSON.stringify(baseNotebook), originalNotebookSnapshot, 'applyCellSolutions must not mutate original notebook');
    assert.strictEqual(patchedNotebook.cells[1].source, '### Exercise 1\nCompute scaled value.');
    assert.strictEqual(patchedNotebook.cells[2].source, 'def scale_val(x):\n    return x * SCALE');
    assert.strictEqual(patchedNotebook.cells[3].source, 'assert scale_val(3) == 6');
    assert.ok(Array.isArray(patchedNotebook.cells[5].source), 'Array-of-lines source format must be preserved');
    assert.strictEqual(patchedNotebook.cells[5].source.join(''), 'def inc_val(x):\n    return x + 1');

    // solveNotebook: permission denied -> { ok: false, permissionRequired: true, origin } without touching transport
    solverPermContains = false;
    solverPermChecks = [];
    solverExecuteCalls = 0;
    const permDeniedResult = await jupyterSolver.solveNotebook({
      tabId: 501,
      labUrl: 'https://abc.labs.coursera.org/notebooks/work/W1.ipynb?token=x',
      settings: { autopilotMode: 'full_autopilot', automateLabsAndLti: true, autoSubmitQuizzes: true },
      llmGenerate: async () => ({ ok: true, parsed: { cells: [] } })
    });
    assert.strictEqual(permDeniedResult.ok, false);
    assert.strictEqual(permDeniedResult.permissionRequired, true);
    assert.strictEqual(permDeniedResult.origin, 'https://abc.labs.coursera.org');
    assert.strictEqual(solverExecuteCalls, 0, 'Transport must NOT be touched when origin permission is denied');
    assert.deepStrictEqual(Array.from(solverPermChecks[0].origins), ['https://abc.labs.coursera.org/*']);

    // solveNotebook: multi-attempt self-debug loop (AssertionError -> debug prompt -> pass -> checkpoint)
    const twoCellNotebook = {
      metadata: { kernelspec: { name: 'python3' } },
      cells: [
        { cell_type: 'markdown', source: 'Implement add_one(x).' },
        { cell_type: 'code', source: 'def add_one(x):\n    # YOUR CODE HERE\n    raise NotImplementedError()\n' },
        { cell_type: 'code', source: 'assert add_one(4) == 5' }
      ]
    };

    function createMockNotebookTransport(execHandler) {
      let currentNb = JSON.parse(JSON.stringify(twoCellNotebook));
      const writtenNotebooks = [];
      let checkpointCalls = 0;
      let submitCalls = 0;
      let execCalls = 0;
      return {
        writtenNotebooks,
        getStats() {
          return { writes: writtenNotebooks.length, checkpoints: checkpointCalls, submits: submitCalls, execs: execCalls };
        },
        transport: {
          async readNotebook() {
            return JSON.parse(JSON.stringify(currentNb));
          },
          async writeNotebook(_nbPath, nbJson) {
            currentNb = JSON.parse(JSON.stringify(nbJson));
            writtenNotebooks.push(currentNb);
            return { ok: true };
          },
          async createCheckpoint() {
            checkpointCalls++;
            return { ok: true };
          },
          async ensureKernel() {
            return 'kernel-mock-1';
          },
          async executeCells(_kernelId, cellsToRun) {
            execCalls++;
            return await execHandler(execCalls, cellsToRun);
          },
          async clickSubmitButton() {
            submitCalls++;
            return { clicked: true, buttonText: 'Submit' };
          }
        }
      };
    }

    const debugPrompts = [];
    const selfDebugHarness = createMockNotebookTransport(async (attemptNo) => {
      if (attemptNo === 1) {
        return {
          executed: true,
          skippedExecution: false,
          results: [{
            cellIndex: 2,
            stdout: '',
            stderr: '',
            error: {
              ename: 'AssertionError',
              evalue: 'expected 5, got 3',
              traceback: ['\u001b[31mAssertionError\u001b[0m: expected 5, got 3']
            }
          }]
        };
      }
      return {
        executed: true,
        skippedExecution: false,
        results: [{ cellIndex: 2, stdout: 'passed', stderr: '', error: null }]
      };
    });

    const selfDebugRes = await jupyterSolver.solveNotebook({
      tabId: 501,
      labUrl: 'https://abc.labs.coursera.org/notebooks/work/W1.ipynb',
      transport: selfDebugHarness.transport,
      settings: { autopilotMode: 'copilot', automateLabsAndLti: true, autoSubmitQuizzes: false },
      llmGenerate: async ({ userPrompt }) => {
        debugPrompts.push(userPrompt);
        if (debugPrompts.length === 1) {
          return { ok: true, parsed: { cells: [{ cellIndex: 1, code: 'def add_one(x):\n    return x - 1' }] } };
        }
        return { ok: true, parsed: { cells: [{ cellIndex: 1, code: 'def add_one(x):\n    return x + 1' }] } };
      }
    });
    assert.strictEqual(selfDebugRes.ok, true);
    assert.strictEqual(selfDebugRes.passed, true);
    assert.strictEqual(selfDebugRes.status, 'solved_unsubmitted');
    assert.strictEqual(selfDebugRes.attemptsUsed, 2);
    assert.strictEqual(selfDebugRes.solvedCells, 1);
    assert.strictEqual(debugPrompts.length, 2);
    assert.ok(debugPrompts[1].includes('AssertionError'), 'Attempt 2 prompt must include AssertionError traceback');
    assert.strictEqual(debugPrompts[1].includes('\u001b[31m'), false, 'ANSI escape codes must be stripped from traceback');
    const debugStats = selfDebugHarness.getStats();
    assert.strictEqual(debugStats.writes, 2);
    assert.strictEqual(debugStats.checkpoints, 1);
    assert.strictEqual(debugStats.submits, 0);

    // solveNotebook: skippedExecution: true -> { status: 'drafted_unexecuted', passed: false } & NEVER calls clickSubmitButton()
    const skippedExecHarness = createMockNotebookTransport(async () => ({
      executed: false,
      skippedExecution: true,
      results: []
    }));
    const skippedExecRes = await jupyterSolver.solveNotebook({
      tabId: 501,
      labUrl: 'https://abc.labs.coursera.org/notebooks/work/W1.ipynb',
      transport: skippedExecHarness.transport,
      settings: { autopilotMode: 'full_autopilot', automateLabsAndLti: true, autoSubmitQuizzes: true },
      llmGenerate: async () => ({
        ok: true,
        parsed: { cells: [{ cellIndex: 1, code: 'def add_one(x):\n    return x + 1' }] }
      })
    });
    assert.strictEqual(skippedExecRes.ok, true);
    assert.strictEqual(skippedExecRes.status, 'drafted_unexecuted');
    assert.strictEqual(skippedExecRes.passed, false);
    assert.strictEqual(skippedExecHarness.getStats().submits, 0, 'skippedExecution must NEVER call clickSubmitButton()');

    // solveNotebook: Submit Safety Gate across all flag combinations
    const gateCases = [
      { settings: { autopilotMode: 'copilot', automateLabsAndLti: true, autoSubmitQuizzes: true }, expectedSubmits: 0, expectedStatus: 'solved_unsubmitted' },
      { settings: { autopilotMode: 'full_autopilot', automateLabsAndLti: true, autoSubmitQuizzes: false }, expectedSubmits: 0, expectedStatus: 'solved_unsubmitted' },
      { settings: { autopilotMode: 'full_autopilot', automateLabsAndLti: false, autoSubmitQuizzes: true }, expectedSubmits: 0, expectedStatus: 'solved_unsubmitted' },
      { settings: { autopilotMode: 'full_autopilot', automateLabsAndLti: true, autoSubmitQuizzes: true }, expectedSubmits: 1, expectedStatus: 'submitted' }
    ];
    for (const tc of gateCases) {
      const gateHarness = createMockNotebookTransport(async () => ({
        executed: true,
        skippedExecution: false,
        results: [{ cellIndex: 2, stdout: 'ok', stderr: '', error: null }]
      }));
      const gateRes = await jupyterSolver.solveNotebook({
        tabId: 501,
        labUrl: 'https://abc.labs.coursera.org/notebooks/work/W1.ipynb',
        transport: gateHarness.transport,
        settings: tc.settings,
        llmGenerate: async () => ({
          ok: true,
          parsed: { cells: [{ cellIndex: 1, code: 'def add_one(x):\n    return x + 1' }] }
        })
      });
      assert.strictEqual(gateRes.ok, true);
      assert.strictEqual(gateRes.passed, true);
      assert.strictEqual(gateRes.status, tc.expectedStatus);
      assert.strictEqual(gateHarness.getStats().submits, tc.expectedSubmits);
    }

    // ------------------------------------------------------------------
    // L2. content/course_automator.js external lab trigger tests
    // ------------------------------------------------------------------
    const env = createMockDomEnv();
    const { document } = env;
    vm.createContext(env.window);
    for (const f of CONTENT_SCRIPT_FILES) {
      vm.runInContext(readRepoFile(f), env.window, { filename: f });
    }
    const { automator } = env.window.CQS;

    function resetLabDom(clearStorage = false) {
      for (const ch of document.body.childNodes.slice()) {
        if (ch.id === 'cqs-auto-pill' || ch.id === 'cqs-toast-root') continue;
        document.body.removeChild(ch);
      }
      if (clearStorage) {
        for (const k of Object.keys(env.storageData)) {
          delete env.storageData[k];
        }
      }
    }

    let solverDispatches = [];
    let fsmReports = [];
    let nextSolverResponse = { ok: true, status: 'submitted', passed: true, solvedCells: 1, attemptsUsed: 1 };
    env.setRuntimeHandler(async (msg) => {
      if (msg && msg.type === 'RUN_JUPYTER_SOLVER') {
        solverDispatches.push(msg);
        return nextSolverResponse;
      }
      if (msg && msg.type === 'FSM_STEP_REPORT') {
        fsmReports.push(msg.report);
        return { ok: true };
      }
      return { ok: true };
    });

    function mountExternalJupyterIframePage(url, iframeSrc, onNextClick) {
      resetLabDom();
      env.window.location.href = url;
      const main = document.createElement('main');
      const h1 = document.createElement('h1');
      h1.textContent = 'External JupyterLab Assignment';
      const iframe = document.createElement('iframe');
      iframe.setAttribute('src', iframeSrc);
      main.appendChild(h1);
      main.appendChild(iframe);
      if (typeof onNextClick === 'function') {
        const nextBtn = document.createElement('button');
        nextBtn.setAttribute('data-testid', 'next-item-button');
        nextBtn.textContent = 'Next';
        nextBtn.addEventListener('click', onNextClick);
        main.appendChild(nextBtn);
      }
      document.body.appendChild(main);
    }

    // Co-Pilot mode & automateLabsAndLti: false stay paused on manual completeCurrentItem()
    mountExternalJupyterIframePage(
      'https://www.coursera.org/learn/python/ungradedLab/ext1/lab',
      'https://abc.labs.coursera.org/notebooks/work/W1.ipynb'
    );
    Object.assign(env.storageData, {
      autopilotMode: 'copilot',
      automateLabsAndLti: true,
      pauseOnAssignments: false
    });
    const copilotManualRes = await automator.completeCurrentItem();
    assert.strictEqual(copilotManualRes.ok, false);
    assert.strictEqual(copilotManualRes.itemType, 'code_lab');
    assert.strictEqual(copilotManualRes.status, 'paused');
    assert.strictEqual(solverDispatches.length, 0, 'Co-Pilot mode must NOT dispatch RUN_JUPYTER_SOLVER');

    Object.assign(env.storageData, {
      autopilotMode: 'full_autopilot',
      automateLabsAndLti: false
    });
    const flagOffManualRes = await automator.completeCurrentItem();
    assert.strictEqual(flagOffManualRes.ok, false);
    assert.strictEqual(flagOffManualRes.itemType, 'code_lab');
    assert.strictEqual(flagOffManualRes.status, 'paused');
    assert.strictEqual(solverDispatches.length, 0, 'automateLabsAndLti:false must NOT dispatch RUN_JUPYTER_SOLVER');

    // Auto-Advance with automateLabsAndLti: false skips external code_lab cleanly to next item
    let skippedToReading = false;
    let readingMarkedDone = false;
    mountExternalJupyterIframePage(
      'https://www.coursera.org/learn/python/ungradedLab/ext-skip/lab',
      'https://abc.labs.coursera.org/notebooks/work/W1.ipynb',
      () => {
        skippedToReading = true;
        resetLabDom();
        env.window.location.href = 'https://www.coursera.org/learn/python/supplement/read-after/notes';
        const rMain = document.createElement('main');
        const rH1 = document.createElement('h1');
        rH1.textContent = 'Reading Summary';
        const rBox = document.createElement('div');
        rBox.className = 'rc-ReadingItem';
        const rBtn = document.createElement('button');
        rBtn.setAttribute('data-testid', 'mark-complete');
        rBtn.textContent = 'Mark as completed';
        rBtn.addEventListener('click', () => {
          readingMarkedDone = true;
        });
        rBox.appendChild(rBtn);
        rMain.appendChild(rH1);
        rMain.appendChild(rBox);
        document.body.appendChild(rMain);
      }
    );
    Object.assign(env.storageData, {
      autopilotMode: 'copilot',
      automateLabsAndLti: false,
      pauseOnAssignments: false,
      automateReadings: true,
      autoAdvanceDelayMs: 1000,
      minItemDelayMs: 1000,
      maxItemDelayMs: 1000
    });
    await automator.startAutoAdvance();
    const skippedCleanly = await waitUntil(
      () => skippedToReading && readingMarkedDone && !automator.getAutoAdvanceStatus().enabled,
      9000
    );
    assert.strictEqual(skippedCleanly, true, 'Auto-Advance must skip external code_lab cleanly when disabled/Co-Pilot');
    assert.strictEqual(solverDispatches.length, 0);

    // Full Autopilot + automateLabsAndLti: true -> dispatches RUN_JUPYTER_SOLVER and handles { permissionRequired: true }
    solverDispatches = [];
    fsmReports = [];
    nextSolverResponse = {
      ok: false,
      permissionRequired: true,
      origin: 'https://abc.labs.coursera.org',
      status: 'permission_required'
    };
    mountExternalJupyterIframePage(
      'https://www.coursera.org/learn/python/notebook/ext2/lab',
      'https://abc.labs.coursera.org/notebooks/work/W1.ipynb'
    );
    Object.assign(env.storageData, {
      autopilotMode: 'full_autopilot',
      automateLabsAndLti: true,
      autoSubmitQuizzes: true
    });
    const permPauseRes = await automator.completeCurrentItem();
    assert.strictEqual(solverDispatches.length, 1);
    assert.strictEqual(solverDispatches[0].labUrl, 'https://abc.labs.coursera.org/notebooks/work/W1.ipynb');
    assert.strictEqual(permPauseRes.ok, false);
    assert.strictEqual(permPauseRes.status, 'paused');
    assert.strictEqual(permPauseRes.pauseImmediately, true);
    assert.strictEqual(permPauseRes.permissionRequired, true);
    assert.ok(/permission required/i.test(permPauseRes.message));
    assert.ok(fsmReports.some((r) => r.event === 'ERROR' && r.itemType === 'code_lab'));

    // Full Autopilot + automateLabsAndLti: true -> Launch Lab button click triggers RUN_JUPYTER_SOLVER & completes
    solverDispatches = [];
    fsmReports = [];
    nextSolverResponse = { ok: true, status: 'submitted', passed: true, solvedCells: 2, attemptsUsed: 1 };
    resetLabDom();
    env.window.location.href = 'https://www.coursera.org/learn/python/programming/ext-btn/lab';
    const btnMain = document.createElement('main');
    const btnH1 = document.createElement('h1');
    btnH1.textContent = 'Lab Launcher';
    const launchBtn = document.createElement('button');
    launchBtn.textContent = 'Launch Lab';
    launchBtn.addEventListener('click', () => {
      const dynIframe = document.createElement('iframe');
      dynIframe.setAttribute('src', 'https://xyz.coursera-apps.org/lab/tree/assign.ipynb');
      btnMain.appendChild(dynIframe);
    });
    btnMain.appendChild(btnH1);
    btnMain.appendChild(launchBtn);
    document.body.appendChild(btnMain);

    const launchRes = await automator.completeCurrentItem();
    assert.strictEqual(launchBtn.clicked, 1, 'Launch Lab button must be clicked');
    assert.strictEqual(solverDispatches.length, 1);
    assert.strictEqual(solverDispatches[0].labUrl, 'https://xyz.coursera-apps.org/lab/tree/assign.ipynb');
    assert.strictEqual(launchRes.ok, true);
    assert.strictEqual(launchRes.itemType, 'code_lab');
    assert.strictEqual(launchRes.status, 'completed');
    assert.ok(fsmReports.some((r) => r.event === 'ITEM_COMPLETED' && r.itemType === 'code_lab' && r.passed === true));

    // Full Autopilot Auto-Advance marks solved external lab completed and advances cleanly to Next item
    solverDispatches = [];
    fsmReports = [];
    let advancedAfterJupyter = false;
    nextSolverResponse = { ok: true, status: 'submitted', passed: true, solvedCells: 1, attemptsUsed: 1 };
    mountExternalJupyterIframePage(
      'https://www.coursera.org/learn/python/ungradedLab/ext-advance/lab',
      'https://abc.labs.coursera.org/notebooks/work/W1.ipynb',
      () => {
        advancedAfterJupyter = true;
        resetLabDom();
        env.window.location.href = 'https://www.coursera.org/learn/python/supplement/final-notes';
        const fMain = document.createElement('main');
        const fH1 = document.createElement('h1');
        fH1.textContent = 'Final Notes';
        const fDone = document.createElement('span');
        fDone.setAttribute('data-testid', 'item-completed-badge');
        fDone.textContent = 'Completed';
        fMain.appendChild(fH1);
        fMain.appendChild(fDone);
        document.body.appendChild(fMain);
      }
    );
    Object.assign(env.storageData, {
      autopilotMode: 'full_autopilot',
      automateLabsAndLti: true,
      autoSubmitQuizzes: true,
      automateReadings: true,
      autoAdvanceDelayMs: 1000,
      minItemDelayMs: 1000,
      maxItemDelayMs: 1000
    });
    await automator.startAutoAdvance();
    const advancedCleanly = await waitUntil(
      () => advancedAfterJupyter && !automator.getAutoAdvanceStatus().enabled,
      7000
    );
    assert.strictEqual(advancedCleanly, true, 'Full Autopilot Auto-Advance must solve external JupyterLab and advance cleanly');
    assert.strictEqual(solverDispatches.length, 1);

    automator.cleanup();
  }),

  test('Section M: Phase 5 — CDP Controller, Computer Use Agent, Trusted Drag & Launch App Fallback', async () => {
    // ------------------------------------------------------------------
    // M1. bg/cdp_controller.js unit tests
    // ------------------------------------------------------------------
    const cdpCommands = [];
    const cdpLifecycle = [];
    let cdpCommandHandler = null;

    const cdpContext = {
      console,
      URL,
      URLSearchParams,
      setTimeout,
      clearTimeout,
      chrome: {
        runtime: { lastError: null },
        debugger: {
          async attach(target, version) {
            cdpLifecycle.push({ op: 'attach', tabId: target.tabId, version });
          },
          async detach(target) {
            cdpLifecycle.push({ op: 'detach', tabId: target.tabId });
          },
          async sendCommand(target, method, params) {
            cdpCommands.push({ tabId: target.tabId, method, params });
            if (typeof cdpCommandHandler === 'function') {
              return await cdpCommandHandler(target.tabId, method, params);
            }
            return {};
          }
        }
      }
    };
    cdpContext.globalThis = cdpContext;
    vm.createContext(cdpContext);
    vm.runInContext(readRepoFile('bg/cdp_controller.js'), cdpContext, { filename: 'bg/cdp_controller.js' });
    vm.runInContext(readRepoFile('bg/computer_use_agent.js'), cdpContext, { filename: 'bg/computer_use_agent.js' });

    const cdp = cdpContext.CQS_BG.cdpController;
    const cuAgent = cdpContext.CQS_BG.computerUseAgent;
    assert.ok(cdp, 'CQS_BG.cdpController must be registered');
    assert.ok(cuAgent, 'CQS_BG.computerUseAgent must be registered');

    const plain = (val) => JSON.parse(JSON.stringify(val));

    // denormalizeCoords accuracy + clamping
    assert.deepStrictEqual(plain(cdp.denormalizeCoords(500, 500, 1280, 720)), { x: 640, y: 360 });
    assert.deepStrictEqual(plain(cdp.denormalizeCoords(0, 0, 1280, 720)), { x: 0, y: 0 });
    assert.deepStrictEqual(plain(cdp.denormalizeCoords(1000, 1000, 1280, 720)), { x: 1279, y: 719 });
    assert.deepStrictEqual(plain(cdp.denormalizeCoords(-50, 1500, 1280, 720)), { x: 0, y: 719 });
    assert.deepStrictEqual(plain(cdp.denormalizeCoords(Number.NaN, Infinity, 1280, 720)), { x: 0, y: 0 });

    // getViewportMetrics auto-attaches first + primary Page.getLayoutMetrics path
    cdpCommandHandler = async (_tabId, method) => {
      if (method === 'Page.getLayoutMetrics') {
        return {
          cssLayoutViewport: { clientWidth: 1440, clientHeight: 900 },
          cssVisualViewport: { scale: 2 }
        };
      }
      if (method === 'Page.captureScreenshot') {
        return { data: 'iVBORw0KGgoMockPng' };
      }
      return {};
    };
    const vpPrimary = await cdp.getViewportMetrics(101);
    assert.deepStrictEqual(plain(vpPrimary), { width: 1440, height: 900, deviceScaleFactor: 2 });
    assert.strictEqual(cdp.isAttached(101), true);
    assert.strictEqual(cdpLifecycle[0].op, 'attach');
    assert.strictEqual(cdpLifecycle[0].tabId, 101);
    assert.strictEqual(cdpCommands[0].method, 'Page.getLayoutMetrics');

    // getViewportMetrics Runtime.evaluate fallback when Page.getLayoutMetrics throws
    cdpCommandHandler = async (_tabId, method) => {
      if (method === 'Page.getLayoutMetrics') {
        throw new Error('Layout metrics unsupported');
      }
      if (method === 'Runtime.evaluate') {
        return { result: { value: { width: 1024, height: 768, deviceScaleFactor: 1.5 } } };
      }
      return {};
    };
    const vpFallback = await cdp.getViewportMetrics(102);
    assert.deepStrictEqual(plain(vpFallback), { width: 1024, height: 768, deviceScaleFactor: 1.5 });
    assert.strictEqual(cdp.isAttached(102), true);

    // clickAt with right-button + double-click + Control modifier
    cdpCommands.length = 0;
    cdpCommandHandler = async () => ({});
    await cdp.clickAt(101, 200, 300, { button: 'right', clickCount: 2, modifiers: 2 });
    assert.strictEqual(cdpCommands.length, 3);
    assert.strictEqual(cdpCommands[0].params.type, 'mouseMoved');
    assert.strictEqual(cdpCommands[1].params.type, 'mousePressed');
    assert.strictEqual(cdpCommands[1].params.button, 'right');
    assert.strictEqual(cdpCommands[1].params.buttons, 2);
    assert.strictEqual(cdpCommands[1].params.clickCount, 2);
    assert.strictEqual(cdpCommands[1].params.modifiers, 2);
    assert.strictEqual(cdpCommands[2].params.type, 'mouseReleased');
    assert.strictEqual(cdpCommands[2].params.buttons, 0);

    // pressKey modifier bitmasks (Control+A, Shift+Tab, Enter)
    cdpCommands.length = 0;
    const ctrlA = await cdp.pressKey(101, 'Control+A');
    assert.strictEqual(ctrlA.modifiers, 2);
    assert.strictEqual(cdpCommands[0].method, 'Input.dispatchKeyEvent');
    assert.strictEqual(cdpCommands[0].params.type, 'rawKeyDown');
    assert.strictEqual(cdpCommands[0].params.code, 'KeyA');
    assert.strictEqual(cdpCommands[0].params.windowsVirtualKeyCode, 65);
    assert.strictEqual(cdpCommands[0].params.modifiers, 2);
    assert.strictEqual(cdpCommands[1].params.type, 'keyUp');

    cdpCommands.length = 0;
    const shiftTab = await cdp.pressKey(101, 'Shift+Tab');
    assert.strictEqual(shiftTab.modifiers, 8);
    assert.strictEqual(cdpCommands[0].params.code, 'Tab');
    assert.strictEqual(cdpCommands[0].params.windowsVirtualKeyCode, 9);
    assert.strictEqual(cdpCommands[0].params.modifiers, 8);

    cdpCommands.length = 0;
    const enterKey = await cdp.pressKey(101, 'Enter');
    assert.strictEqual(enterKey.modifiers, 0);
    assert.strictEqual(cdpCommands[0].params.code, 'Enter');
    assert.strictEqual(cdpCommands[0].params.windowsVirtualKeyCode, 13);
    assert.strictEqual(cdpCommands[0].params.text, '\r');

    // typeText with clearFirst
    cdpCommands.length = 0;
    await cdp.typeText(101, 'hello', { clearFirst: true });
    assert.strictEqual(cdpCommands.some((c) => c.method === 'Input.dispatchKeyEvent' && c.params.code === 'KeyA' && c.params.modifiers === 2), true);
    assert.strictEqual(cdpCommands.some((c) => c.method === 'Input.dispatchKeyEvent' && c.params.code === 'Backspace'), true);
    const insertCmd = cdpCommands.find((c) => c.method === 'Input.insertText');
    assert.ok(insertCmd);
    assert.strictEqual(insertCmd.params.text, 'hello');

    // scrollAt
    cdpCommands.length = 0;
    await cdp.scrollAt(101, 640, 360, 0, 500);
    assert.strictEqual(cdpCommands[0].method, 'Input.dispatchMouseEvent');
    assert.strictEqual(cdpCommands[0].params.type, 'mouseWheel');
    assert.strictEqual(cdpCommands[0].params.deltaX, 0);
    assert.strictEqual(cdpCommands[0].params.deltaY, 500);

    // stepped dragAndDrop
    cdpCommands.length = 0;
    await cdp.dragAndDrop(101, 10, 20, 110, 220, 4);
    assert.strictEqual(cdpCommands.length, 7, 'Expected mouseMoved + mousePressed + 4 stepped moves + mouseReleased');
    assert.strictEqual(cdpCommands[0].params.type, 'mouseMoved');
    assert.strictEqual(cdpCommands[1].params.type, 'mousePressed');
    for (let i = 2; i <= 5; i++) {
      assert.strictEqual(cdpCommands[i].params.type, 'mouseMoved');
      assert.strictEqual(cdpCommands[i].params.button, 'left');
      assert.strictEqual(cdpCommands[i].params.buttons, 1);
    }
    assert.strictEqual(cdpCommands[5].params.x, 110);
    assert.strictEqual(cdpCommands[5].params.y, 220);
    assert.strictEqual(cdpCommands[6].params.type, 'mouseReleased');
    assert.strictEqual(cdpCommands[6].params.buttons, 0);

    // handleExternalDetach & detachAll
    cdp.handleExternalDetach({ tabId: 101 });
    assert.strictEqual(cdp.isAttached(101), false);
    await cdp.attach(103);
    assert.strictEqual(cdp.isAttached(102), true);
    assert.strictEqual(cdp.isAttached(103), true);
    const detachAllRes = await cdp.detachAll();
    assert.strictEqual(detachAllRes.count, 2);
    assert.strictEqual(cdp.isAttached(102), false);
    assert.strictEqual(cdp.isAttached(103), false);

    // ------------------------------------------------------------------
    // M2. bg/computer_use_agent.js unit & orchestrator tests
    // ------------------------------------------------------------------
    const cuReq = cuAgent.buildComputerUseRequest({
      goal: 'Click Submit',
      screenshotBase64: 'PNG_BASE64_DATA',
      viewport: { width: 1280, height: 720 },
      history: ['click_at({"x":100,"y":200}) -> ok'],
      turn: 2
    });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(cuReq.tools)), [
      {
        computer_use: {
          environment: 'ENVIRONMENT_BROWSER',
          enable_prompt_injection_detection: true
        }
      }
    ]);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(cuReq.contents[0].parts[1])), {
      inline_data: { mime_type: 'image/png', data: 'PNG_BASE64_DATA' }
    });
    assert.ok(cuReq.contents[0].parts[0].text.includes('Turn: 2'));
    assert.ok(cuReq.contents[0].parts[0].text.includes('Click Submit'));

    // parseComputerUseActions: functionCall, require_confirmation, prompt injection
    const parsedNormal = cuAgent.parseComputerUseActions({
      candidates: [{
        content: {
          parts: [
            { functionCall: { name: 'click_at', args: { x: 500, y: 250 } } },
            { functionCall: { name: 'type_text_at', args: { x: 300, y: 400, text: 'abc' } } }
          ]
        }
      }]
    });
    assert.strictEqual(parsedNormal.actions.length, 2);
    assert.strictEqual(parsedNormal.requireConfirmation, false);
    assert.strictEqual(parsedNormal.promptInjectionDetected, false);
    assert.strictEqual(parsedNormal.completed, false);

    const parsedSafety = cuAgent.parseComputerUseActions({
      candidates: [{
        content: {
          parts: [{
            functionCall: {
              name: 'click_at',
              args: { x: 500, y: 500 },
              safety_decision: { decision: 'require_confirmation', explanation: 'Confirm sensitive action' }
            }
          }]
        }
      }]
    });
    assert.strictEqual(parsedSafety.requireConfirmation, true);
    assert.ok(parsedSafety.safetyReason.includes('Confirm sensitive action'));

    const parsedInjection = cuAgent.parseComputerUseActions({
      promptFeedback: { blockReason: 'PROMPT_INJECTION' },
      candidates: [{ prompt_injection_detected: true, content: { parts: [] } }]
    });
    assert.strictEqual(parsedInjection.promptInjectionDetected, true);

    // executeAction: unsafe navigation schemes blocked before Page.navigate
    cdpCommands.length = 0;
    for (const badUrl of ['javascript:alert(1)', 'chrome://settings', 'file:///etc/passwd', 'http://insecure.example.com']) {
      const navBlockRes = await cuAgent.executeAction(
        201,
        { name: 'navigate', args: { url: badUrl } },
        { width: 1280, height: 720 },
        cdp
      );
      assert.strictEqual(navBlockRes.ok, false);
      assert.strictEqual(navBlockRes.blockedUnsafeNavigation, true);
    }
    assert.strictEqual(cdpCommands.filter((c) => c.method === 'Page.navigate').length, 0);

    const navOkRes = await cuAgent.executeAction(
      201,
      { name: 'navigate', args: { url: 'https://labs.coursera.org/step2' } },
      { width: 1280, height: 720 },
      cdp
    );
    assert.strictEqual(navOkRes.ok, true);
    assert.strictEqual(cdpCommands.some((c) => c.method === 'Page.navigate' && c.params.url === 'https://labs.coursera.org/step2'), true);

    // runTask: multi-turn click -> complete loop
    cdpCommandHandler = async (_tabId, method) => {
      if (method === 'Page.getLayoutMetrics') {
        return { cssLayoutViewport: { clientWidth: 1280, clientHeight: 720 } };
      }
      if (method === 'Page.captureScreenshot') {
        return { data: 'iVBORw0KGgoScreen' };
      }
      return {};
    };
    let cuTurnIdx = 0;
    const runCompleteRes = await cuAgent.runTask({
      tabId: 201,
      goal: 'Finish exercise',
      cdp,
      actionSettleMs: 0,
      callGeminiApi: async () => {
        cuTurnIdx++;
        if (cuTurnIdx === 1) {
          return {
            candidates: [{ content: { parts: [{ functionCall: { name: 'click_at', args: { x: 500, y: 500 } } }] } }]
          };
        }
        return {
          candidates: [{ content: { parts: [{ functionCall: { name: 'task_complete', args: { summary: 'Exercise done' } } }] } }]
        };
      }
    });
    assert.strictEqual(runCompleteRes.ok, true);
    assert.strictEqual(runCompleteRes.status, 'completed');
    assert.strictEqual(runCompleteRes.completed, true);
    assert.strictEqual(runCompleteRes.turnsUsed, 2);
    assert.strictEqual(cdp.isAttached(201), false, 'CDP must detach after runTask completion');

    // runTask: immediate paused_safety halt on require_confirmation
    cdpCommands.length = 0;
    const runSafetyRes = await cuAgent.runTask({
      tabId: 201,
      goal: 'Risky step',
      cdp,
      actionSettleMs: 0,
      callGeminiApi: async () => ({
        candidates: [{
          content: {
            parts: [{
              functionCall: {
                name: 'click_at',
                args: { x: 400, y: 400 },
                safety_decision: { decision: 'require_confirmation', explanation: 'Confirm payment' }
              }
            }]
          }
        }]
      })
    });
    assert.strictEqual(runSafetyRes.ok, false);
    assert.strictEqual(runSafetyRes.status, 'paused_safety');
    assert.strictEqual(cdpCommands.some((c) => c.method === 'Input.dispatchMouseEvent'), false, 'require_confirmation must not execute mouse action');
    assert.strictEqual(cdp.isAttached(201), false, 'CDP must detach after paused_safety');

    // runTask: budget_exceeded halt
    const runBudgetRes = await cuAgent.runTask({
      tabId: 201,
      goal: 'Budget check',
      cdp,
      actionSettleMs: 0,
      recordApiCall: async () => ({ budgetExceeded: true, error: 'Budget cap reached' }),
      callGeminiApi: async () => {
        throw new Error('callGeminiApi must not run when budget is exceeded');
      }
    });
    assert.strictEqual(runBudgetRes.ok, false);
    assert.strictEqual(runBudgetRes.status, 'budget_exceeded');
    assert.strictEqual(runBudgetRes.budgetExceeded, true);
    assert.strictEqual(cdp.isAttached(201), false, 'CDP must detach after budget_exceeded');

    // runTask: max_turns_reached
    const runMaxTurnsRes = await cuAgent.runTask({
      tabId: 201,
      goal: 'Loop forever',
      maxTurns: 2,
      cdp,
      actionSettleMs: 0,
      callGeminiApi: async () => ({
        candidates: [{ content: { parts: [{ functionCall: { name: 'click_at', args: { x: 100, y: 100 } } }] } }]
      })
    });
    assert.strictEqual(runMaxTurnsRes.ok, false);
    assert.strictEqual(runMaxTurnsRes.status, 'max_turns_reached');
    assert.strictEqual(runMaxTurnsRes.turnsUsed, 2);
    assert.strictEqual(cdp.isAttached(201), false, 'CDP must detach after max_turns_reached');

    // runTask: abortTask(tabId) mid-run
    const runAbortRes = await cuAgent.runTask({
      tabId: 201,
      goal: 'Abort mid-turn',
      cdp,
      actionSettleMs: 0,
      callGeminiApi: async () => {
        cuAgent.abortTask(201);
        return {
          candidates: [{ content: { parts: [{ functionCall: { name: 'click_at', args: { x: 250, y: 250 } } }] } }]
        };
      }
    });
    assert.strictEqual(runAbortRes.ok, false);
    assert.strictEqual(runAbortRes.status, 'aborted');
    assert.strictEqual(cdp.isAttached(201), false, 'CDP must detach after abortTask');

    // ------------------------------------------------------------------
    // M3. content/injectors.js & content/course_automator.js Tier-3 tests
    // ------------------------------------------------------------------
    const env = createMockDomEnv();
    const { document } = env;
    vm.createContext(env.window);
    for (const f of CONTENT_SCRIPT_FILES) {
      vm.runInContext(readRepoFile(f), env.window, { filename: f });
    }
    const { injectors, automator } = env.window.CQS;

    let cdpDragMessages = [];
    let cdpDragShouldFail = false;
    let cuMessages = [];
    let jupyterM3Messages = [];
    let nextCuResponse = { ok: true, completed: true, status: 'completed', summary: 'Completed via Tier-3 Computer Use.' };
    let fsmReportsM3 = [];

    env.setRuntimeHandler(async (msg) => {
      if (msg && msg.type === 'CDP_DRAG_ORDERING') {
        cdpDragMessages.push(msg);
        if (cdpDragShouldFail) {
          return { ok: false, movesExecuted: 0, error: 'CDP attach failed' };
        }
        return { ok: true, movesExecuted: msg.moves.length };
      }
      if (msg && msg.type === 'RUN_JUPYTER_SOLVER') {
        jupyterM3Messages.push(msg);
        return { ok: false, status: 'failed', error: 'URL is not a recognized JupyterLab notebook URL.' };
      }
      if (msg && msg.type === 'RUN_COMPUTER_USE_TASK') {
        cuMessages.push(msg);
        return nextCuResponse;
      }
      if (msg && msg.type === 'FSM_STEP_REPORT') {
        fsmReportsM3.push(msg.report);
        return { ok: true };
      }
      return { ok: true };
    });

    // applyOrdering: Co-Pilot default vs useCdpDrag:true vs CDP failure fallback
    const orderList = document.createElement('ul');
    const rowA = document.createElement('li');
    rowA.setAttribute('draggable', 'true');
    rowA.textContent = 'Step A';
    rowA.getBoundingClientRect = () => ({ left: 10, top: 100, width: 200, height: 40 });
    const rowB = document.createElement('li');
    rowB.setAttribute('draggable', 'true');
    rowB.textContent = 'Step B';
    rowB.getBoundingClientRect = () => ({ left: 10, top: 160, width: 200, height: 40 });
    orderList.appendChild(rowA);
    orderList.appendChild(rowB);
    document.body.appendChild(orderList);

    const orderQuestion = {
      items: [{ index: 0, text: 'Step A' }, { index: 1, text: 'Step B' }],
      elements: [rowA, rowB]
    };

    cdpDragMessages = [];
    const orderDefaultRes = await injectors.applyOrdering(orderQuestion, [1, 0]);
    assert.strictEqual(orderDefaultRes.status, 'draft');
    assert.strictEqual(cdpDragMessages.length, 0, 'Omitted useCdpDrag must NEVER call CDP_DRAG_ORDERING');

    const orderFalseRes = await injectors.applyOrdering(orderQuestion, [1, 0], { useCdpDrag: false });
    assert.strictEqual(orderFalseRes.status, 'draft');
    assert.strictEqual(cdpDragMessages.length, 0, 'useCdpDrag:false must NEVER call CDP_DRAG_ORDERING');

    const orderCdpRes = await injectors.applyOrdering(orderQuestion, [1, 0], { useCdpDrag: true });
    assert.strictEqual(orderCdpRes.status, 'applied');
    assert.strictEqual(cdpDragMessages.length, 1);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(cdpDragMessages[0].moves)), [
      { fromX: 110, fromY: 180, toX: 110, toY: 120 }
    ]);

    cdpDragShouldFail = true;
    const orderCdpFailRes = await injectors.applyOrdering(orderQuestion, [1, 0], { useCdpDrag: true });
    assert.strictEqual(orderCdpFailRes.status, 'draft', 'Failed CDP drag must fall back cleanly to draft');
    cdpDragShouldFail = false;

    function resetAutomatorDom() {
      for (const ch of document.body.childNodes.slice()) {
        if (ch.id === 'cqs-auto-pill' || ch.id === 'cqs-toast-root') continue;
        document.body.removeChild(ch);
      }
    }

    function mountLaunchAppPage(url = 'https://www.coursera.org/learn/cloud/gradedLti/lti-1/external') {
      resetAutomatorDom();
      env.window.location.href = url;
      const main = document.createElement('main');
      const h1 = document.createElement('h1');
      h1.textContent = 'Graded External Tool';
      const launchAppBtn = document.createElement('button');
      launchAppBtn.textContent = 'Launch App';
      main.appendChild(h1);
      main.appendChild(launchAppBtn);
      document.body.appendChild(main);
      return launchAppBtn;
    }

    // Launch App: Co-Pilot & automateLabsAndLti:false pause without clicking Launch App or calling RUN_COMPUTER_USE_TASK
    cuMessages = [];
    const copilotLaunchBtn = mountLaunchAppPage();
    Object.assign(env.storageData, {
      autopilotMode: 'copilot',
      automateLabsAndLti: true,
      pauseOnAssignments: false
    });
    const copilotExtRes = await automator.completeCurrentItem();
    assert.strictEqual(copilotExtRes.ok, false);
    assert.strictEqual(copilotExtRes.itemType, 'external_app');
    assert.strictEqual(copilotExtRes.status, 'paused');
    assert.strictEqual(copilotLaunchBtn.clicked || 0, 0);
    assert.strictEqual(cuMessages.length, 0);

    Object.assign(env.storageData, {
      autopilotMode: 'full_autopilot',
      automateLabsAndLti: false
    });
    const disabledExtRes = await automator.completeCurrentItem();
    assert.strictEqual(disabledExtRes.ok, false);
    assert.strictEqual(disabledExtRes.itemType, 'external_app');
    assert.strictEqual(disabledExtRes.status, 'paused');
    assert.strictEqual(copilotLaunchBtn.clicked || 0, 0);
    assert.strictEqual(cuMessages.length, 0);

    // Full Autopilot + automateLabsAndLti:true clicks Launch App & dispatches RUN_COMPUTER_USE_TASK
    Object.assign(env.storageData, {
      autopilotMode: 'full_autopilot',
      automateLabsAndLti: true,
      autoSubmitQuizzes: true
    });

    // Pause on permissionRequired
    cuMessages = [];
    fsmReportsM3 = [];
    nextCuResponse = { ok: false, permissionRequired: true, origin: 'https://lti.example.org', error: 'Permission required' };
    const permLaunchBtn = mountLaunchAppPage();
    const extPermRes = await automator.completeCurrentItem();
    assert.strictEqual(permLaunchBtn.clicked, 1);
    assert.strictEqual(cuMessages.length, 1);
    assert.strictEqual(cuMessages[0].closeChildTabOnDone, true);
    assert.strictEqual(extPermRes.ok, false);
    assert.strictEqual(extPermRes.status, 'paused');
    assert.strictEqual(extPermRes.pauseImmediately, true);
    assert.strictEqual(extPermRes.permissionRequired, true);

    // Pause on paused_safety
    cuMessages = [];
    nextCuResponse = { ok: false, status: 'paused_safety', completed: false, error: 'Prompt injection detected' };
    mountLaunchAppPage();
    const extSafetyRes = await automator.completeCurrentItem();
    assert.strictEqual(cuMessages.length, 1);
    assert.strictEqual(extSafetyRes.ok, false);
    assert.strictEqual(extSafetyRes.status, 'paused');
    assert.strictEqual(extSafetyRes.pauseImmediately, true);
    assert.ok(/Prompt injection detected/i.test(extSafetyRes.message));

    // Pause on budgetExceeded
    cuMessages = [];
    nextCuResponse = { ok: false, status: 'budget_exceeded', budgetExceeded: true, error: 'Budget exceeded' };
    mountLaunchAppPage();
    const extBudgetRes = await automator.completeCurrentItem();
    assert.strictEqual(cuMessages.length, 1);
    assert.strictEqual(extBudgetRes.ok, false);
    assert.strictEqual(extBudgetRes.status, 'paused');
    assert.strictEqual(extBudgetRes.pauseImmediately, true);
    assert.strictEqual(extBudgetRes.budgetExceeded, true);

    // Complete & advance cleanly on completed
    cuMessages = [];
    fsmReportsM3 = [];
    nextCuResponse = { ok: true, completed: true, status: 'completed', summary: 'LTI assignment submitted.' };
    let advancedFromExternalApp = false;
    const advLaunchBtn = mountLaunchAppPage();
    const advNextBtn = document.createElement('button');
    advNextBtn.setAttribute('data-testid', 'next-item-button');
    advNextBtn.textContent = 'Next';
    advNextBtn.addEventListener('click', () => {
      advancedFromExternalApp = true;
      resetAutomatorDom();
      env.window.location.href = 'https://www.coursera.org/learn/cloud/supplement/done-notes';
      const fMain = document.createElement('main');
      const fH1 = document.createElement('h1');
      fH1.textContent = 'Done';
      const fBadge = document.createElement('span');
      fBadge.setAttribute('data-testid', 'item-completed-badge');
      fBadge.textContent = 'Completed';
      fMain.appendChild(fH1);
      fMain.appendChild(fBadge);
      document.body.appendChild(fMain);
    });
    document.querySelector('main').appendChild(advNextBtn);
    Object.assign(env.storageData, {
      autopilotMode: 'full_autopilot',
      automateLabsAndLti: true,
      automateReadings: true,
      autoAdvanceDelayMs: 1000,
      minItemDelayMs: 1000,
      maxItemDelayMs: 1000
    });
    await automator.startAutoAdvance();
    const extAdvanced = await waitUntil(
      () => advancedFromExternalApp && !automator.getAutoAdvanceStatus().enabled,
      8000
    );
    assert.strictEqual(extAdvanced, true, 'Full Autopilot Auto-Advance must complete external_app via Computer Use and advance');
    assert.strictEqual(advLaunchBtn.clicked, 1);
    assert.strictEqual(cuMessages.length, 1);
    assert.ok(fsmReportsM3.some((r) => r.event === 'ITEM_COMPLETED' && r.itemType === 'external_app'));

    // Non-Jupyter lab fallback:
    // (a) coursera-apps.org non-notebook iframe -> RUN_JUPYTER_SOLVER rejects as non-Jupyter -> falls back to RUN_COMPUTER_USE_TASK
    cuMessages = [];
    jupyterM3Messages = [];
    fsmReportsM3 = [];
    nextCuResponse = { ok: true, completed: true, status: 'completed', summary: 'Non-Jupyter lab completed.' };
    resetAutomatorDom();
    env.window.location.href = 'https://www.coursera.org/learn/cloud/ungradedLab/vscode-1/lab';
    const labMain = document.createElement('main');
    const labH1 = document.createElement('h1');
    labH1.textContent = 'Cloud IDE Lab';
    const nonJupyterFrame = document.createElement('iframe');
    nonJupyterFrame.setAttribute('src', 'https://ide.coursera-apps.org/workspace');
    labMain.appendChild(labH1);
    labMain.appendChild(nonJupyterFrame);
    document.body.appendChild(labMain);

    const nonJupyterRes = await automator.completeCurrentItem();
    assert.strictEqual(jupyterM3Messages.length, 1);
    assert.strictEqual(cuMessages.length, 1);
    assert.strictEqual(nonJupyterRes.ok, true);
    assert.strictEqual(nonJupyterRes.itemType, 'code_lab');
    assert.strictEqual(nonJupyterRes.status, 'completed');
    assert.ok(fsmReportsM3.some((r) => r.event === 'ITEM_COMPLETED' && r.itemType === 'code_lab'));

    // (b) No Jupyter target on ungradedLab -> directly dispatches RUN_COMPUTER_USE_TASK and pauses on safety
    cuMessages = [];
    jupyterM3Messages = [];
    nextCuResponse = { ok: false, status: 'paused_safety', error: 'Action requires confirmation' };
    resetAutomatorDom();
    env.window.location.href = 'https://www.coursera.org/learn/cloud/ungradedLab/sandbox-2/lab';
    const labMain2 = document.createElement('main');
    const labH12 = document.createElement('h1');
    labH12.textContent = 'Browser Lab Sandbox';
    labMain2.appendChild(labH12);
    document.body.appendChild(labMain2);

    const directCuLabRes = await automator.completeCurrentItem();
    assert.strictEqual(jupyterM3Messages.length, 0);
    assert.strictEqual(cuMessages.length, 1);
    assert.strictEqual(directCuLabRes.ok, false);
    assert.strictEqual(directCuLabRes.itemType, 'code_lab');
    assert.strictEqual(directCuLabRes.status, 'paused');
    assert.strictEqual(directCuLabRes.pauseImmediately, true);

    automator.cleanup();
  }),

  test('Section N: Full Autopilot End-to-End Stabilization Regressions (Fixes 1-7)', async () => {
    const defaults = require(path.join(ROOT, 'defaults.js'));
    const env = createMockDomEnv();
    const { document } = env;
    vm.createContext(env.window);
    for (const f of CONTENT_SCRIPT_FILES) {
      vm.runInContext(readRepoFile(f), env.window, { filename: f });
    }
    const { extractors, injectors, dialogueAgent, automator } = env.window.CQS;

    function resetDom() {
      for (const ch of document.body.childNodes.slice()) {
        if (ch.id === 'cqs-auto-pill' || ch.id === 'cqs-toast-root') continue;
        document.body.removeChild(ch);
      }
    }

    // ------------------------------------------------------------------
    // N1. Fix 1: pauseOnAssignments ignored in full_autopilot for enabled items, active in copilot
    // ------------------------------------------------------------------
    resetDom();
    Object.assign(env.storageData, {
      autopilotMode: 'full_autopilot',
      pauseOnAssignments: true,
      autoSubmitQuizzes: true,
      automateCoachDialogues: true,
      automateDiscussions: true,
      automateLabsAndLti: true,
      minQuizDwellSec: 0,
      minConfidenceToSubmit: 0.85,
      autoAdvanceDelayMs: 1000,
      minItemDelayMs: 1000,
      maxItemDelayMs: 1000
    });
    env.window.location.href = 'https://www.coursera.org/learn/agentic/coach/FXzNg/evaluate-tasks-for-agentic-automation';
    const n1Main = document.createElement('main');
    const n1H1 = document.createElement('h1');
    n1H1.textContent = 'Coach Dialogue: Evaluate Tasks';
    n1Main.appendChild(n1H1);
    const n1Ta = document.createElement('textarea');
    n1Main.appendChild(n1Ta);
    const n1Send = document.createElement('button');
    n1Send.textContent = 'Send';
    n1Send.addEventListener('click', () => {
      const doneBanner = document.createElement('div');
      doneBanner.setAttribute('role', 'status');
      doneBanner.textContent = 'All milestones completed';
      n1Main.appendChild(doneBanner);
      const finBtn = document.createElement('button');
      finBtn.textContent = 'Complete Dialogue';
      n1Main.appendChild(finBtn);
      for (const obs of Array.from(env.activeObservers)) obs.cb([]);
    });
    n1Main.appendChild(n1Send);
    let n1AdvancedToNext = false;
    const n1Next = document.createElement('button');
    n1Next.setAttribute('data-testid', 'next-item-button');
    n1Next.textContent = 'Next';
    n1Next.addEventListener('click', () => {
      n1AdvancedToNext = true;
      resetDom();
      env.window.location.href = 'https://www.coursera.org/learn/agentic/supplement/done';
      const dMain = document.createElement('main');
      const dH1 = document.createElement('h1');
      dH1.textContent = 'Done';
      const dBadge = document.createElement('span');
      dBadge.setAttribute('data-testid', 'item-completed-badge');
      dBadge.textContent = 'Completed';
      dMain.appendChild(dH1);
      dMain.appendChild(dBadge);
      document.body.appendChild(dMain);
    });
    n1Main.appendChild(n1Next);
    document.body.appendChild(n1Main);

    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'GENERATE_AGENT_COMPLETION') {
        return { ok: true, text: 'Thoughtful coach response on agentic evaluation.' };
      }
      if (msg.type === 'FSM_STEP_REPORT') {
        return { ok: true, nextAction: 'ADVANCE_NEXT', session: {} };
      }
      return { ok: true, session: null };
    });

    await automator.startAutoAdvance();
    const n1Done = await waitUntil(() => n1AdvancedToNext && !automator.getAutoAdvanceStatus().enabled, 10000);
    assert.strictEqual(n1Done, true, 'Full Autopilot with pauseOnAssignments:true must NOT pause on enabled coach_dialogue');
    assert.strictEqual(n1Send.clicked, 1);

    // Co-Pilot mode with pauseOnAssignments:true MUST still pause on quiz_or_assignment
    resetDom();
    Object.assign(env.storageData, { autopilotMode: 'copilot', pauseOnAssignments: true });
    env.window.location.href = 'https://www.coursera.org/learn/agentic/exam/q1/test';
    const n1CopilotMain = document.createElement('main');
    const n1CopilotPart = document.createElement('div');
    n1CopilotPart.setAttribute('data-testid', 'part-Submission_0');
    const n1CopilotRadio = document.createElement('input');
    n1CopilotRadio.type = 'radio';
    n1CopilotPart.appendChild(n1CopilotRadio);
    n1CopilotMain.appendChild(n1CopilotPart);
    const n1CopilotNext = document.createElement('button');
    n1CopilotNext.setAttribute('data-testid', 'next-item-button');
    n1CopilotNext.textContent = 'Next';
    n1CopilotMain.appendChild(n1CopilotNext);
    document.body.appendChild(n1CopilotMain);
    await automator.startAutoAdvance();
    const n1CopilotPaused = await waitUntil(() => !automator.getAutoAdvanceStatus().enabled, 3000);
    assert.strictEqual(n1CopilotPaused, true, 'Co-Pilot must pause when pauseOnAssignments:true');
    assert.strictEqual(n1CopilotNext.clicked || 0, 0);

    // ------------------------------------------------------------------
    // N2. Fix 2: Loading-spinner gate, single-flight lock & sidebar Next fallback (with collapsed module expand)
    // ------------------------------------------------------------------
    resetDom();
    const loadingMain = document.createElement('main');
    const loadingText = document.createElement('div');
    loadingText.textContent = 'Loading...';
    loadingMain.appendChild(loadingText);
    document.body.appendChild(loadingMain);
    assert.strictEqual(automator.isPageCurrentlyLoading(), true, 'Must detect Loading... text');

    loadingText.textContent = 'Some heading';
    const spinnerEl = document.createElement('div');
    spinnerEl.setAttribute('role', 'progressbar');
    loadingMain.appendChild(spinnerEl);
    assert.strictEqual(automator.isPageCurrentlyLoading(), true, 'Must detect visible progressbar');

    resetDom();
    const blankMain = document.createElement('main');
    const tinyTxt = document.createElement('span');
    tinyTxt.textContent = 'Hi';
    blankMain.appendChild(tinyTxt);
    document.body.appendChild(blankMain);
    assert.strictEqual(automator.isPageCurrentlyLoading(), true, 'Must detect blank <main> with <20 chars and 0 interactive widgets');

    // waitForPageNotLoading waits until spinner disappears and reading mounts, and single-flight lock prevents duplicate runs
    resetDom();
    Object.assign(env.storageData, {
      autopilotMode: 'full_autopilot',
      automateReadings: true,
      autoAdvanceDelayMs: 1000,
      minItemDelayMs: 1000,
      maxItemDelayMs: 1000
    });
    env.window.location.href = 'https://www.coursera.org/learn/agentic/supplement/read-load/item';
    const gateMain = document.createElement('main');
    const gateSpin = document.createElement('div');
    gateSpin.className = 'rc-Loading';
    gateMain.appendChild(gateSpin);
    document.body.appendChild(gateMain);

    let gateMarkClicks = 0;
    setTimeout(() => {
      gateMain.removeChild(gateSpin);
      const rBox = document.createElement('div');
      rBox.className = 'rc-ReadingItem';
      const rBtn = document.createElement('button');
      rBtn.setAttribute('data-testid', 'mark-complete');
      rBtn.textContent = 'Mark as completed';
      rBtn.addEventListener('click', () => {
        gateMarkClicks++;
        rBtn.textContent = 'Completed';
        rBtn.disabled = true;
      });
      rBox.appendChild(rBtn);
      gateMain.appendChild(rBox);
    }, 120);

    await automator.startAutoAdvance();
    // Overlapping manual step triggers while inFlightStep is busy must not double-click
    void automator.runAutoAdvanceStep();
    void automator.runAutoAdvanceStep();
    const gateDone = await waitUntil(() => gateMarkClicks === 1 && !automator.getAutoAdvanceStatus().enabled, 5000);
    assert.strictEqual(gateDone, true, 'waitForPageNotLoading + single-flight lock must run item once after loading finishes');
    assert.strictEqual(gateMarkClicks, 1);

    // Sidebar fallback + collapsed module accordion expansion when no Next button exists
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/agentic/supplement/m1-last/item-2';
    const sbNav = document.createElement('aside');
    const m1Link = document.createElement('a');
    m1Link.setAttribute('href', '/learn/agentic/supplement/m1-last/item-2');
    m1Link.setAttribute('aria-current', 'page');
    m1Link.textContent = 'Module 1 Last Item';
    sbNav.appendChild(m1Link);

    let m2FirstLink = null;
    let m2LinkClicked = false;
    const m2Toggle = document.createElement('button');
    m2Toggle.setAttribute('aria-expanded', 'false');
    m2Toggle.textContent = 'Module 2';
    m2Toggle.addEventListener('click', () => {
      m2Toggle.setAttribute('aria-expanded', 'true');
      m2FirstLink = document.createElement('a');
      m2FirstLink.setAttribute('href', '/learn/agentic/lecture/m2-first/item-3');
      m2FirstLink.textContent = 'Module 2 First Item';
      m2FirstLink.addEventListener('click', () => {
        m2LinkClicked = true;
      });
      sbNav.appendChild(m2FirstLink);
    });
    sbNav.appendChild(m2Toggle);
    document.body.appendChild(sbNav);

    const sbMain = document.createElement('main');
    const sbDone = document.createElement('span');
    sbDone.setAttribute('data-testid', 'item-completed-badge');
    sbDone.textContent = 'Completed';
    sbMain.appendChild(sbDone);
    document.body.appendChild(sbMain);

    const sbNavRes = await automator.findAndClickNextItem();
    assert.strictEqual(sbNavRes.ok, true);
    assert.strictEqual(sbNavRes.method, 'sidebar_module_expand');
    assert.strictEqual(m2Toggle.clicked, 1, 'Collapsed module accordion must be expanded');
    assert.strictEqual(m2LinkClicked, true, 'First item in expanded Module 2 must be clicked');

    // ------------------------------------------------------------------
    // N3. Fix 3: Sidebar green checkmark detection + reading confirmation + fresh media src
    // ------------------------------------------------------------------
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/agentic/exam/already-done/quiz';
    const tickNav = document.createElement('aside');
    const tickRow = document.createElement('li');
    const tickLink = document.createElement('a');
    tickLink.setAttribute('href', '/learn/agentic/exam/already-done/quiz');
    tickLink.setAttribute('aria-current', 'page');
    tickLink.textContent = 'Quiz 1';
    const tickBadge = document.createElement('span');
    tickBadge.setAttribute('aria-label', 'Completed');
    tickRow.appendChild(tickLink);
    tickRow.appendChild(tickBadge);
    tickNav.appendChild(tickRow);
    document.body.appendChild(tickNav);
    const tickMain = document.createElement('main');
    const tickStart = document.createElement('button');
    tickStart.setAttribute('data-testid', 'start-assignment-button');
    tickStart.textContent = 'Start assignment';
    tickMain.appendChild(tickStart);
    document.body.appendChild(tickMain);

    assert.strictEqual(automator.isCurrentSidebarItemCompleted(), true);
    Object.assign(env.storageData, { autopilotMode: 'full_autopilot' });
    const skippedAlreadyPassedQuiz = await automator.completeCurrentItem();
    assert.strictEqual(skippedAlreadyPassedQuiz.ok, true);
    assert.strictEqual(skippedAlreadyPassedQuiz.status, 'already_completed');
    assert.strictEqual(tickStart.clicked || 0, 0, 'Already-completed quiz landing must NOT be re-entered');

    // Reading confirmation exits early when button flips to Completed
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/agentic/supplement/read-confirm/item';
    const rcMain = document.createElement('main');
    const rcBtn = document.createElement('button');
    rcBtn.setAttribute('data-testid', 'mark-complete');
    rcBtn.textContent = 'Mark as completed';
    rcBtn.addEventListener('click', () => {
      setTimeout(() => {
        rcBtn.textContent = 'Completed';
        rcBtn.disabled = true;
      }, 60);
    });
    rcMain.appendChild(rcBtn);
    document.body.appendChild(rcMain);
    const rcStart = Date.now();
    const rcRes = await automator.completeReadingOrSupplement('reading', { confirmTimeoutMs: 4500 });
    assert.strictEqual(rcRes.ok, true);
    assert.strictEqual(rcRes.status, 'completed');
    assert.ok(Date.now() - rcStart < 1500, 'Reading confirmation must exit early once button flips to Completed');

    // Video tracks lastCompletedMediaSrc & waits for changed src
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/agentic/lecture/v1/vid';
    const v1 = document.createElement('video');
    v1.readyState = 4;
    v1.duration = 10;
    v1.src = 'https://cdn.example.com/v1.mp4';
    v1.muted = false;
    v1.playbackRate = 1;
    v1.play = async () => {
      v1.dispatchEvent(new env.window.Event('ended', { bubbles: true }));
    };
    const v1Res = await automator.completeMediaElement(v1, 'video', { postSyncTimeoutMs: 0 });
    assert.strictEqual(v1Res.ok, true);
    assert.strictEqual(v1.playbackRate, 1);
    assert.strictEqual(v1.muted, false);

    // ------------------------------------------------------------------
    // N4. Fix 4: /coach/ URL classification + Start Dialogue + Finish button
    // ------------------------------------------------------------------
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/agentic/coach/FXzNg/evaluate-tasks-for-agentic-automation';
    const coachMain = document.createElement('main');
    const coachTitle = document.createElement('h1');
    coachTitle.textContent = 'Evaluate Tasks for Agentic Automation';
    coachMain.appendChild(coachTitle);
    const startDlgBtn = document.createElement('button');
    startDlgBtn.textContent = 'Start Dialogue';
    let coachSendBtn = null;
    startDlgBtn.addEventListener('click', () => {
      coachMain.removeChild(startDlgBtn);
      const chatTa = document.createElement('textarea');
      coachSendBtn = document.createElement('button');
      coachSendBtn.textContent = 'Send';
      coachSendBtn.addEventListener('click', () => {
        const doneStatus = document.createElement('div');
        doneStatus.setAttribute('role', 'status');
        doneStatus.textContent = 'All scenarios complete';
        coachMain.appendChild(doneStatus);
        const finishDlgBtn = document.createElement('button');
        finishDlgBtn.textContent = 'Finish';
        coachMain.appendChild(finishDlgBtn);
        for (const obs of Array.from(env.activeObservers)) obs.cb([]);
      });
      coachMain.appendChild(chatTa);
      coachMain.appendChild(coachSendBtn);
    });
    coachMain.appendChild(startDlgBtn);
    document.body.appendChild(coachMain);

    assert.strictEqual(automator.detectCurrentCourseItem().itemType, 'coach_dialogue');
    assert.strictEqual(dialogueAgent.isCoachDialoguePage(), true);
    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'GENERATE_AGENT_COMPLETION') {
        return { ok: true, text: 'I will evaluate the workflow tasks systematically.' };
      }
      return { ok: true };
    });
    const coachRunRes = await dialogueAgent.runCoachDialogue({ autoSend: true, paceDelayMs: 0, maxTurns: 3, replyTimeoutMs: 500 });
    assert.strictEqual(coachRunRes.ok, true);
    assert.strictEqual(coachRunRes.status, 'completed');
    assert.strictEqual(startDlgBtn.clicked, 1, 'Start Dialogue button must be clicked before chat loop');
    assert.strictEqual(coachSendBtn && coachSendBtn.clicked, 1);

    // ------------------------------------------------------------------
    // N5. Fix 5: /assignment-submission/ Start assignment, [Assignment Context], autoInsertDrafts, Confirm Modal & Grading Wait
    // ------------------------------------------------------------------
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/agentic/assignment-submission/handson-1/activity';
    const outsideStartBtn = document.createElement('button');
    outsideStartBtn.textContent = 'Start assignment';
    document.body.appendChild(outsideStartBtn);
    const landingPhase = automator.detectQuizPhase();
    assert.strictEqual(landingPhase.phase, 'landing');
    assert.strictEqual(landingPhase.entryBtn, outsideStartBtn);

    // Scenario context + autoInsertDrafts on rich-text essay + confirm modal + grading wait + transient retry
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/agentic/assignment-submission/handson-1/activity/attempt';
    const hoMain = document.createElement('main');
    const overviewSec = document.createElement('section');
    const ovH2 = document.createElement('h2');
    ovH2.textContent = 'Scenario';
    const ovP = document.createElement('p');
    ovP.textContent = 'You are an automation architect reviewing invoice processing tasks for Acme Corp.';
    overviewSec.appendChild(ovH2);
    overviewSec.appendChild(ovP);
    hoMain.appendChild(overviewSec);

    const essayPart = document.createElement('div');
    essayPart.setAttribute('data-testid', 'part-Submission_RichTextQuestion_0');
    const essayPrompt = document.createElement('p');
    essayPrompt.textContent = 'Recommend which tasks to automate and explain why.';
    const richEditor = document.createElement('div');
    richEditor.setAttribute('contenteditable', 'true');
    richEditor.className = 'ProseMirror';
    essayPart.appendChild(essayPrompt);
    essayPart.appendChild(richEditor);
    hoMain.appendChild(essayPart);
    document.body.appendChild(hoMain);

    const extractedHo = extractors.extractQuestions();
    assert.strictEqual(extractedHo.length, 1);
    assert.strictEqual(extractedHo[0].type, 'essay');
    assert.ok(extractedHo[0].prompt.includes('[Assignment Context]'), 'Top-level Scenario must prepend [Assignment Context]');
    assert.ok(extractedHo[0].prompt.includes('Acme Corp'));

    const autoDraftApply = await injectors.applyAnswers(
      extractedHo,
      [{ questionIndex: 0, draftText: 'Automate invoice OCR extraction while keeping exception approval human-in-the-loop.' }],
      { autoInsertDrafts: true }
    );
    assert.strictEqual(autoDraftApply.applied, 1, 'autoInsertDrafts must auto-insert rich-text essay and count as applied');
    assert.strictEqual(autoDraftApply.draftItems.length, 0);

    // Confirm modal + Grading wait + transient error retry inside completeQuizInFullAutopilot
    const hoHonor = document.createElement('div');
    hoHonor.setAttribute('role', 'checkbox');
    hoHonor.setAttribute('aria-label', 'I agree to the Honor Code');
    hoHonor.setAttribute('aria-checked', 'false');
    hoHonor.addEventListener('click', () => {
      hoHonor.setAttribute('aria-checked', 'true');
    });
    hoMain.appendChild(hoHonor);

    let confirmModalBtn = null;
    const hoSubmit = document.createElement('button');
    hoSubmit.setAttribute('data-testid', 'submit-button');
    hoSubmit.textContent = 'Submit';
    hoSubmit.addEventListener('click', () => {
      const dlg = document.createElement('div');
      dlg.setAttribute('role', 'dialog');
      confirmModalBtn = document.createElement('button');
      confirmModalBtn.textContent = 'Confirm Submit';
      confirmModalBtn.addEventListener('click', () => {
        document.body.removeChild(dlg);
        const gradingEl = document.createElement('div');
        gradingEl.setAttribute('role', 'status');
        gradingEl.textContent = 'Grading... Please wait';
        hoMain.appendChild(gradingEl);
        setTimeout(() => {
          hoMain.removeChild(gradingEl);
          env.window.location.href = 'https://www.coursera.org/learn/agentic/assignment-submission/handson-1/activity/view-feedback';
          const gradeBanner = document.createElement('div');
          gradeBanner.setAttribute('data-testid', 'quiz-result');
          gradeBanner.textContent = 'Your grade: 100% Congratulations! You passed';
          hoMain.appendChild(gradeBanner);
        }, 120);
      });
      dlg.appendChild(confirmModalBtn);
      document.body.appendChild(dlg);
    });
    hoMain.appendChild(hoSubmit);

    Object.assign(env.storageData, {
      autopilotMode: 'full_autopilot',
      autoSubmitQuizzes: true,
      minQuizDwellSec: 0,
      minConfidenceToSubmit: 0.85
    });
    const hoFsmEvents = [];
    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'SOLVE_QUESTIONS') {
        // Intentionally omit optional confidence to confirm Sane Confidence Gate passes when 100% applied
        return {
          ok: true,
          answers: [{ questionIndex: 0, draftText: 'Automate invoice OCR extraction and human-review exceptions.' }]
        };
      }
      if (msg.type === 'FSM_STEP_REPORT') {
        hoFsmEvents.push(msg.report && msg.report.event);
        const map = { QUIZ_ATTEMPT: 'SOLVE_QUIZ', QUIZ_SOLVED: 'WAIT_DWELL_AND_SUBMIT', QUIZ_SUBMITTED: 'CHECK_RESULT_OR_RETRY', QUIZ_RESULT: 'ADVANCE_NEXT' };
        return { ok: true, nextAction: map[msg.report.event] || 'ADVANCE_NEXT', session: {} };
      }
      return { ok: true };
    });

    const hoRes = await automator.completeCurrentItem();
    assert.strictEqual(hoRes.ok, true, `Hands-on assignment should succeed: ${hoRes.error || ''}`);
    assert.strictEqual(hoRes.status, 'completed');
    assert.strictEqual(hoHonor.getAttribute('aria-checked'), 'true');
    assert.strictEqual(confirmModalBtn && confirmModalBtn.clicked, 1, 'Confirm Submit modal must be clicked');
    assert.ok(hoFsmEvents.includes('QUIZ_RESULT'), 'waitForSubmissionEvaluation must wait until grading finishes and report QUIZ_RESULT');

    // Transient submission error banner triggers one automatic Submit retry before succeeding
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/agentic/exam/retry-err/quiz/attempt';
    const errMain = document.createElement('main');
    const errPart = document.createElement('div');
    errPart.setAttribute('data-testid', 'part-Submission_0');
    const errR = document.createElement('input');
    errR.type = 'radio';
    errPart.appendChild(errR);
    errMain.appendChild(errPart);
    const errAlert = document.createElement('div');
    errAlert.setAttribute('role', 'alert');
    errAlert.textContent = 'Something went wrong while submitting';
    let errSubmitClicks = 0;
    const errSubmitBtn = document.createElement('button');
    errSubmitBtn.setAttribute('data-testid', 'submit-button');
    errSubmitBtn.textContent = 'Submit';
    errSubmitBtn.addEventListener('click', () => {
      errSubmitClicks++;
      if (errSubmitClicks === 1) {
        errMain.appendChild(errAlert);
      } else {
        if (errAlert.parentNode) errMain.removeChild(errAlert);
        env.window.location.href = 'https://www.coursera.org/learn/agentic/exam/retry-err/quiz/view-feedback';
        const passBanner = document.createElement('div');
        passBanner.setAttribute('data-testid', 'quiz-result');
        passBanner.textContent = 'Your grade: 100% You passed';
        errMain.appendChild(passBanner);
      }
    });
    errMain.appendChild(errSubmitBtn);
    document.body.appendChild(errMain);
    errSubmitBtn.click();
    const retryEvalRes = await automator.waitForSubmissionEvaluation(8000, { pollMs: 50 });
    assert.strictEqual(retryEvalRes.evaluated, true, 'waitForSubmissionEvaluation must retry once on transient submit error');
    assert.strictEqual(errSubmitClicks, 2);

    // ------------------------------------------------------------------
    // N6 & N7. Fix 6 (503 Retry + Backup + 2.5-flash + Groq Failover) & Fix 7 (UPDATE_AUTOPILOT_MODE & Smart Lab Dispatcher)
    // ------------------------------------------------------------------
    let bgStorage = {
      ...defaults.DEFAULT_SETTINGS,
      llmProvider: 'gemini',
      geminiApiKey: 'AIzaPrimaryTestKey123',
      geminiBackupApiKey: 'AIzaBackupTestKey456',
      geminiModel: 'gemini-3.5-flash-lite',
      groqApiKey: 'gsk_FallbackGroqKey789',
      groqModel: 'openai/gpt-oss-20b'
    };
    let bgMsgCb = null;
    let bgFetchImpl = null;
    let bgTabs = {
      77: { id: 77, url: 'https://www.coursera.org/learn/agentic/gradedLti/1/tool', status: 'complete' },
      88: { id: 88, url: 'https://abc.labs.coursera.org/notebooks/work/lab.ipynb', status: 'complete' },
      89: { id: 89, url: 'https://external-app.example.org/workspace', status: 'complete' }
    };
    let jupyterCalls = [];
    let cuCalls = [];

    const bgCtx = {
      URL, AbortController, Set, Map, Promise, Error, Date, Math, JSON, console, setTimeout, clearTimeout,
      CourseraSolverDefaults: defaults,
      CQS_BG: {
        promptBuilder: require(path.join(ROOT, 'bg/prompt_builder.js')),
        responseParser: require(path.join(ROOT, 'bg/response_parser.js')),
        autopilotFsm: require(path.join(ROOT, 'bg/autopilot_fsm.js')),
        jupyterSolver: {
          parseJupyterLabUrl(u) {
            return { isJupyter: /labs\.coursera\.org|\/notebooks\/|\/lab\//i.test(u || '') };
          },
          async solveNotebook(opts) {
            jupyterCalls.push(opts.labUrl);
            return { ok: true, status: 'submitted', passed: true, solvedCells: 1, attemptsUsed: 1 };
          }
        },
        cdpController: {
          async attach() {},
          async detach() {},
          handleExternalDetach() {}
        },
        computerUseAgent: {
          async runTask(opts) {
            cuCalls.push(opts.tabId);
            return { ok: true, status: 'completed', completed: true, turnsUsed: 1, summary: 'Done' };
          },
          abortTask() {}
        }
      },
      importScripts() {},
      fetch: (...args) => bgFetchImpl(...args),
      chrome: {
        storage: {
          local: {
            async get(keys) {
              const out = {};
              const arr = Array.isArray(keys) ? keys : [keys];
              for (const k of arr) if (k in bgStorage) out[k] = bgStorage[k];
              return out;
            },
            async set(obj) {
              Object.assign(bgStorage, obj);
            }
          }
        },
        tabs: {
          async get(id) { return bgTabs[id]; },
          async query() { return [bgTabs[77]]; },
          async sendMessage() { return { ok: true }; },
          onCreated: { addListener() {} },
          onUpdated: { addListener() {} },
          onRemoved: { addListener() {} }
        },
        permissions: {
          async contains() { return true; }
        },
        alarms: {
          async create() {},
          async clear() {},
          onAlarm: { addListener() {} }
        },
        debugger: { onDetach: { addListener() {} } },
        commands: { onCommand: { addListener() {} } },
        runtime: {
          onInstalled: { addListener() {} },
          onMessage: { addListener(cb) { bgMsgCb = cb; } }
        }
      }
    };
    bgCtx.globalThis = bgCtx;
    bgCtx.__CQS_TEST_RETRY_DELAYS_MS__ = [1, 1];
    vm.createContext(bgCtx);
    vm.runInContext(readRepoFile('background.js'), bgCtx, { filename: 'background.js' });

    const callBg = (msg, senderTabId = 77) => new Promise((resolve) => {
      bgMsgCb(msg, { tab: { id: senderTabId, url: bgTabs[senderTabId].url } }, resolve);
    });

    // Start autopilot session & verify UPDATE_AUTOPILOT_MODE
    const started = await callBg({ type: 'START_AUTOPILOT', mode: 'copilot', tabId: 77 });
    assert.strictEqual(started.session.mode, 'copilot');
    const updatedMode = await callBg({ type: 'UPDATE_AUTOPILOT_MODE', tabId: 77, mode: 'full_autopilot' });
    assert.strictEqual(updatedMode.ok, true);
    assert.strictEqual(updatedMode.session.mode, 'full_autopilot');

    // 503 on all Gemini attempts -> retries with backoff, tries gemini-2.5-flash, then fails over to Groq & logs
    const hitUrls = [];
    bgFetchImpl = async (url) => {
      hitUrls.push(url);
      if (url.includes('generativelanguage.googleapis.com')) {
        return { ok: false, status: 503, async text() { return 'UNAVAILABLE'; } };
      }
      if (url.includes('api.groq.com')) {
        return { ok: true, status: 200, async json() { return { choices: [{ message: { content: 'Groq fallback answer.' } }] }; } };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };
    const groqFallbackRes = await callBg({ type: 'GENERATE_AGENT_COMPLETION', userPrompt: 'Explain AI agents.', tabId: 77 });
    assert.strictEqual(groqFallbackRes.ok, true);
    assert.strictEqual(groqFallbackRes.provider, 'groq');
    assert.strictEqual(groqFallbackRes.model, 'openai/gpt-oss-20b');
    assert.ok(hitUrls.some((u) => u.includes('gemini-3.5-flash-lite')));
    assert.ok(hitUrls.some((u) => u.includes('gemini-2.5-flash')));
    assert.ok(hitUrls.some((u) => u.includes('api.groq.com')));
    const logsAfterFailover = await callBg({ type: 'GET_EXECUTION_LOGS', tabId: 77 });
    assert.ok(logsAfterFailover.logs.some((l) => /failed over to Groq/i.test(l.message)), 'Groq failover must be logged into FSM');

    // HTTP 400 still fast-fails with 1 call (zero retries/failover)
    hitUrls.length = 0;
    bgFetchImpl = async (url) => {
      hitUrls.push(url);
      return { ok: false, status: 400, async text() { return 'Bad Request'; } };
    };
    const badReqRes = await callBg({ type: 'GENERATE_AGENT_COMPLETION', userPrompt: 'Bad input', tabId: 77 });
    assert.strictEqual(badReqRes.ok, false);
    assert.strictEqual(hitUrls.length, 1, 'HTTP 400 must fail fast without retry or Groq failover');

    // Smart lab dispatcher: Jupyter childTabId -> jupyterSolver; non-Jupyter childTabId -> computerUseAgent
    jupyterCalls = [];
    cuCalls = [];
    const sessForLab = await bgCtx.CQS_BG.autopilotFsm.getSession(77);
    sessForLab.childTabId = 88;
    await bgCtx.CQS_BG.autopilotFsm.saveSession(sessForLab);
    const dispatchJupyter = await callBg({ type: 'RUN_COMPUTER_USE_TASK', goal: 'Solve notebook', autoRouteJupyter: true }, 77);
    assert.strictEqual(dispatchJupyter.ok, true);
    assert.strictEqual(jupyterCalls.length, 1, 'JupyterLab childTabId must route to jupyterSolver');
    assert.strictEqual(cuCalls.length, 0);

    sessForLab.childTabId = 89;
    await bgCtx.CQS_BG.autopilotFsm.saveSession(sessForLab);
    const dispatchExternal = await callBg({ type: 'RUN_LAB_OR_APP_TASK', goal: 'Solve external app' }, 77);
    assert.strictEqual(dispatchExternal.ok, true);
    assert.strictEqual(cuCalls.length, 1, 'Non-Jupyter childTabId must route to computerUseAgent');
    assert.strictEqual(cuCalls[0], 89);

    automator.cleanup();
  }),

  test('Section O: Hotfix v5.0.0 — Settings Sync without DEFAULT_SETTINGS & /supplement/ Reading Completion', async () => {
    const defaults = require(path.join(ROOT, 'defaults.js'));
    const env = createMockDomEnv();
    const { document } = env;
    vm.createContext(env.window);
    for (const f of CONTENT_SCRIPT_FILES) {
      vm.runInContext(readRepoFile(f), env.window, { filename: f });
    }
    const { automator } = env.window.CQS;

    // 1. Verify defaults.js globals are NOT present in the content-script sandbox
    assert.strictEqual(env.window.DEFAULT_SETTINGS, undefined, 'DEFAULT_SETTINGS must NOT exist globally in content-script sandbox');
    assert.strictEqual(env.window.CourseraSolverDefaults, undefined, 'CourseraSolverDefaults must NOT exist globally in content-script sandbox');

    // Verify all 29 DEFAULT_SETTINGS keys are resolved by automator.readSettings()
    const defaultResolved = await automator.readSettings();
    assert.strictEqual(Object.keys(defaultResolved).length, Object.keys(defaults.DEFAULT_SETTINGS).length);
    for (const k of Object.keys(defaults.DEFAULT_SETTINGS)) {
      assert.ok(Object.prototype.hasOwnProperty.call(defaultResolved, k), `automator.readSettings() missing key: ${k}`);
    }

    function resetDom() {
      for (const ch of document.body.childNodes.slice()) {
        if (ch.id === 'cqs-auto-pill' || ch.id === 'cqs-toast-root') continue;
        document.body.removeChild(ch);
      }
    }

    // 2. readSettings({ fromAutoAdvance: true }) MUST still read chrome.storage.local.get(null)
    //    and preserve autopilotMode='full_autopilot', automateCoachDialogues=true, automateLabsAndLti=true, autoSubmitQuizzes=true
    Object.assign(env.storageData, {
      autopilotMode: 'full_autopilot',
      automateCoachDialogues: true,
      automateLabsAndLti: true,
      autoSubmitQuizzes: true,
      automateReadings: true,
      pauseOnAssignments: false,
      autoAdvanceDelayMs: 1000,
      minItemDelayMs: 1000,
      maxItemDelayMs: 1000
    });
    const resolvedWithNonSettingsOpt = await automator.readSettings({ fromAutoAdvance: true });
    assert.strictEqual(resolvedWithNonSettingsOpt.autopilotMode, 'full_autopilot');
    assert.strictEqual(resolvedWithNonSettingsOpt.automateCoachDialogues, true);
    assert.strictEqual(resolvedWithNonSettingsOpt.automateLabsAndLti, true);
    assert.strictEqual(resolvedWithNonSettingsOpt.autoSubmitQuizzes, true);

    // 3. Active FSM session mode === 'full_autopilot' must be honored even if storage lagged on 'copilot'
    env.storageData.autopilotMode = 'copilot';
    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'GET_AUTOPILOT_STATE') {
        return {
          ok: true,
          session: { state: 'INSPECTING', active: true, mode: 'full_autopilot' }
        };
      }
      return { ok: true };
    });
    const laggedResolved = await automator.readSettings();
    assert.strictEqual(laggedResolved.autopilotMode, 'full_autopilot', 'Active FSM full_autopilot session must override lagged storage');

    // 4. Auto-Advance on coach_dialogue in Full Autopilot MUST execute dialogue (NOT log "Skipping coach_dialogue")
    //    and include resolved settings diagnostics in FSM_STEP_REPORT details
    resetDom();
    Object.assign(env.storageData, {
      autopilotMode: 'full_autopilot',
      automateCoachDialogues: true,
      automateLabsAndLti: true,
      autoSubmitQuizzes: true,
      automateReadings: true,
      pauseOnAssignments: false
    });
    const observedToasts = [];
    const origShowToast = env.window.CQS.showToast;
    env.window.CQS.showToast = (msg, type) => {
      observedToasts.push(String(msg || ''));
      if (typeof origShowToast === 'function') {
        origShowToast(msg, type);
      }
    };

    const fsmStepReports = [];
    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'GET_AUTOPILOT_STATE') {
        return {
          ok: true,
          session: { state: 'INSPECTING', active: true, mode: 'full_autopilot' }
        };
      }
      if (msg.type === 'GENERATE_AGENT_COMPLETION') {
        return { ok: true, text: 'Detailed coach dialogue response under Full Autopilot.' };
      }
      if (msg.type === 'FSM_STEP_REPORT') {
        fsmStepReports.push(msg.report || {});
        return {
          ok: true,
          nextAction: 'ADVANCE_NEXT',
          session: { state: 'ADVANCING', active: true, mode: 'full_autopilot' }
        };
      }
      return { ok: true };
    });

    env.window.location.href = 'https://www.coursera.org/learn/agentic/coach/dlg-sync/practice';
    const oCoachMain = document.createElement('main');
    const oCoachH1 = document.createElement('h1');
    oCoachH1.textContent = 'Coach Dialogue Practice';
    const oCoachTa = document.createElement('textarea');
    const oCoachSend = document.createElement('button');
    oCoachSend.textContent = 'Send';
    oCoachSend.addEventListener('click', () => {
      const doneDiv = document.createElement('div');
      doneDiv.setAttribute('role', 'status');
      doneDiv.textContent = 'All milestones completed';
      oCoachMain.appendChild(doneDiv);
      const completeDlgBtn = document.createElement('button');
      completeDlgBtn.textContent = 'Complete Dialogue';
      oCoachMain.appendChild(completeDlgBtn);
      for (const obs of Array.from(env.activeObservers)) obs.cb([]);
    });
    let advancedFromCoach = false;
    const oCoachNext = document.createElement('button');
    oCoachNext.textContent = 'Go to next item ->';
    oCoachNext.addEventListener('click', () => {
      advancedFromCoach = true;
      resetDom();
      env.window.location.href = 'https://www.coursera.org/learn/agentic/supplement/done-o/reading';
      const doneMain = document.createElement('main');
      const doneH1 = document.createElement('h1');
      doneH1.textContent = 'Done';
      const doneBadge = document.createElement('span');
      doneBadge.setAttribute('data-testid', 'item-completed-badge');
      doneBadge.textContent = 'Completed';
      doneMain.appendChild(doneH1);
      doneMain.appendChild(doneBadge);
      document.body.appendChild(doneMain);
    });
    oCoachMain.appendChild(oCoachH1);
    oCoachMain.appendChild(oCoachTa);
    oCoachMain.appendChild(oCoachSend);
    oCoachMain.appendChild(oCoachNext);
    document.body.appendChild(oCoachMain);

    await automator.startAutoAdvance();
    const coachFinished = await waitUntil(
      () => advancedFromCoach && !automator.getAutoAdvanceStatus().enabled,
      10000
    );
    assert.strictEqual(coachFinished, true, 'Full Autopilot must execute coach_dialogue and advance');
    assert.strictEqual(oCoachSend.clicked, 1, 'Coach Send button must be clicked in Full Autopilot');
    assert.strictEqual(
      observedToasts.some((t) => /Skipping coach_dialogue/i.test(t)),
      false,
      'Full Autopilot must NEVER toast "Skipping coach_dialogue"'
    );
    assert.ok(
      fsmStepReports.some((r) =>
        typeof r.details === 'string' &&
        r.details.includes('mode=full_autopilot') &&
        r.details.includes('item=coach_dialogue') &&
        r.details.includes('submit=true') &&
        r.details.includes('coach=true') &&
        r.details.includes('labs=true')
      ),
      'FSM_STEP_REPORT must include resolved settings diagnostics string'
    );

    // 5. /supplement/ reading WITHOUT "Mark as completed":
    //    completes embedded <audio>, scrolls <main> & window with bubbling scroll event,
    //    waits telemetry, and prioritizes native "Go to next item" over left-sidebar link
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/agentic/supplement/modern-read/overview';

    let sidebarNextClicked = false;
    const suppAside = document.createElement('aside');
    const suppCurLink = document.createElement('a');
    suppCurLink.setAttribute('href', '/learn/agentic/supplement/modern-read/overview');
    suppCurLink.setAttribute('aria-current', 'page');
    suppCurLink.textContent = 'Modern Reading';
    const suppNextSidebarLink = document.createElement('a');
    suppNextSidebarLink.setAttribute('href', '/learn/agentic/supplement/next-from-sidebar/item');
    suppNextSidebarLink.textContent = 'Next Item in Sidebar';
    suppNextSidebarLink.addEventListener('click', () => {
      sidebarNextClicked = true;
    });
    suppAside.appendChild(suppCurLink);
    suppAside.appendChild(suppNextSidebarLink);
    document.body.appendChild(suppAside);

    const suppMain = document.createElement('main');
    suppMain.scrollHeight = 1600;
    suppMain.clientHeight = 400;
    suppMain.scrollTop = 0;
    let mainScrollEvents = 0;
    suppMain.addEventListener('scroll', () => {
      mainScrollEvents++;
    });

    const suppH1 = document.createElement('h1');
    suppH1.textContent = 'Modern Supplement with Audio';
    const suppAudio = document.createElement('audio');
    suppAudio.readyState = 4;
    suppAudio.duration = 15;
    suppAudio.play = async () => {
      suppAudio.dispatchEvent(new env.window.Event('ended', { bubbles: true }));
    };
    const suppBody = document.createElement('div');
    suppBody.className = 'rc-ReadingItem';
    suppBody.textContent = 'This modern Coursera reading has an embedded audio walkthrough and no Mark as completed button.';

    let nativeGoNextClicked = false;
    const goToNextBtn = document.createElement('button');
    goToNextBtn.textContent = 'Go to next item →';
    goToNextBtn.addEventListener('click', () => {
      nativeGoNextClicked = true;
      resetDom();
      env.window.location.href = 'https://www.coursera.org/learn/agentic/supplement/after-modern/done';
      const afterMain = document.createElement('main');
      const afterH1 = document.createElement('h1');
      afterH1.textContent = 'After Modern Supplement';
      const afterBadge = document.createElement('span');
      afterBadge.setAttribute('data-testid', 'item-completed-badge');
      afterBadge.textContent = 'Completed';
      afterMain.appendChild(afterH1);
      afterMain.appendChild(afterBadge);
      document.body.appendChild(afterMain);
    });

    suppMain.appendChild(suppH1);
    suppMain.appendChild(suppAudio);
    suppMain.appendChild(suppBody);
    suppMain.appendChild(goToNextBtn);
    document.body.appendChild(suppMain);

    const windowScrollCalls = [];
    const origWindowScrollTo = env.window.scrollTo;
    env.window.scrollTo = (x, y) => {
      windowScrollCalls.push({ x, y });
      if (typeof origWindowScrollTo === 'function') {
        origWindowScrollTo(x, y);
      }
    };

    await automator.startAutoAdvance();
    const suppDone = await waitUntil(
      () => nativeGoNextClicked && !automator.getAutoAdvanceStatus().enabled,
      10000
    );
    assert.strictEqual(suppDone, true, '/supplement/ reading must complete audio, scroll, and click Go to next item');
    assert.ok(suppAudio.events.includes('ended'), 'Embedded <audio> on /supplement/ must complete before advancing');
    assert.strictEqual(suppMain.scrollTop, 1600, '<main> must scroll to scrollHeight');
    assert.ok(mainScrollEvents >= 1, 'Bubbling scroll event must be dispatched on <main>');
    assert.ok(windowScrollCalls.length >= 1, 'window.scrollTo must be invoked');
    assert.strictEqual(nativeGoNextClicked, true, 'Native Go to next item button must be clicked');
    assert.strictEqual(sidebarNextClicked, false, 'Sidebar link must NOT be clicked when native Go to next item exists');

    automator.cleanup();
  }),

  test('Section P: Root-Cause Fixes v5.0.0 — [role="main"]/#rendered-content without <main>, "Incomplete" false positive, media wait & FSM pause sync', async () => {
    const defaults = require(path.join(ROOT, 'defaults.js'));
    const env = createMockDomEnv();
    const { document } = env;
    vm.createContext(env.window);
    for (const f of CONTENT_SCRIPT_FILES) {
      vm.runInContext(readRepoFile(f), env.window, { filename: f });
    }
    const { domUtils, dialogueAgent, automator } = env.window.CQS;
    assert.ok(domUtils && typeof domUtils.getCourseMainContainer === 'function', 'domUtils.getCourseMainContainer must be exported');
    assert.ok(domUtils && typeof domUtils.isElementVisible === 'function', 'domUtils.isElementVisible must be exported');

    function resetDom() {
      for (const ch of document.body.childNodes.slice()) {
        if (ch.id === 'cqs-auto-pill' || ch.id === 'cqs-toast-root') continue;
        document.body.removeChild(ch);
      }
    }

    // 1. domUtils.isElementVisible & getCourseMainContainer with ZERO <main> elements
    resetDom();
    const rcWrap = document.createElement('div');
    rcWrap.id = 'rendered-content';
    const hiddenRoleMain = document.createElement('div');
    hiddenRoleMain.setAttribute('role', 'main');
    hiddenRoleMain.style.display = 'none';
    const visibleRoleMain = document.createElement('div');
    visibleRoleMain.setAttribute('role', 'main');
    // Simulate JSDOM getBoundingClientRect returning all zeros when styles are visible
    visibleRoleMain.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });
    rcWrap.appendChild(hiddenRoleMain);
    rcWrap.appendChild(visibleRoleMain);
    document.body.appendChild(rcWrap);

    assert.strictEqual(document.querySelectorAll('main').length, 0, 'Test DOM must contain ZERO <main> elements');
    assert.strictEqual(domUtils.isElementVisible(hiddenRoleMain), false);
    assert.strictEqual(domUtils.isElementVisible(visibleRoleMain), true, 'JSDOM all-zero rect must be allowed when styles are visible');
    assert.strictEqual(domUtils.getCourseMainContainer(document), visibleRoleMain, 'Must resolve visible [role="main"] over hidden one');

    rcWrap.removeChild(visibleRoleMain);
    assert.strictEqual(domUtils.getCourseMainContainer(document), rcWrap, 'Must fall back to #rendered-content when <main> and [role="main"] are absent');

    // 2. dialogue_agent.js clicks "Start Dialogue" and completes on /coach/<id>/<slug> inside <div role="main"> with ZERO <main>
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/agentic/coach/dlg-no-main/practice';
    const coachShell = document.createElement('div');
    coachShell.id = 'rendered-content';
    const coachRoleMain = document.createElement('div');
    coachRoleMain.setAttribute('role', 'main');
    const coachHeading = document.createElement('h1');
    coachHeading.textContent = 'Coach Dialogue Scenario';
    const startDlgBtn = document.createElement('button');
    startDlgBtn.textContent = 'Start Dialogue';
    startDlgBtn.addEventListener('click', () => {
      coachRoleMain.removeChild(startDlgBtn);
      const ta = document.createElement('textarea');
      const sendBtn = document.createElement('button');
      sendBtn.textContent = 'Send';
      sendBtn.addEventListener('click', () => {
        const banner = document.createElement('div');
        banner.setAttribute('role', 'status');
        banner.textContent = 'All milestones completed';
        coachRoleMain.appendChild(banner);
        const markBtn = document.createElement('button');
        markBtn.textContent = 'Mark as completed';
        coachRoleMain.appendChild(markBtn);
        for (const obs of Array.from(env.activeObservers)) obs.cb([]);
      });
      coachRoleMain.appendChild(ta);
      coachRoleMain.appendChild(sendBtn);
    });
    coachRoleMain.appendChild(coachHeading);
    coachRoleMain.appendChild(startDlgBtn);
    coachShell.appendChild(coachRoleMain);
    document.body.appendChild(coachShell);

    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'GENERATE_AGENT_COMPLETION') {
        return { ok: true, text: 'I will structure the prompt with clear acceptance criteria and edge-case checks.' };
      }
      return { ok: true };
    });

    assert.strictEqual(document.querySelectorAll('main').length, 0);
    const dlgRes = await dialogueAgent.run({
      itemType: 'coach_dialogue',
      autoSend: true,
      maxTurns: 3,
      paceDelayMs: 10,
      startWaitMs: 1500,
      replyTimeoutMs: 1500
    });
    assert.strictEqual(dlgRes.ok, true, `dialogueAgent must succeed without <main>: ${dlgRes.error || ''}`);
    assert.strictEqual(dlgRes.status, 'completed');
    assert.strictEqual(startDlgBtn.clicked, 1, 'Start Dialogue button must be clicked');

    // 3. isCurrentSidebarItemCompleted() must NEVER false-positive on "Incomplete" / incomplete-icon
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/agentic/assignment-submission/p-quiz-1/overview';
    const sbNav = document.createElement('nav');
    sbNav.setAttribute('aria-label', 'Course Outline');
    const sbList = document.createElement('ul');
    const sbLi = document.createElement('li');
    const sbLink = document.createElement('a');
    sbLink.setAttribute('href', '/learn/agentic/assignment-submission/p-quiz-1/overview');
    sbLink.setAttribute('aria-current', 'page');
    sbLink.setAttribute('aria-label', 'Practice Assignment, Incomplete');
    sbLink.textContent = 'Practice Assignment';
    const sbIncIcon = document.createElement('span');
    sbIncIcon.setAttribute('data-testid', 'incomplete-icon');
    sbIncIcon.setAttribute('aria-label', 'Incomplete');
    const sbIncSvg = document.createElement('svg');
    sbIncSvg.setAttribute('class', 'complete-status-outline');
    sbIncSvg.setAttribute('data-testid', 'incomplete-indicator');
    sbLi.appendChild(sbLink);
    sbLi.appendChild(sbIncIcon);
    sbLi.appendChild(sbIncSvg);
    sbList.appendChild(sbLi);
    sbNav.appendChild(sbList);
    document.body.appendChild(sbNav);

    assert.strictEqual(automator.isCurrentSidebarItemCompleted(), false, 'aria-label="Incomplete" and data-testid="incomplete-icon" MUST return false');

    // Switching to genuine Completed evidence returns true
    sbLink.setAttribute('aria-label', 'Practice Assignment, Completed');
    sbIncIcon.setAttribute('aria-label', 'Completed');
    sbIncIcon.setAttribute('data-testid', 'completed-icon');
    assert.strictEqual(automator.isCurrentSidebarItemCompleted(), true, 'aria-label="Completed" / completed-icon MUST return true');

    // Grade: 100% also returns true when incomplete markers are absent
    sbLink.setAttribute('aria-label', 'Practice Assignment');
    sbIncIcon.attributes.delete('aria-label');
    sbIncIcon.attributes.delete('data-testid');
    sbIncSvg.setAttribute('class', 'item-icon');
    const gradeSpan = document.createElement('span');
    gradeSpan.textContent = 'Grade: 100%';
    sbLi.appendChild(gradeSpan);
    assert.strictEqual(automator.isCurrentSidebarItemCompleted(), true, 'Grade: 100% in active sidebar row MUST return true');

    // Reset sidebar item back to Incomplete for subsequent Full Autopilot quiz & reading checks
    sbLi.removeChild(gradeSpan);
    sbLink.setAttribute('aria-label', 'Incomplete');
    sbIncIcon.setAttribute('data-testid', 'incomplete-icon');

    // 4. course_automator detects "Start assignment" on /assignment-submission/ inside <div role="main"> (ZERO <main>),
    //    even with aria-label="Incomplete" in sidebar, enters /attempt, solves, and submits
    const asgnRoleMain = document.createElement('div');
    asgnRoleMain.setAttribute('role', 'main');
    const startAsgnBtn = document.createElement('button');
    startAsgnBtn.textContent = 'Start assignment';
    let attemptSubmitBtn = null;
    startAsgnBtn.addEventListener('click', () => {
      asgnRoleMain.removeChild(startAsgnBtn);
      env.window.location.href = 'https://www.coursera.org/learn/agentic/assignment-submission/p-quiz-1/attempt';
      const qPart = document.createElement('div');
      qPart.setAttribute('data-testid', 'part-Submission_0');
      const qP = document.createElement('p');
      qP.textContent = 'Which protocol secures HTTP?';
      qPart.appendChild(qP);
      ['FTP', 'TLS'].forEach((opt) => {
        const lbl = document.createElement('label');
        const r = document.createElement('input');
        r.type = 'radio';
        lbl.appendChild(r);
        lbl.appendChild(document.createTextNode(opt));
        qPart.appendChild(lbl);
      });
      asgnRoleMain.appendChild(qPart);

      const honorBox = document.createElement('input');
      honorBox.type = 'checkbox';
      honorBox.setAttribute('aria-label', 'Honor Code');
      asgnRoleMain.appendChild(honorBox);

      attemptSubmitBtn = document.createElement('button');
      attemptSubmitBtn.setAttribute('data-testid', 'submit-button');
      attemptSubmitBtn.textContent = 'Submit';
      attemptSubmitBtn.addEventListener('click', () => {
        env.window.location.href = 'https://www.coursera.org/learn/agentic/assignment-submission/p-quiz-1/view-feedback';
        const resDiv = document.createElement('div');
        resDiv.setAttribute('data-testid', 'quiz-result');
        resDiv.textContent = 'Your grade: 100% You passed';
        asgnRoleMain.appendChild(resDiv);
      });
      asgnRoleMain.appendChild(attemptSubmitBtn);
    });
    asgnRoleMain.appendChild(startAsgnBtn);
    document.body.appendChild(asgnRoleMain);

    Object.assign(env.storageData, {
      autopilotMode: 'full_autopilot',
      autoSubmitQuizzes: true,
      minQuizDwellSec: 0,
      minConfidenceToSubmit: 0.85,
      automateReadings: true,
      automateVideosAudio: true,
      automateCoachDialogues: true,
      autoAdvanceDelayMs: 1000,
      minItemDelayMs: 1000,
      maxItemDelayMs: 1000
    });
    let solveCalls = 0;
    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'SOLVE_QUESTIONS') {
        solveCalls++;
        return { ok: true, answers: [{ questionIndex: 0, selectedIndices: [1], confidence: 0.96 }] };
      }
      if (msg.type === 'FSM_STEP_REPORT') {
        const ev = msg.report && msg.report.event;
        const map = {
          QUIZ_LANDING: 'ENTER_QUIZ',
          QUIZ_ATTEMPT: 'SOLVE_QUIZ',
          QUIZ_SOLVED: 'WAIT_DWELL_AND_SUBMIT',
          QUIZ_SUBMITTED: 'CHECK_RESULT_OR_RETRY',
          QUIZ_RESULT: 'ADVANCE_NEXT'
        };
        return { ok: true, nextAction: map[ev] || 'ADVANCE_NEXT', session: { state: 'INSPECTING', active: true, mode: 'full_autopilot' } };
      }
      return { ok: true };
    });

    assert.strictEqual(document.querySelectorAll('main').length, 0);
    const asgnRes = await automator.completeCurrentItem();
    assert.strictEqual(asgnRes.ok, true, `Assignment inside [role="main"] must complete: ${asgnRes.error || ''}`);
    assert.strictEqual(asgnRes.status, 'completed');
    assert.strictEqual(startAsgnBtn.clicked, 1);
    assert.strictEqual(solveCalls, 1, 'Incomplete assignment must NOT be skipped (API solve call must run)');
    assert.strictEqual(attemptSubmitBtn && attemptSubmitBtn.clicked, 1);

    // 5. /supplement/ reading inside <div role="main"> with aria-label="Incomplete" completes & clicks "Go to next item ->"
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/agentic/supplement/supp-no-main/notes';
    const suppNav = document.createElement('nav');
    const suppLi = document.createElement('li');
    const suppLink = document.createElement('a');
    suppLink.setAttribute('href', '/learn/agentic/supplement/supp-no-main/notes');
    suppLink.setAttribute('aria-current', 'page');
    suppLink.setAttribute('aria-label', 'Incomplete');
    suppLink.textContent = 'Course Notes';
    suppLi.appendChild(suppLink);
    suppNav.appendChild(suppLi);
    document.body.appendChild(suppNav);

    const suppRoleMain = document.createElement('div');
    suppRoleMain.setAttribute('role', 'main');
    const suppBody = document.createElement('div');
    suppBody.className = 'rc-ReadingItem';
    suppBody.textContent = 'Reading content rendered inside role=main without any semantic <main> tag.';
    let suppNextClicked = false;
    const suppNextBtn = document.createElement('button');
    suppNextBtn.textContent = 'Go to next item →';
    suppNextBtn.addEventListener('click', () => {
      suppNextClicked = true;
      resetDom();
      env.window.location.href = 'https://www.coursera.org/learn/agentic/supplement/supp-after/done';
      const doneRoleMain = document.createElement('div');
      doneRoleMain.setAttribute('role', 'main');
      const doneBadge = document.createElement('span');
      doneBadge.setAttribute('data-testid', 'item-completed-badge');
      doneBadge.textContent = 'Completed';
      doneRoleMain.appendChild(doneBadge);
      document.body.appendChild(doneRoleMain);
    });
    suppRoleMain.appendChild(suppBody);
    suppRoleMain.appendChild(suppNextBtn);
    document.body.appendChild(suppRoleMain);

    assert.strictEqual(document.querySelectorAll('main').length, 0);
    await automator.startAutoAdvance();
    const suppFinished = await waitUntil(() => suppNextClicked && !automator.getAutoAdvanceStatus().enabled, 10000);
    assert.strictEqual(suppFinished, true, '/supplement/ inside [role="main"] must complete and click Go to next item →');

    // 6. <video> inside <div role="main"> waits for metadata (readyState >= 1, duration > 0) and completes playback
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/agentic/lecture/vid-no-main/intro';
    const vidRoleMain = document.createElement('div');
    vidRoleMain.setAttribute('role', 'main');
    const slowVid = document.createElement('video');
    slowVid.readyState = 0;
    slowVid.duration = NaN;
    slowVid.play = async () => {
      slowVid.dispatchEvent(new env.window.Event('ended', { bubbles: true }));
    };
    vidRoleMain.appendChild(slowVid);
    document.body.appendChild(vidRoleMain);

    setTimeout(() => {
      slowVid.readyState = 1;
      slowVid.duration = 45;
      slowVid.dispatchEvent(new env.window.Event('loadedmetadata', { bubbles: true }));
    }, 300);

    const vidRes = await automator.completeCurrentItem();
    assert.strictEqual(vidRes.ok, true, `Video inside [role="main"] must await metadata and complete: ${vidRes.error || ''}`);
    assert.strictEqual(vidRes.status, 'completed');
    assert.strictEqual(slowVid.currentTime, 45);

    // 7. When a handler fails in full_autopilot, course_automator pauses cleanly instead of skipping forward while PAUSED
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/agentic/coach/fail-pause/practice';
    const failToasts = [];
    const origToastFn = env.window.CQS.showToast;
    env.window.CQS.showToast = (m, t) => {
      failToasts.push(String(m || ''));
      if (typeof origToastFn === 'function') origToastFn(m, t);
    };
    const failReports = [];
    let simSessionState = 'INSPECTING';
    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'START_AUTOPILOT') {
        simSessionState = 'INSPECTING';
        return { ok: true, session: { state: simSessionState, active: true, mode: 'full_autopilot' } };
      }
      if (msg.type === 'GENERATE_AGENT_COMPLETION') {
        return { ok: false, error: 'Simulated LLM failure in Full Autopilot' };
      }
      if (msg.type === 'FSM_STEP_REPORT') {
        const rep = msg.report || {};
        failReports.push(rep);
        if (rep.event === 'ERROR' || rep.status === 'paused') {
          simSessionState = 'PAUSED';
          return { ok: true, nextAction: 'PAUSE', session: { state: 'PAUSED', active: false, mode: 'full_autopilot' } };
        }
        return {
          ok: true,
          nextAction: simSessionState === 'PAUSED' ? 'PAUSE' : 'CONTINUE',
          session: { state: simSessionState, active: simSessionState !== 'PAUSED', mode: 'full_autopilot' }
        };
      }
      if (msg.type === 'GET_AUTOPILOT_STATE') {
        return { ok: true, session: { state: simSessionState, active: simSessionState !== 'PAUSED', mode: 'full_autopilot' } };
      }
      return { ok: true };
    });

    const failRoleMain = document.createElement('div');
    failRoleMain.setAttribute('role', 'main');
    const failTa = document.createElement('textarea');
    let failNextClicked = false;
    const failNextBtn = document.createElement('button');
    failNextBtn.textContent = 'Go to next item →';
    failNextBtn.addEventListener('click', () => {
      failNextClicked = true;
    });
    failRoleMain.appendChild(failTa);
    failRoleMain.appendChild(failNextBtn);
    document.body.appendChild(failRoleMain);

    await automator.startAutoAdvance();
    const pausedCleanly = await waitUntil(
      () => !automator.getAutoAdvanceStatus().enabled && env.storageData.autoAdvanceEnabled === false,
      5000
    );
    assert.strictEqual(pausedCleanly, true, 'Full Autopilot must stop Auto-Advance cleanly on handler error');
    assert.strictEqual(failNextClicked, false, 'Must NEVER click Next / advance while FSM is PAUSED');
    assert.strictEqual(failToasts.some((t) => /Skipping/i.test(t)), false, 'Must NEVER toast "Skipping" on Full Autopilot handler error');
    assert.ok(failReports.some((r) => r.status === 'paused'), 'Must report status="paused" to FSM_STEP_REPORT');
    assert.ok(document.getElementById('cqs-auto-pill'), 'Paused pill must remain visible on Full Autopilot error');

    // 8. background.js START_AUTOPILOT & UPDATE_AUTOPILOT_MODE resume PAUSED/IDLE sessions cleanly into INSPECTING
    let bgStore = {
      ...defaults.DEFAULT_SETTINGS,
      autopilotMode: 'copilot',
      autoAdvanceEnabled: false
    };
    let bgCb = null;
    const bgTabsMap = { 77: { id: 77, url: 'https://www.coursera.org/learn/agentic/supplement/s1/read', status: 'complete' } };
    const bgEnv = {
      URL, AbortController, Set, Map, Promise, Error, Date, Math, JSON, console, setTimeout, clearTimeout,
      CourseraSolverDefaults: defaults,
      CQS_BG: {
        promptBuilder: require(path.join(ROOT, 'bg/prompt_builder.js')),
        responseParser: require(path.join(ROOT, 'bg/response_parser.js')),
        autopilotFsm: require(path.join(ROOT, 'bg/autopilot_fsm.js')),
        jupyterSolver: { parseJupyterLabUrl: () => ({ isJupyter: false }) },
        cdpController: { async attach() {}, async detach() {}, handleExternalDetach() {} },
        computerUseAgent: { abortTask() {} }
      },
      importScripts() {},
      fetch: async () => ({ ok: true, status: 200, async json() { return {}; } }),
      chrome: {
        storage: {
          local: {
            async get(keys) {
              const out = {};
              const arr = Array.isArray(keys) ? keys : [keys];
              for (const k of arr) if (k in bgStore) out[k] = bgStore[k];
              return out;
            },
            async set(obj) { Object.assign(bgStore, obj); }
          }
        },
        tabs: {
          async get(id) { return bgTabsMap[id]; },
          async query() { return [bgTabsMap[77]]; },
          async sendMessage() { return { ok: true }; },
          onCreated: { addListener() {} },
          onUpdated: { addListener() {} },
          onRemoved: { addListener() {} }
        },
        permissions: { async contains() { return true; } },
        alarms: { async create() {}, async clear() {}, onAlarm: { addListener() {} } },
        debugger: { onDetach: { addListener() {} } },
        commands: { onCommand: { addListener() {} } },
        runtime: { onInstalled: { addListener() {} }, onMessage: { addListener(cb) { bgCb = cb; } } }
      }
    };
    bgEnv.globalThis = bgEnv;
    vm.createContext(bgEnv);
    vm.runInContext(readRepoFile('background.js'), bgEnv, { filename: 'background.js' });
    const invokeBg = (msg) => new Promise((resolve) => bgCb(msg, { tab: bgTabsMap[77] }, resolve));

    await invokeBg({ type: 'START_AUTOPILOT', mode: 'full_autopilot', tabId: 77 });
    await invokeBg({ type: 'STOP_AUTOPILOT', tabId: 77, reason: 'Paused for test', isError: true });
    const pausedState = await invokeBg({ type: 'GET_AUTOPILOT_STATE', tabId: 77 });
    assert.strictEqual(pausedState.session.state, 'PAUSED');

    const resumedStart = await invokeBg({ type: 'START_AUTOPILOT', mode: 'full_autopilot', tabId: 77, fromContent: true, resume: true });
    assert.strictEqual(resumedStart.session.state, 'INSPECTING', 'START_AUTOPILOT resume must transition PAUSED -> INSPECTING');
    assert.strictEqual(resumedStart.session.lastError, null);

    await invokeBg({ type: 'STOP_AUTOPILOT', tabId: 77, reason: 'Paused again' });
    bgStore.autoAdvanceEnabled = true;
    const resumedMode = await invokeBg({ type: 'UPDATE_AUTOPILOT_MODE', tabId: 77, mode: 'full_autopilot' });
    assert.strictEqual(resumedMode.session.state, 'INSPECTING', 'UPDATE_AUTOPILOT_MODE while autoAdvanceEnabled=true must transition PAUSED -> INSPECTING');

    automator.cleanup();
  }),

  test('Section Q: Targeted Fixes v5.0.0 — "You passed!" result recognition, same-URL /assignment-submission/ portal & video watched-interval heartbeats', async () => {
    const env = createMockDomEnv();
    const { document } = env;
    vm.createContext(env.window);
    for (const f of CONTENT_SCRIPT_FILES) {
      vm.runInContext(readRepoFile(f), env.window, { filename: f });
    }
    const { extractors, automator } = env.window.CQS;

    function resetDom() {
      for (const ch of document.body.childNodes.slice()) {
        if (ch.id === 'cqs-auto-pill' || ch.id === 'cqs-toast-root') continue;
        document.body.removeChild(ch);
      }
    }

    // ------------------------------------------------------------------
    // Q1. Result page with "You passed!", "100%", "Go to next item", and "Try again"
    //     is detected as 'result' + PASSED and clicks "Go to next item"
    // ------------------------------------------------------------------
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/agentic/assignment-submission/q-pass-1/module-quiz';
    Object.assign(env.storageData, {
      autopilotMode: 'full_autopilot',
      autoSubmitQuizzes: true,
      minQuizDwellSec: 0,
      minConfidenceToSubmit: 0.85
    });

    const resMain = document.createElement('div');
    resMain.setAttribute('role', 'main');
    const greenCard = document.createElement('div');
    const passH2 = document.createElement('h2');
    passH2.textContent = 'You passed!';
    const passReq = document.createElement('p');
    passReq.textContent = 'To pass you need a grade of at least 75%.';
    const passPct = document.createElement('span');
    passPct.textContent = '100%';
    const viewFeedbackLink = document.createElement('a');
    viewFeedbackLink.textContent = 'View feedback';
    greenCard.appendChild(passH2);
    greenCard.appendChild(passReq);
    greenCard.appendChild(passPct);
    greenCard.appendChild(viewFeedbackLink);

    const goNextBtn = document.createElement('button');
    goNextBtn.textContent = 'Go to next item';
    const tryAgainBtn = document.createElement('button');
    tryAgainBtn.textContent = 'Try again';

    resMain.appendChild(greenCard);
    resMain.appendChild(goNextBtn);
    resMain.appendChild(tryAgainBtn);
    document.body.appendChild(resMain);

    assert.strictEqual(automator.didQuizPass('You passed! To pass you need a grade of at least 75%. 100%'), true);
    assert.strictEqual(automator.didQuizPass('Congratulations! Grade: 80%'), true);
    assert.strictEqual(automator.didQuizPass('Status: Passed'), true);
    assert.strictEqual(automator.didQuizPass('Your grade: 60%. Not passed. Try again to pass'), false);
    assert.strictEqual(automator.didQuizPass('You did not pass. 50%'), false);

    const q1Phase = automator.detectQuizPhase();
    assert.strictEqual(q1Phase.phase, 'result', 'Result screen with You passed! + Try again must be detected as result');
    assert.strictEqual(q1Phase.quizPassed, true, 'Result screen with You passed! + 100% must evaluate quizPassed=true');

    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'FSM_STEP_REPORT') {
        return { ok: true, nextAction: 'ADVANCE_NEXT', session: { state: 'POST_RESULT', active: true, mode: 'full_autopilot' } };
      }
      return { ok: true };
    });

    const q1Res = await automator.completeCurrentItem();
    assert.strictEqual(q1Res.ok, true, `Passed result page must succeed (got error: ${q1Res.error || ''})`);
    assert.strictEqual(q1Res.status, 'completed');
    assert.strictEqual(q1Res.advancedNext, true);
    assert.strictEqual(goNextBtn.clicked, 1, 'Go to next item button must be clicked on passed result page');
    assert.strictEqual(tryAgainBtn.clicked || 0, 0, 'Try again button must NOT be clicked when You passed!');

    // ------------------------------------------------------------------
    // Q2. Same-URL /assignment-submission/<id>/<slug> full-screen portal
    //     (Start assignment -> portal under document.body without /attempt URL -> extract -> submit -> You passed! -> Go to next item)
    // ------------------------------------------------------------------
    resetDom();
    const samePortalUrl = 'https://www.coursera.org/learn/agentic/assignment-submission/portal-99/same-url-quiz';
    env.window.location.href = samePortalUrl;

    const shellMain = document.createElement('div');
    shellMain.setAttribute('role', 'main');
    const portalStartBtn = document.createElement('button');
    portalStartBtn.setAttribute('data-testid', 'start-assignment-button');
    portalStartBtn.textContent = 'Start assignment';

    let portalSubmitBtn = null;
    let portalNextBtn = null;
    let portalTryBtn = null;
    let portalRadios = [];

    portalStartBtn.addEventListener('click', () => {
      // Remove Start assignment from [role="main"] and keep URL identical (no /attempt)
      shellMain.removeChild(portalStartBtn);

      const portalHeader = document.createElement('header');
      const backBtn = document.createElement('button');
      backBtn.textContent = '← Back';
      const headerSearch = document.createElement('input');
      headerSearch.type = 'text';
      headerSearch.setAttribute('placeholder', 'Search');
      portalHeader.appendChild(backBtn);
      portalHeader.appendChild(headerSearch);
      document.body.appendChild(portalHeader);

      const extUi = document.createElement('div');
      extUi.id = 'cqs-overlay-ignored';
      const extChk = document.createElement('input');
      extChk.type = 'checkbox';
      extUi.appendChild(extChk);
      document.body.appendChild(extUi);

      // Full-screen React portal rendered directly under document.body (outside [role="main"])
      const portalOverlay = document.createElement('div');
      portalOverlay.className = 'rc-FullScreenPortal';
      const qBlock = document.createElement('div');
      const qTitle = document.createElement('p');
      qTitle.textContent = 'Which protocol enables encrypted web traffic?';
      const rGroup = document.createElement('div');
      rGroup.setAttribute('role', 'radiogroup');
      portalRadios = ['HTTP', 'HTTPS'].map((txt, idx) => {
        const lbl = document.createElement('label');
        const r = document.createElement('input');
        r.type = 'radio';
        r.name = 'portal_q0';
        r.id = `portal_opt_${idx}`;
        lbl.appendChild(r);
        lbl.appendChild(document.createTextNode(txt));
        rGroup.appendChild(lbl);
        return r;
      });
      qBlock.appendChild(qTitle);
      qBlock.appendChild(rGroup);
      portalOverlay.appendChild(qBlock);

      portalSubmitBtn = document.createElement('button');
      portalSubmitBtn.setAttribute('data-testid', 'submit-button');
      portalSubmitBtn.textContent = 'Submit';
      portalSubmitBtn.addEventListener('click', () => {
        portalOverlay.removeChild(qBlock);
        portalOverlay.removeChild(portalSubmitBtn);
        const gradingNode = document.createElement('div');
        gradingNode.setAttribute('role', 'status');
        gradingNode.textContent = 'Evaluating...';
        portalOverlay.appendChild(gradingNode);

        setTimeout(() => {
          portalOverlay.removeChild(gradingNode);
          const passWrap = document.createElement('div');
          const passTitle = document.createElement('h2');
          passTitle.textContent = 'You passed!';
          const passNote = document.createElement('p');
          passNote.textContent = 'To pass you need a grade of at least 75%. 100% View feedback';
          passWrap.appendChild(passTitle);
          passWrap.appendChild(passNote);
          portalOverlay.appendChild(passWrap);

          portalNextBtn = document.createElement('button');
          portalNextBtn.textContent = 'Go to next item';
          portalTryBtn = document.createElement('button');
          portalTryBtn.textContent = 'Try again';
          portalOverlay.appendChild(portalNextBtn);
          portalOverlay.appendChild(portalTryBtn);
        }, 80);
      });
      portalOverlay.appendChild(portalSubmitBtn);
      document.body.appendChild(portalOverlay);
    });

    shellMain.appendChild(portalStartBtn);
    document.body.appendChild(shellMain);

    let portalSolveCalls = 0;
    let capturedPortalQuestions = null;
    const portalFsmEvents = [];
    env.setRuntimeHandler(async (msg) => {
      if (msg.type === 'SOLVE_QUESTIONS') {
        portalSolveCalls++;
        capturedPortalQuestions = msg.questions;
        return { ok: true, answers: [{ questionIndex: 0, selectedIndices: [1], confidence: 0.97 }] };
      }
      if (msg.type === 'FSM_STEP_REPORT') {
        const ev = msg.report && msg.report.event;
        portalFsmEvents.push(ev);
        const map = {
          QUIZ_LANDING: 'ENTER_QUIZ',
          QUIZ_ATTEMPT: 'SOLVE_QUIZ',
          QUIZ_SOLVED: 'WAIT_DWELL_AND_SUBMIT',
          QUIZ_SUBMITTED: 'CHECK_RESULT_OR_RETRY',
          QUIZ_RESULT: 'ADVANCE_NEXT'
        };
        return { ok: true, nextAction: map[ev] || 'ADVANCE_NEXT', session: { state: 'INSPECTING', active: true, mode: 'full_autopilot' } };
      }
      return { ok: true };
    });

    const portalRes = await automator.completeCurrentItem();
    assert.strictEqual(env.window.location.href, samePortalUrl, 'Test keeps exact same URL without /attempt');
    assert.strictEqual(portalSolveCalls, 1);
    assert.strictEqual(capturedPortalQuestions.length, 1, `Portal fallback must extract exact 1 question (got ${JSON.stringify(capturedPortalQuestions)})`);
    assert.ok(capturedPortalQuestions[0].prompt.includes('encrypted web traffic'), `Portal prompt must be extracted cleanly (got ${capturedPortalQuestions[0].prompt})`);
    assert.deepStrictEqual(Array.from(capturedPortalQuestions[0].options), ['HTTP', 'HTTPS']);
    assert.strictEqual(portalRes.ok, true, `Same-URL portal quiz must complete: ${portalRes.error || ''}`);
    assert.strictEqual(portalRes.status, 'completed');
    assert.strictEqual(portalRes.advancedNext, true);
    assert.strictEqual(portalStartBtn.clicked, 1);
    assert.strictEqual(portalSolveCalls, 1);
    assert.strictEqual(portalRadios[1].checked, true);
    assert.strictEqual(portalSubmitBtn && portalSubmitBtn.clicked, 1);
    assert.strictEqual(portalNextBtn && portalNextBtn.clicked, 1, 'Same-URL portal must click Go to next item after You passed!');
    assert.strictEqual((portalTryBtn && portalTryBtn.clicked) || 0, 0);
    assert.deepStrictEqual(portalFsmEvents, ['QUIZ_LANDING', 'QUIZ_ATTEMPT', 'QUIZ_SOLVED', 'QUIZ_SUBMITTED', 'QUIZ_RESULT']);

    // Also verify extractQuestions() directly excludes <header> & #cqs-* when portal is active
    resetDom();
    const hdrOnly = document.createElement('header');
    const hdrIn = document.createElement('input');
    hdrIn.type = 'text';
    hdrOnly.appendChild(hdrIn);
    document.body.appendChild(hdrOnly);
    assert.strictEqual(extractors.extractQuestions().length, 0, 'Header inputs alone must not extract as quiz questions');

    // ------------------------------------------------------------------
    // Q3. Video watched-interval checkpoint timeupdate progression + 16x completion
    // ------------------------------------------------------------------
    resetDom();
    env.window.location.href = 'https://www.coursera.org/learn/agentic/lecture/v-heartbeat/checkpoints';
    const vidNav = document.createElement('nav');
    const vidLi = document.createElement('li');
    const vidLink = document.createElement('a');
    vidLink.setAttribute('href', '/learn/agentic/lecture/v-heartbeat/checkpoints');
    vidLink.setAttribute('aria-current', 'page');
    vidLink.setAttribute('aria-label', 'Incomplete');
    vidLink.textContent = 'Checkpoints Video';
    vidLi.appendChild(vidLink);
    vidNav.appendChild(vidLi);
    document.body.appendChild(vidNav);

    const qVid = document.createElement('video');
    qVid.readyState = 4;
    qVid.duration = 120;
    qVid.muted = false;
    qVid.playbackRate = 1;
    const timeUpdates = [];
    const playCalls = [];
    qVid.addEventListener('timeupdate', () => {
      timeUpdates.push(qVid.currentTime);
    });
    qVid.play = async () => {
      playCalls.push({ muted: qVid.muted, playbackRate: qVid.playbackRate, currentTime: qVid.currentTime });
      if (qVid.playbackRate === 16) {
        setTimeout(() => {
          qVid.dispatchEvent(new env.window.Event('ended', { bubbles: true }));
          setTimeout(() => {
            vidLink.setAttribute('aria-label', 'Completed');
          }, 120);
        }, 40);
      }
    };
    document.body.appendChild(qVid);

    const qVidRes = await automator.completeMediaElement(qVid, 'video', {
      settings: { enablePlaybackFallback16x: true },
      checkpointDelayMs: 25
    });
    assert.strictEqual(qVidRes.ok, true);
    assert.strictEqual(qVidRes.status, 'completed');
    assert.strictEqual(qVidRes.used16xFallback, true);
    assert.deepStrictEqual(timeUpdates, [30, 60, 90, 118.5], 'Must step through 25%, 50%, 75%, duration-1.5 timeupdate checkpoints');
    assert.strictEqual(playCalls.length, 2, 'Must start initial playback then run 16x playback');
    assert.strictEqual(playCalls[1].muted, true);
    assert.strictEqual(playCalls[1].playbackRate, 16);
    assert.strictEqual(qVid.playbackRate, 1);
    assert.strictEqual(qVid.muted, false);
    assert.strictEqual(automator.isCurrentSidebarItemCompleted(), true, 'Must wait for sidebar green tick before returning');

    automator.cleanup();
  })
];

async function run() {
  let passed = 0;
  for (let i = 0; i < tests.length; i++) {
    const entry = tests[i];
    const name = typeof entry === 'function' ? `Async Test #${i + 1}` : entry.name;
    const fn = typeof entry === 'function' ? entry : entry.fn;
    try {
      await fn();
      passed++;
      console.log(`PASS: ${name}`);
    } catch (err) {
      console.error(`FAIL: ${name}`);
      console.error(err);
      process.exit(1);
    }
  }
  console.log(`\nALL ${passed}/${tests.length} VERIFICATION CHECKS PASSED.`);
}

run();
