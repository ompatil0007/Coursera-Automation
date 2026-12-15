(function () {
  'use strict';

  window.CQS = window.CQS || {};

  if (window.CQS.automator && typeof window.CQS.automator.cleanup === 'function') {
    window.CQS.automator.cleanup();
  }

  const AUTOMATOR_DEFAULTS = {
    llmProvider: 'gemini',
    groqApiKey: '',
    groqModel: 'openai/gpt-oss-20b',
    geminiApiKey: '',
    geminiBackupApiKey: '',
    geminiModel: 'gemini-3.5-flash-lite',
    requestTimeoutMs: 30000,
    maxCharsPerBatch: 14000,
    includeReasoning: false,
    autoAdvanceEnabled: false,
    autoAdvanceDelayMs: 2000,
    automateVideosAudio: true,
    automateReadings: true,
    automateUngradedPlugins: true,
    pauseOnAssignments: false,
    autopilotMode: 'copilot',
    autoSubmitQuizzes: false,
    minConfidenceToSubmit: 0.85,
    minQuizDwellSec: 25,
    maxRetriesPerQuiz: 1,
    minItemDelayMs: 2500,
    maxItemDelayMs: 6000,
    enablePlaybackFallback16x: true,
    automateCoachDialogues: true,
    automateDiscussions: true,
    automatePeerAssignments: false,
    automateLabsAndLti: false,
    maxComputerUseTurns: 20,
    maxApiCallsPerRun: 60
  };

  const SAFETY_BLOCKLIST_RE = /submit|honor code|start assignment|resume assignment|try again|reattempt/i;
  const QUIZ_ENTRY_TEXT_RE = /^(?:start(?:\s+practice)?\s+assignment|resume(?:\s+practice)?\s+assignment|start(?:\s+practice)?\s+quiz|resume(?:\s+practice)?\s+quiz|take\s+quiz|try\s+again|retake|reattempt|continue(?:\s+attempt)?)$/i;
  const QUIZ_RETRY_TEXT_RE = /try again|retake|reattempt|start new attempt/i;
  const QUIZ_SUBMIT_TEXT_RE = /^submit(?:\s+(?:assignment|quiz|test))?$/i;
  const HONOR_CODE_TEXT_RE = /honor code|academic integrity|understand.*submitting|agree/i;
  const MARK_COMPLETE_TEXT_RE = /^mark as completed?$|^complete$/i;
  const COMPLETED_BADGE_TEXT_RE = /^completed$/i;
  const NEXT_ITEM_TEXT_RE = /^(?:go\s+to\s+next\s+item|next\s+item|next\s+module|next|continue)(?:\s*(?:→|➜|›|»|->))?$/i;
  const GO_TO_NEXT_ITEM_RE = /^(?:go\s+to\s+next\s+item|next\s+item)(?:\s*(?:→|➜|›|»|->))?$/i;

  const PEER_URL_RE = /^https:\/\/(?:www\.)?coursera\.org\/learn\/([^/?#]+)\/peer\/([^/?#]+)\/([^/?#]+)/i;
  const PEER_PATH_RE = /^\/learn\/([^/?#]+)\/peer\/([^/?#]+)\/([^/?#]+)/i;
  const REVIEW_SEGMENT_RE = /\/review\/([A-Za-z0-9_-]+)/i;
  const LAB_IFRAME_SELECTOR = 'iframe[src*="labs.coursera.org"], iframe[src*="coursera-apps.org"], iframe[src*="jupyter"], iframe[src*="vocareum"]';
  const JUPYTER_IFRAME_SELECTOR = 'iframe[src*="labs.coursera.org"], iframe[src*="coursera-apps.org"], iframe[src*="/notebooks/"], iframe[src*="/lab/"]';
  const LAUNCH_LAB_TEXT_RE = /^(?:launch\s+app|open\s+tool|launch\s+lab|open\s+lab|open\s+notebook|work\s+in\s+browser|open\s+app)$/i;
  const START_DIALOGUE_TEXT_RE = /^(?:start|resume|continue|begin)\s+dialogue$/i;
  const UNGRADED_CONTAINER_SELECTOR = '[data-testid="ungraded-widget"], .rc-UngradedWidget, [data-testid="dialogue-item"], .rc-DialogueItem, [data-testid="ungraded-lti"]';
  const READING_CONTAINER_SELECTOR = '.rc-ReadingItem, [data-testid="reading-item"], [data-testid="cml-viewer"]';
  const IN_VIDEO_QUIZ_SELECTOR = '[data-testid="in-video-quiz"], .rc-InVideoQuiz, .rc-VideoQuizOverlay, [class*="InVideoQuiz"], [class*="VideoQuiz"]';
  const ACTIVE_FSM_STATES = new Set([
    'INSPECTING',
    'ENTERING_ITEM',
    'SOLVING',
    'VERIFYING',
    'SUBMITTING',
    'POST_RESULT',
    'ADVANCING'
  ]);

  let autoAdvanceRunning = false;
  let inFlightStep = false;
  let lastCompletedUrl = '';
  let lastObservedHref = '';
  let awaitingNavigationFromUrl = '';
  let lastCompletedMediaSrc = '';
  let quizAttemptEnteredAt = 0;
  let localRetriesByUrl = {};
  let sessionEpoch = 0;
  let stepEpoch = 0;
  let activeSessionMode = '';
  let navListener = null;
  let hashListener = null;
  let urlObserver = null;
  let inVideoQuizObserver = null;
  let inVideoQuizSolving = false;
  let handledInVideoOverlays = new WeakSet();
  const pendingTimers = new Set();

  function normalizeText(str) {
    return typeof str === 'string' ? str.replace(/\s+/g, ' ').trim() : '';
  }

  function clampIntRange(val, min, max, fallback) {
    const parsed = typeof val === 'number'
      ? val
      : parseInt(val === null || val === undefined ? '' : String(val), 10);
    if (!Number.isFinite(parsed)) {
      return fallback;
    }
    return Math.min(max, Math.max(min, Math.round(parsed)));
  }

  function clampDelayMs(val) {
    return clampIntRange(val, 1000, 10000, AUTOMATOR_DEFAULTS.autoAdvanceDelayMs);
  }

  function clampConfidenceVal(val) {
    const parsed = typeof val === 'number'
      ? val
      : parseFloat(val === null || val === undefined ? '' : String(val));
    if (!Number.isFinite(parsed)) return AUTOMATOR_DEFAULTS.minConfidenceToSubmit;
    return Math.round(Math.min(1, Math.max(0.5, parsed)) * 10000) / 10000;
  }

  function getRandomizedStepDelay(settings) {
    const hasJitter =
      settings &&
      typeof settings.minItemDelayMs === 'number' &&
      Number.isFinite(settings.minItemDelayMs) &&
      typeof settings.maxItemDelayMs === 'number' &&
      Number.isFinite(settings.maxItemDelayMs);
    if (!hasJitter) {
      return clampDelayMs(settings && settings.autoAdvanceDelayMs);
    }
    const minMs = Math.min(15000, Math.max(1000, Math.round(settings.minItemDelayMs)));
    const maxMs = Math.min(30000, Math.max(minMs, Math.round(settings.maxItemDelayMs)));
    if (minMs === maxMs) {
      return minMs;
    }
    return minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
  }

  function scheduleTimer(fn, ms) {
    const id = setTimeout(() => {
      pendingTimers.delete(id);
      fn();
    }, ms);
    pendingTimers.add(id);
    return id;
  }

  function cancelTimer(id) {
    if (id !== null && id !== undefined) {
      clearTimeout(id);
      pendingTimers.delete(id);
    }
  }

  function clearAllTimers() {
    for (const id of Array.from(pendingTimers)) {
      clearTimeout(id);
    }
    pendingTimers.clear();
  }

  function waitCancellable(ms) {
    return new Promise((resolve) => {
      scheduleTimer(resolve, ms);
    });
  }

  function createSafeEvent(targetEl, type) {
    const win = (targetEl && targetEl.ownerDocument && targetEl.ownerDocument.defaultView) ||
      (typeof window !== 'undefined' ? window : globalThis);
    const EventCtor = (win && win.Event) || Event;
    return new EventCtor(type, { bubbles: true });
  }

  function notifyToast(text, type) {
    if (!text) return;
    if (window.CQS && typeof window.CQS.showToast === 'function') {
      window.CQS.showToast(text, type || 'info');
      return;
    }
    if (typeof document === 'undefined' || !document.body) return;
    let toast = document.getElementById('cqs-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'cqs-toast';
      toast.style.cssText = 'position:fixed;bottom:24px;right:24px;z-index:2147483647;padding:12px 16px;border-radius:12px;color:#f8fafc;background:rgba(30,41,59,0.95);font-family:Inter,system-ui,sans-serif;font-size:13px;font-weight:600;';
      document.body.appendChild(toast);
    }
    toast.textContent = text;
  }

  function normalizeBool(val, fallback) {
    if (typeof val === 'boolean') return val;
    if (val === 'true' || val === 1 || val === '1') return true;
    if (val === 'false' || val === 0 || val === '0') return false;
    if (val === undefined || val === null) return Boolean(fallback);
    return Boolean(val);
  }

  function isFsmSessionActive(session) {
    if (!session || typeof session !== 'object') return false;
    if (session.active === true) return true;
    const state = typeof session.state === 'string' ? session.state.toUpperCase() : '';
    return Boolean(state && ACTIVE_FSM_STATES.has(state));
  }

  function syncSessionModeFromSession(session) {
    if (!session || typeof session !== 'object') return;
    if (!isFsmSessionActive(session)) {
      if (typeof session.state === 'string' && session.state) {
        activeSessionMode = '';
      }
      return;
    }
    if (session.mode === 'full_autopilot' || session.mode === 'copilot') {
      activeSessionMode = session.mode;
    }
  }

  function formatStepDiagnostics(settings, itemType) {
    const s = settings || AUTOMATOR_DEFAULTS;
    const item = itemType || 'unknown';
    return `mode=${s.autopilotMode} item=${item} submit=${Boolean(s.autoSubmitQuizzes)} coach=${Boolean(s.automateCoachDialogues)} labs=${Boolean(s.automateLabsAndLti)}`;
  }

  async function readSettings(options) {
    const preResolvedSettings = options && options.settings && typeof options.settings === 'object'
      ? options.settings
      : null;

    const optionOverrides = {};
    if (!preResolvedSettings && options && typeof options === 'object') {
      for (const key of Object.keys(AUTOMATOR_DEFAULTS)) {
        if (Object.prototype.hasOwnProperty.call(options, key) && options[key] !== undefined) {
          optionOverrides[key] = options[key];
        }
      }
    }

    let stored = {};
    if (!preResolvedSettings && typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && typeof chrome.storage.local.get === 'function') {
      try {
        stored = (await chrome.storage.local.get(null)) || {};
      } catch {
        stored = {};
      }
    }

    const baseSource = preResolvedSettings || { ...(stored || {}), ...optionOverrides };
    const merged = {
      ...AUTOMATOR_DEFAULTS,
      ...baseSource
    };
    merged.llmProvider = merged.llmProvider === 'groq' ? 'groq' : 'gemini';
    merged.autopilotMode = merged.autopilotMode === 'full_autopilot' ? 'full_autopilot' : 'copilot';

    const hasExplicitModeOverride = Boolean(
      (preResolvedSettings && Object.prototype.hasOwnProperty.call(preResolvedSettings, 'autopilotMode')) ||
      Object.prototype.hasOwnProperty.call(optionOverrides, 'autopilotMode')
    );

    if (!hasExplicitModeOverride && merged.autopilotMode !== 'full_autopilot') {
      let stateChecked = false;
      try {
        const stateRes = await sendRuntimeMessageSafe({ type: 'GET_AUTOPILOT_STATE' });
        if (stateRes && typeof stateRes === 'object' && 'session' in stateRes) {
          stateChecked = true;
          const session = stateRes.session;
          syncSessionModeFromSession(session);
          if (session && isFsmSessionActive(session) && session.mode === 'full_autopilot') {
            merged.autopilotMode = 'full_autopilot';
          }
        }
      } catch {
        // Ignore runtime state lookup errors in restricted/mock contexts
      }
      if (!stateChecked && activeSessionMode === 'full_autopilot') {
        merged.autopilotMode = 'full_autopilot';
      }
    }

    merged.autoAdvanceDelayMs = clampDelayMs(merged.autoAdvanceDelayMs);
    merged.minConfidenceToSubmit = clampConfidenceVal(merged.minConfidenceToSubmit);
    merged.minQuizDwellSec = clampIntRange(merged.minQuizDwellSec, 0, 180, AUTOMATOR_DEFAULTS.minQuizDwellSec);
    merged.maxRetriesPerQuiz = clampIntRange(merged.maxRetriesPerQuiz, 0, 3, AUTOMATOR_DEFAULTS.maxRetriesPerQuiz);
    merged.minItemDelayMs = clampIntRange(merged.minItemDelayMs, 1000, 15000, AUTOMATOR_DEFAULTS.minItemDelayMs);
    merged.maxItemDelayMs = clampIntRange(
      merged.maxItemDelayMs,
      merged.minItemDelayMs,
      30000,
      Math.max(merged.minItemDelayMs, AUTOMATOR_DEFAULTS.maxItemDelayMs)
    );
    merged.maxComputerUseTurns = clampIntRange(merged.maxComputerUseTurns, 5, 40, AUTOMATOR_DEFAULTS.maxComputerUseTurns);
    merged.maxApiCallsPerRun = clampIntRange(merged.maxApiCallsPerRun, 10, 300, AUTOMATOR_DEFAULTS.maxApiCallsPerRun);

    merged.includeReasoning = normalizeBool(merged.includeReasoning, AUTOMATOR_DEFAULTS.includeReasoning);
    merged.automateVideosAudio = normalizeBool(merged.automateVideosAudio, AUTOMATOR_DEFAULTS.automateVideosAudio);
    merged.automateReadings = normalizeBool(merged.automateReadings, AUTOMATOR_DEFAULTS.automateReadings);
    merged.automateUngradedPlugins = normalizeBool(merged.automateUngradedPlugins, AUTOMATOR_DEFAULTS.automateUngradedPlugins);
    merged.pauseOnAssignments = normalizeBool(merged.pauseOnAssignments, AUTOMATOR_DEFAULTS.pauseOnAssignments);
    merged.autoAdvanceEnabled = normalizeBool(merged.autoAdvanceEnabled, AUTOMATOR_DEFAULTS.autoAdvanceEnabled);
    merged.autoSubmitQuizzes = normalizeBool(merged.autoSubmitQuizzes, AUTOMATOR_DEFAULTS.autoSubmitQuizzes);
    merged.enablePlaybackFallback16x = normalizeBool(merged.enablePlaybackFallback16x, AUTOMATOR_DEFAULTS.enablePlaybackFallback16x);
    merged.automateCoachDialogues = normalizeBool(merged.automateCoachDialogues, AUTOMATOR_DEFAULTS.automateCoachDialogues);
    merged.automateDiscussions = normalizeBool(merged.automateDiscussions, AUTOMATOR_DEFAULTS.automateDiscussions);
    merged.automatePeerAssignments = normalizeBool(merged.automatePeerAssignments, AUTOMATOR_DEFAULTS.automatePeerAssignments);
    merged.automateLabsAndLti = normalizeBool(merged.automateLabsAndLti, AUTOMATOR_DEFAULTS.automateLabsAndLti);
    return merged;
  }

  async function persistAutoAdvanceEnabled(enabled) {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && typeof chrome.storage.local.set === 'function') {
      try {
        await chrome.storage.local.set({ autoAdvanceEnabled: Boolean(enabled) });
      } catch {
        // Ignore storage write errors in restricted/mock contexts
      }
    }
  }

  function getEffectiveLocation() {
    if (typeof window === 'undefined' || !window.location) {
      return {
        href: '',
        pathname: '',
        protocol: '',
        hostname: '',
        hash: '',
        isVirtualFileRoute: false
      };
    }

    const loc = window.location;
    const rawHref = typeof loc.href === 'string' ? loc.href : '';
    const rawHash = typeof loc.hash === 'string' ? loc.hash : '';
    const rawPathname = typeof loc.pathname === 'string' ? loc.pathname : '';
    let protocol = typeof loc.protocol === 'string' ? loc.protocol.toLowerCase() : '';
    let hostname = typeof loc.hostname === 'string' ? loc.hostname.toLowerCase() : '';

    if (!protocol && rawHref) {
      const protoMatch = rawHref.match(/^([a-z0-9+.-]+:)/i);
      if (protoMatch) protocol = protoMatch[1].toLowerCase();
    }
    if (!hostname && rawHref) {
      const hostMatch = rawHref.match(/^[a-z0-9+.-]+:\/\/([^/:?#]+)/i);
      if (hostMatch) hostname = hostMatch[1].toLowerCase();
    }

    if (protocol === 'file:' && rawHash.startsWith('#/learn/')) {
      const virtualPart = rawHash.slice(1);
      const qIdx = virtualPart.indexOf('?');
      const hIdx = virtualPart.indexOf('#');
      let endIdx = virtualPart.length;
      if (qIdx !== -1) endIdx = Math.min(endIdx, qIdx);
      if (hIdx !== -1) endIdx = Math.min(endIdx, hIdx);
      return {
        href: rawHref,
        pathname: virtualPart.slice(0, endIdx),
        protocol,
        hostname,
        hash: rawHash,
        isVirtualFileRoute: true
      };
    }

    return {
      href: rawHref,
      pathname: rawPathname,
      protocol,
      hostname,
      hash: rawHash,
      isVirtualFileRoute: false
    };
  }

  function isVisibleNode(el) {
    const domUtils = typeof window !== 'undefined' && window.CQS && (window.CQS.domUtils || window.CQS.dom);
    if (domUtils && typeof domUtils.isElementVisible === 'function') {
      return domUtils.isElementVisible(el);
    }
    if (!el || el.nodeType !== 1 || el.isConnected === false) return false;
    if (el.hidden === true || (el.hasAttribute && el.hasAttribute('hidden'))) return false;
    if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return false;
    if (
      el.classList &&
      typeof el.classList.contains === 'function' &&
      (el.classList.contains('hidden') || el.classList.contains('cqs-hidden'))
    ) {
      return false;
    }
    if (typeof el.closest === 'function' && el.closest('[hidden], [aria-hidden="true"], .hidden, .cqs-hidden')) {
      return false;
    }

    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) {
        return false;
      }
      cur = cur.parentElement || (cur.parentNode && cur.parentNode.nodeType === 1 ? cur.parentNode : null);
    }

    const win = (el.ownerDocument && el.ownerDocument.defaultView) || (typeof window !== 'undefined' ? window : null);
    let cs = null;
    if (win && typeof win.getComputedStyle === 'function') {
      try {
        cs = win.getComputedStyle(el);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
      } catch {
        // Ignore computed style failures in synthetic DOMs
      }
    }
    if (typeof el.getBoundingClientRect === 'function') {
      try {
        const rect = el.getBoundingClientRect();
        if (rect && typeof rect.width === 'number' && typeof rect.height === 'number' && (rect.width <= 0 || rect.height <= 0)) {
          const allZeros =
            rect.width === 0 &&
            rect.height === 0 &&
            (!rect.top || rect.top === 0) &&
            (!rect.left || rect.left === 0) &&
            (!rect.right || rect.right === 0) &&
            (!rect.bottom || rect.bottom === 0);
          const explicitZero =
            (el.style && (el.style.width === '0px' || el.style.height === '0px')) ||
            (cs && (cs.width === '0px' || cs.height === '0px'));
          if (!allZeros || explicitZero) return false;
        }
      } catch {
        // Ignore layout failures in synthetic DOMs
      }
    }
    return true;
  }

  function isControlEnabled(el) {
    if (!el) return false;
    if (el.disabled === true || (el.hasAttribute && el.hasAttribute('disabled'))) return false;
    if (el.getAttribute && el.getAttribute('aria-disabled') === 'true') return false;
    return isVisibleNode(el);
  }

  function isBlockedControl(el) {
    if (!el) return false;
    const text = normalizeText(el.textContent);
    const aria = normalizeText(el.getAttribute ? el.getAttribute('aria-label') : '');
    return SAFETY_BLOCKLIST_RE.test(text) || SAFETY_BLOCKLIST_RE.test(aria);
  }

  function getMainContentRoot() {
    if (typeof document === 'undefined') return null;
    const domUtils = typeof window !== 'undefined' && window.CQS && (window.CQS.domUtils || window.CQS.dom);
    if (domUtils && typeof domUtils.getCourseMainContainer === 'function') {
      return domUtils.getCourseMainContainer(document);
    }
    if (typeof document.querySelector === 'function') {
      return (
        document.querySelector(
          'main, [role="main"], [data-testid="item-page-content"], .item-page-content, .rc-ItemBox, [class*="ItemPageContent" i], [class*="item-page" i], #main-content, #rendered-content, .rc-ItemLayout'
        ) ||
        document.body ||
        null
      );
    }
    return document.body || null;
  }

  function isInsideSidebarOrNav(el) {
    if (!el || typeof el.closest !== 'function') return false;
    return Boolean(
      el.closest(
        'nav, aside, [role="navigation"], [data-testid*="sidebar"], [data-testid*="outline"], [class*="ItemList"], [class*="Sidebar"]'
      )
    );
  }

  function isInsideExcludedChrome(el) {
    if (!el || typeof el.closest !== 'function') return false;
    if (isInsideSidebarOrNav(el)) return true;
    return Boolean(
      el.closest('header, footer, [role="banner"], [role="contentinfo"], #cqs-auto-pill, #cqs-toast')
    );
  }

  function hasCourseraProgressUi() {
    if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
      if (document.querySelector('nav a[href*="/learn/"], aside a[href*="/learn/"], [data-testid*="sidebar" i] a[href*="/learn/"]')) {
        return true;
      }
    }
    const host = getEffectiveLocation().hostname || '';
    return host === 'coursera.org' || host.endsWith('.coursera.org');
  }

  function isPageCurrentlyLoading() {
    if (typeof document === 'undefined') return false;
    const root = getMainContentRoot() || document.body;
    const workspace = root && root !== document.body ? root : null;
    if (!root || typeof root.querySelectorAll !== 'function') return false;

    const hasReadyVideo = Array.from(root.querySelectorAll('video')).some(
      (v) => !isInsideExcludedChrome(v) && Number(v.readyState) >= 1 && Number.isFinite(v.duration) && v.duration > 0
    );

    const loadingNodes = Array.from(
      root.querySelectorAll('[role="progressbar"], .rc-Loading, [data-testid*="loading" i], [class*="Spinner" i], [class*="Skeleton" i]')
    );
    for (const el of loadingNodes) {
      if (isInsideExcludedChrome(el) || !isVisibleNode(el)) continue;
      const cls = String(el.className || '');
      if (hasReadyVideo && /vjs-loading-spinner/i.test(cls)) continue;
      return true;
    }

    const centeredTextNodes = Array.from(root.querySelectorAll('div, span, p, h1, h2, [role="status"]'));
    for (const el of centeredTextNodes) {
      if (isInsideExcludedChrome(el) || !isVisibleNode(el)) continue;
      if (typeof el.closest === 'function' && el.closest('button, a, label, [data-testid^="part-Submission_"], .rc-FormPartsQuestion')) {
        continue;
      }
      const txt = normalizeText(el.textContent);
      if (/^loading\.{0,3}$/i.test(txt)) {
        return true;
      }
    }

    if (workspace && isVisibleNode(workspace)) {
      let visibleText = '';
      if (typeof workspace.cloneNode === 'function') {
        const clone = workspace.cloneNode(true);
        clone.querySelectorAll('nav, aside, [role="navigation"], #cqs-auto-pill, #cqs-toast').forEach((n) => n.remove());
        visibleText = normalizeText(clone.textContent);
      } else {
        visibleText = normalizeText(workspace.textContent);
      }
      const hasInteractive = Boolean(
        workspace.querySelector('video, audio, button, input, textarea, [contenteditable="true"], iframe, [data-testid="completed-icon"], [data-testid="item-completed-badge"], [data-testid="mark-complete-completed"]')
      );
      if (visibleText.length < 20 && !hasInteractive && !isItemCompleted()) {
        const bodyText = document.body && document.body !== workspace ? extractCleanWorkspaceText(document.body) : '';
        const bodyHasPortalContent = Boolean(
          document.body &&
          document.body !== workspace &&
          bodyText.length >= 20 &&
          (
            Array.from(document.body.querySelectorAll('button, input, textarea, [contenteditable="true"], [role="radiogroup"]'))
              .some((el) => !isInsideExcludedChrome(el) && isVisibleNode(el)) ||
            /(?:you\s+passed|your\s+grade|go\s+to\s+next\s+item|try\s+again|start\s+assignment|resume\s+assignment)/i.test(bodyText)
          )
        );
        if (!bodyHasPortalContent) {
          return true;
        }
      }
    }

    return false;
  }

  async function waitForPageNotLoading(timeoutMs = 12000) {
    if (!isPageCurrentlyLoading()) return true;
    const startEpoch = sessionEpoch;
    const startedWhileRunning = autoAdvanceRunning;
    const limit = Number.isFinite(timeoutMs) ? Math.max(0, timeoutMs) : 12000;
    const deadline = Date.now() + limit;

    while (Date.now() < deadline) {
      await waitCancellable(200);
      if (sessionEpoch !== startEpoch || (startedWhileRunning && !autoAdvanceRunning)) {
        return false;
      }
      if (!isPageCurrentlyLoading()) {
        return true;
      }
    }
    return !isPageCurrentlyLoading();
  }

  function normalizeCourseraItemPath(rawPathOrHref) {
    if (!rawPathOrHref || typeof rawPathOrHref !== 'string') return '';
    let path = rawPathOrHref.trim();
    if (/^https?:\/\//i.test(path)) {
      try {
        path = new URL(path).pathname || '';
      } catch {
        // Keep raw path fallback
      }
    } else if (path.includes('#/learn/')) {
      path = path.slice(path.indexOf('#/learn/') + 1);
    }
    const qIdx = path.indexOf('?');
    if (qIdx !== -1) path = path.slice(0, qIdx);
    const hIdx = path.indexOf('#');
    if (hIdx !== -1) path = path.slice(0, hIdx);

    const itemMatch = path.match(/^(\/learn\/[^/]+\/[^/]+\/[^/]+)/i);
    if (itemMatch && itemMatch[1]) {
      return itemMatch[1];
    }
    return path.replace(/\/(?:attempt|view-feedback|submission|review\/[^/]+)\/?$/i, '').replace(/\/+$/, '');
  }

  function getSidebarItemLinks() {
    if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return [];
    const sidebarRoots = Array.from(
      document.querySelectorAll('nav, aside, [role="navigation"], [data-testid*="sidebar" i], [data-testid*="outline" i], [class*="ItemList" i], [class*="Sidebar" i]')
    );
    const seen = new Set();
    const links = [];
    for (const root of sidebarRoots) {
      const anchors = Array.from(root.querySelectorAll('a[href*="/learn/"]'));
      for (const a of anchors) {
        if (seen.has(a) || !isVisibleNode(a)) continue;
        const href = (a.getAttribute && a.getAttribute('href')) || a.href || '';
        const norm = normalizeCourseraItemPath(href);
        if (/^\/learn\/[^/]+\/(?:lecture|supplement|exam|quiz|assignment-submission|peer|dialogue|coach|discussionPrompt|ungradedLab|programming|notebook|gradedLti|ungradedWidget|ungradedLti)\/[^/]+/i.test(norm) ||
            /^\/learn\/[^/]+\/[^/]+\/[^/]+/i.test(norm)) {
          seen.add(a);
          links.push(a);
        }
      }
    }
    return links;
  }

  function findActiveSidebarEntry() {
    const links = getSidebarItemLinks();
    if (links.length === 0) return null;

    const currentNorm = normalizeCourseraItemPath(getEffectiveLocation().pathname || getEffectiveLocation().href);
    for (let i = 0; i < links.length; i++) {
      const a = links[i];
      if (a.getAttribute && a.getAttribute('aria-current') === 'page') {
        return { link: a, index: i, links };
      }
      const activeParent = typeof a.closest === 'function'
        ? a.closest('[aria-current="page"], [data-testid*="active" i], [class*="active" i], [class*="selected" i]')
        : null;
      if (activeParent && isInsideSidebarOrNav(activeParent)) {
        return { link: a, index: i, links };
      }
    }

    if (currentNorm) {
      for (let i = 0; i < links.length; i++) {
        const a = links[i];
        const href = (a.getAttribute && a.getAttribute('href')) || a.href || '';
        if (normalizeCourseraItemPath(href) === currentNorm) {
          return { link: a, index: i, links };
        }
      }
    }

    return null;
  }

  function isCurrentSidebarItemCompleted() {
    if (findCompletionButton()) {
      return false;
    }
    if (isItemCompleted()) {
      return true;
    }

    const active = findActiveSidebarEntry();
    if (!active || !active.link) return false;
    let row = typeof active.link.closest === 'function'
      ? active.link.closest('li, [role="listitem"], [class*="NavItem" i]')
      : null;
    if (!row && typeof active.link.closest === 'function') {
      const candidateItem = active.link.closest('[data-testid*="item" i]');
      const candidateTid = normalizeText(candidateItem && candidateItem.getAttribute ? candidateItem.getAttribute('data-testid') : '');
      if (candidateItem && !/list|module|outline|section|sidebar/i.test(candidateTid)) {
        row = candidateItem;
      }
    }
    row = row || active.link.parentElement || active.link;

    const incompleteLabelRe = /\b(?:incomplete|not\s+complete(?:d)?|uncompleted|in\s+progress|not\s+started)\b/i;
    const incompleteIdRe = /(?:incomplete|not[-_\s]?complete|uncompleted|in[-_\s]?progress|not[-_\s]?started)/i;
    const completedLabelRe = /\bcompleted\b/i;
    const completedIdRe = /(?:^|[-_\s])completed(?:$|[-_\s])|\bcompleted\b|checkmark|completed-icon/i;

    const ariaNodes = [
      active.link,
      row,
      ...(row.querySelectorAll ? Array.from(row.querySelectorAll('[aria-label], [title], [data-testid], [data-e2e], svg')) : [])
    ];
    for (const node of ariaNodes) {
      if (!node) continue;
      const aria = normalizeText(node.getAttribute ? node.getAttribute('aria-label') : '');
      const title = normalizeText(node.getAttribute ? node.getAttribute('title') : '');
      const tid = normalizeText(node.getAttribute ? node.getAttribute('data-testid') : '');
      const e2e = normalizeText(node.getAttribute ? node.getAttribute('data-e2e') : '');

      if (aria && !incompleteLabelRe.test(aria) && completedLabelRe.test(aria)) {
        return true;
      }
      if (title && !incompleteLabelRe.test(title) && completedLabelRe.test(title)) {
        return true;
      }
      if (tid && !incompleteIdRe.test(tid) && completedIdRe.test(tid)) {
        return true;
      }
      if (e2e && !incompleteIdRe.test(e2e) && completedIdRe.test(e2e)) {
        return true;
      }
      if (node.tagName && node.tagName.toLowerCase() === 'svg') {
        const cls = String(node.getAttribute ? (node.getAttribute('class') || '') : '');
        const styleAttr = String(node.getAttribute ? (node.getAttribute('style') || '') : '');
        const fillAttr = String(node.getAttribute ? (node.getAttribute('fill') || '') : '');
        const hasIncompleteMarker =
          incompleteLabelRe.test(aria) ||
          incompleteLabelRe.test(title) ||
          incompleteIdRe.test(tid) ||
          incompleteIdRe.test(e2e) ||
          incompleteIdRe.test(cls);
        if (!hasIncompleteMarker) {
          if (!/\b(?:empty|outline|unfilled)\b/i.test(cls) &&
              (/\bcompleted\b|checkmark|completed-icon|check-circle-fill/i.test(cls))) {
            return true;
          }
          if (/#188038|#00a651|#1d7c50|green/i.test(`${styleAttr} ${fillAttr}`)) {
            return true;
          }
        }
      }
    }

    const rowText = normalizeText(row.textContent);
    if (
      !incompleteLabelRe.test(rowText) &&
      !/\b(?:failed|did\s+not\s+pass)\b/i.test(rowText) &&
      (/Grade:\s*(?!0(?:\.0+)?%)\d+(?:\.\d+)?%/i.test(rowText) || /(?:^|\b)100%(?!\w)|\bPassed\b/i.test(rowText))
    ) {
      return true;
    }
    return false;
  }

  function isNotHiddenOrDisplayNone(el) {
    if (!el) return false;
    if (el.hidden === true || (el.hasAttribute && el.hasAttribute('hidden'))) return false;
    if (typeof el.closest === 'function' && el.closest('[hidden]')) return false;

    let cur = el;
    while (cur) {
      if (cur.style && cur.style.display === 'none') return false;
      cur = cur.parentElement || (cur.parentNode && cur.parentNode.nodeType === 1 ? cur.parentNode : null);
    }

    const win = (el.ownerDocument && el.ownerDocument.defaultView) || (typeof window !== 'undefined' ? window : null);
    if (win && typeof win.getComputedStyle === 'function') {
      try {
        const cs = win.getComputedStyle(el);
        if (cs && cs.display === 'none') return false;
      } catch {
        // Ignore computed style errors in synthetic DOMs
      }
    }
    return true;
  }

  function findVisibleElements(selector) {
    if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') {
      return [];
    }
    return Array.from(document.querySelectorAll(selector)).filter(isVisibleNode);
  }

  function findEnabledCompletionInRoot(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return null;

    const prioritySelectors = [
      'button[data-testid="mark-complete"]',
      'button[data-testid="mark-as-completed"]'
    ];

    for (const sel of prioritySelectors) {
      const candidates = Array.from(root.querySelectorAll(sel));
      for (const btn of candidates) {
        if (!isInsideSidebarOrNav(btn) && isControlEnabled(btn) && !isBlockedControl(btn)) {
          return btn;
        }
      }
    }

    const buttons = Array.from(root.querySelectorAll('button, [role="button"]'));
    for (const btn of buttons) {
      if (isInsideSidebarOrNav(btn) || !isControlEnabled(btn) || isBlockedControl(btn)) continue;
      const text = normalizeText(btn.textContent);
      const aria = normalizeText(btn.getAttribute ? btn.getAttribute('aria-label') : '');
      if (MARK_COMPLETE_TEXT_RE.test(text) || MARK_COMPLETE_TEXT_RE.test(aria)) {
        return btn;
      }
    }

    return null;
  }

  function findCompletionButton() {
    if (typeof document === 'undefined') return null;
    const mainRoot = getMainContentRoot();
    if (mainRoot) {
      const inMain = findEnabledCompletionInRoot(mainRoot);
      if (inMain) return inMain;
    }
    if (mainRoot !== document && mainRoot !== document.body) {
      return findEnabledCompletionInRoot(document);
    }
    return null;
  }

  function isItemCompleted() {
    if (typeof document === 'undefined') return false;

    // Always prefer an enabled visible "Mark as completed" button over any "Completed" badge
    if (findCompletionButton()) {
      return false;
    }

    const root = getMainContentRoot() || document;
    if (!root || typeof root.querySelectorAll !== 'function') return false;

    const badgeSelectors = [
      '[data-testid="completed-icon"]',
      '[data-testid="item-completed-badge"]',
      '[data-testid="mark-complete-completed"]'
    ];
    for (const sel of badgeSelectors) {
      const candidates = Array.from(root.querySelectorAll(sel));
      if (candidates.some((el) => isVisibleNode(el) && !isInsideSidebarOrNav(el))) {
        return true;
      }
    }

    const buttons = Array.from(root.querySelectorAll('button, [role="button"]'));
    for (const btn of buttons) {
      if (isInsideSidebarOrNav(btn) || !isVisibleNode(btn)) continue;
      const text = normalizeText(btn.textContent);
      const aria = normalizeText(btn.getAttribute ? btn.getAttribute('aria-label') : '');
      const isDisabled = btn.disabled === true ||
        (btn.hasAttribute && btn.hasAttribute('disabled')) ||
        (btn.getAttribute && btn.getAttribute('aria-disabled') === 'true');
      const testId = normalizeText(btn.getAttribute ? btn.getAttribute('data-testid') : '');
      if ((COMPLETED_BADGE_TEXT_RE.test(text) || COMPLETED_BADGE_TEXT_RE.test(aria)) &&
        (isDisabled || /complete/i.test(testId))) {
        return true;
      }
    }

    return false;
  }

  function isMediaMetadataReady(mediaEl) {
    return Boolean(
      mediaEl &&
      Number(mediaEl.readyState) >= 1 &&
      Number.isFinite(mediaEl.duration) &&
      mediaEl.duration > 0
    );
  }

  function findPlayableMedia(preferType) {
    if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') {
      return null;
    }

    const mainRoot = getMainContentRoot();
    const searchRoots = mainRoot && mainRoot !== document && mainRoot !== document.body
      ? [mainRoot, document]
      : [mainRoot || document];
    const isLectureRoute = /\/lecture\//i.test(getEffectiveLocation().pathname);

    const pickVisible = (tagName) => {
      for (const r of searchRoots) {
        if (!r || typeof r.querySelectorAll !== 'function') continue;
        const matches = Array.from(r.querySelectorAll(tagName)).filter(
          (el) => !isInsideSidebarOrNav(el) && isVisibleNode(el)
        );
        if (matches.length > 0) return matches[0];
      }
      return null;
    };

    const pickLectureVideo = () => {
      for (const r of searchRoots) {
        if (!r || typeof r.querySelectorAll !== 'function') continue;
        const matches = Array.from(r.querySelectorAll('video')).filter((el) => {
          if (isInsideSidebarOrNav(el) || !isNotHiddenOrDisplayNone(el)) return false;
          return Boolean(
            el.currentSrc ||
            el.src ||
            Number(el.readyState) > 0 ||
            (el.classList && typeof el.classList.contains === 'function' && el.classList.contains('vjs-tech'))
          );
        });
        if (matches.length > 0) return matches[0];
      }
      return null;
    };

    if (preferType === 'audio') {
      return pickVisible('audio');
    }

    const visibleVideo = pickVisible('video');
    if (visibleVideo) return visibleVideo;

    if (isLectureRoute) {
      const lectureVideo = pickLectureVideo();
      if (lectureVideo) return lectureVideo;
    }

    return pickVisible('audio');
  }

  function isMediaSourceFresh(mediaEl, prevSrc) {
    if (!mediaEl) return false;
    if (!prevSrc) return true;
    const current = mediaEl.currentSrc || mediaEl.src || '';
    if (!current) return true;
    return current !== prevSrc;
  }

  async function waitForPlayableMedia(preferType, maxWaitMs = 10000, waitOptions = {}) {
    const startEpoch = sessionEpoch;
    const startedWhileRunning = autoAdvanceRunning;
    const timeoutMs = Number.isFinite(maxWaitMs) ? Math.max(0, maxWaitMs) : 10000;
    const prevSrc = typeof waitOptions.prevSrc === 'string' ? waitOptions.prevSrc : '';
    const freshDeadline = Date.now() + Math.min(3000, timeoutMs);

    const immediate = findPlayableMedia(preferType);
    if (isMediaMetadataReady(immediate) && isMediaSourceFresh(immediate, prevSrc)) {
      return immediate;
    }

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await waitCancellable(250);
      if (sessionEpoch !== startEpoch || (startedWhileRunning && !autoAdvanceRunning)) {
        return null;
      }
      const candidate = findPlayableMedia(preferType);
      if (isMediaMetadataReady(candidate) && (isMediaSourceFresh(candidate, prevSrc) || Date.now() >= freshDeadline)) {
        return candidate;
      }
    }

    return null;
  }

  function getCurrentItemHeading() {
    if (typeof document === 'undefined') return '';
    const root = getMainContentRoot() || document;
    if (!root || typeof root.querySelectorAll !== 'function') return '';

    const primaryCandidates = Array.from(
      root.querySelectorAll('h1, [data-testid="item-title"], [data-testid="lecture-title"], [data-testid="reading-title"]')
    );
    for (const el of primaryCandidates) {
      if (!isInsideSidebarOrNav(el) && isVisibleNode(el)) {
        const text = normalizeText(el.textContent);
        if (text) return text;
      }
    }

    const fallbackCandidates = Array.from(root.querySelectorAll('h2'));
    for (const el of fallbackCandidates) {
      if (!isInsideSidebarOrNav(el) && isVisibleNode(el)) {
        const text = normalizeText(el.textContent);
        if (text) return text;
      }
    }

    return '';
  }

  function hasQuizContainers(pathname) {
    const extractors = window.CQS && window.CQS.extractors;
    if (!extractors || typeof extractors.findQuestionContainers !== 'function') {
      return false;
    }
    let containers = [];
    try {
      containers = (extractors.findQuestionContainers() || []).filter(isVisibleNode);
    } catch {
      return false;
    }
    if (containers.length === 0) return false;

    const isDialoguePath = /\/(?:dialogue|coach|discussionPrompt|ungradedWidget|ungradedLti)\//i.test(pathname);
    if (!isDialoguePath) {
      return true;
    }

    // On dialogue/ungraded paths, only classify as quiz if non-discussion quiz widgets exist
    return containers.some((container) => {
      if (!container) return false;
      const isDiscussionContainer =
        (container.matches && container.matches('[data-testid="discussion-prompt"], .rc-DiscussionPrompt')) ||
        (container.getAttribute && container.getAttribute('data-testid') === 'discussion-prompt');
      if (!isDiscussionContainer) return true;
      const inputs = container.querySelectorAll
        ? Array.from(container.querySelectorAll('input[type="radio"], input[type="checkbox"], select'))
        : [];
      return inputs.some(isVisibleNode);
    });
  }

  /**
   * Classify the active Coursera page/item.
   * Returns { itemType, isCompleted, details }.
   */
  function detectCurrentCourseItem() {
    const loc = getEffectiveLocation();
    const href = loc.href;
    const pathname = loc.pathname;

    const visibleVideos = findVisibleElements('video');
    const visibleAudios = findVisibleElements('audio');
    const visibleLabIframes = findVisibleElements(LAB_IFRAME_SELECTOR);
    const completionBtn = findCompletionButton();
    const completedByBadge = !completionBtn && isItemCompleted();

    const details = {
      url: href,
      pathname,
      videoCount: visibleVideos.length,
      audioCount: visibleAudios.length,
      hasCompletionButton: Boolean(completionBtn),
      completedByBadge
    };

    // 1. Explicit URL route priority
    if (/\/peer\//i.test(pathname)) {
      return { itemType: 'peer_assignment', isCompleted: completedByBadge, details };
    }

    if (/\/gradedLti\//i.test(pathname)) {
      return { itemType: 'external_app', isCompleted: completedByBadge, details };
    }

    if (/\/(?:exam|quiz|assignment-submission)\//i.test(pathname)) {
      return { itemType: 'quiz_or_assignment', isCompleted: completedByBadge, details };
    }

    if (/\/(?:ungradedLab|programming|notebook)\//i.test(pathname)) {
      return { itemType: 'code_lab', isCompleted: completedByBadge, details };
    }

    if (/\/lecture\//i.test(pathname)) {
      return { itemType: 'video', isCompleted: completedByBadge, details };
    }

    if (/\/supplement\//i.test(pathname)) {
      return { itemType: 'reading', isCompleted: completedByBadge, details };
    }

    const dialogueAgent = window.CQS && window.CQS.dialogueAgent;
    const hasStartDialogueBtn = Boolean(
      findQuizActionButton(START_DIALOGUE_TEXT_RE)
    );
    if (
      /\/(?:dialogue|coach)\//i.test(pathname) ||
      hasStartDialogueBtn ||
      (dialogueAgent && typeof dialogueAgent.isCoachDialoguePage === 'function' && dialogueAgent.isCoachDialoguePage())
    ) {
      return { itemType: 'coach_dialogue', isCompleted: completedByBadge, details };
    }

    if (/\/discussionPrompt\//i.test(pathname) || (dialogueAgent && typeof dialogueAgent.isDiscussionPromptPage === 'function' && dialogueAgent.isDiscussionPromptPage())) {
      return { itemType: 'discussion', isCompleted: completedByBadge, details };
    }

    if (/\/(?:ungradedWidget|ungradedLti)\//i.test(pathname)) {
      return { itemType: 'ungraded_plugin', isCompleted: completedByBadge, details };
    }

    // 2. DOM fallback detection (strictly visible elements only)
    if (hasQuizContainers(pathname)) {
      return { itemType: 'quiz_or_assignment', isCompleted: completedByBadge, details };
    }

    if (visibleLabIframes.length > 0) {
      return { itemType: 'code_lab', isCompleted: completedByBadge, details };
    }

    if (visibleVideos.length > 0) {
      return { itemType: 'video', isCompleted: completedByBadge, details };
    }

    if (visibleAudios.length > 0) {
      return { itemType: 'audio', isCompleted: completedByBadge, details };
    }

    if (findVisibleElements(UNGRADED_CONTAINER_SELECTOR).length > 0) {
      return { itemType: 'ungraded_plugin', isCompleted: completedByBadge, details };
    }

    if (findVisibleElements(READING_CONTAINER_SELECTOR).length > 0 || Boolean(completionBtn)) {
      return { itemType: 'reading', isCompleted: completedByBadge, details };
    }

    return { itemType: 'unsupported', isCompleted: completedByBadge, details };
  }

  function extractSubmissionToken(raw) {
    const trimmed = normalizeText(raw);
    if (!trimmed) return '';
    const tildeParts = trimmed.split('~');
    const candidate = tildeParts[tildeParts.length - 1];
    const match = candidate.match(/^([A-Za-z0-9_-]+)$/);
    return match ? match[1] : '';
  }

  /**
   * Generate direct peer-review URL from a Peer-Graded Assignment page.
   */
  function getShareableLink() {
    const loc = getEffectiveLocation();
    const href = loc.href;
    const pathname = loc.pathname;
    const isLocalSandboxOrigin =
      loc.isVirtualFileRoute ||
      ((loc.protocol === 'http:' || loc.protocol === 'https:') &&
        (loc.hostname === 'localhost' || loc.hostname === '127.0.0.1'));

    let urlMatch = href.match(PEER_URL_RE);
    if (!urlMatch && isLocalSandboxOrigin) {
      urlMatch = pathname.match(PEER_PATH_RE);
    }

    if (!urlMatch) {
      return {
        ok: false,
        error: 'Open a Coursera Peer-Graded Assignment ("My Submission" tab) first.'
      };
    }

    const courseSlug = urlMatch[1];
    const itemId = urlMatch[2];
    const itemSlug = urlMatch[3];
    let submissionId = '';

    // Strategy A: Existing /review/<submissionId> in pathname
    const pathMatch = pathname.match(REVIEW_SEGMENT_RE);
    if (pathMatch && pathMatch[1]) {
      submissionId = pathMatch[1];
    }

    // Strategy B: DOM scan for visible review links or submission ID attributes
    if (!submissionId && typeof document !== 'undefined') {
      const links = Array.from(document.querySelectorAll('a[href*="/peer/"][href*="/review/"]')).filter(isVisibleNode);
      for (const link of links) {
        const linkHref = link.getAttribute ? link.getAttribute('href') || '' : '';
        const linkMatch = linkHref.match(REVIEW_SEGMENT_RE);
        if (linkMatch && linkMatch[1]) {
          submissionId = linkMatch[1];
          break;
        }
      }

      if (!submissionId) {
        const attrEls = Array.from(
          document.querySelectorAll('[data-submission-id], [data-peer-submission-id]')
        ).filter(isVisibleNode);
        for (const el of attrEls) {
          const raw = (el.getAttribute && (el.getAttribute('data-submission-id') || el.getAttribute('data-peer-submission-id'))) || '';
          const parsed = extractSubmissionToken(raw);
          if (parsed) {
            submissionId = parsed;
            break;
          }
        }
      }
    }

    // Strategy C: Reverse scan of Performance resource entries
    if (!submissionId && typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
      try {
        const entries = performance.getEntriesByType('resource') || [];
        for (let i = entries.length - 1; i >= 0; i--) {
          const entryName = (entries[i] && entries[i].name) || '';
          if (
            !entryName.includes('/api/onDemandPeerComments') &&
            !entryName.includes('/api/onDemandPeerSubmissions') &&
            !entryName.includes('peerSubmissionId=') &&
            !entryName.includes('submissionId=')
          ) {
            continue;
          }

          const tildeMatch = entryName.match(/peerSubmissionId=[^&]*(?:~|%7E)([A-Za-z0-9_-]+)/i);
          if (tildeMatch && tildeMatch[1]) {
            submissionId = tildeMatch[1];
            break;
          }

          const peerPlainMatch = entryName.match(/peerSubmissionId=([A-Za-z0-9_-]+)/i);
          if (peerPlainMatch && peerPlainMatch[1]) {
            submissionId = peerPlainMatch[1];
            break;
          }

          const subMatch = entryName.match(/submissionId=([A-Za-z0-9_-]+)/i);
          if (subMatch && subMatch[1]) {
            submissionId = subMatch[1];
            break;
          }
        }
      } catch {
        // Ignore performance timing access errors
      }
    }

    if (!submissionId) {
      return {
        ok: false,
        error: 'Submission ID not found yet. Open the "My Submission" tab and wait 1-2 seconds, then try again.'
      };
    }

    const rawUrl = `https://www.coursera.org/learn/${courseSlug}/peer/${itemId}/${itemSlug}/review/${submissionId}`;
    const peerAgent = window.CQS && window.CQS.peerAgent;
    const url = (peerAgent && typeof peerAgent.getCleanUrl === 'function')
      ? (peerAgent.getCleanUrl(rawUrl) || rawUrl)
      : rawUrl;

    return {
      ok: true,
      url,
      submissionId
    };
  }

  function waitForMediaMetadata(mediaEl, timeoutMs) {
    const isReady = () =>
      mediaEl &&
      Number(mediaEl.readyState) >= 1 &&
      Number.isFinite(mediaEl.duration) &&
      mediaEl.duration > 0;

    if (isReady()) {
      return Promise.resolve(true);
    }

    return new Promise((resolve) => {
      let settled = false;
      let pollId = null;
      let timeoutId = null;

      function finish(ok) {
        if (settled) return;
        settled = true;
        if (typeof mediaEl.removeEventListener === 'function') {
          mediaEl.removeEventListener('loadedmetadata', onMeta);
          mediaEl.removeEventListener('durationchange', onMeta);
          mediaEl.removeEventListener('canplay', onMeta);
        }
        if (pollId !== null) {
          clearInterval(pollId);
        }
        cancelTimer(timeoutId);
        resolve(ok);
      }

      function onMeta() {
        if (isReady()) {
          finish(true);
        }
      }

      if (typeof mediaEl.addEventListener === 'function') {
        mediaEl.addEventListener('loadedmetadata', onMeta);
        mediaEl.addEventListener('durationchange', onMeta);
        mediaEl.addEventListener('canplay', onMeta);
      }

      pollId = setInterval(() => {
        if (isReady()) {
          finish(true);
        }
      }, 100);

      timeoutId = scheduleTimer(() => finish(isReady()), timeoutMs);
    });
  }

  /**
   * Complete a <video> or <audio> element by muting, seeking near end, and falling back to muted 16x playback if needed.
   */
  async function completeMediaElement(mediaEl, preferType, options) {
    const resolvedEl = mediaEl || await waitForPlayableMedia(preferType || 'video', 10000) || findPlayableMedia(preferType || 'video');
    if (!resolvedEl) {
      const msg = 'No playable video or audio element found on this page.';
      return { ok: false, itemType: preferType || 'video', status: 'failed', message: msg, error: msg };
    }

    const mediaType = resolvedEl.tagName ? resolvedEl.tagName.toLowerCase() : (preferType || 'video');
    const ready = await waitForMediaMetadata(resolvedEl, 10000);
    if (!ready || !Number.isFinite(resolvedEl.duration) || resolvedEl.duration <= 0) {
      const msg = 'Media metadata not loaded yet. Press play once and retry.';
      return { ok: false, itemType: mediaType, status: 'failed', message: msg, error: msg };
    }

    const settings = (options && options.settings) || await readSettings(options);
    const prevMuted = Boolean(resolvedEl.muted);
    const prevPlaybackRate = Number.isFinite(resolvedEl.playbackRate) && resolvedEl.playbackRate > 0
      ? resolvedEl.playbackRate
      : 1;
    let endedObserved = false;
    let used16xFallback = false;
    const onEnded = () => {
      endedObserved = true;
    };

    const waitForEndedOrTimeout = (timeoutMs) => new Promise((resolve) => {
      let done = false;
      let waitTimer = null;
      let pollId = null;
      const finishWait = () => {
        if (done) return;
        done = true;
        if (typeof resolvedEl.removeEventListener === 'function') {
          resolvedEl.removeEventListener('ended', onEarlyEnded);
        }
        if (pollId !== null) {
          clearInterval(pollId);
        }
        cancelTimer(waitTimer);
        resolve();
      };
      const onEarlyEnded = () => {
        endedObserved = true;
        finishWait();
      };
      if (typeof resolvedEl.addEventListener === 'function') {
        resolvedEl.addEventListener('ended', onEarlyEnded);
      }
      pollId = setInterval(() => {
        if (endedObserved || resolvedEl.ended || isItemCompleted()) {
          finishWait();
        }
      }, 100);
      waitTimer = scheduleTimer(finishWait, timeoutMs);
    });

    const seekWaitMs = options && Number.isFinite(options.seekWaitMs)
      ? Math.max(50, options.seekWaitMs)
      : (mediaType === 'video' && settings.enablePlaybackFallback16x !== false ? 150 : 4500);
    const checkpointDelayMs = options && Number.isFinite(options.checkpointDelayMs)
      ? Math.max(0, options.checkpointDelayMs)
      : (resolvedEl.duration > 10 ? 250 : 0);
    try {
      resolvedEl.muted = true;
      const nearEndTarget = resolvedEl.duration < 15
        ? resolvedEl.duration * 0.96
        : Math.max(0, resolvedEl.duration - 1.5);
      const checkpoints = mediaType === 'video' && settings.enablePlaybackFallback16x !== false
        ? [
            resolvedEl.duration * 0.25,
            resolvedEl.duration * 0.50,
            resolvedEl.duration * 0.75,
            nearEndTarget
          ]
        : [
            resolvedEl.duration < 15
              ? resolvedEl.duration * 0.96
              : Math.max(0, resolvedEl.duration - 2.0)
          ];

      if (typeof resolvedEl.addEventListener === 'function') {
        resolvedEl.addEventListener('ended', onEnded);
      }

      resolvedEl.currentTime = checkpoints[0];

      if (typeof resolvedEl.play === 'function') {
        try {
          const playResult = resolvedEl.play();
          if (playResult && typeof playResult.then === 'function') {
            await playResult.catch(() => {});
          }
        } catch {
          // Ignore autoplay restriction errors
        }
      }

      if (typeof resolvedEl.dispatchEvent === 'function') {
        resolvedEl.dispatchEvent(createSafeEvent(resolvedEl, 'timeupdate'));
      }

      for (let cpIdx = 1; cpIdx < checkpoints.length; cpIdx++) {
        if (endedObserved || resolvedEl.ended || isItemCompleted() || isCurrentSidebarItemCompleted()) {
          break;
        }
        if (checkpointDelayMs > 0) {
          await waitCancellable(checkpointDelayMs);
        }
        if (endedObserved || resolvedEl.ended || isItemCompleted() || isCurrentSidebarItemCompleted()) {
          break;
        }
        resolvedEl.currentTime = checkpoints[cpIdx];
        if (typeof resolvedEl.dispatchEvent === 'function') {
          resolvedEl.dispatchEvent(createSafeEvent(resolvedEl, 'timeupdate'));
        }
      }

      if (!endedObserved && !resolvedEl.ended && !isItemCompleted() && !isCurrentSidebarItemCompleted()) {
        await waitForEndedOrTimeout(seekWaitMs);
      }

      const seekSucceeded = endedObserved || Boolean(resolvedEl.ended) || isItemCompleted() || isCurrentSidebarItemCompleted();
      if (!seekSucceeded && settings.enablePlaybackFallback16x !== false) {
        used16xFallback = true;
        resolvedEl.muted = true;
        resolvedEl.playbackRate = 16;

        if (typeof resolvedEl.play === 'function') {
          try {
            const playFallback = resolvedEl.play();
            if (playFallback && typeof playFallback.then === 'function') {
              await playFallback.catch(() => {});
            }
          } catch {
            // Ignore autoplay restriction errors during 16x fallback
          }
        }

        const currentPos = Number.isFinite(resolvedEl.currentTime) ? resolvedEl.currentTime : 0;
        const remainingSec = Math.max(0, resolvedEl.duration - currentPos);
        const defaultFallbackMs = mediaType === 'video'
          ? 4000
          : Math.min(10000, Math.max(800, Math.ceil((remainingSec / 16) * 1000) + 500));
        const fallbackWaitMs = options && Number.isFinite(options.fallbackTimeoutMs)
          ? Math.max(50, options.fallbackTimeoutMs)
          : defaultFallbackMs;

        await waitForEndedOrTimeout(fallbackWaitMs);
      }

      resolvedEl.currentTime = resolvedEl.duration;
      if (!endedObserved && !resolvedEl.ended && typeof resolvedEl.dispatchEvent === 'function') {
        resolvedEl.dispatchEvent(createSafeEvent(resolvedEl, 'ended'));
      }
    } finally {
      if (typeof resolvedEl.removeEventListener === 'function') {
        resolvedEl.removeEventListener('ended', onEnded);
      }
      try {
        resolvedEl.playbackRate = prevPlaybackRate;
      } catch {
        // Ignore read-only playbackRate in synthetic elements
      }
      resolvedEl.muted = prevMuted;
    }

    lastCompletedMediaSrc = resolvedEl.currentSrc || resolvedEl.src || '';

    const postSyncTimeoutMs = options && Number.isFinite(options.postSyncTimeoutMs)
      ? Math.max(0, options.postSyncTimeoutMs)
      : 3000;
    if (postSyncTimeoutMs > 0 && hasCourseraProgressUi() && !isCurrentSidebarItemCompleted()) {
      const syncDeadline = Date.now() + postSyncTimeoutMs;
      while (Date.now() < syncDeadline) {
        if (isCurrentSidebarItemCompleted()) break;
        await waitCancellable(250);
        if (isCurrentSidebarItemCompleted()) break;
      }
    }

    return {
      ok: true,
      itemType: mediaType,
      status: 'completed',
      used16xFallback,
      message: `${mediaType === 'audio' ? 'Audio' : 'Video'} marked complete.`
    };
  }

  function dispatchScrollEvent(target) {
    if (!target || typeof target.dispatchEvent !== 'function') return;
    try {
      target.dispatchEvent(createSafeEvent(target, 'scroll'));
    } catch {
      // Ignore scroll dispatch errors on synthetic elements
    }
  }

  function scrollPageToBottom() {
    if (typeof document !== 'undefined') {
      const mainRoot = getMainContentRoot();
      const selectorTargets = findVisibleElements(
        '.rc-ReadingItem, [data-testid="reading-item"], [data-testid="item-page-content"], .item-page-content, .rc-ItemBox, #main-content, #rendered-content, main, [role="main"]'
      );
      const scrollTargets = mainRoot && isVisibleNode(mainRoot) && !selectorTargets.includes(mainRoot)
        ? [mainRoot, ...selectorTargets]
        : selectorTargets;
      for (const el of scrollTargets) {
        try {
          const maxScroll = Number.isFinite(el.scrollHeight) ? el.scrollHeight : 0;
          const clientH = Number.isFinite(el.clientHeight) ? el.clientHeight : 0;
          if (maxScroll > clientH) {
            const mid = Math.floor(maxScroll / 2);
            if (typeof el.scrollTo === 'function') {
              el.scrollTo({ top: mid, behavior: 'smooth' });
              el.scrollTo({ top: maxScroll, behavior: 'smooth' });
            }
            el.scrollTop = maxScroll;
          }
          dispatchScrollEvent(el);
        } catch {
          // Ignore scroll errors on synthetic elements
        }
      }
      dispatchScrollEvent(document);
    }

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      try {
        const docHeight = (document.documentElement && document.documentElement.scrollHeight) ||
          (document.body && document.body.scrollHeight) || 0;
        if (typeof window.scrollTo === 'function') {
          if (docHeight > 0) {
            window.scrollTo(0, Math.floor(docHeight / 2));
          }
          window.scrollTo(0, docHeight);
        }
        dispatchScrollEvent(window);
      } catch {
        // Ignore scroll failures
      }
    }
  }

  /**
   * Complete a reading, supplement, or ungraded plugin/dialogue item.
   */
  async function completeReadingOrSupplement(itemType, options) {
    const resolvedType = typeof itemType === 'string' && itemType ? itemType : 'reading';
    const resolvedOptions = (itemType && typeof itemType === 'object') ? itemType : options;
    const settings = (resolvedOptions && resolvedOptions.settings) || await readSettings(resolvedOptions);

    await waitForPageNotLoading(12000);

    if (isCurrentSidebarItemCompleted()) {
      return {
        ok: true,
        itemType: resolvedType,
        status: 'already_completed',
        message: 'Item is already completed.'
      };
    }

    const mainRoot = getMainContentRoot();
    const mediaSearchRoot = mainRoot && typeof mainRoot.querySelectorAll === 'function' ? mainRoot : document;
    const embeddedMedia = mediaSearchRoot && typeof mediaSearchRoot.querySelectorAll === 'function'
      ? Array.from(mediaSearchRoot.querySelectorAll('video, audio')).filter((el) => {
          if (isInsideSidebarOrNav(el) || !isVisibleNode(el)) return false;
          return (Number.isFinite(el.duration) && el.duration > 0) ||
            Number(el.readyState) > 0 ||
            Boolean(el.currentSrc || el.src);
        })
      : [];
    for (const mediaEl of embeddedMedia) {
      await completeMediaElement(mediaEl, undefined, { ...(resolvedOptions || {}), settings });
    }

    if (!findCompletionButton() && hasCourseraProgressUi() && !isCurrentSidebarItemCompleted()) {
      const waitForButtonMs = resolvedOptions && Number.isFinite(resolvedOptions.waitForButtonMs)
        ? Math.max(0, resolvedOptions.waitForButtonMs)
        : 800;
      const waitBtnDeadline = Date.now() + waitForButtonMs;
      while (Date.now() < waitBtnDeadline) {
        if (findCompletionButton() || isCurrentSidebarItemCompleted()) break;
        await waitCancellable(200);
      }
    }

    if (isCurrentSidebarItemCompleted()) {
      return {
        ok: true,
        itemType: resolvedType,
        status: 'already_completed',
        message: 'Item is already completed.'
      };
    }

    const btn = findCompletionButton();
    if (btn && !isBlockedControl(btn)) {
      scrollPageToBottom();
      if (typeof btn.scrollIntoView === 'function') {
        try {
          btn.scrollIntoView({ block: 'center' });
        } catch {
          // Ignore scrollIntoView errors in synthetic DOMs
        }
      }
      if (typeof btn.click === 'function') {
        btn.click();
      }
      const confirmLimit = resolvedOptions && Number.isFinite(resolvedOptions.confirmTimeoutMs)
        ? resolvedOptions.confirmTimeoutMs
        : 4500;
      const confirmDeadline = Date.now() + confirmLimit;
      while (Date.now() < confirmDeadline) {
        const flippedText = COMPLETED_BADGE_TEXT_RE.test(normalizeText(btn.textContent));
        const goneOrDisabled = btn.isConnected === false || !isVisibleNode(btn) || !isControlEnabled(btn);
        if (flippedText || goneOrDisabled || isCurrentSidebarItemCompleted()) {
          break;
        }
        await waitCancellable(250);
      }
      return {
        ok: true,
        itemType: resolvedType,
        status: 'completed',
        message: 'Marked item as completed.'
      };
    }

    scrollPageToBottom();
    const telemetryWaitMs = resolvedOptions && Number.isFinite(resolvedOptions.telemetryWaitMs)
      ? Math.max(0, resolvedOptions.telemetryWaitMs)
      : 1200;
    if (telemetryWaitMs > 0 && !isCurrentSidebarItemCompleted()) {
      const telemetryDeadline = Date.now() + telemetryWaitMs;
      while (Date.now() < telemetryDeadline) {
        if (isCurrentSidebarItemCompleted()) break;
        await waitCancellable(Math.min(200, Math.max(10, telemetryDeadline - Date.now())));
      }
    }

    const completedNow = isCurrentSidebarItemCompleted();
    return {
      ok: true,
      itemType: resolvedType,
      status: completedNow ? 'completed' : 'scrolled',
      message: completedNow
        ? 'Marked item as completed.'
        : 'Scrolled item (no Mark Complete button found).'
    };
  }

  function sendRuntimeMessageSafe(payload) {
    if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
      return Promise.resolve(null);
    }
    try {
      return Promise.resolve(chrome.runtime.sendMessage(payload)).catch(() => null);
    } catch {
      return Promise.resolve(null);
    }
  }

  async function reportFsmStep(report) {
    const res = await sendRuntimeMessageSafe({
      type: 'FSM_STEP_REPORT',
      report
    });
    if (res && res.session) {
      syncSessionModeFromSession(res.session);
    }
    return res;
  }

  function findQuizActionButton(textRegex, prioritySelectors = []) {
    if (typeof document === 'undefined') return null;
    const mainRoot = getMainContentRoot();
    const searchRoots = mainRoot && mainRoot !== document && mainRoot !== document.body
      ? [mainRoot, document.body || document]
      : [mainRoot || document];

    for (const root of searchRoots) {
      if (!root || typeof root.querySelectorAll !== 'function') continue;
      for (const sel of prioritySelectors) {
        const candidates = Array.from(root.querySelectorAll(sel));
        for (const el of candidates) {
          if (!isInsideExcludedChrome(el) && isControlEnabled(el)) {
            return el;
          }
        }
      }
    }

    for (const root of searchRoots) {
      if (!root || typeof root.querySelectorAll !== 'function') continue;
      const controls = Array.from(root.querySelectorAll('button, a, [role="button"]'));
      for (const el of controls) {
        if (isInsideExcludedChrome(el) || !isControlEnabled(el)) continue;
        const text = normalizeText(el.textContent);
        const aria = normalizeText(el.getAttribute ? el.getAttribute('aria-label') : '');
        if (textRegex.test(text) || textRegex.test(aria)) {
          return el;
        }
      }
    }
    return null;
  }

  function findHonorCodeCheckbox() {
    if (typeof document === 'undefined') return null;
    const mainRoot = getMainContentRoot();
    const searchRoots = mainRoot && mainRoot !== document && mainRoot !== document.body
      ? [mainRoot, document.body || document]
      : [mainRoot || document];

    for (const root of searchRoots) {
      if (!root || typeof root.querySelectorAll !== 'function') continue;
      const boxes = Array.from(root.querySelectorAll('input[type="checkbox"], [role="checkbox"]'));
      for (const box of boxes) {
        if (isInsideExcludedChrome(box)) continue;
        if (box.disabled === true || (box.hasAttribute && box.hasAttribute('disabled'))) continue;
        if (box.getAttribute && box.getAttribute('aria-disabled') === 'true') continue;
        const labelEl = box.closest ? box.closest('label') : null;
        if (!isVisibleNode(box) && (!labelEl || !isVisibleNode(labelEl))) continue;

        const aria = normalizeText(box.getAttribute ? box.getAttribute('aria-label') : '');
        const testId = normalizeText(box.getAttribute ? box.getAttribute('data-testid') : '');
        let labelledByText = '';
        const labelledBy = box.getAttribute ? box.getAttribute('aria-labelledby') : '';
        if (labelledBy && typeof document.getElementById === 'function') {
          const refEl = document.getElementById(labelledBy);
          if (refEl) labelledByText = normalizeText(refEl.textContent);
        }
        let forLabelText = '';
        if (!labelEl && box.id && typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
          const forLabel = root.querySelector(`label[for="${CSS.escape(box.id)}"]`);
          if (forLabel) forLabelText = normalizeText(forLabel.textContent);
        }
        const parentText = normalizeText(
          (labelEl && labelEl.textContent) ||
          forLabelText ||
          labelledByText ||
          (box.parentElement && box.parentElement.textContent) ||
          ''
        );
        if (/honor/i.test(testId) || HONOR_CODE_TEXT_RE.test(aria) || HONOR_CODE_TEXT_RE.test(parentText)) {
          return box;
        }
      }
    }
    return null;
  }

  function extractCleanWorkspaceText(root) {
    if (!root) return '';
    if (typeof root.cloneNode === 'function') {
      const clone = root.cloneNode(true);
      if (typeof clone.querySelectorAll === 'function') {
        clone
          .querySelectorAll('nav, aside, header, footer, [role="navigation"], [role="banner"], [role="contentinfo"], #cqs-auto-pill, #cqs-toast, #cqs-toast-root')
          .forEach((n) => n.remove());
        clone.querySelectorAll('[id]').forEach((n) => {
          if (typeof n.id === 'string' && n.id.startsWith('cqs-') && typeof n.remove === 'function') {
            n.remove();
          }
        });
      }
      return normalizeText(clone.textContent);
    }
    return normalizeText(root.textContent);
  }

  function evaluateQuizResult(rawText, options) {
    const normalized = normalizeText(rawText);
    const opts = options || {};
    const thresholdMatch = normalized.match(/(?:at\s+least|minimum(?:\s+grade)?|to\s+pass[^.%]*?)\s*(\d{1,3}(?:\.\d+)?)\s*%/i);
    const passingThreshold = thresholdMatch
      ? parseFloat(thresholdMatch[1])
      : (typeof opts.passingThreshold === 'number' && Number.isFinite(opts.passingThreshold) ? opts.passingThreshold : 75);

    let score = null;
    const explicitScoreMatch = normalized.match(/(?:your\s+grade|grade\s*received|highest\s+grade|score|grade)\s*:?\s*(\d{1,3}(?:\.\d+)?)\s*%/i);
    if (explicitScoreMatch) {
      score = parseFloat(explicitScoreMatch[1]);
    } else {
      const withoutThreshold = normalized.replace(/(?:to\s+pass[^.%]*|at\s+least\s*)\d{1,3}(?:\.\d+)?\s*%/gi, ' ');
      const pctMatch = withoutThreshold.match(/\b(\d{1,3}(?:\.\d+)?)\s*%/);
      if (pctMatch) {
        score = parseFloat(pctMatch[1]);
      }
    }

    const sidebarPassed = Boolean(opts.sidebarCompleted);
    const hasYouPassed = /\byou\s+passed\b/i.test(normalized);
    const hasCongrats = /\bcongratulations\b/i.test(normalized);
    const cleanedNegatives = normalized.replace(/\b(?:did\s+not|didn't|not|never)\s+passed\b/gi, '');
    const hasPassedWord = /\bpassed\b/i.test(cleanedNegatives);
    const scorePassed = score !== null && Number.isFinite(score) && score >= passingThreshold;
    const hasExplicitFail = /\b(?:you\s+did\s+not\s+pass|did\s+not\s+pass|not\s+passed|try\s+again\s+to\s+pass|you\s+failed|assignment\s+failed)\b/i.test(normalized);

    let passed = null;
    if (sidebarPassed || hasYouPassed || hasCongrats) {
      passed = true;
    } else if (hasExplicitFail) {
      passed = false;
    } else if (hasPassedWord || scorePassed) {
      passed = true;
    } else if (score !== null && Number.isFinite(score) && score < passingThreshold) {
      passed = false;
    }

    return { passed, score, passingThreshold };
  }

  function didQuizPass(rawText, options) {
    return evaluateQuizResult(rawText, options).passed === true;
  }

  function hasAttemptControlsVisible(root) {
    const roots = [];
    if (root && typeof root.querySelectorAll === 'function') roots.push(root);
    if (typeof document !== 'undefined' && document.body && document.body !== root && typeof document.body.querySelectorAll === 'function') {
      roots.push(document.body);
    }
    if (roots.length === 0) return false;
    if (findHonorCodeCheckbox()) return true;
    const submitBtn = findQuizActionButton(QUIZ_SUBMIT_TEXT_RE, [
      'button[data-testid="submit-button"]',
      'button[data-testid="quiz-submit-button"]'
    ]);
    if (submitBtn) return true;
    for (const r of roots) {
      const editors = Array.from(
        r.querySelectorAll('[contenteditable="true"], .ProseMirror, .ql-editor, [data-lexical-editor="true"], [data-slate-editor="true"]')
      );
      if (editors.some((el) => !isInsideExcludedChrome(el) && isControlEnabled(el))) {
        return true;
      }
    }
    return false;
  }

  function hasActiveAttemptInputsOrSubmit() {
    const extractors = window.CQS && window.CQS.extractors;
    if (extractors && typeof extractors.extractQuestions === 'function') {
      try {
        const qs = extractors.extractQuestions() || [];
        if (qs.length > 0) return true;
      } catch {
        // Ignore extractor errors during DOM transitions
      }
    }
    const root = getMainContentRoot() || (typeof document !== 'undefined' ? document.body : null);
    return hasAttemptControlsVisible(root);
  }

  function detectQuizPhase() {
    const loc = getEffectiveLocation();
    const pathname = loc.pathname || '';
    const href = loc.href || '';
    const isAttemptUrl = /\/attempt(?:\/|$|\?)/i.test(pathname) || /\/attempt(?:\/|$|\?)/i.test(href);
    const isFeedbackUrl = /\/(?:view-feedback|submission)(?:\/|$|\?)/i.test(pathname) || /\/(?:view-feedback|submission)(?:\/|$|\?)/i.test(href);

    const extractors = window.CQS && window.CQS.extractors;
    let questions = [];
    if (extractors && typeof extractors.extractQuestions === 'function') {
      try {
        questions = extractors.extractQuestions() || [];
      } catch {
        questions = [];
      }
    }
    if (questions.length > 0 && !isFeedbackUrl) {
      return { phase: 'attempt', questions };
    }

    const mainRoot = getMainContentRoot();
    const root = mainRoot || (typeof document !== 'undefined' ? (document.body || document) : null);
    if (!root || typeof root.querySelectorAll !== 'function') {
      return isAttemptUrl ? { phase: 'attempt', questions: [] } : { phase: 'unknown' };
    }

    if (!isFeedbackUrl && hasAttemptControlsVisible(root)) {
      return { phase: 'attempt', questions };
    }

    const searchRoots = typeof document !== 'undefined' && document.body && root !== document.body
      ? [root, document.body]
      : [root];
    const resultSelectors = '[data-testid*="quiz-result" i], [data-testid*="grade-banner" i], [data-testid*="attempt-summary" i], [data-testid*="feedback" i], .rc-AttemptSummary';
    const resultNodes = [];
    const headingNodes = [];
    for (const sr of searchRoots) {
      if (!sr || typeof sr.querySelectorAll !== 'function') continue;
      for (const el of Array.from(sr.querySelectorAll(resultSelectors))) {
        if (!isInsideExcludedChrome(el) && isVisibleNode(el) && !resultNodes.includes(el)) {
          resultNodes.push(el);
        }
      }
      for (const el of Array.from(sr.querySelectorAll('h1, h2, h3, [role="status"], [role="alert"], [data-testid*="grade" i]'))) {
        if (!isInsideExcludedChrome(el) && isVisibleNode(el) && !headingNodes.includes(el)) {
          headingNodes.push(el);
        }
      }
    }

    const resultTextFromNodes = normalizeText(resultNodes.map((n) => n.textContent).join(' '));
    const headingText = normalizeText(headingNodes.map((n) => n.textContent).join(' '));
    const rootWorkspaceText = extractCleanWorkspaceText(root);
    const bodyWorkspaceText = typeof document !== 'undefined' && document.body && root !== document.body
      ? extractCleanWorkspaceText(document.body)
      : '';
    const workspaceCloneText = [rootWorkspaceText, bodyWorkspaceText].filter(Boolean).join(' ').trim();
    const combinedResultText = [resultTextFromNodes, headingText, workspaceCloneText].filter(Boolean).join(' ').trim();

    const retryBtn = findQuizActionButton(QUIZ_RETRY_TEXT_RE, ['button[data-testid="retry-button"]', 'a[data-testid="retry-button"]']);
    const nextItemBtn = findNextItemButton();
    const hasScoreWithAction = /\b\d{1,3}(?:\.\d+)?%\b/.test(workspaceCloneText) && Boolean(retryBtn || nextItemBtn);
    const isResultMarkers =
      /(?:you\s+passed!?|congratulations|grade\s+received|your\s+grade|grade\s*:|view\s+feedback|ai\s+feedback|did\s+not\s+pass|try\s+again\s+to\s+pass|highest\s+grade|go\s+to\s+next\s+item)/i.test(combinedResultText);

    if (isFeedbackUrl || resultNodes.length > 0 || isResultMarkers || hasScoreWithAction) {
      const evalRes = evaluateQuizResult(combinedResultText, {
        sidebarCompleted: isCurrentSidebarItemCompleted()
      });
      return {
        phase: 'result',
        quizPassed: evalRes.passed,
        score: evalRes.score,
        passingThreshold: evalRes.passingThreshold,
        resultText: combinedResultText,
        retryBtn,
        nextItemBtn
      };
    }

    if (isAttemptUrl) {
      return { phase: 'attempt', questions };
    }

    const entryBtn = findQuizActionButton(QUIZ_ENTRY_TEXT_RE, [
      'button[data-testid="start-assignment-button"]',
      'button[data-testid="resume-assignment-button"]',
      'button[data-testid="start-quiz-button"]',
      'button[data-testid="resume-quiz-button"]',
      'a[data-testid*="start" i]',
      'a[data-testid*="resume" i]'
    ]);
    if (entryBtn) {
      return { phase: 'landing', entryBtn };
    }

    return { phase: 'unknown' };
  }

  function evaluateLocalConfidenceGate(answers, totalQuestions, settings) {
    if (!Number.isInteger(totalQuestions) || totalQuestions <= 0) {
      return { pass: false, avgConfidence: 0, reason: 'No quiz questions detected.' };
    }
    const list = Array.isArray(answers) ? answers : [];
    const seen = new Set();
    const scores = [];

    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!item || typeof item !== 'object') continue;
      const idxKey = typeof item.questionIndex === 'number' ? item.questionIndex : `pos_${i}`;
      if (seen.has(idxKey)) continue;
      seen.add(idxKey);

      if (item.confidence !== null && item.confidence !== undefined && typeof item.confidence === 'number' && Number.isFinite(item.confidence)) {
        scores.push(Math.min(1, Math.max(0, item.confidence)));
      }
    }

    const avgConfidence = scores.length > 0
      ? scores.reduce((sum, v) => sum + v, 0) / scores.length
      : null;
    const threshold = clampConfidenceVal(settings && settings.minConfidenceToSubmit);

    if (seen.size < totalQuestions) {
      return {
        pass: false,
        avgConfidence: avgConfidence === null ? 0 : avgConfidence,
        reason: `Only ${seen.size}/${totalQuestions} answers returned.`
      };
    }
    const lowScore = scores.find((v) => v < threshold);
    if (lowScore !== undefined) {
      return {
        pass: false,
        avgConfidence,
        reason: `Confidence ${lowScore.toFixed(2)} (avg ${avgConfidence.toFixed(2)}) < ${threshold.toFixed(2)}.`
      };
    }
    if (scores.length === 0) {
      return { pass: true, avgConfidence: null, reason: 'All questions answered (optional confidence omitted).' };
    }
    return { pass: true, avgConfidence, reason: 'Confidence gate passed.' };
  }

  function findSubmitConfirmModalButton() {
    if (typeof document === 'undefined') return null;
    const dialogs = Array.from(
      document.querySelectorAll('[role="dialog"], [aria-modal="true"], .rc-Modal, [data-testid*="confirm" i]')
    );
    for (const dlg of dialogs) {
      if (!isVisibleNode(dlg)) continue;
      const buttons = Array.from(dlg.querySelectorAll('button, [role="button"]'));
      for (const b of buttons) {
        if (!isControlEnabled(b)) continue;
        const txt = normalizeText(b.textContent);
        const aria = normalizeText(b.getAttribute ? b.getAttribute('aria-label') : '');
        if (/^(?:submit(?:\s+(?:assignment|quiz))?|confirm(?:\s+submit)?|yes,?\s*submit)$/i.test(txt) ||
            /^(?:submit(?:\s+(?:assignment|quiz))?|confirm(?:\s+submit)?|yes,?\s*submit)$/i.test(aria)) {
          return b;
        }
      }
    }
    return null;
  }

  function isSubmittingOrGradingUiVisible() {
    if (typeof document === 'undefined') return false;
    const root = getMainContentRoot() || document.body;
    if (!root || typeof root.querySelectorAll !== 'function') return false;

    const spinnerRoot = document.body || root;
    const spinners = Array.from(
      spinnerRoot.querySelectorAll('[role="progressbar"], .rc-Loading, [data-testid*="loading" i], [class*="Spinner" i], [class*="Skeleton" i]')
    );
    if (spinners.some((el) => !isInsideExcludedChrome(el) && isVisibleNode(el))) {
      return true;
    }

    const statusNodes = Array.from(
      document.querySelectorAll('[role="status"], [role="alert"], [role="dialog"], [data-testid*="submitting" i], [data-testid*="grading" i]')
    );
    for (const el of statusNodes) {
      if (isInsideExcludedChrome(el) || !isVisibleNode(el)) continue;
      if (typeof el.closest === 'function' && el.closest('[data-testid^="part-Submission_"], .rc-FormPartsQuestion')) continue;
      const txt = normalizeText(el.textContent);
      if (/\b(?:submitting|grading|evaluating|please\s+wait|processing|in\s+progress)\b/i.test(txt) && txt.length < 220) {
        return true;
      }
    }

    const headingStatusNodes = Array.from(
      root.querySelectorAll('h1, h2, p')
    );
    for (const el of headingStatusNodes) {
      if (isInsideExcludedChrome(el) || !isVisibleNode(el)) continue;
      if (typeof el.closest === 'function' && el.closest('[data-testid^="part-Submission_"], .rc-FormPartsQuestion')) continue;
      const txt = normalizeText(el.textContent);
      if (/^(?:submitting|grading|evaluating|please\s+wait|processing|submission\s+in\s+progress)(?:\s+(?:your\s+)?(?:quiz|assignment|submission|answer|work))?\.{0,3}$/i.test(txt)) {
        return true;
      }
    }
    return false;
  }

  function findTransientSubmitErrorBanner() {
    if (typeof document === 'undefined') return '';
    const root = getMainContentRoot() || document.body;
    const docAlerts = Array.from(
      document.querySelectorAll('[role="alert"], [data-testid*="error" i], [class*="Error" i]')
    );
    const rootStatuses = root && typeof root.querySelectorAll === 'function'
      ? Array.from(root.querySelectorAll('[role="status"]'))
      : [];
    const nodes = Array.from(new Set([...docAlerts, ...rootStatuses]));
    for (const el of nodes) {
      if (isInsideExcludedChrome(el) || !isVisibleNode(el)) continue;
      const txt = normalizeText(el.textContent);
      if (!txt || txt.length > 300) continue;
      if (/\b(?:something\s+went\s+wrong|failed\s+to\s+submit|network\s+error)\b/i.test(txt)) {
        return txt;
      }
    }
    return '';
  }

  function isConcreteEvaluationResultVisible() {
    if (typeof document === 'undefined') return false;
    if (isCurrentSidebarItemCompleted()) return true;
    const mainRoot = getMainContentRoot();
    const searchRoots = mainRoot && document.body && mainRoot !== document.body
      ? [mainRoot, document.body]
      : [mainRoot || document.body];
    const resultRe = /(?:your\s+grade|grade\s*:|you\s+passed|congratulations|view\s+feedback|ai\s+feedback|go\s+to\s+next\s+item|try\s+again|did\s+not\s+pass|highest\s+grade)/i;

    for (const root of searchRoots) {
      if (!root || typeof root.querySelectorAll !== 'function') continue;
      const resultMarkers = Array.from(
        root.querySelectorAll('[data-testid*="quiz-result" i], [data-testid*="grade" i], [data-testid*="feedback" i], [data-testid*="attempt-summary" i], .rc-AttemptSummary, h1, h2, h3, [role="status"]')
      );
      for (const el of resultMarkers) {
        if (isInsideExcludedChrome(el) || !isVisibleNode(el)) continue;
        const txt = normalizeText(el.textContent);
        if (resultRe.test(txt)) {
          return true;
        }
      }
      const cleanText = extractCleanWorkspaceText(root);
      if (/(?:you\s+passed|congratulations|your\s+grade|grade\s*:|view\s+feedback|ai\s+feedback|go\s+to\s+next\s+item|did\s+not\s+pass|highest\s+grade)/i.test(cleanText)) {
        return true;
      }
    }
    const retryBtn = findQuizActionButton(QUIZ_RETRY_TEXT_RE, ['button[data-testid="retry-button"]']);
    if (retryBtn) return true;
    const nextBtn = findNextItemButton();
    if (nextBtn) return true;
    return false;
  }

  async function waitForSubmissionEvaluation(timeoutMs = 90000, options = {}) {
    const startEpoch = sessionEpoch;
    const limit = Number.isFinite(timeoutMs) ? Math.max(0, timeoutMs) : 90000;
    const pollMs = options && Number.isFinite(options.pollMs) ? Math.max(50, options.pollMs) : 500;
    const initialLoc = getEffectiveLocation();
    const startedOnAttemptUrl = options && typeof options.startedOnAttemptUrl === 'boolean'
      ? options.startedOnAttemptUrl
      : (/\/attempt\b/i.test(initialLoc.href || '') || /\/attempt(?:\/|$|\?)/i.test(initialLoc.pathname || ''));
    const deadline = Date.now() + limit;
    let retriedSubmit = false;

    while (Date.now() <= deadline) {
      if (sessionEpoch !== startEpoch) {
        return { evaluated: false, error: 'Autopilot stopped during submission evaluation.' };
      }

      const errorBanner = findTransientSubmitErrorBanner();
      if (errorBanner) {
        if (!retriedSubmit) {
          retriedSubmit = true;
          renderAutoPill('Autopilot: Retrying submit...');
          await waitCancellable(2500);
          if (sessionEpoch !== startEpoch) {
            return { evaluated: false, error: 'Autopilot stopped during submit retry.' };
          }
          const retrySubmitBtn = findQuizActionButton(QUIZ_SUBMIT_TEXT_RE, [
            'button[data-testid="submit-button"]',
            'button[data-testid="quiz-submit-button"]'
          ]);
          if (retrySubmitBtn && typeof retrySubmitBtn.click === 'function') {
            retrySubmitBtn.click();
            await waitCancellable(400);
            const confirmBtn = findSubmitConfirmModalButton();
            if (confirmBtn && typeof confirmBtn.click === 'function') {
              confirmBtn.click();
            }
          }
          continue;
        }
        return { evaluated: false, error: errorBanner };
      }

      const loc = getEffectiveLocation();
      const onAttemptUrl = /\/attempt(?:\/|$|\?)/i.test(loc.pathname || '') || /\/attempt(?:\/|$|\?)/i.test(loc.href || '');
      const busy = isSubmittingOrGradingUiVisible() || isPageCurrentlyLoading();
      const hasResults = isConcreteEvaluationResultVisible();

      if (!busy) {
        if (startedOnAttemptUrl) {
          if (!onAttemptUrl || hasResults) {
            const phaseInfo = detectQuizPhase();
            if (phaseInfo.phase === 'result' || !onAttemptUrl || hasResults) {
              return { evaluated: true, phaseInfo };
            }
          }
        } else {
          const attemptInputsPresent = hasActiveAttemptInputsOrSubmit();
          if (!attemptInputsPresent && hasResults) {
            const phaseInfo = detectQuizPhase();
            if (phaseInfo.phase === 'result' || hasResults) {
              return { evaluated: true, phaseInfo };
            }
          }
        }
      }

      if (Date.now() >= deadline) break;
      await waitCancellable(pollMs);
    }

    return {
      evaluated: false,
      error: 'Timed out waiting for Coursera quiz/assignment evaluation to finish.'
    };
  }

  function scrapeRetryFeedbackContext() {
    if (typeof document === 'undefined') return '';
    const root = getMainContentRoot() || document;
    const feedbackEls = Array.from(
      root.querySelectorAll('[data-testid*="feedback"], .rc-QuestionFeedback, .rc-Feedback')
    ).filter((el) => !isInsideSidebarOrNav(el) && isVisibleNode(el));
    const joined = normalizeText(feedbackEls.map((el) => el.textContent).join(' | '));
    return joined.slice(0, 1200);
  }

  async function completeQuizInFullAutopilot(settings) {
    const startEpoch = sessionEpoch;
    await waitForPageNotLoading(12000);
    if (sessionEpoch !== startEpoch) {
      return { ok: false, itemType: 'quiz_or_assignment', status: 'paused', pauseImmediately: true, message: 'Autopilot cancelled.' };
    }

    const url = getEffectiveLocation().href;
    let phaseInfo = detectQuizPhase();

    if ((phaseInfo.phase === 'landing' || phaseInfo.phase === 'result') && isCurrentSidebarItemCompleted()) {
      return {
        ok: true,
        itemType: 'quiz_or_assignment',
        status: 'already_completed',
        message: 'Quiz/Assignment is already completed.'
      };
    }

    if (phaseInfo.phase === 'landing' && phaseInfo.entryBtn) {
      const fsmRes = await reportFsmStep({
        event: 'QUIZ_LANDING',
        itemType: 'quiz_or_assignment',
        url,
        hasEntryButton: true,
        details: formatStepDiagnostics(settings, 'quiz_or_assignment')
      });
      if (fsmRes && fsmRes.ok && (fsmRes.nextAction === 'PAUSE' || fsmRes.nextAction === 'STOP')) {
        const msg = (fsmRes.session && fsmRes.session.lastError) || 'Autopilot paused before entering quiz.';
        return { ok: false, itemType: 'quiz_or_assignment', status: 'paused', pauseImmediately: true, message: msg, error: msg };
      }

      quizAttemptEnteredAt = Date.now();
      renderAutoPill('Autopilot: Entering quiz...');
      if (typeof phaseInfo.entryBtn.click === 'function') {
        phaseInfo.entryBtn.click();
      }

      const mountDeadline = Date.now() + 10000;
      const extractorsForMount = window.CQS && window.CQS.extractors;
      while (Date.now() < mountDeadline) {
        await waitCancellable(200);
        if (sessionEpoch !== startEpoch) {
          return { ok: false, itemType: 'quiz_or_assignment', status: 'paused', pauseImmediately: true, message: 'Autopilot cancelled.' };
        }
        if (isPageCurrentlyLoading()) {
          await waitForPageNotLoading(Math.max(500, mountDeadline - Date.now()));
        }
        const entryStillVisible = Boolean(findQuizActionButton(QUIZ_ENTRY_TEXT_RE, [
          'button[data-testid="start-assignment-button"]',
          'button[data-testid="resume-assignment-button"]',
          'button[data-testid="start-quiz-button"]',
          'button[data-testid="resume-quiz-button"]'
        ]));
        let mountedQuestions = [];
        if (extractorsForMount && typeof extractorsForMount.extractQuestions === 'function') {
          try {
            mountedQuestions = extractorsForMount.extractQuestions() || [];
          } catch {
            mountedQuestions = [];
          }
        }
        phaseInfo = detectQuizPhase();
        if (!entryStillVisible && (mountedQuestions.length > 0 || phaseInfo.phase === 'attempt')) {
          if (mountedQuestions.length > 0 && (!Array.isArray(phaseInfo.questions) || phaseInfo.questions.length === 0)) {
            phaseInfo = { phase: 'attempt', questions: mountedQuestions };
          }
          break;
        }
      }

      if (phaseInfo.phase !== 'attempt') {
        return {
          ok: true,
          itemType: 'quiz_or_assignment',
          status: 'entering_quiz',
          skipNextClick: true,
          message: 'Entered quiz; waiting for questions to mount.'
        };
      }
    }

    if (phaseInfo.phase === 'attempt') {
      const extractors = window.CQS && window.CQS.extractors;
      const injectors = window.CQS && window.CQS.injectors;
      if (!extractors || !injectors) {
        const err = 'Extractor/Injector modules not loaded.';
        return { ok: false, itemType: 'quiz_or_assignment', status: 'paused', pauseImmediately: true, message: err, error: err };
      }

      let questions = Array.isArray(phaseInfo.questions) ? phaseInfo.questions : extractors.extractQuestions();
      if (questions.length === 0) {
        const qDeadline = Date.now() + 10000;
        while (Date.now() < qDeadline) {
          await waitForPageNotLoading(Math.max(400, qDeadline - Date.now()));
          if (sessionEpoch !== startEpoch) {
            return { ok: false, itemType: 'quiz_or_assignment', status: 'paused', pauseImmediately: true, message: 'Autopilot cancelled.' };
          }
          questions = extractors.extractQuestions() || [];
          if (questions.length > 0) break;
          await waitCancellable(250);
        }
      }

      if (questions.length === 0) {
        const noQMsg = 'Autopilot paused: No extractable quiz questions mounted on attempt page.';
        return { ok: false, itemType: 'quiz_or_assignment', status: 'paused', pauseImmediately: true, message: noQMsg, error: noQMsg };
      }

      const attemptStartedAt = quizAttemptEnteredAt || Date.now();
      quizAttemptEnteredAt = attemptStartedAt;
      const attemptFsm = await reportFsmStep({
        event: 'QUIZ_ATTEMPT',
        itemType: 'quiz_or_assignment',
        url: getEffectiveLocation().href,
        hasQuizQuestions: true,
        details: formatStepDiagnostics(settings, 'quiz_or_assignment')
      });
      if (attemptFsm && attemptFsm.ok && attemptFsm.nextAction === 'PAUSE') {
        const err = (attemptFsm.session && attemptFsm.session.lastError) || 'Autopilot paused by FSM.';
        return { ok: false, itemType: 'quiz_or_assignment', status: 'paused', pauseImmediately: true, message: err, error: err };
      }

      renderAutoPill(`Autopilot: Solving ${questions.length} question(s)...`);
      const payload = extractors.serializeForBackground(questions);
      const solveRes = await sendRuntimeMessageSafe({
        type: 'SOLVE_QUESTIONS',
        questions: payload
      });

      if (!solveRes || !solveRes.ok) {
        const errMsg = (solveRes && solveRes.error) || 'Failed to solve quiz questions.';
        await reportFsmStep({ event: 'ERROR', status: 'paused', itemType: 'quiz_or_assignment', url: getEffectiveLocation().href, error: errMsg, details: errMsg });
        return { ok: false, itemType: 'quiz_or_assignment', status: 'paused', pauseImmediately: true, fsmReported: true, message: errMsg, error: errMsg };
      }

      const applyRes = await injectors.applyAnswers(questions, solveRes.answers || [], {
        useCdpDrag: true,
        autoInsertDrafts: true
      });
      const draftCount = Array.isArray(applyRes.draftItems) ? applyRes.draftItems.length : 0;

      const solvedFsm = await reportFsmStep({
        event: 'QUIZ_SOLVED',
        itemType: 'quiz_or_assignment',
        url: getEffectiveLocation().href,
        answers: solveRes.answers || [],
        totalQuestions: questions.length,
        applied: applyRes.applied,
        skipped: applyRes.skipped,
        draftCount,
        details: formatStepDiagnostics(settings, 'quiz_or_assignment')
      });

      const localGate = evaluateLocalConfidenceGate(solveRes.answers || [], questions.length, settings);
      const allAppliedCleanly = applyRes.skipped === 0 && draftCount === 0 && applyRes.applied === questions.length;
      const fsmAllowed = !solvedFsm || !solvedFsm.ok || solvedFsm.nextAction === 'WAIT_DWELL_AND_SUBMIT';

      if (settings.autoSubmitQuizzes !== true || !allAppliedCleanly || !localGate.pass || !fsmAllowed) {
        const pauseMsg = !allAppliedCleanly
          ? 'Autopilot paused: manual review required for unfilled/draft items.'
          : (!localGate.pass ? `Autopilot paused: ${localGate.reason}` : 'Autopilot paused: manual review required before submitting.');
        notifyToast(pauseMsg, 'warning');
        return { ok: false, itemType: 'quiz_or_assignment', status: 'paused', pauseImmediately: true, message: pauseMsg, error: pauseMsg };
      }

      const minDwellMs = clampIntRange(settings.minQuizDwellSec, 0, 180, 25) * 1000;
      while (Date.now() - attemptStartedAt < minDwellMs) {
        if (sessionEpoch !== startEpoch) {
          return { ok: false, itemType: 'quiz_or_assignment', status: 'paused', pauseImmediately: true, message: 'Autopilot stopped during dwell wait.' };
        }
        const remSec = Math.ceil((minDwellMs - (Date.now() - attemptStartedAt)) / 1000);
        renderAutoPill(`Autopilot: Dwell check (${Math.max(1, remSec)}s)...`);
        await waitCancellable(Math.min(500, minDwellMs - (Date.now() - attemptStartedAt)));
      }

      if (sessionEpoch !== startEpoch) {
        return { ok: false, itemType: 'quiz_or_assignment', status: 'paused', pauseImmediately: true, message: 'Autopilot stopped.' };
      }

      const honorBox = findHonorCodeCheckbox();
      if (honorBox) {
        const isChecked = Boolean(honorBox.checked) || (honorBox.getAttribute && honorBox.getAttribute('aria-checked') === 'true');
        if (!isChecked) {
          const clickTarget = isVisibleNode(honorBox) ? honorBox : (honorBox.closest ? honorBox.closest('label') : honorBox);
          if (clickTarget && typeof clickTarget.click === 'function') {
            clickTarget.click();
            await waitCancellable(250);
          }
        }
      }

      const submitBtn = findQuizActionButton(QUIZ_SUBMIT_TEXT_RE, [
        'button[data-testid="submit-button"]',
        'button[data-testid="quiz-submit-button"]'
      ]);
      if (!submitBtn) {
        const err = 'Autopilot paused: Submit button not found or disabled.';
        return { ok: false, itemType: 'quiz_or_assignment', status: 'paused', pauseImmediately: true, message: err, error: err };
      }

      const preSubmitLoc = getEffectiveLocation();
      const startedOnAttemptUrl =
        /\/attempt\b/i.test(preSubmitLoc.href || '') ||
        /\/attempt(?:\/|$|\?)/i.test(preSubmitLoc.pathname || '');

      renderAutoPill('Autopilot: Submitting quiz...');
      if (typeof submitBtn.click === 'function') {
        submitBtn.click();
      }

      const modalDeadline = Date.now() + 3500;
      while (Date.now() < modalDeadline) {
        if (sessionEpoch !== startEpoch) {
          return { ok: false, itemType: 'quiz_or_assignment', status: 'paused', pauseImmediately: true, message: 'Autopilot stopped.' };
        }
        const confirmBtn = findSubmitConfirmModalButton();
        if (confirmBtn && typeof confirmBtn.click === 'function') {
          confirmBtn.click();
          await waitCancellable(350);
          break;
        }
        const curLoc = getEffectiveLocation();
        const leftAttemptUrl = startedOnAttemptUrl && !/\/attempt(?:\/|$|\?)/i.test(curLoc.pathname || '');
        if (leftAttemptUrl || isConcreteEvaluationResultVisible() || isSubmittingOrGradingUiVisible()) {
          break;
        }
        await waitCancellable(200);
      }

      await reportFsmStep({
        event: 'QUIZ_SUBMITTED',
        itemType: 'quiz_or_assignment',
        url: getEffectiveLocation().href,
        details: formatStepDiagnostics(settings, 'quiz_or_assignment')
      });
      quizAttemptEnteredAt = 0;

      renderAutoPill('Autopilot: Waiting for grading...');
      const evalRes = await waitForSubmissionEvaluation(90000, { startedOnAttemptUrl });
      if (!evalRes.evaluated) {
        const evalErr = evalRes.error || 'Submission evaluation did not complete.';
        await reportFsmStep({ event: 'ERROR', status: 'paused', itemType: 'quiz_or_assignment', url: getEffectiveLocation().href, error: evalErr, details: evalErr });
        return { ok: false, itemType: 'quiz_or_assignment', status: 'paused', pauseImmediately: true, fsmReported: true, message: evalErr, error: evalErr };
      }

      phaseInfo = evalRes.phaseInfo || detectQuizPhase();
      if (phaseInfo.phase !== 'result') {
        return {
          ok: true,
          itemType: 'quiz_or_assignment',
          status: 'submitted',
          message: 'Quiz submitted and evaluated by Full Autopilot.'
        };
      }
    }

    if (phaseInfo.phase === 'result' || phaseInfo.phase === 'results') {
      const sidebarCompletedNow = isCurrentSidebarItemCompleted();
      const passedResult = phaseInfo.quizPassed === true || didQuizPass(phaseInfo.resultText || '', { sidebarCompleted: sidebarCompletedNow });

      const resultFsm = await reportFsmStep({
        event: 'QUIZ_RESULT',
        itemType: 'quiz_or_assignment',
        url,
        quizPassed: passedResult ? true : phaseInfo.quizPassed,
        canRetry: Boolean(phaseInfo.retryBtn),
        details: formatStepDiagnostics(settings, 'quiz_or_assignment')
      });

      if (passedResult) {
        renderAutoPill('Autopilot: Quiz passed! Advancing...');
        notifyToast('Quiz passed! Advancing to next item...', 'success');
        const navRes = await findAndClickNextItem();
        return {
          ok: true,
          itemType: 'quiz_or_assignment',
          status: 'completed',
          ...(navRes && navRes.ok ? { advancedNext: true, navResult: navRes } : {}),
          message: 'Quiz passed.'
        };
      }

      const maxRetries = clampIntRange(settings.maxRetriesPerQuiz, 0, 3, 1);
      const localUsed = localRetriesByUrl[url] || 0;
      const shouldRetry = phaseInfo.retryBtn && (
        (resultFsm && resultFsm.ok && resultFsm.nextAction === 'CHECK_RESULT_OR_RETRY') ||
        ((!resultFsm || !resultFsm.ok) && localUsed < maxRetries)
      );

      if (shouldRetry) {
        localRetriesByUrl[url] = localUsed + 1;
        scrapeRetryFeedbackContext();
        quizAttemptEnteredAt = Date.now();
        renderAutoPill('Autopilot: Retrying quiz...');
        if (typeof phaseInfo.retryBtn.click === 'function') {
          phaseInfo.retryBtn.click();
        }
        await waitCancellable(600);
        await waitForPageNotLoading(8000);
        return {
          ok: true,
          itemType: 'quiz_or_assignment',
          status: 'retrying',
          skipNextClick: true,
          message: 'Retrying quiz attempt.'
        };
      }

      const isPracticeItem = /practice/i.test(getCurrentItemHeading()) || /practice/i.test(url);
      if (isPracticeItem && phaseInfo.quizPassed !== false) {
        return {
          ok: true,
          itemType: 'quiz_or_assignment',
          status: 'completed',
          message: 'Practice assignment evaluated; advancing.'
        };
      }

      const failMsg = 'Autopilot paused: quiz did not pass.';
      return { ok: false, itemType: 'quiz_or_assignment', status: 'paused', pauseImmediately: true, message: failMsg, error: failMsg };
    }

    const unknownMsg = 'Paused: Quiz page state unrecognized.';
    return { ok: false, itemType: 'quiz_or_assignment', status: 'paused', pauseImmediately: true, message: unknownMsg, error: unknownMsg };
  }

  function findVisibleInVideoQuizOverlays() {
    if (typeof document === 'undefined') return [];
    const root = getMainContentRoot() || document;
    const explicit = Array.from(root.querySelectorAll(IN_VIDEO_QUIZ_SELECTOR))
      .filter((el) => !isInsideSidebarOrNav(el) && isVisibleNode(el));
    if (explicit.length > 0) return explicit;

    if (!/\/lecture\//i.test(getEffectiveLocation().pathname)) {
      return [];
    }

    const dialogs = Array.from(root.querySelectorAll('[role="dialog"]')).filter((dlg) => {
      if (isInsideSidebarOrNav(dlg) || !isVisibleNode(dlg)) return false;
      const inputs = dlg.querySelectorAll('input[type="radio"], input[type="checkbox"]');
      return Array.from(inputs).some(isVisibleNode);
    });
    return dialogs;
  }

  async function processInVideoQuizOverlay(overlayEl) {
    if (!overlayEl || handledInVideoOverlays.has(overlayEl) || inVideoQuizSolving) return false;
    const settings = await readSettings();
    if (settings.autopilotMode !== 'full_autopilot') return false;

    const inputs = Array.from(overlayEl.querySelectorAll('input[type="radio"], input[type="checkbox"]'))
      .filter(isVisibleNode);
    if (inputs.length === 0) return false;

    inVideoQuizSolving = true;
    handledInVideoOverlays.add(overlayEl);
    try {
      const isMulti = inputs.some((el) => String(el.type || '').toLowerCase() === 'checkbox');
      const promptEl = overlayEl.querySelector('h1, h2, h3, h4, p, [data-testid*="prompt"], [class*="prompt"]');
      const promptText = normalizeText((promptEl && promptEl.textContent) || overlayEl.textContent || 'In-video quiz question');
      const options = inputs.map((input, idx) => {
        const label = input.closest ? input.closest('label') : null;
        const parentText = (label && label.textContent) || (input.parentElement && input.parentElement.textContent) || '';
        return normalizeText(parentText) || `Option ${idx + 1}`;
      });

      const solveRes = await sendRuntimeMessageSafe({
        type: 'SOLVE_QUESTIONS',
        questions: [{
          questionIndex: 0,
          type: isMulti ? 'multi_choice' : 'single_choice',
          prompt: promptText,
          options
        }]
      });

      if (!solveRes || !solveRes.ok || !Array.isArray(solveRes.answers) || solveRes.answers.length === 0) {
        return false;
      }

      const indices = Array.isArray(solveRes.answers[0].selectedIndices)
        ? solveRes.answers[0].selectedIndices
        : [];
      const injectors = window.CQS && window.CQS.injectors;
      for (const idx of indices) {
        const target = inputs[idx];
        if (!target) continue;
        if (injectors && typeof injectors.selectInput === 'function') {
          injectors.selectInput(target, true);
        } else if (typeof target.click === 'function') {
          target.click();
        }
      }

      await waitCancellable(250);
      const actionBtn = Array.from(overlayEl.querySelectorAll('button, [role="button"]')).find((btn) => {
        if (!isControlEnabled(btn)) return false;
        const txt = normalizeText(btn.textContent);
        return /^(?:submit|check|continue|resume|next)$/i.test(txt);
      });
      if (actionBtn && typeof actionBtn.click === 'function') {
        actionBtn.click();
        await waitCancellable(350);
      }

      const continueBtn = Array.from(overlayEl.querySelectorAll('button, [role="button"]')).find((btn) => {
        if (!isControlEnabled(btn)) return false;
        const txt = normalizeText(btn.textContent);
        return /^(?:continue|resume|play)$/i.test(txt);
      });
      if (continueBtn && typeof continueBtn.click === 'function') {
        continueBtn.click();
      }

      const video = findPlayableMedia('video');
      if (video && video.paused && typeof video.play === 'function') {
        try {
          const p = video.play();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch {
          // Ignore resume playback failures
        }
      }
      return true;
    } finally {
      inVideoQuizSolving = false;
    }
  }

  function detachInVideoQuizObserver() {
    if (inVideoQuizObserver && typeof inVideoQuizObserver.disconnect === 'function') {
      inVideoQuizObserver.disconnect();
    }
    inVideoQuizObserver = null;
    inVideoQuizSolving = false;
  }

  function attachInVideoQuizObserver() {
    detachInVideoQuizObserver();
    if (typeof MutationObserver !== 'function' || typeof document === 'undefined') return;
    const target = getMainContentRoot() || document.body || document.documentElement;
    if (!target) return;

    const scanOverlays = () => {
      if (!autoAdvanceRunning || inVideoQuizSolving) return;
      const overlays = findVisibleInVideoQuizOverlays();
      for (const overlay of overlays) {
        if (!handledInVideoOverlays.has(overlay)) {
          void processInVideoQuizOverlay(overlay);
          break;
        }
      }
    };

    inVideoQuizObserver = new MutationObserver(() => {
      scanOverlays();
    });
    inVideoQuizObserver.observe(target, { childList: true, subtree: true, attributes: true });
    scanOverlays();
  }

  /**
   * Classify the active page and execute the appropriate completion flow.
   */
  async function completeCurrentItem(options) {
    await waitForPageNotLoading(12000);
    const classification = detectCurrentCourseItem();
    const itemType = classification.itemType;
    const settings = await readSettings(options);

    if (itemType === 'external_app') {
      if (settings.autopilotMode === 'full_autopilot' && settings.automateLabsAndLti === true) {
        if (isCurrentSidebarItemCompleted()) {
          return { ok: true, itemType, status: 'already_completed', message: 'External Launch App is already completed.' };
        }
        return await runComputerUseFallback(itemType, settings, { clickLaunchButton: true });
      }
      const msg = 'External Launch App detected — open manually or enable Labs & LTI Autopilot.';
      return { ok: false, itemType, status: 'paused', message: msg, error: msg };
    }
    if (itemType === 'quiz_or_assignment') {
      if (settings.autopilotMode === 'full_autopilot') {
        return await completeQuizInFullAutopilot(settings);
      }
      const msg = 'Paused: Quiz or Assignment detected. Use Solve This Quiz (Ctrl+Shift+S).';
      return { ok: false, itemType, status: 'paused', message: msg, error: msg };
    }
    if (itemType === 'peer_assignment') {
      if (isCurrentSidebarItemCompleted()) {
        return { ok: true, itemType, status: 'already_completed', message: 'Peer-Graded Assignment is already completed.' };
      }
      if (settings.autopilotMode === 'full_autopilot' && settings.automatePeerAssignments === true) {
        const peerAgent = window.CQS && window.CQS.peerAgent;
        if (!peerAgent || typeof peerAgent.run !== 'function') {
          const err = 'Peer Agent module not loaded.';
          return { ok: false, itemType, status: 'paused', pauseImmediately: true, message: err, error: err };
        }
        const res = await peerAgent.run({ mode: 'auto', autoSubmit: true });
        await reportFsmStep({
          event: res && res.ok ? 'PEER_COMPLETED' : 'ERROR',
          itemType,
          url: getEffectiveLocation().href,
          status: res && res.status,
          details: formatStepDiagnostics(settings, itemType),
          error: res && !res.ok ? (res.error || res.message) : undefined
        });
        if (!res || !res.ok) {
          const msg = (res && (res.message || res.error)) || 'Paused: Peer-Graded Assignment could not be completed automatically.';
          return {
            ...(res || {}),
            ok: false,
            itemType,
            status: 'paused',
            pauseImmediately: true,
            fsmReported: true,
            message: msg,
            error: (res && res.error) || msg
          };
        }
        return {
          ...res,
          ok: true,
          itemType,
          status: res.status || 'completed',
          message: res.message || 'Peer-Graded Assignment completed.'
        };
      }
      const msg = 'Paused: Peer-Graded Assignment detected. Review and submit manually.';
      return { ok: false, itemType, status: 'paused', message: msg, error: msg };
    }
    if (itemType === 'coach_dialogue') {
      if (isCurrentSidebarItemCompleted()) {
        return { ok: true, itemType, status: 'already_completed', message: 'Coach dialogue is already completed.' };
      }
      const dialogueAgent = window.CQS && window.CQS.dialogueAgent;
      if (settings.autopilotMode === 'full_autopilot' && settings.automateCoachDialogues === true) {
        if (!dialogueAgent || typeof dialogueAgent.run !== 'function') {
          const err = 'Dialogue Agent module not loaded.';
          return { ok: false, itemType, status: 'paused', pauseImmediately: true, message: err, error: err };
        }
        const res = await dialogueAgent.run({ itemType: 'coach_dialogue', autoSend: true, maxTurns: 12 });
        const errText = res && !res.ok ? (res.error || res.message || 'Coach dialogue paused.') : '';
        await reportFsmStep({
          event: res && res.ok ? 'DIALOGUE_COMPLETED' : 'ERROR',
          itemType,
          url: getEffectiveLocation().href,
          status: res && res.ok ? res.status : 'paused',
          details: res && !res.ok ? errText : formatStepDiagnostics(settings, itemType),
          error: res && !res.ok ? errText : undefined
        });
        if (!res || !res.ok) {
          const msg = (res && (res.message || res.error)) || 'Coach dialogue paused.';
          return {
            ...(res || {}),
            ok: false,
            itemType,
            status: 'paused',
            pauseImmediately: true,
            fsmReported: true,
            message: msg,
            error: (res && res.error) || msg
          };
        }
        return {
          ...res,
          ok: true,
          itemType,
          status: res.status || 'completed',
          message: res.message || 'Coach dialogue completed.'
        };
      }
      if (options && options.fromAutoAdvance) {
        const msg = settings.automateCoachDialogues
          ? 'Coach dialogue requires Co-Pilot review.'
          : 'Coach dialogue automation is disabled in Settings.';
        return {
          ok: false,
          itemType,
          status: settings.automateCoachDialogues ? 'paused' : 'disabled_by_setting',
          message: msg,
          error: msg
        };
      }
      const btn = findCompletionButton();
      if (btn && !isBlockedControl(btn)) {
        if (typeof btn.click === 'function') {
          btn.click();
        }
        await waitCancellable(400);
        return { ok: true, itemType, status: 'completed', message: 'Marked coach dialogue as completed.' };
      }
      if (dialogueAgent && typeof dialogueAgent.run === 'function') {
        const res = await dialogueAgent.run({ itemType: 'coach_dialogue', autoSend: false });
        const ok = Boolean(res && res.ok);
        const msg = (res && (res.message || res.error)) || (ok ? 'Drafted coach dialogue reply. Review and send manually.' : 'Paused: Coach Dialogue detected.');
        return {
          ...(res || {}),
          ok,
          itemType,
          status: (res && res.status) || (ok ? 'drafted' : 'paused'),
          message: msg,
          ...(!ok ? { error: (res && res.error) || msg } : {})
        };
      }
      const msg = 'Paused: Coach Dialogue detected. Review and reply manually.';
      return { ok: false, itemType, status: 'paused', message: msg, error: msg };
    }
    if (itemType === 'discussion') {
      if (isCurrentSidebarItemCompleted()) {
        return { ok: true, itemType, status: 'already_completed', message: 'Discussion is already completed.' };
      }
      const dialogueAgent = window.CQS && window.CQS.dialogueAgent;
      if (settings.autopilotMode === 'full_autopilot' && settings.automateDiscussions === true) {
        if (!dialogueAgent || typeof dialogueAgent.run !== 'function') {
          const err = 'Dialogue Agent module not loaded.';
          return { ok: false, itemType, status: 'paused', pauseImmediately: true, message: err, error: err };
        }
        const res = await dialogueAgent.run({ itemType: 'discussion', autoPost: true });
        const errText = res && !res.ok ? (res.error || res.message || 'Discussion paused.') : '';
        await reportFsmStep({
          event: res && res.ok ? 'DISCUSSION_COMPLETED' : 'ERROR',
          itemType,
          url: getEffectiveLocation().href,
          status: res && res.ok ? res.status : 'paused',
          details: res && !res.ok ? errText : formatStepDiagnostics(settings, itemType),
          error: res && !res.ok ? errText : undefined
        });
        if (!res || !res.ok) {
          const msg = (res && (res.message || res.error)) || 'Discussion paused.';
          return {
            ...(res || {}),
            ok: false,
            itemType,
            status: 'paused',
            pauseImmediately: true,
            fsmReported: true,
            message: msg,
            error: (res && res.error) || msg
          };
        }
        return {
          ...res,
          ok: true,
          itemType,
          status: res.status || 'completed',
          message: res.message || 'Discussion completed.'
        };
      }
      const mainRoot = getMainContentRoot();
      const mainCompleteBtn = mainRoot ? findEnabledCompletionInRoot(mainRoot) : findCompletionButton();
      if (mainCompleteBtn && !isBlockedControl(mainCompleteBtn)) {
        if (typeof mainCompleteBtn.click === 'function') {
          mainCompleteBtn.click();
        }
        await waitCancellable(400);
        return { ok: true, itemType, status: 'completed', message: 'Marked discussion as completed.' };
      }
      if (options && options.fromAutoAdvance) {
        const msg = settings.automateDiscussions
          ? 'Discussion requires a post — review before posting.'
          : 'Discussion automation is disabled in Settings.';
        return {
          ok: false,
          itemType,
          status: settings.automateDiscussions ? 'paused' : 'disabled_by_setting',
          message: msg,
          error: msg
        };
      }
      if (dialogueAgent && typeof dialogueAgent.run === 'function') {
        const res = await dialogueAgent.run({ itemType: 'discussion', autoPost: false });
        const ok = Boolean(res && res.ok);
        const msg = (res && (res.message || res.error)) || (ok ? 'Drafted discussion reply. Review and post manually.' : 'Paused: Discussion prompt detected.');
        return {
          ...(res || {}),
          ok,
          itemType,
          status: (res && res.status) || (ok ? 'drafted' : 'paused'),
          message: msg,
          ...(!ok ? { error: (res && res.error) || msg } : {})
        };
      }
      const msg = 'Paused: Discussion prompt detected. Draft and post manually.';
      return { ok: false, itemType, status: 'paused', message: msg, error: msg };
    }
    if (itemType === 'code_lab') {
      if (isCurrentSidebarItemCompleted()) {
        return { ok: true, itemType, status: 'already_completed', message: 'Code lab is already completed.' };
      }
      const embeddedInfo = findEmbeddedCodeEditorInMain();
      if (!embeddedInfo.editorEl) {
        if (settings.autopilotMode === 'full_autopilot' && settings.automateLabsAndLti === true) {
          return await runExternalLabTrigger(settings);
        }
        const msg = 'Paused: Code Lab / Notebook detected. Complete manually.';
        return { ok: false, itemType, status: 'paused', message: msg, error: msg };
      }
      if (settings.autopilotMode === 'full_autopilot') {
        const loopRes = await runEmbeddedCodeLoop({
          settings,
          autoSubmit: Boolean(settings.autoSubmitQuizzes),
          maxRetries: 3
        });
        await reportFsmStep({
          event: loopRes && loopRes.ok && loopRes.status === 'submitted' ? 'CODE_COMPLETED' : 'ERROR',
          itemType,
          url: getEffectiveLocation().href,
          status: loopRes && loopRes.ok && loopRes.status === 'submitted' ? loopRes.status : 'paused',
          passed: Boolean(loopRes && loopRes.passed),
          details: loopRes && !loopRes.ok ? (loopRes.error || loopRes.message || 'Embedded code loop failed.') : formatStepDiagnostics(settings, itemType),
          error: loopRes && !loopRes.ok ? (loopRes.error || loopRes.message) : undefined
        });
        if (!loopRes || !loopRes.ok) {
          const errMsg = (loopRes && (loopRes.error || loopRes.message)) || 'Embedded code loop failed.';
          return {
            ...(loopRes || {}),
            ok: false,
            itemType,
            status: 'paused',
            pauseImmediately: true,
            fsmReported: true,
            message: errMsg,
            error: errMsg
          };
        }
        if (loopRes.status === 'submitted') {
          return {
            ...loopRes,
            ok: true,
            itemType,
            status: 'completed',
            message: loopRes.message || 'Embedded code assignment submitted.'
          };
        }
        const pauseMsg = loopRes.passed
          ? 'Code passed tests; manual submit required before advancing.'
          : 'Code drafted after self-debug attempts; review and submit manually.';
        return {
          ...loopRes,
          ok: false,
          itemType,
          status: 'paused',
          pauseImmediately: true,
          message: pauseMsg,
          error: pauseMsg
        };
      }
      if (options && options.fromAutoAdvance) {
        const msg = 'Paused: Code Lab requires Co-Pilot review.';
        return { ok: false, itemType, status: 'paused', message: msg, error: msg };
      }
      const loopRes = await runEmbeddedCodeLoop({
        settings,
        autoSubmit: false,
        maxRetries: 3
      });
      return {
        ...loopRes,
        itemType
      };
    }
    if (itemType === 'unsupported') {
      const msg = 'Paused: No completable video, audio, reading, or plugin item detected on this page.';
      return { ok: false, itemType, status: 'paused', message: msg, error: msg };
    }

    if (itemType === 'video' || itemType === 'audio') {
      if (!settings.automateVideosAudio) {
        const msg = 'Video/Audio automation is disabled in Settings.';
        return { ok: false, itemType, status: 'disabled_by_setting', message: msg, error: msg };
      }

      if (isCurrentSidebarItemCompleted()) {
        return {
          ok: true,
          itemType,
          status: 'already_completed',
          message: `${itemType === 'audio' ? 'Audio' : 'Video'} is already completed.`
        };
      }

      const waitMs = options && Number.isFinite(options.mediaWaitMs) ? options.mediaWaitMs : 10000;
      const readyMedia = await waitForPlayableMedia(itemType, waitMs, { prevSrc: lastCompletedMediaSrc });
      const primaryMedia = readyMedia || findPlayableMedia(itemType);

      if (!primaryMedia) {
        const msg = 'No playable video or audio element found on this page.';
        return { ok: false, itemType, status: 'failed', message: msg, error: msg };
      }

      if (!isMediaMetadataReady(primaryMedia)) {
        const msg = 'Media metadata not loaded yet. Press play once and retry.';
        return { ok: false, itemType, status: 'failed', message: msg, error: msg };
      }

      const mediaRes = await completeMediaElement(primaryMedia, itemType, { settings });
      if (!mediaRes.ok) {
        const msg = mediaRes.message || mediaRes.error || 'Failed to complete media item.';
        return { ok: false, itemType, status: 'failed', message: msg, error: msg };
      }

      return {
        ok: true,
        itemType,
        status: mediaRes.status || 'completed',
        message: mediaRes.message
      };
    }

    if (itemType === 'reading') {
      if (!settings.automateReadings) {
        const msg = 'Reading automation is disabled in Settings.';
        return { ok: false, itemType, status: 'disabled_by_setting', message: msg, error: msg };
      }
      return await completeReadingOrSupplement('reading', { settings });
    }

    if (itemType === 'ungraded_plugin') {
      if (!settings.automateUngradedPlugins) {
        const msg = 'Ungraded Plugin/Dialogue automation is disabled in Settings.';
        return { ok: false, itemType, status: 'disabled_by_setting', message: msg, error: msg };
      }
      return await completeReadingOrSupplement('ungraded_plugin', { settings });
    }

    const fallbackMsg = 'Unsupported page type.';
    return { ok: false, itemType: 'unsupported', status: 'paused', message: fallbackMsg, error: fallbackMsg };
  }

  function removeAutoPill() {
    if (typeof document === 'undefined') return;
    const existing = document.getElementById('cqs-auto-pill');
    if (existing && typeof existing.remove === 'function') {
      existing.remove();
    } else if (existing && existing.parentNode) {
      existing.parentNode.removeChild(existing);
    }
  }

  function renderAutoPill(statusText) {
    if (typeof document === 'undefined' || !document.body) return;

    let pill = document.getElementById('cqs-auto-pill');
    if (!pill) {
      pill = document.createElement('div');
      pill.id = 'cqs-auto-pill';
      pill.style.cssText = [
        'position:fixed',
        'bottom:84px',
        'right:24px',
        'z-index:2147483647',
        'display:flex',
        'align-items:center',
        'gap:10px',
        'padding:10px 14px',
        'border-radius:999px',
        'background:rgba(15,23,42,0.92)',
        'color:#f8fafc',
        'border:1px solid rgba(255,255,255,0.16)',
        'box-shadow:0 12px 32px rgba(0,0,0,0.45)',
        'backdrop-filter:blur(12px)',
        'font-family:Inter,-apple-system,system-ui,sans-serif',
        'font-size:12px',
        'font-weight:600'
      ].join(';');

      const label = document.createElement('span');
      label.id = 'cqs-auto-pill-status';
      label.textContent = statusText || 'Auto-Advance: Running...';

      const stopBtn = document.createElement('button');
      stopBtn.id = 'cqs-auto-pill-stop';
      stopBtn.type = 'button';
      stopBtn.textContent = 'Stop';
      stopBtn.style.cssText = [
        'border:1px solid rgba(248,113,113,0.45)',
        'background:rgba(220,38,38,0.22)',
        'color:#fecaca',
        'border-radius:999px',
        'padding:4px 10px',
        'font-size:11px',
        'font-weight:700',
        'cursor:pointer'
      ].join(';');

      stopBtn.addEventListener('click', () => {
        void stopAutoAdvance('Stopped by user.');
      });

      pill.appendChild(label);
      pill.appendChild(stopBtn);
      document.body.appendChild(pill);
    } else {
      const label = document.getElementById('cqs-auto-pill-status');
      if (label) {
        label.textContent = statusText || 'Auto-Advance: Running...';
      }
    }
  }

  function findNextItemButton() {
    if (typeof document === 'undefined') return null;

    const mainRoot = getMainContentRoot();
    const searchRoots = mainRoot && mainRoot !== document && mainRoot !== document.body
      ? [mainRoot, document]
      : [mainRoot || document];

    const prioritySelectors = [
      'button[data-testid="next-item-button"]',
      'a[data-testid="next-item-link"]',
      'a[data-testid="next-item-button"]',
      'button[data-testid="go-to-next-item"]',
      'a[data-testid="go-to-next-item"]',
      'button[data-testid="next-module-button"]',
      'a[data-testid="next-module-button"]'
    ];

    for (const root of searchRoots) {
      if (!root || typeof root.querySelectorAll !== 'function') continue;
      for (const sel of prioritySelectors) {
        const candidates = Array.from(root.querySelectorAll(sel));
        for (const el of candidates) {
          if (!isInsideSidebarOrNav(el) && isControlEnabled(el) && !isBlockedControl(el)) {
            return el;
          }
        }
      }
    }

    let fallbackMatch = null;
    const curType = detectCurrentCourseItem().itemType;
    for (const root of searchRoots) {
      if (!root || typeof root.querySelectorAll !== 'function') continue;
      const controls = Array.from(root.querySelectorAll('button, a, [role="button"]'));
      for (const el of controls) {
        if (isInsideSidebarOrNav(el) || !isControlEnabled(el) || isBlockedControl(el)) continue;
        const text = normalizeText(el.textContent);
        const aria = normalizeText(el.getAttribute ? el.getAttribute('aria-label') : '');
        const testId = normalizeText(el.getAttribute ? el.getAttribute('data-testid') : '');
        if (/^(?:back|previous|prev|continue\s+(?:attempt|dialogue))$/i.test(text)) continue;

        if (GO_TO_NEXT_ITEM_RE.test(text) || GO_TO_NEXT_ITEM_RE.test(aria) || /(?:next-item|go-to-next)/i.test(testId)) {
          return el;
        }

        if (!fallbackMatch) {
          const matchedText = NEXT_ITEM_TEXT_RE.test(text) ? text : (NEXT_ITEM_TEXT_RE.test(aria) ? aria : '');
          if (!matchedText) continue;
          if (/^continue/i.test(matchedText)) {
            const inNavBar = Boolean(
              typeof el.closest === 'function' &&
              el.closest('[data-testid*="next" i], [class*="next" i], [class*="footer" i], [class*="navigation" i]')
            );
            if (!inNavBar && (curType === 'quiz_or_assignment' || curType === 'coach_dialogue')) {
              continue;
            }
          }
          fallbackMatch = el;
        }
      }
      if (fallbackMatch) return fallbackMatch;
    }

    return fallbackMatch;
  }

  function clickNextItem(nextBtn) {
    const btn = nextBtn || findNextItemButton();
    if (!btn || isBlockedControl(btn) || !isControlEnabled(btn)) {
      return false;
    }
    if (typeof btn.scrollIntoView === 'function') {
      try {
        btn.scrollIntoView({ block: 'center' });
      } catch {
        // Ignore scrollIntoView errors in synthetic DOMs
      }
    }
    if (typeof btn.click === 'function') {
      btn.click();
    }
    return true;
  }

  function findNextCollapsedSidebarModuleAfter(activeLink) {
    if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return null;
    const sidebarRoots = Array.from(
      document.querySelectorAll('nav, aside, [role="navigation"], [data-testid*="sidebar" i], [data-testid*="outline" i], [class*="ItemList" i], [class*="Sidebar" i]')
    );
    const seen = new Set();
    for (const root of sidebarRoots) {
      const toggles = Array.from(root.querySelectorAll('button[aria-expanded="false"]'));
      for (const btn of toggles) {
        if (seen.has(btn) || !isControlEnabled(btn)) continue;
        seen.add(btn);
        if (activeLink && typeof activeLink.compareDocumentPosition === 'function' && typeof Node !== 'undefined') {
          const pos = activeLink.compareDocumentPosition(btn);
          if (!(pos & Node.DOCUMENT_POSITION_FOLLOWING)) {
            continue;
          }
        }
        return btn;
      }
    }
    return null;
  }

  async function findAndClickNextItem() {
    const nextBtn = findNextItemButton();
    if (nextBtn && !isBlockedControl(nextBtn)) {
      if (clickNextItem(nextBtn)) {
        return { ok: true, method: 'button' };
      }
    }

    const active = findActiveSidebarEntry();
    if (active && Array.isArray(active.links) && active.links.length > 0) {
      if (active.index >= 0 && active.index + 1 < active.links.length) {
        const nextLink = active.links[active.index + 1];
        if (nextLink && typeof nextLink.click === 'function') {
          if (typeof nextLink.scrollIntoView === 'function') {
            try {
              nextLink.scrollIntoView({ block: 'center' });
            } catch {
              // Ignore scroll errors in synthetic DOMs
            }
          }
          nextLink.click();
          return { ok: true, method: 'sidebar' };
        }
      }

      if (active.index === active.links.length - 1) {
        const nextModuleToggle = findNextCollapsedSidebarModuleAfter(active.link);
        if (nextModuleToggle && typeof nextModuleToggle.click === 'function') {
          nextModuleToggle.click();
          await waitCancellable(600);
          const refreshedLinks = getSidebarItemLinks();
          const refreshedActive = findActiveSidebarEntry();
          let nextLink = null;
          if (refreshedActive && refreshedActive.index >= 0 && refreshedActive.index + 1 < refreshedActive.links.length) {
            nextLink = refreshedActive.links[refreshedActive.index + 1];
          } else if (refreshedLinks.length > active.links.length) {
            nextLink = refreshedLinks[active.links.length];
          }
          if (nextLink && typeof nextLink.click === 'function') {
            nextLink.click();
            return { ok: true, method: 'sidebar_module_expand' };
          }
        }
      }
    }

    return { ok: false, endOfCourse: true };
  }

  function hasRouteOrHeadingChanged(navSnapshot) {
    if (!navSnapshot) return true;
    const currentHref = getEffectiveLocation().href;
    if (navSnapshot.prevUrl && currentHref && currentHref !== navSnapshot.prevUrl) {
      return true;
    }
    const currentHeading = getCurrentItemHeading();
    if (navSnapshot.prevTitle && currentHeading && currentHeading !== navSnapshot.prevTitle) {
      return true;
    }
    return false;
  }

  function hasVisibleComposerInMain() {
    if (typeof document === 'undefined') return false;
    const root = getMainContentRoot() || document;
    if (!root || typeof root.querySelectorAll !== 'function') return false;
    const candidates = Array.from(
      root.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"], input[type="text"]')
    );
    return candidates.some((el) => !isInsideSidebarOrNav(el) && isControlEnabled(el));
  }

  function isViewContentReadyForSnapshot(navSnapshot, itemType) {
    if (itemType === 'video' || itemType === 'audio') {
      const mediaEl = findPlayableMedia(itemType);
      return isMediaMetadataReady(mediaEl);
    }
    if (itemType === 'reading' || itemType === 'ungraded_plugin') {
      const prevTitle = navSnapshot && navSnapshot.prevTitle ? navSnapshot.prevTitle : '';
      const headingChanged = !prevTitle || (Boolean(getCurrentItemHeading()) && getCurrentItemHeading() !== prevTitle);
      const hasCompletionState = Boolean(findCompletionButton()) || isItemCompleted();
      return headingChanged && hasCompletionState;
    }
    if (itemType === 'coach_dialogue' || itemType === 'discussion') {
      const prevTitle = navSnapshot && navSnapshot.prevTitle ? navSnapshot.prevTitle : '';
      const currentTitle = getCurrentItemHeading();
      const headingChanged = !prevTitle || !currentTitle || currentTitle !== prevTitle;
      const hasUiReady = hasVisibleComposerInMain() || Boolean(findCompletionButton()) || isItemCompleted();
      return headingChanged && hasUiReady;
    }
    return false;
  }

  async function waitForNextViewMounted(navSnapshot, maxWaitMs = 6500) {
    const startEpoch = sessionEpoch;
    const startedWhileRunning = autoAdvanceRunning;
    const timeoutMs = Number.isFinite(maxWaitMs) ? Math.max(0, maxWaitMs) : 6500;
    const deadline = Date.now() + timeoutMs;

    // Step 1: Wait until URL or main heading changes
    while (!hasRouteOrHeadingChanged(navSnapshot)) {
      if (Date.now() >= deadline) {
        return false;
      }
      await waitCancellable(250);
      if (sessionEpoch !== startEpoch || (startedWhileRunning && !autoAdvanceRunning)) {
        return false;
      }
    }

    // Step 2: Wait past loading spinner and poll until the new item's content is genuinely ready
    await waitForPageNotLoading(Math.max(500, deadline - Date.now()));
    if (sessionEpoch !== startEpoch || (startedWhileRunning && !autoAdvanceRunning)) {
      return false;
    }

    while (true) {
      if (sessionEpoch !== startEpoch || (startedWhileRunning && !autoAdvanceRunning)) {
        return false;
      }

      if (isPageCurrentlyLoading()) {
        if (Date.now() >= deadline) {
          return true;
        }
        await waitCancellable(250);
        continue;
      }

      const itemType = detectCurrentCourseItem().itemType;
      if (itemType === 'quiz_or_assignment' || itemType === 'peer_assignment' || itemType === 'code_lab' || itemType === 'external_app') {
        await waitCancellable(500);
        if (sessionEpoch !== startEpoch || (startedWhileRunning && !autoAdvanceRunning)) {
          return false;
        }
        return true;
      }

      if (isViewContentReadyForSnapshot(navSnapshot, itemType)) {
        if (
          itemType === 'reading' ||
          itemType === 'ungraded_plugin' ||
          itemType === 'coach_dialogue' ||
          itemType === 'discussion'
        ) {
          await waitCancellable(600);
          if (sessionEpoch !== startEpoch || (startedWhileRunning && !autoAdvanceRunning)) {
            return false;
          }
        }
        return true;
      }

      if (Date.now() >= deadline) {
        return true;
      }

      await waitCancellable(250);
    }
  }

  function isTargetViewReady() {
    if (typeof document === 'undefined') return false;
    if (isPageCurrentlyLoading()) return false;
    if (findPlayableMedia()) return true;
    if (findCompletionButton()) return true;
    if (isItemCompleted()) return true;
    if (findVisibleElements(LAB_IFRAME_SELECTOR).length > 0) return true;
    if (hasVisibleComposerInMain()) return true;
    if (findQuizActionButton(START_DIALOGUE_TEXT_RE)) return true;
    const pathname = getEffectiveLocation().pathname;
    if (hasQuizContainers(pathname)) return true;
    if (/\/(?:peer|exam|quiz|assignment-submission|gradedLti|coach|dialogue)\//i.test(pathname)) return true;
    return false;
  }

  async function waitForViewReady(maxWaitMs) {
    if (isTargetViewReady()) {
      await waitCancellable(150);
      return;
    }

    const startEpoch = sessionEpoch;
    const deadline = Date.now() + (maxWaitMs || 1500);
    while (autoAdvanceRunning && sessionEpoch === startEpoch && Date.now() < deadline) {
      await waitCancellable(150);
      if (!autoAdvanceRunning || sessionEpoch !== startEpoch) return;
      if (isTargetViewReady()) {
        await waitCancellable(150);
        return;
      }
    }
  }

  function detachSpaWatcher() {
    if (
      navListener &&
      typeof window !== 'undefined' &&
      window.navigation &&
      typeof window.navigation.removeEventListener === 'function'
    ) {
      try {
        window.navigation.removeEventListener('currententrychange', navListener);
      } catch {
        // Ignore removal errors
      }
    }
    navListener = null;

    if (
      hashListener &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      try {
        window.removeEventListener('hashchange', hashListener);
      } catch {
        // Ignore removal errors
      }
    }
    hashListener = null;

    if (urlObserver && typeof urlObserver.disconnect === 'function') {
      urlObserver.disconnect();
    }
    urlObserver = null;
  }

  async function isAutoAdvanceStoppedOrPaused() {
    if (!autoAdvanceRunning) return true;
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && typeof chrome.storage.local.get === 'function') {
      try {
        const stored = await chrome.storage.local.get('autoAdvanceEnabled');
        if (stored && stored.autoAdvanceEnabled === false) {
          return true;
        }
      } catch {
        // Ignore storage read errors
      }
    }
    const stateRes = await sendRuntimeMessageSafe({ type: 'GET_AUTOPILOT_STATE' });
    const session = stateRes && stateRes.session ? stateRes.session : null;
    if (session && (session.state === 'PAUSED' || session.state === 'IDLE' || session.state === 'STOPPED' || session.state === 'COMPLETED')) {
      return true;
    }
    return false;
  }

  function handleRouteChange() {
    if (!autoAdvanceRunning || inFlightStep) return;
    const nextHref = getEffectiveLocation().href;
    if (!nextHref || nextHref === lastObservedHref || nextHref === lastCompletedUrl) return;
    if (awaitingNavigationFromUrl && nextHref !== awaitingNavigationFromUrl) {
      awaitingNavigationFromUrl = '';
    }
    const prevSnapshot = {
      prevUrl: lastObservedHref,
      prevTitle: getCurrentItemHeading()
    };
    lastObservedHref = nextHref;
    const startEpoch = sessionEpoch;
    const routeStepEpoch = stepEpoch;

    void (async () => {
      await waitForNextViewMounted(prevSnapshot, 6500);
      if (!autoAdvanceRunning || inFlightStep || sessionEpoch !== startEpoch || stepEpoch !== routeStepEpoch) return;
      if (await isAutoAdvanceStoppedOrPaused()) return;
      if (!autoAdvanceRunning || inFlightStep || sessionEpoch !== startEpoch || stepEpoch !== routeStepEpoch) return;
      if (getEffectiveLocation().href === nextHref) {
        await runAutoAdvanceStep();
      }
    })();
  }

  function attachSpaWatcher() {
    detachSpaWatcher();
    lastObservedHref = getEffectiveLocation().href;

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      hashListener = () => handleRouteChange();
      window.addEventListener('hashchange', hashListener);
    }

    if (
      typeof window !== 'undefined' &&
      window.navigation &&
      typeof window.navigation.addEventListener === 'function'
    ) {
      navListener = () => handleRouteChange();
      window.navigation.addEventListener('currententrychange', navListener);
      return;
    }

    if (typeof MutationObserver === 'function' && typeof document !== 'undefined') {
      const target = document.documentElement || document.body;
      if (!target) return;
      urlObserver = new MutationObserver(() => {
        const currentHref = getEffectiveLocation().href;
        if (currentHref && currentHref !== lastObservedHref) {
          handleRouteChange();
        }
      });
      urlObserver.observe(target, { childList: true, subtree: true });
    }
  }

  async function runAutoAdvanceStep() {
    if (!autoAdvanceRunning || inFlightStep) return null;
    const initialUrl = getEffectiveLocation().href;
    if (awaitingNavigationFromUrl && initialUrl && initialUrl === awaitingNavigationFromUrl) {
      return null;
    }
    if (awaitingNavigationFromUrl && initialUrl !== awaitingNavigationFromUrl) {
      awaitingNavigationFromUrl = '';
    }
    if (lastCompletedUrl && initialUrl && lastCompletedUrl === initialUrl) {
      return null;
    }

    inFlightStep = true;
    stepEpoch += 1;
    const myStepEpoch = stepEpoch;
    const startEpoch = sessionEpoch;
    try {
      renderAutoPill('Auto-Advance: Loading...');
      await waitForPageNotLoading(12000);
      if (!autoAdvanceRunning || sessionEpoch !== startEpoch || stepEpoch !== myStepEpoch) {
        return null;
      }

      const currentUrl = getEffectiveLocation().href;
      const initialHeading = getCurrentItemHeading();
      if (lastCompletedUrl && currentUrl && lastCompletedUrl === currentUrl) {
        return null;
      }

      renderAutoPill('Auto-Advance: Working...');
      const settings = await readSettings();
      const detectedBeforeStep = detectCurrentCourseItem();
      const stepLogRes = await reportFsmStep({
        event: 'STEP_LOG',
        itemType: detectedBeforeStep.itemType,
        url: currentUrl,
        details: formatStepDiagnostics(settings, detectedBeforeStep.itemType)
      });
      if (!autoAdvanceRunning || sessionEpoch !== startEpoch || stepEpoch !== myStepEpoch) {
        return null;
      }
      if (
        stepLogRes &&
        (
          stepLogRes.nextAction === 'PAUSE' ||
          stepLogRes.nextAction === 'STOP' ||
          (stepLogRes.session && (
            stepLogRes.session.state === 'PAUSED' ||
            stepLogRes.session.state === 'IDLE' ||
            stepLogRes.session.state === 'STOPPED' ||
            stepLogRes.session.state === 'COMPLETED'
          ))
        )
      ) {
        const pausedReason = (stepLogRes.session && stepLogRes.session.lastError) || 'Auto-Advance paused.';
        await stopAutoAdvance(pausedReason, { keepPillVisible: true, fromBackground: true });
        return null;
      }
      if (stepLogRes && stepLogRes.session && isFsmSessionActive(stepLogRes.session) && stepLogRes.session.mode === 'full_autopilot') {
        settings.autopilotMode = 'full_autopilot';
      }
      const res = await completeCurrentItem({ settings, fromAutoAdvance: true });

      if (!autoAdvanceRunning || sessionEpoch !== startEpoch || stepEpoch !== myStepEpoch) {
        return res;
      }

      if (res && res.ok && res.advancedNext) {
        lastCompletedUrl = currentUrl;
        if (await isAutoAdvanceStoppedOrPaused()) {
          if (autoAdvanceRunning) {
            await stopAutoAdvance('Auto-Advance paused.', { keepPillVisible: true, fromBackground: true });
          }
          return res;
        }
        const navSnapshot = {
          prevUrl: currentUrl,
          prevTitle: initialHeading
        };
        awaitingNavigationFromUrl = navSnapshot.prevUrl || currentUrl;
        const mounted = await waitForNextViewMounted(navSnapshot, 8000);
        if (!autoAdvanceRunning || sessionEpoch !== startEpoch || stepEpoch !== myStepEpoch) {
          return res;
        }
        const newHref = getEffectiveLocation().href;
        lastObservedHref = newHref;
        if (newHref && newHref !== awaitingNavigationFromUrl) {
          awaitingNavigationFromUrl = '';
        }
        if (mounted) {
          scheduleTimer(() => {
            void (async () => {
              if (!autoAdvanceRunning || sessionEpoch !== startEpoch || stepEpoch !== myStepEpoch || inFlightStep) return;
              if (await isAutoAdvanceStoppedOrPaused()) return;
              if (autoAdvanceRunning && sessionEpoch === startEpoch && stepEpoch === myStepEpoch && !inFlightStep) {
                void runAutoAdvanceStep();
              }
            })();
          }, 0);
        }
        return res;
      }

      if (res && res.skipNextClick) {
        scheduleTimer(() => {
          void (async () => {
            if (!autoAdvanceRunning || sessionEpoch !== startEpoch || stepEpoch !== myStepEpoch || inFlightStep) return;
            if (await isAutoAdvanceStoppedOrPaused()) return;
            if (autoAdvanceRunning && sessionEpoch === startEpoch && stepEpoch === myStepEpoch && !inFlightStep) {
              void runAutoAdvanceStep();
            }
          })();
        }, 800);
        return res;
      }

      const isAssignmentOrQuiz =
        res.itemType === 'quiz_or_assignment' ||
        res.itemType === 'peer_assignment' ||
        res.itemType === 'code_lab' ||
        res.itemType === 'external_app' ||
        res.itemType === 'coach_dialogue' ||
        res.itemType === 'discussion';
      const isDisabledType = res.status === 'disabled_by_setting';
      const isEnabledInFullAutopilot =
        settings.autopilotMode === 'full_autopilot' && (
          res.itemType === 'quiz_or_assignment' ||
          (res.itemType === 'coach_dialogue' && settings.automateCoachDialogues) ||
          (res.itemType === 'discussion' && settings.automateDiscussions) ||
          (res.itemType === 'peer_assignment' && settings.automatePeerAssignments) ||
          ((res.itemType === 'code_lab' || res.itemType === 'external_app') && settings.automateLabsAndLti)
        );
      const shouldPauseForAssignment =
        !isEnabledInFullAutopilot &&
        (isAssignmentOrQuiz || isDisabledType) &&
        settings.pauseOnAssignments === true;
      const shouldPauseFullAutopilotError =
        settings.autopilotMode === 'full_autopilot' &&
        (isEnabledInFullAutopilot || res.status === 'paused' || res.pauseImmediately);

      if (!res.ok) {
        if (shouldPauseFullAutopilotError) {
          const errorMsg = res.message || res.error || 'Auto-Advance paused.';
          if (!res.fsmReported) {
            await reportFsmStep({
              event: 'ERROR',
              status: 'paused',
              itemType: res.itemType,
              url: currentUrl,
              error: errorMsg,
              details: errorMsg
            });
          }
          lastCompletedUrl = currentUrl;
          await stopAutoAdvance(errorMsg, { keepPillVisible: true, isError: true });
          return res;
        }

        if (res.pauseImmediately || shouldPauseForAssignment) {
          lastCompletedUrl = currentUrl;
          await stopAutoAdvance(res.message || res.error || 'Auto-Advance paused.');
          return res;
        }

        if (isAssignmentOrQuiz || isDisabledType) {
          const skipMsg = `Skipping ${res.itemType} — advancing to next item...`;
          notifyToast(skipMsg, 'info');
          renderAutoPill(`Auto-Advance: Skipping ${res.itemType}...`);
        } else {
          const warnMsg = res.message || res.error || 'Could not complete item — advancing to next item...';
          notifyToast(warnMsg, 'warning');
          renderAutoPill('Auto-Advance: Advancing...');
        }
      }

      if (await isAutoAdvanceStoppedOrPaused()) {
        if (autoAdvanceRunning) {
          await stopAutoAdvance('Auto-Advance paused.', { keepPillVisible: true, fromBackground: true });
        }
        return res;
      }

      lastCompletedUrl = currentUrl;
      const delayMs = getRandomizedStepDelay(settings);
      if (res.ok) {
        renderAutoPill(`Auto-Advance: Next in ${(delayMs / 1000).toFixed(1)}s...`);
      }
      await waitCancellable(delayMs);

      if (!autoAdvanceRunning || sessionEpoch !== startEpoch || stepEpoch !== myStepEpoch) {
        return res;
      }
      if (await isAutoAdvanceStoppedOrPaused()) {
        if (autoAdvanceRunning) {
          await stopAutoAdvance('Auto-Advance paused.', { keepPillVisible: true, fromBackground: true });
        }
        return res;
      }

      const navSnapshot = {
        prevUrl: getEffectiveLocation().href,
        prevTitle: getCurrentItemHeading()
      };

      renderAutoPill('Auto-Advance: Advancing...');
      awaitingNavigationFromUrl = navSnapshot.prevUrl || currentUrl;
      const navResult = await findAndClickNextItem();
      if (!navResult.ok) {
        awaitingNavigationFromUrl = '';
        await reportFsmStep({
          event: 'END_OF_COURSE',
          itemType: res.itemType,
          url: currentUrl,
          details: formatStepDiagnostics(settings, res.itemType)
        });
        await stopAutoAdvance('Course completed! Reached the final item.');
        return res;
      }

      const mounted = await waitForNextViewMounted(navSnapshot, 8000);
      if (!autoAdvanceRunning || sessionEpoch !== startEpoch || stepEpoch !== myStepEpoch) {
        return res;
      }

      const newHref = getEffectiveLocation().href;
      lastObservedHref = newHref;
      if (newHref && newHref !== awaitingNavigationFromUrl) {
        awaitingNavigationFromUrl = '';
      }
      if (mounted) {
        scheduleTimer(() => {
          void (async () => {
            if (!autoAdvanceRunning || sessionEpoch !== startEpoch || stepEpoch !== myStepEpoch || inFlightStep) return;
            if (await isAutoAdvanceStoppedOrPaused()) return;
            if (autoAdvanceRunning && sessionEpoch === startEpoch && stepEpoch === myStepEpoch && !inFlightStep) {
              void runAutoAdvanceStep();
            }
          })();
        }, 0);
      }
      return res;
    } catch (err) {
      const msg = (err && err.message) || 'Auto-Advance encountered an unexpected error.';
      await stopAutoAdvance(msg);
      return { ok: false, status: 'failed', message: msg, error: msg };
    } finally {
      inFlightStep = false;
    }
  }

  async function startAutoAdvance(options) {
    if (options && options.session) {
      syncSessionModeFromSession(options.session);
    } else if (options && (options.mode === 'full_autopilot' || options.mode === 'copilot')) {
      activeSessionMode = options.mode;
    }

    if (autoAdvanceRunning && options && options.fromBackground) {
      return { ok: true, enabled: true, message: 'Auto-Advance started.' };
    }

    autoAdvanceRunning = true;
    inFlightStep = false;
    lastCompletedUrl = '';
    awaitingNavigationFromUrl = '';
    lastCompletedMediaSrc = '';
    quizAttemptEnteredAt = 0;
    localRetriesByUrl = {};
    sessionEpoch += 1;
    stepEpoch += 1;
    const startEpoch = sessionEpoch;

    await persistAutoAdvanceEnabled(true);
    renderAutoPill('Auto-Advance: Running...');
    attachSpaWatcher();
    attachInVideoQuizObserver();
    notifyToast('Auto-Advance enabled.', 'info');

    if (!options || (!options.fromBackground && !options.fromPopup)) {
      const startPayload = {
        type: 'START_AUTOPILOT',
        url: getEffectiveLocation().href,
        resume: true,
        fromContent: true
      };
      if (activeSessionMode === 'full_autopilot' || activeSessionMode === 'copilot') {
        startPayload.mode = activeSessionMode;
      }
      const startRes = await sendRuntimeMessageSafe(startPayload);
      if (startRes && startRes.session) {
        syncSessionModeFromSession(startRes.session);
      }
    }

    scheduleTimer(() => {
      if (autoAdvanceRunning && sessionEpoch === startEpoch) {
        void runAutoAdvanceStep();
      }
    }, 0);

    return { ok: true, enabled: true, message: 'Auto-Advance started.' };
  }

  function abortSubAgents() {
    try {
      window.CQS?.dialogueAgent?.abort?.();
    } catch {
      // Ignore abort errors during teardown
    }
    try {
      window.CQS?.peerAgent?.abort?.();
    } catch {
      // Ignore abort errors during teardown
    }
  }

  async function stopAutoAdvance(reason, options) {
    let resolvedReason = reason;
    let resolvedOptions = options;
    if (reason && typeof reason === 'object') {
      resolvedOptions = reason;
      resolvedReason = reason.reason || reason.message || 'Auto-Advance paused.';
    }
    const opts = resolvedOptions && typeof resolvedOptions === 'object' ? resolvedOptions : {};
    const msg = resolvedReason || 'Auto-Advance stopped.';
    autoAdvanceRunning = false;
    inFlightStep = false;
    awaitingNavigationFromUrl = '';
    quizAttemptEnteredAt = 0;
    activeSessionMode = '';
    sessionEpoch += 1;
    stepEpoch += 1;
    abortSubAgents();
    clearAllTimers();
    detachSpaWatcher();
    detachInVideoQuizObserver();
    if (opts.keepPillVisible) {
      renderAutoPill(`Auto-Advance: Paused — ${msg}`);
    } else {
      removeAutoPill();
    }
    await persistAutoAdvanceEnabled(false);
    if (!opts.fromBackground) {
      await sendRuntimeMessageSafe({
        type: 'STOP_AUTOPILOT',
        reason: msg,
        isError: Boolean(opts.isError),
        fromContent: true
      });
    }
    notifyToast(msg, opts.isError ? 'error' : 'info');
    return { ok: true, enabled: false, message: msg };
  }

  function getAutoAdvanceStatus() {
    const classification = detectCurrentCourseItem();
    return {
      ok: true,
      enabled: autoAdvanceRunning,
      currentItemType: classification.itemType,
      isCompleted: classification.isCompleted
    };
  }

  async function resumeAutoAdvanceIfEnabled() {
    if (autoAdvanceRunning) {
      return { ok: true, resumed: false };
    }
    const settings = await readSettings();
    let fsmSession = null;
    try {
      const stateRes = await sendRuntimeMessageSafe({ type: 'GET_AUTOPILOT_STATE' });
      fsmSession = stateRes && stateRes.session ? stateRes.session : null;
    } catch {
      fsmSession = null;
    }

    const fsmActive = isFsmSessionActive(fsmSession);
    if (fsmSession) {
      syncSessionModeFromSession(fsmSession);
    }
    if (!settings.autoAdvanceEnabled && !fsmActive) {
      return { ok: true, resumed: false };
    }
    if (autoAdvanceRunning) {
      return { ok: true, resumed: false };
    }

    autoAdvanceRunning = true;
    inFlightStep = false;
    lastCompletedUrl = '';
    awaitingNavigationFromUrl = '';
    if (fsmSession && Number.isFinite(fsmSession.itemEnteredAt) && /\/attempt(?:\/|$|\?)/i.test(getEffectiveLocation().pathname || '')) {
      quizAttemptEnteredAt = fsmSession.itemEnteredAt;
    }
    sessionEpoch += 1;
    stepEpoch += 1;
    const startEpoch = sessionEpoch;
    renderAutoPill('Auto-Advance: Resuming...');
    attachSpaWatcher();
    attachInVideoQuizObserver();

    scheduleTimer(() => {
      void (async () => {
        await waitForPageNotLoading(12000);
        await waitForViewReady(2000);
        if (autoAdvanceRunning && sessionEpoch === startEpoch && !inFlightStep) {
          await runAutoAdvanceStep();
        }
      })();
    }, 150);

    return { ok: true, resumed: true };
  }

  function findEmbeddedCodeEditorInMain() {
    if (typeof document === 'undefined') {
      return { editorEl: null, editorType: '', isExternalLab: false };
    }
    const root = getMainContentRoot() || document;
    if (!root || typeof root.querySelectorAll !== 'function') {
      return { editorEl: null, editorType: '', isExternalLab: false };
    }

    const monaco = Array.from(root.querySelectorAll('.monaco-editor')).find(
      (el) => !isInsideSidebarOrNav(el) && isVisibleNode(el)
    ) || null;
    if (monaco) {
      return { editorEl: monaco, editorType: 'monaco', isExternalLab: false };
    }

    const codeMirror = Array.from(root.querySelectorAll('.CodeMirror, .cm-editor')).find(
      (el) => !isInsideSidebarOrNav(el) && isVisibleNode(el)
    ) || null;
    if (codeMirror) {
      return { editorEl: codeMirror, editorType: 'codemirror', isExternalLab: false };
    }

    const isProgrammingRoute = /\/programming\//i.test(getEffectiveLocation().pathname);
    const codeTextareas = Array.from(root.querySelectorAll('textarea')).filter((el) => {
      if (isInsideSidebarOrNav(el) || !isControlEnabled(el)) return false;
      if (typeof el.closest === 'function' && el.closest('.monaco-editor, .CodeMirror, .cm-editor, .mq-editable-field')) {
        return false;
      }
      if (isProgrammingRoute) return true;
      return Boolean(
        typeof el.closest === 'function' &&
        el.closest('.rc-CodeBlock, [data-testid="code-block-container"], [data-testid*="code" i], [class*="code" i]')
      );
    });
    if (codeTextareas.length > 0) {
      return { editorEl: codeTextareas[0], editorType: 'textarea', isExternalLab: false };
    }

    const labIframes = Array.from(root.querySelectorAll(LAB_IFRAME_SELECTOR)).filter(
      (el) => !isInsideSidebarOrNav(el) && isVisibleNode(el)
    );
    return { editorEl: null, editorType: '', isExternalLab: labIframes.length > 0 };
  }

  function findExternalJupyterLabTargetInMain() {
    if (typeof document === 'undefined') return null;
    const root = getMainContentRoot() || document;
    if (!root || typeof root.querySelectorAll !== 'function') return null;

    const jupyterIframe = Array.from(root.querySelectorAll(JUPYTER_IFRAME_SELECTOR)).find(
      (el) => !isInsideSidebarOrNav(el) && isVisibleNode(el)
    ) || null;
    if (jupyterIframe) {
      const iframeSrc = (jupyterIframe.getAttribute && jupyterIframe.getAttribute('src')) || jupyterIframe.src || '';
      if (iframeSrc) {
        return { type: 'iframe', labUrl: iframeSrc, el: jupyterIframe };
      }
    }

    const controls = Array.from(root.querySelectorAll('button, a[href], [role="button"]'));
    for (const el of controls) {
      if (isInsideSidebarOrNav(el) || !isControlEnabled(el) || isBlockedControl(el)) continue;
      const text = normalizeText(el.textContent);
      const aria = normalizeText(el.getAttribute ? el.getAttribute('aria-label') : '');
      if (LAUNCH_LAB_TEXT_RE.test(text) || LAUNCH_LAB_TEXT_RE.test(aria)) {
        const href = el.tagName === 'A' && el.getAttribute ? (el.getAttribute('href') || '') : '';
        return { type: 'button', labUrl: href, el };
      }
    }

    return null;
  }

  function findLaunchAppButtonInMain() {
    if (typeof document === 'undefined') return null;
    const root = getMainContentRoot() || document;
    if (!root || typeof root.querySelectorAll !== 'function') return null;
    const controls = Array.from(root.querySelectorAll('button, a[href], [role="button"]'));
    for (const el of controls) {
      if (isInsideSidebarOrNav(el) || !isControlEnabled(el) || isBlockedControl(el)) continue;
      const text = normalizeText(el.textContent);
      const aria = normalizeText(el.getAttribute ? el.getAttribute('aria-label') : '');
      if (LAUNCH_LAB_TEXT_RE.test(text) || LAUNCH_LAB_TEXT_RE.test(aria)) {
        return el;
      }
    }
    return null;
  }

  async function waitForChildLabTabOrIframe(timeoutMs = 8000) {
    const startEpoch = sessionEpoch;
    const deadline = Date.now() + (Number.isFinite(timeoutMs) ? Math.max(0, timeoutMs) : 8000);
    while (Date.now() <= deadline) {
      if (sessionEpoch !== startEpoch) {
        return { childTabId: null, iframeUrl: '', cancelled: true };
      }
      const postTarget = findExternalJupyterLabTargetInMain();
      if (postTarget && postTarget.type === 'iframe' && postTarget.labUrl) {
        return { childTabId: null, iframeUrl: postTarget.labUrl };
      }
      const labIframes = findVisibleElements(LAB_IFRAME_SELECTOR);
      if (labIframes.length > 0) {
        const src = (labIframes[0].getAttribute && labIframes[0].getAttribute('src')) || labIframes[0].src || '';
        if (src) {
          return { childTabId: null, iframeUrl: src };
        }
      }

      const stateRes = await sendRuntimeMessageSafe({ type: 'GET_AUTOPILOT_STATE' });
      if (!stateRes || !stateRes.session) {
        return { childTabId: null, iframeUrl: '' };
      }
      if (typeof stateRes.session.childTabId === 'number') {
        return { childTabId: stateRes.session.childTabId, iframeUrl: '' };
      }
      if (Date.now() >= deadline) break;
      await waitCancellable(400);
    }
    return { childTabId: null, iframeUrl: '' };
  }

  async function runComputerUseFallback(itemType, settings, opts = {}) {
    const startEpoch = sessionEpoch;
    let launchedChildTabId = null;
    if (opts.clickLaunchButton) {
      const launchBtn = findLaunchAppButtonInMain();
      if (launchBtn && typeof launchBtn.click === 'function') {
        renderAutoPill('Autopilot: Launching external app...');
        launchBtn.click();
        const spawned = await waitForChildLabTabOrIframe(8000);
        if (spawned.cancelled || sessionEpoch !== startEpoch) {
          const cancelMsg = 'Computer Use task cancelled.';
          return { ok: false, itemType, status: 'paused', message: cancelMsg, error: cancelMsg };
        }
        if (typeof spawned.childTabId === 'number') {
          launchedChildTabId = spawned.childTabId;
        }
      }
    }

    const heading = getCurrentItemHeading();
    const goal = heading
      ? `Complete Coursera ${itemType === 'external_app' ? 'Launch App / LTI' : 'Lab'} item: ${heading}`
      : `Complete the active Coursera ${itemType === 'external_app' ? 'Launch App / LTI' : 'Lab'} assignment.`;

    renderAutoPill('Autopilot: Tier-3 Computer Use active...');
    const cuPayload = {
      type: 'RUN_COMPUTER_USE_TASK',
      goal,
      closeChildTabOnDone: true,
      autoRouteJupyter: true
    };
    if (launchedChildTabId !== null) {
      cuPayload.tabId = launchedChildTabId;
    }
    const cuRes = await sendRuntimeMessageSafe(cuPayload);

    if (!cuRes) {
      if (opts.fallbackMessage) {
        return null;
      }
      const noRespMsg = 'Paused: Tier-3 Computer Use did not respond.';
      return { ok: false, itemType, status: 'paused', pauseImmediately: true, message: noRespMsg, error: noRespMsg };
    }

    if (cuRes.permissionRequired === true) {
      const permMsg = 'Lab permission required — click Grant Lab Access in the popup.';
      notifyToast(permMsg, 'warning');
      await reportFsmStep({
        event: 'ERROR',
        itemType,
        url: getEffectiveLocation().href,
        error: permMsg
      });
      return {
        ...cuRes,
        ok: false,
        itemType,
        status: 'paused',
        pauseImmediately: true,
        message: permMsg,
        error: cuRes.error || permMsg
      };
    }

    if (cuRes.budgetExceeded === true || cuRes.status === 'budget_exceeded') {
      const budgetMsg = cuRes.error || 'API call budget exceeded during Computer Use.';
      notifyToast(budgetMsg, 'warning');
      await reportFsmStep({
        event: 'ERROR',
        itemType,
        url: getEffectiveLocation().href,
        error: budgetMsg
      });
      return {
        ...cuRes,
        ok: false,
        itemType,
        status: 'paused',
        pauseImmediately: true,
        message: budgetMsg,
        error: budgetMsg
      };
    }

    if (cuRes.status === 'paused_safety') {
      const safetyMsg = cuRes.error || 'Computer Use paused by safety/confirmation guard.';
      notifyToast(safetyMsg, 'warning');
      await reportFsmStep({
        event: 'ERROR',
        itemType,
        url: getEffectiveLocation().href,
        error: safetyMsg
      });
      return {
        ...cuRes,
        ok: false,
        itemType,
        status: 'paused',
        pauseImmediately: true,
        message: safetyMsg,
        error: safetyMsg
      };
    }

    if (cuRes.ok === true && (cuRes.completed === true || cuRes.status === 'submitted' || cuRes.status === 'no_exercises')) {
      const okMsg = cuRes.summary || 'Completed via Tier-3 Computer Use.';
      await waitCancellable(1000);
      await reportFsmStep({
        event: 'ITEM_COMPLETED',
        itemType,
        url: getEffectiveLocation().href,
        status: 'completed',
        details: formatStepDiagnostics(settings, itemType)
      });
      return {
        ...cuRes,
        ok: true,
        itemType,
        status: 'completed',
        message: okMsg
      };
    }

    const errMsg = cuRes.error || 'Tier-3 Computer Use could not complete item.';
    notifyToast(errMsg, 'warning');
    await reportFsmStep({
      event: 'ERROR',
      itemType,
      url: getEffectiveLocation().href,
      error: errMsg
    });
    return {
      ...cuRes,
      ok: false,
      itemType,
      status: 'paused',
      pauseImmediately: true,
      message: errMsg,
      error: errMsg
    };
  }

  async function runExternalLabTrigger(settings) {
    const startEpoch = sessionEpoch;
    const target = findExternalJupyterLabTargetInMain();
    if (!target) {
      const cuAttempt = await runComputerUseFallback('code_lab', settings, {
        clickLaunchButton: false,
        fallbackMessage: true
      });
      if (cuAttempt) {
        return cuAttempt;
      }
      const msg = 'Paused: External Lab detected (non-Jupyter). Complete manually.';
      await reportFsmStep({
        event: 'NON_JUPYTER_LAB',
        itemType: 'code_lab',
        url: getEffectiveLocation().href,
        reason: msg
      });
      return { ok: false, itemType: 'code_lab', status: 'paused', message: msg, error: msg };
    }

    let labUrl = target.labUrl || '';
    let childTabId = null;
    if (target.type === 'button') {
      if (typeof target.el.click === 'function') {
        target.el.click();
      }
      const spawned = await waitForChildLabTabOrIframe(8000);
      if (spawned.cancelled || sessionEpoch !== startEpoch) {
        const cancelMsg = 'External lab trigger cancelled.';
        return { ok: false, itemType: 'code_lab', status: 'paused', message: cancelMsg, error: cancelMsg };
      }
      if (spawned.iframeUrl) {
        labUrl = spawned.iframeUrl;
      }
      if (typeof spawned.childTabId === 'number') {
        childTabId = spawned.childTabId;
      }
    }

    const payload = {
      type: 'RUN_JUPYTER_SOLVER',
      allowComputerUseFallback: true,
      closeChildTabOnDone: true
    };
    if (labUrl && /^https:/i.test(labUrl)) {
      payload.labUrl = labUrl;
    }
    if (childTabId !== null) {
      payload.tabId = childTabId;
    }

    const solverRes = await sendRuntimeMessageSafe(payload);
    if (!solverRes) {
      const noRespMsg = 'Paused: JupyterLab solver did not respond.';
      return { ok: false, itemType: 'code_lab', status: 'paused', message: noRespMsg, error: noRespMsg };
    }

    if (solverRes.permissionRequired === true) {
      const permMsg = 'Lab permission required — click Grant Lab Access in the popup.';
      notifyToast(permMsg, 'warning');
      await reportFsmStep({
        event: 'ERROR',
        itemType: 'code_lab',
        url: getEffectiveLocation().href,
        error: permMsg
      });
      return {
        ...solverRes,
        ok: false,
        itemType: 'code_lab',
        status: 'paused',
        pauseImmediately: true,
        message: permMsg,
        error: solverRes.error || permMsg
      };
    }

    if (solverRes.ok === true && (solverRes.status === 'submitted' || solverRes.status === 'no_exercises' || solverRes.completed === true)) {
      const okMsg = solverRes.status === 'no_exercises'
        ? 'JupyterLab notebook has no remaining exercises.'
        : (solverRes.summary || 'JupyterLab assignment solved and submitted.');
      await waitCancellable(1000);
      await reportFsmStep({
        event: 'ITEM_COMPLETED',
        itemType: 'code_lab',
        url: getEffectiveLocation().href,
        status: solverRes.status || 'completed',
        passed: true,
        details: formatStepDiagnostics(settings, 'code_lab')
      });
      return {
        ...solverRes,
        ok: true,
        itemType: 'code_lab',
        status: 'completed',
        message: okMsg
      };
    }

    if (solverRes.ok === true && (solverRes.status === 'solved_unsubmitted' || solverRes.status === 'drafted' || solverRes.status === 'drafted_unexecuted')) {
      let pauseMsg = 'JupyterLab code drafted; review and submit manually.';
      if (solverRes.status === 'solved_unsubmitted') {
        pauseMsg = 'JupyterLab tests passed; manual submit required before advancing.';
      } else if (solverRes.status === 'drafted_unexecuted') {
        pauseMsg = 'JupyterLab code drafted (kernel execution unavailable); review and submit manually.';
      }
      await reportFsmStep({
        event: 'ERROR',
        itemType: 'code_lab',
        url: getEffectiveLocation().href,
        error: pauseMsg
      });
      return {
        ...solverRes,
        ok: false,
        itemType: 'code_lab',
        status: 'paused',
        pauseImmediately: true,
        message: pauseMsg,
        error: pauseMsg
      };
    }

    const errMsg = solverRes.error || 'Paused: External Lab detected (non-Jupyter). Complete manually.';
    const isNonJupyter = /not a recognized|missing lab url|could not determine/i.test(errMsg);
    if (isNonJupyter) {
      const cuAttempt = await runComputerUseFallback('code_lab', settings, {
        clickLaunchButton: false,
        fallbackMessage: true
      });
      if (cuAttempt) {
        return cuAttempt;
      }
    }
    await reportFsmStep({
      event: isNonJupyter ? 'NON_JUPYTER_LAB' : 'ERROR',
      itemType: 'code_lab',
      url: getEffectiveLocation().href,
      reason: errMsg,
      error: isNonJupyter ? undefined : errMsg
    });
    return {
      ...solverRes,
      ok: false,
      itemType: 'code_lab',
      status: 'paused',
      ...(isNonJupyter ? {} : { pauseImmediately: true }),
      message: errMsg,
      error: errMsg
    };
  }

  function scrapeEmbeddedCodeContext(root, editorEl) {
    let instructions = '';
    if (root && typeof root.querySelectorAll === 'function') {
      const promptNodes = Array.from(
        root.querySelectorAll('[data-testid="cml-viewer"], .rc-CML, [data-testid*="prompt" i], [data-testid*="instruction" i], [class*="instructions" i]')
      ).filter((el) => !isInsideSidebarOrNav(el) && isVisibleNode(el) && el !== editorEl && !el.contains(editorEl) && (!editorEl || !editorEl.contains(el)));
      if (promptNodes.length > 0) {
        instructions = normalizeText(promptNodes.map((n) => n.textContent).join('\n'));
      } else if (typeof root.cloneNode === 'function') {
        const clone = root.cloneNode(true);
        clone.querySelectorAll('nav, aside, button, textarea, .monaco-editor, .CodeMirror, .cm-editor, [role="log"]').forEach((n) => n.remove());
        instructions = normalizeText(clone.textContent);
      }
    }
    if (instructions.length > 6000) {
      instructions = instructions.slice(0, 6000);
    }

    let starterCode = '';
    if (editorEl) {
      if (editorEl.tagName === 'TEXTAREA') {
        starterCode = String(editorEl.value || '').trim();
      } else if (typeof editorEl.querySelector === 'function') {
        const codeNode = editorEl.querySelector('.view-lines, .CodeMirror-code, .cm-content');
        starterCode = codeNode ? String(codeNode.textContent || '').trim() : '';
      }
    }

    let languageHint = '';
    if (root && typeof root.querySelectorAll === 'function') {
      const langNode = Array.from(root.querySelectorAll('[data-language], [class*="language-"]')).find(
        (el) => !isInsideSidebarOrNav(el)
      );
      if (langNode) {
        languageHint = (langNode.getAttribute && langNode.getAttribute('data-language')) || '';
        if (!languageHint) {
          const match = String(langNode.className || '').match(/language-([a-z0-9_+-]+)/i);
          if (match) languageHint = match[1];
        }
      }
    }

    return {
      instructions: instructions || 'Complete the programming assignment.',
      starterCode,
      languageHint: normalizeText(languageHint)
    };
  }

  function findEmbeddedRunButton(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return null;
    const prioritySelectors = [
      'button[data-testid="run-code-button"]',
      'button[data-testid="run-tests-button"]',
      'button[data-testid="run-button"]'
    ];
    for (const sel of prioritySelectors) {
      const candidates = Array.from(root.querySelectorAll(sel));
      for (const btn of candidates) {
        if (!isInsideSidebarOrNav(btn) && isControlEnabled(btn) && !isBlockedControl(btn)) {
          return btn;
        }
      }
    }
    const runRegex = /^(?:run(?:\s+(?:code|tests?))?|execute|test\s+code|check\s+code)$/i;
    const buttons = Array.from(root.querySelectorAll('button, [role="button"]'));
    for (const btn of buttons) {
      if (isInsideSidebarOrNav(btn) || !isControlEnabled(btn) || isBlockedControl(btn)) continue;
      const text = normalizeText(btn.textContent);
      const aria = normalizeText(btn.getAttribute ? btn.getAttribute('aria-label') : '');
      if (runRegex.test(text) || runRegex.test(aria)) {
        return btn;
      }
    }
    return null;
  }

  function scrapeEmbeddedCodeOutput(root, editorEl) {
    if (!root || typeof root.querySelectorAll !== 'function') return '';
    const outputSelector = [
      '[data-testid*="output" i]',
      '[data-testid*="console" i]',
      '[data-testid*="terminal" i]',
      '[data-testid*="test-result" i]',
      '[data-testid*="stderr" i]',
      '[data-testid*="stdout" i]',
      '[class*="output" i]',
      '[class*="console" i]',
      '[class*="testResult" i]',
      '.rc-CodeOutput',
      '[role="log"]',
      'pre.output'
    ].join(', ');
    const nodes = Array.from(root.querySelectorAll(outputSelector)).filter((el) => {
      if (isInsideSidebarOrNav(el) || !isVisibleNode(el)) return false;
      if (editorEl && (el === editorEl || editorEl.contains(el))) return false;
      if (typeof el.closest === 'function' && el.closest('.monaco-editor, .CodeMirror, .cm-editor')) return false;
      return true;
    });
    const leafNodes = nodes.filter(
      (el) => !nodes.some((other) => other !== el && typeof el.contains === 'function' && el.contains(other))
    );
    const joined = normalizeText(leafNodes.map((n) => n.textContent || '').filter(Boolean).join('\n'));
    return joined.slice(0, 4000);
  }

  function evaluateCodeRunOutput(outputText) {
    const raw = normalizeText(outputText);
    if (!raw) {
      return { passed: false, reason: 'No execution output observed.' };
    }
    const sanitized = raw.replace(/\b0\s+(?:errors?|failures?|failed)\b/gi, '');
    const failureRe = /\b(?:traceback|syntaxerror|typeerror|nameerror|referenceerror|valueerror|keyerror|indexerror|attributeerror|indentationerror|assertionerror|runtimeerror|compile\s*error|error:|exception:|failed|failure|nonzero exit|did not pass)\b/i;
    if (failureRe.test(sanitized)) {
      return { passed: false, reason: 'Execution output contains error or test failure indicators.' };
    }
    const passRe = /\b(?:all\s+tests?\s+passed|tests?\s+passed|passed\s+all|100%\s*passed|success(?:ful(?:ly)?)?|accepted|all\s+checks\s+passed)\b/i;
    if (passRe.test(raw)) {
      return { passed: true, reason: 'Tests passed.' };
    }
    if (!/^(?:running|executing|compiling)\.{0,3}$/i.test(raw)) {
      return { passed: true, reason: 'Execution completed without failure indicators.' };
    }
    return { passed: false, reason: 'Execution still running or status unclear.' };
  }

  function extractCodeFromAgentResponse(res) {
    if (res && res.parsed && typeof res.parsed.code === 'string' && res.parsed.code.trim()) {
      return res.parsed.code;
    }
    const text = res && typeof res.text === 'string' ? res.text.trim() : '';
    if (!text) return '';
    const fenced = text.match(/```(?:[a-z0-9_+-]+)?\s*\n([\s\S]*?)```/i);
    if (fenced && fenced[1] && fenced[1].trim()) {
      return fenced[1].trimEnd();
    }
    if (text.startsWith('{')) {
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed.code === 'string' && parsed.code.trim()) {
          return parsed.code;
        }
      } catch {
        // Ignore partial JSON parse error
      }
    }
    return text;
  }

  async function injectCodeIntoEmbeddedEditor(editorEl, code, context) {
    const syntheticQuestion = {
      type: 'code_block',
      prompt: context.instructions,
      languageHint: context.languageHint,
      starterCode: context.starterCode,
      elements: [editorEl]
    };

    const injectors = window.CQS && window.CQS.injectors;
    if (injectors && typeof injectors.insertDraftContent === 'function') {
      const res = await injectors.insertDraftContent(syntheticQuestion, code);
      if (res && res.ok) return true;
    }

    if (editorEl && editorEl.tagName === 'TEXTAREA') {
      if (injectors && typeof injectors.setNativeValue === 'function') {
        return Boolean(injectors.setNativeValue(editorEl, code));
      }
      editorEl.value = code;
      editorEl.dispatchEvent(createSafeEvent(editorEl, 'input'));
      editorEl.dispatchEvent(createSafeEvent(editorEl, 'change'));
      return true;
    }

    return false;
  }

  async function runEmbeddedCodeLoop(options = {}) {
    const startEpoch = sessionEpoch;
    const settings = await readSettings(options);
    const root = getMainContentRoot() || (typeof document !== 'undefined' ? document : null);
    const found = findEmbeddedCodeEditorInMain();

    if (!found.editorEl) {
      const err = found.isExternalLab
        ? 'External lab iframe requires Jupyter/CDP mode.'
        : 'No in-page embedded code editor found.';
      return {
        ok: false,
        itemType: 'code_lab',
        status: 'paused',
        passed: false,
        attemptsUsed: 0,
        isExternalLab: found.isExternalLab,
        error: err
      };
    }

    const context = scrapeEmbeddedCodeContext(root, found.editorEl);
    const maxRetries = clampIntRange(options.maxRetries, 1, 3, 3);
    const systemPrompt = 'You are an expert programming tutor. Output strictly valid JSON: {"code":"<complete runnable code>","language":"<language>","explanation":"<brief explanation>"}.';
    const initialUserPrompt = [
      'Solve the following Coursera embedded coding exercise.',
      context.languageHint ? `Language: ${context.languageHint}` : '',
      `Instructions:\n${context.instructions}`,
      context.starterCode ? `Starter Code:\n${context.starterCode}` : ''
    ].filter(Boolean).join('\n\n');

    const initRes = await sendRuntimeMessageSafe({
      type: 'GENERATE_AGENT_COMPLETION',
      expectJson: true,
      systemPrompt,
      userPrompt: initialUserPrompt
    });

    if (!initRes || !initRes.ok) {
      return {
        ok: false,
        itemType: 'code_lab',
        status: 'paused',
        passed: false,
        attemptsUsed: 0,
        error: (initRes && initRes.error) || 'Failed to generate initial solution code.'
      };
    }

    let currentCode = extractCodeFromAgentResponse(initRes);
    if (!currentCode || !currentCode.trim()) {
      return {
        ok: false,
        itemType: 'code_lab',
        status: 'paused',
        passed: false,
        attemptsUsed: 0,
        error: 'Agent returned empty code solution.'
      };
    }

    let passed = false;
    let attemptsUsed = 0;
    const runWaitTimeoutMs = Number.isFinite(options.runWaitMs) ? Math.max(100, options.runWaitMs) : 3000;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      if (sessionEpoch !== startEpoch) {
        return {
          ok: false,
          itemType: 'code_lab',
          status: 'paused',
          passed: false,
          attemptsUsed,
          error: 'Embedded code loop cancelled.'
        };
      }

      const injected = await injectCodeIntoEmbeddedEditor(found.editorEl, currentCode, context);
      if (!injected) {
        return {
          ok: false,
          itemType: 'code_lab',
          status: 'paused',
          passed: false,
          attemptsUsed,
          error: 'Failed to inject code into embedded editor.'
        };
      }

      const runBtn = findEmbeddedRunButton(root);
      if (!runBtn) {
        attemptsUsed = attempt;
        return {
          ok: true,
          itemType: 'code_lab',
          status: 'drafted',
          passed: false,
          attemptsUsed,
          message: 'Code injected (no Run button found for self-debug).'
        };
      }

      const prevOutput = scrapeEmbeddedCodeOutput(root, found.editorEl);
      if (typeof runBtn.click === 'function') {
        runBtn.click();
      }

      const waitDeadline = Date.now() + runWaitTimeoutMs;
      await waitCancellable(Math.min(350, runWaitTimeoutMs));
      let outputText = scrapeEmbeddedCodeOutput(root, found.editorEl);
      while (Date.now() < waitDeadline) {
        if (sessionEpoch !== startEpoch) break;
        const stillRunning = /^(?:running|executing|compiling)\.{0,3}$/i.test(outputText);
        if (outputText && outputText !== prevOutput && !stillRunning) {
          break;
        }
        await waitCancellable(250);
        outputText = scrapeEmbeddedCodeOutput(root, found.editorEl);
      }

      attemptsUsed = attempt;
      const evalRes = evaluateCodeRunOutput(outputText);
      if (evalRes.passed) {
        passed = true;
        break;
      }

      if (attempt < maxRetries) {
        const debugPrompt = [
          'The previous code submission failed tests or raised an error. Fix the code and output strictly valid JSON: {"code":"...","language":"...","explanation":"..."}.',
          context.languageHint ? `Language: ${context.languageHint}` : '',
          `Instructions:\n${context.instructions}`,
          `Previous Code:\n${currentCode}`,
          `Execution Output / Errors:\n${outputText || 'No output returned.'}`
        ].filter(Boolean).join('\n\n');

        const patchRes = await sendRuntimeMessageSafe({
          type: 'GENERATE_AGENT_COMPLETION',
          expectJson: true,
          systemPrompt,
          userPrompt: debugPrompt
        });

        if (!patchRes || !patchRes.ok) {
          break;
        }
        const patchedCode = extractCodeFromAgentResponse(patchRes);
        if (!patchedCode || !patchedCode.trim()) {
          break;
        }
        currentCode = patchedCode;
      }
    }

    const canAutoSubmit =
      options.autoSubmit === true &&
      settings.autopilotMode === 'full_autopilot' &&
      settings.autoSubmitQuizzes === true &&
      passed === true;

    if (canAutoSubmit) {
      const honorBox = findHonorCodeCheckbox();
      if (honorBox) {
        const isChecked = Boolean(honorBox.checked) || (honorBox.getAttribute && honorBox.getAttribute('aria-checked') === 'true');
        if (!isChecked && typeof honorBox.click === 'function') {
          honorBox.click();
          await waitCancellable(200);
        }
      }

      const submitBtn = findQuizActionButton(QUIZ_SUBMIT_TEXT_RE, [
        'button[data-testid="submit-button"]',
        'button[data-testid="submit-code-button"]',
        'button[data-testid="quiz-submit-button"]'
      ]);
      if (submitBtn) {
        if (typeof submitBtn.click === 'function') {
          submitBtn.click();
        }
        await waitCancellable(600);
        if (typeof document !== 'undefined') {
          const confirmBtn = Array.from(document.querySelectorAll('[role="dialog"] button, [data-testid*="confirm"] button'))
            .find((b) => isControlEnabled(b) && /^(?:submit|confirm(?:\s+submit)?)$/i.test(normalizeText(b.textContent)));
          if (confirmBtn && typeof confirmBtn.click === 'function') {
            confirmBtn.click();
            await waitCancellable(600);
          }
        }
        return {
          ok: true,
          itemType: 'code_lab',
          status: 'submitted',
          passed: true,
          attemptsUsed,
          message: 'Code passed tests and was submitted.'
        };
      }
    }

    return {
      ok: true,
      itemType: 'code_lab',
      status: 'drafted',
      passed,
      attemptsUsed,
      message: passed
        ? 'Code passed tests and is ready for review.'
        : 'Code drafted; review execution output before submitting.'
    };
  }

  function cleanup() {
    sessionEpoch += 1;
    stepEpoch += 1;
    abortSubAgents();
    clearAllTimers();
    detachSpaWatcher();
    detachInVideoQuizObserver();
    autoAdvanceRunning = false;
    inFlightStep = false;
    lastCompletedUrl = '';
    awaitingNavigationFromUrl = '';
    lastCompletedMediaSrc = '';
    quizAttemptEnteredAt = 0;
    activeSessionMode = '';
    localRetriesByUrl = {};
    handledInVideoOverlays = new WeakSet();
    removeAutoPill();
  }

  window.CQS.automator = {
    readSettings,
    getRandomizedStepDelay,
    getMainContentRoot,
    isInsideSidebarOrNav,
    getCurrentItemHeading,
    findCompletionButton,
    isItemCompleted,
    isCurrentSidebarItemCompleted,
    isPageCurrentlyLoading,
    waitForPageNotLoading,
    findPlayableMedia,
    waitForPlayableMedia,
    findNextItemButton,
    clickNextItem,
    findAndClickNextItem,
    waitForNextViewMounted,
    detectCurrentCourseItem,
    detectCurrentItemType: () => detectCurrentCourseItem().itemType,
    detectQuizPhase,
    evaluateQuizResult,
    didQuizPass,
    waitForSubmissionEvaluation,
    getShareableLink,
    completeMediaElement,
    completeReadingOrSupplement,
    completeCurrentItem,
    runEmbeddedCodeLoop,
    startAutoAdvance,
    stopAutoAdvance,
    getAutoAdvanceStatus,
    resumeAutoAdvanceIfEnabled,
    runAutoAdvanceStep,
    cleanup
  };

  void resumeAutoAdvanceIfEnabled();
})();
