(function () {
  'use strict';

  window.CQS = window.CQS || {};

  if (window.CQS.automator && typeof window.CQS.automator.cleanup === 'function') {
    window.CQS.automator.cleanup();
  }

  const AUTOMATOR_DEFAULTS = {
    autoAdvanceEnabled: false,
    autoAdvanceDelayMs: 2000,
    automateVideosAudio: true,
    automateReadings: true,
    automateUngradedPlugins: true,
    pauseOnAssignments: false
  };

  const SAFETY_BLOCKLIST_RE = /submit|honor code|start assignment|resume assignment|try again|reattempt/i;
  const MARK_COMPLETE_TEXT_RE = /^mark as completed?$|^complete$/i;
  const COMPLETED_BADGE_TEXT_RE = /^completed$/i;
  const NEXT_ITEM_TEXT_RE = /^(?:go to next item|next item|next)$/i;

  const PEER_URL_RE = /^https:\/\/(?:www\.)?coursera\.org\/learn\/([^/?#]+)\/peer\/([^/?#]+)\/([^/?#]+)/i;
  const PEER_PATH_RE = /^\/learn\/([^/?#]+)\/peer\/([^/?#]+)\/([^/?#]+)/i;
  const REVIEW_SEGMENT_RE = /\/review\/([A-Za-z0-9_-]+)/i;
  const LAB_IFRAME_SELECTOR = 'iframe[src*="labs.coursera.org"], iframe[src*="jupyter"], iframe[src*="vocareum"]';
  const UNGRADED_CONTAINER_SELECTOR = '[data-testid="ungraded-widget"], .rc-UngradedWidget, [data-testid="dialogue-item"], .rc-DialogueItem, [data-testid="ungraded-lti"]';
  const READING_CONTAINER_SELECTOR = '.rc-ReadingItem, [data-testid="reading-item"], [data-testid="cml-viewer"]';

  let autoAdvanceRunning = false;
  let isStepRunning = false;
  let lastCompletedUrl = '';
  let lastObservedHref = '';
  let sessionEpoch = 0;
  let navListener = null;
  let hashListener = null;
  let urlObserver = null;
  const pendingTimers = new Set();

  function normalizeText(str) {
    return typeof str === 'string' ? str.replace(/\s+/g, ' ').trim() : '';
  }

  function clampDelayMs(val) {
    const parsed = typeof val === 'number'
      ? val
      : parseInt(val === null || val === undefined ? '' : String(val), 10);
    if (!Number.isFinite(parsed)) {
      return AUTOMATOR_DEFAULTS.autoAdvanceDelayMs;
    }
    return Math.min(10000, Math.max(1000, Math.round(parsed)));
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

  async function readSettings(options) {
    const override = options && options.settings && typeof options.settings === 'object'
      ? options.settings
      : (options && typeof options === 'object' ? options : null);

    let stored = {};
    if (!override && typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && typeof chrome.storage.local.get === 'function') {
      try {
        stored = await chrome.storage.local.get(Object.keys(AUTOMATOR_DEFAULTS));
      } catch {
        stored = {};
      }
    }

    const merged = {
      ...AUTOMATOR_DEFAULTS,
      ...(stored || {}),
      ...(override || {})
    };
    merged.autoAdvanceDelayMs = clampDelayMs(merged.autoAdvanceDelayMs);
    merged.automateVideosAudio = Boolean(merged.automateVideosAudio);
    merged.automateReadings = Boolean(merged.automateReadings);
    merged.automateUngradedPlugins = Boolean(merged.automateUngradedPlugins);
    merged.pauseOnAssignments = Boolean(merged.pauseOnAssignments);
    merged.autoAdvanceEnabled = Boolean(merged.autoAdvanceEnabled);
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
    if (!el) return false;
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
    while (cur) {
      if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) {
        return false;
      }
      cur = cur.parentElement || (cur.parentNode && cur.parentNode.nodeType === 1 ? cur.parentNode : null);
    }

    const win = (el.ownerDocument && el.ownerDocument.defaultView) || (typeof window !== 'undefined' ? window : null);
    if (win && typeof win.getComputedStyle === 'function') {
      try {
        const cs = win.getComputedStyle(el);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
      } catch {
        // Ignore computed style failures in synthetic DOMs
      }
      if (typeof el.getBoundingClientRect === 'function') {
        try {
          const rect = el.getBoundingClientRect();
          if (
            rect &&
            typeof rect.width === 'number' &&
            typeof rect.height === 'number' &&
            rect.width === 0 &&
            rect.height === 0
          ) {
            return false;
          }
        } catch {
          // Ignore layout failures in synthetic DOMs
        }
      }
    }

    if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) {
      return false;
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
    if (typeof document.querySelector === 'function') {
      return document.querySelector('main, [role="main"], #main-content, .rc-ItemLayout') || document.body || null;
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

  async function waitForPlayableMedia(preferType, maxWaitMs = 6000) {
    const startEpoch = sessionEpoch;
    const startedWhileRunning = autoAdvanceRunning;
    const timeoutMs = Number.isFinite(maxWaitMs) ? Math.max(0, maxWaitMs) : 6000;

    const immediate = findPlayableMedia(preferType);
    if (isMediaMetadataReady(immediate)) {
      return immediate;
    }

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await waitCancellable(250);
      if (sessionEpoch !== startEpoch || (startedWhileRunning && !autoAdvanceRunning)) {
        return null;
      }
      const candidate = findPlayableMedia(preferType);
      if (isMediaMetadataReady(candidate)) {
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

    const isDialoguePath = /\/(?:dialogue|discussionPrompt|ungradedWidget|ungradedLti)\//i.test(pathname);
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

    if (/\/(?:exam|quiz|assignment-submission|gradedLti)\//i.test(pathname)) {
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

    if (/\/(?:ungradedWidget|ungradedLti|dialogue|discussionPrompt)\//i.test(pathname)) {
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

    return {
      ok: true,
      url: `https://www.coursera.org/learn/${courseSlug}/peer/${itemId}/${itemSlug}/review/${submissionId}`,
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
   * Complete a <video> or <audio> element by muting, seeking near end, and triggering ended.
   */
  async function completeMediaElement(mediaEl, preferType) {
    const resolvedEl = mediaEl || await waitForPlayableMedia(preferType || 'video', 6000) || findPlayableMedia(preferType || 'video');
    if (!resolvedEl) {
      const msg = 'No playable video or audio element found on this page.';
      return { ok: false, itemType: preferType || 'video', status: 'failed', message: msg, error: msg };
    }

    const mediaType = resolvedEl.tagName ? resolvedEl.tagName.toLowerCase() : (preferType || 'video');
    const ready = await waitForMediaMetadata(resolvedEl, 6000);
    if (!ready || !Number.isFinite(resolvedEl.duration) || resolvedEl.duration <= 0) {
      const msg = 'Media metadata not loaded yet. Press play once and retry.';
      return { ok: false, itemType: mediaType, status: 'failed', message: msg, error: msg };
    }

    const prevMuted = Boolean(resolvedEl.muted);
    let endedObserved = false;
    const onEnded = () => {
      endedObserved = true;
    };

    try {
      resolvedEl.muted = true;
      resolvedEl.currentTime = Math.max(0, resolvedEl.duration - 0.5);

      if (typeof resolvedEl.addEventListener === 'function') {
        resolvedEl.addEventListener('ended', onEnded);
      }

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

      await new Promise((resolve) => {
        let done = false;
        let waitTimer = null;
        const finishWait = () => {
          if (done) return;
          done = true;
          if (typeof resolvedEl.removeEventListener === 'function') {
            resolvedEl.removeEventListener('ended', onEarlyEnded);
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
        waitTimer = scheduleTimer(finishWait, 600);
      });

      resolvedEl.currentTime = resolvedEl.duration;
      if (!endedObserved && !resolvedEl.ended && typeof resolvedEl.dispatchEvent === 'function') {
        resolvedEl.dispatchEvent(createSafeEvent(resolvedEl, 'ended'));
      }
    } finally {
      if (typeof resolvedEl.removeEventListener === 'function') {
        resolvedEl.removeEventListener('ended', onEnded);
      }
      resolvedEl.muted = prevMuted;
    }

    return {
      ok: true,
      itemType: mediaType,
      status: 'completed',
      message: `${mediaType === 'audio' ? 'Audio' : 'Video'} marked complete.`
    };
  }

  function scrollPageToBottom() {
    if (typeof document !== 'undefined') {
      const scrollTargets = findVisibleElements('.rc-ReadingItem, [data-testid="reading-item"], main, [role="main"]');
      for (const el of scrollTargets) {
        try {
          if (el.scrollHeight > el.clientHeight) {
            if (typeof el.scrollTo === 'function') {
              el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
            } else {
              el.scrollTop = el.scrollHeight;
            }
          }
        } catch {
          // Ignore scroll errors on synthetic elements
        }
      }
    }

    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function' && typeof document !== 'undefined') {
      try {
        const docHeight = (document.documentElement && document.documentElement.scrollHeight) ||
          (document.body && document.body.scrollHeight) || 0;
        window.scrollTo({ top: docHeight, behavior: 'smooth' });
      } catch {
        // Ignore scroll failures
      }
    }
  }

  /**
   * Complete a reading, supplement, or ungraded plugin/dialogue item.
   */
  async function completeReadingOrSupplement(itemType) {
    const resolvedType = itemType || 'reading';

    if (isItemCompleted()) {
      return {
        ok: true,
        itemType: resolvedType,
        status: 'already_completed',
        message: 'Item is already completed.'
      };
    }

    scrollPageToBottom();

    const mainRoot = getMainContentRoot();
    const mediaSearchRoot = mainRoot && typeof mainRoot.querySelectorAll === 'function' ? mainRoot : document;
    const embeddedMedia = mediaSearchRoot && typeof mediaSearchRoot.querySelectorAll === 'function'
      ? Array.from(mediaSearchRoot.querySelectorAll('video, audio')).filter(
          (el) => !isInsideSidebarOrNav(el) && isVisibleNode(el)
        )
      : [];
    for (const mediaEl of embeddedMedia) {
      await completeMediaElement(mediaEl);
    }

    const btn = findCompletionButton();
    if (btn && !isBlockedControl(btn)) {
      if (typeof btn.click === 'function') {
        btn.click();
      }
      await waitCancellable(400);
      return {
        ok: true,
        itemType: resolvedType,
        status: 'completed',
        message: 'Marked item as completed.'
      };
    }

    return {
      ok: true,
      itemType: resolvedType,
      status: 'scrolled',
      message: 'Scrolled item (no Mark Complete button found).'
    };
  }

  /**
   * Classify the active page and execute the appropriate completion flow.
   */
  async function completeCurrentItem(options) {
    const classification = detectCurrentCourseItem();
    const itemType = classification.itemType;
    const settings = await readSettings(options);

    if (itemType === 'quiz_or_assignment') {
      const msg = 'Paused: Quiz or Assignment detected. Use Solve This Quiz (Ctrl+Shift+S).';
      return { ok: false, itemType, status: 'paused', message: msg, error: msg };
    }
    if (itemType === 'peer_assignment') {
      const msg = 'Paused: Peer-Graded Assignment detected. Review and submit manually.';
      return { ok: false, itemType, status: 'paused', message: msg, error: msg };
    }
    if (itemType === 'code_lab') {
      const msg = 'Paused: Code Lab / Notebook detected. Complete manually.';
      return { ok: false, itemType, status: 'paused', message: msg, error: msg };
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

      const waitMs = options && Number.isFinite(options.mediaWaitMs) ? options.mediaWaitMs : 6000;
      const readyMedia = await waitForPlayableMedia(itemType, waitMs);
      const primaryMedia = readyMedia || findPlayableMedia(itemType);

      if (!primaryMedia) {
        const msg = 'No playable video or audio element found on this page.';
        return { ok: false, itemType, status: 'failed', message: msg, error: msg };
      }

      if (!isMediaMetadataReady(primaryMedia)) {
        const msg = 'Media metadata not loaded yet. Press play once and retry.';
        return { ok: false, itemType, status: 'failed', message: msg, error: msg };
      }

      const mediaRes = await completeMediaElement(primaryMedia, itemType);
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
      return await completeReadingOrSupplement('reading');
    }

    if (itemType === 'ungraded_plugin') {
      if (!settings.automateUngradedPlugins) {
        const msg = 'Ungraded Plugin/Dialogue automation is disabled in Settings.';
        return { ok: false, itemType, status: 'disabled_by_setting', message: msg, error: msg };
      }
      return await completeReadingOrSupplement('ungraded_plugin');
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

    const prioritySelectors = [
      'button[data-testid="next-item-button"]',
      'a[data-testid="next-item-link"]',
      'a[data-testid="next-item-button"]'
    ];

    for (const sel of prioritySelectors) {
      const candidates = Array.from(document.querySelectorAll(sel));
      for (const el of candidates) {
        if (isControlEnabled(el) && !isBlockedControl(el)) {
          return el;
        }
      }
    }

    const controls = Array.from(document.querySelectorAll('button, a[href], [role="button"]'));
    for (const el of controls) {
      if (!isControlEnabled(el) || isBlockedControl(el)) continue;
      const text = normalizeText(el.textContent);
      const aria = normalizeText(el.getAttribute ? el.getAttribute('aria-label') : '');
      if (NEXT_ITEM_TEXT_RE.test(text) || NEXT_ITEM_TEXT_RE.test(aria)) {
        return el;
      }
    }

    return null;
  }

  function clickNextItem(nextBtn) {
    const btn = nextBtn || findNextItemButton();
    if (!btn || isBlockedControl(btn) || !isControlEnabled(btn)) {
      return false;
    }
    if (typeof btn.click === 'function') {
      btn.click();
    }
    return true;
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

    // Step 2: Poll every 250ms until the new item's content is genuinely ready
    while (true) {
      if (sessionEpoch !== startEpoch || (startedWhileRunning && !autoAdvanceRunning)) {
        return false;
      }

      const itemType = detectCurrentCourseItem().itemType;
      if (itemType === 'quiz_or_assignment' || itemType === 'peer_assignment' || itemType === 'code_lab') {
        await waitCancellable(900);
        if (sessionEpoch !== startEpoch || (startedWhileRunning && !autoAdvanceRunning)) {
          return false;
        }
        return true;
      }

      if (isViewContentReadyForSnapshot(navSnapshot, itemType)) {
        if (itemType === 'reading' || itemType === 'ungraded_plugin') {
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
    if (findPlayableMedia()) return true;
    if (findCompletionButton()) return true;
    if (findVisibleElements(LAB_IFRAME_SELECTOR).length > 0) return true;
    const pathname = getEffectiveLocation().pathname;
    if (hasQuizContainers(pathname)) return true;
    if (/\/(?:peer|exam|quiz|assignment-submission|gradedLti)\//i.test(pathname)) return true;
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

  function handleRouteChange() {
    if (!autoAdvanceRunning || isStepRunning) return;
    const nextHref = getEffectiveLocation().href;
    if (!nextHref || nextHref === lastObservedHref || nextHref === lastCompletedUrl) return;
    const prevSnapshot = {
      prevUrl: lastObservedHref,
      prevTitle: getCurrentItemHeading()
    };
    lastObservedHref = nextHref;
    const startEpoch = sessionEpoch;

    void (async () => {
      await waitForNextViewMounted(prevSnapshot, 6500);
      if (!autoAdvanceRunning || isStepRunning || sessionEpoch !== startEpoch) return;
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
    if (!autoAdvanceRunning || isStepRunning) return null;
    const currentUrl = getEffectiveLocation().href;
    if (lastCompletedUrl && currentUrl && lastCompletedUrl === currentUrl) {
      return null;
    }

    isStepRunning = true;
    const startEpoch = sessionEpoch;
    try {
      renderAutoPill('Auto-Advance: Working...');
      const settings = await readSettings();
      const res = await completeCurrentItem({ settings });

      if (!autoAdvanceRunning || sessionEpoch !== startEpoch) {
        return res;
      }

      const isAssignmentOrQuiz =
        res.itemType === 'quiz_or_assignment' ||
        res.itemType === 'peer_assignment' ||
        res.itemType === 'code_lab';
      const isDisabledType = res.status === 'disabled_by_setting';

      if (!res.ok) {
        if ((isAssignmentOrQuiz || isDisabledType) && settings.pauseOnAssignments === true) {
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

      lastCompletedUrl = currentUrl;
      const delayMs = clampDelayMs(settings.autoAdvanceDelayMs);
      if (res.ok) {
        renderAutoPill(`Auto-Advance: Next in ${(delayMs / 1000).toFixed(1)}s...`);
      }
      await waitCancellable(delayMs);

      if (!autoAdvanceRunning || sessionEpoch !== startEpoch) {
        return res;
      }

      const nextBtn = findNextItemButton();
      if (!nextBtn || isBlockedControl(nextBtn)) {
        await stopAutoAdvance('Reached end of module/course.');
        return res;
      }

      const navSnapshot = {
        prevUrl: getEffectiveLocation().href,
        prevTitle: getCurrentItemHeading()
      };

      renderAutoPill('Auto-Advance: Advancing...');
      clickNextItem(nextBtn);

      const mounted = await waitForNextViewMounted(navSnapshot, 6500);
      if (!autoAdvanceRunning || sessionEpoch !== startEpoch) {
        return res;
      }

      lastObservedHref = getEffectiveLocation().href;
      if (mounted) {
        scheduleTimer(() => {
          if (autoAdvanceRunning && sessionEpoch === startEpoch) {
            void runAutoAdvanceStep();
          }
        }, 0);
      }
      return res;
    } catch (err) {
      const msg = (err && err.message) || 'Auto-Advance encountered an unexpected error.';
      await stopAutoAdvance(msg);
      return { ok: false, status: 'failed', message: msg, error: msg };
    } finally {
      isStepRunning = false;
    }
  }

  async function startAutoAdvance() {
    autoAdvanceRunning = true;
    isStepRunning = false;
    lastCompletedUrl = '';
    sessionEpoch += 1;
    const startEpoch = sessionEpoch;

    await persistAutoAdvanceEnabled(true);
    renderAutoPill('Auto-Advance: Running...');
    attachSpaWatcher();
    notifyToast('Auto-Advance enabled.', 'info');

    scheduleTimer(() => {
      if (autoAdvanceRunning && sessionEpoch === startEpoch) {
        void runAutoAdvanceStep();
      }
    }, 0);

    return { ok: true, enabled: true, message: 'Auto-Advance started.' };
  }

  async function stopAutoAdvance(reason) {
    const msg = reason || 'Auto-Advance stopped.';
    autoAdvanceRunning = false;
    isStepRunning = false;
    sessionEpoch += 1;
    clearAllTimers();
    detachSpaWatcher();
    removeAutoPill();
    await persistAutoAdvanceEnabled(false);
    notifyToast(msg, 'info');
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
    const settings = await readSettings();
    if (!settings.autoAdvanceEnabled || autoAdvanceRunning) {
      return { ok: true, resumed: false };
    }

    autoAdvanceRunning = true;
    isStepRunning = false;
    lastCompletedUrl = '';
    sessionEpoch += 1;
    const startEpoch = sessionEpoch;
    renderAutoPill('Auto-Advance: Resuming...');
    attachSpaWatcher();

    scheduleTimer(() => {
      void (async () => {
        await waitForViewReady(1500);
        if (autoAdvanceRunning && sessionEpoch === startEpoch) {
          await runAutoAdvanceStep();
        }
      })();
    }, 200);

    return { ok: true, resumed: true };
  }

  function cleanup() {
    sessionEpoch += 1;
    clearAllTimers();
    detachSpaWatcher();
    autoAdvanceRunning = false;
    isStepRunning = false;
    lastCompletedUrl = '';
    removeAutoPill();
  }

  window.CQS.automator = {
    getMainContentRoot,
    isInsideSidebarOrNav,
    getCurrentItemHeading,
    findCompletionButton,
    isItemCompleted,
    findPlayableMedia,
    waitForPlayableMedia,
    findNextItemButton,
    clickNextItem,
    waitForNextViewMounted,
    detectCurrentCourseItem,
    detectCurrentItemType: () => detectCurrentCourseItem().itemType,
    getShareableLink,
    completeMediaElement,
    completeReadingOrSupplement,
    completeCurrentItem,
    startAutoAdvance,
    stopAutoAdvance,
    getAutoAdvanceStatus,
    resumeAutoAdvanceIfEnabled,
    runAutoAdvanceStep,
    cleanup
  };
})();
