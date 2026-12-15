(function () {
  'use strict';

  window.CQS = window.CQS || {};

  if (window.CQS.dialogueAgent && typeof window.CQS.dialogueAgent.cleanup === 'function') {
    try {
      window.CQS.dialogueAgent.cleanup();
    } catch {
      // Ignore cleanup errors from prior injection
    }
  }

  const activeTimers = new Set();
  const activeObservers = new Set();
  let aborted = false;

  const FORBIDDEN_BUTTON_RE = /honor\s*code|submit\s*(quiz|exam|assignment|test)|start\s*assignment|resume\s*assignment|try\s*again|reattempt/i;

  function normalizeText(str) {
    if (window.CQS.dom && typeof window.CQS.dom.normalizeWhitespace === 'function') {
      return window.CQS.dom.normalizeWhitespace(str);
    }
    return typeof str === 'string' ? str.replace(/\s+/g, ' ').trim() : '';
  }

  function cleanElText(el) {
    if (!el) return '';
    if (window.CQS.dom && typeof window.CQS.dom.cleanText === 'function') {
      return window.CQS.dom.cleanText(el);
    }
    return normalizeText(el.innerText || el.textContent || '');
  }

  function trackTimeout(fn, ms) {
    const id = setTimeout(() => {
      activeTimers.delete(id);
      fn();
    }, ms);
    activeTimers.add(id);
    return id;
  }

  function clearTrackedTimeout(id) {
    if (id !== null && id !== undefined) {
      clearTimeout(id);
      activeTimers.delete(id);
    }
  }

  function sleepCancellable(ms) {
    return new Promise((resolve) => {
      if (aborted || ms <= 0) {
        resolve(!aborted);
        return;
      }
      const id = trackTimeout(() => resolve(!aborted), ms);
      if (aborted) {
        clearTrackedTimeout(id);
        resolve(false);
      }
    });
  }

  function randomInt(min, max) {
    const lo = Math.ceil(min);
    const hi = Math.floor(max);
    return Math.floor(Math.random() * (hi - lo + 1)) + lo;
  }

  function clampTurns(val) {
    const num = typeof val === 'number' ? val : parseInt(String(val || ''), 10);
    if (!Number.isFinite(num)) return 12;
    return Math.min(12, Math.max(1, Math.round(num)));
  }

  function getMainRoot() {
    if (typeof document === 'undefined') return null;
    const domUtils = typeof window !== 'undefined' && window.CQS && (window.CQS.domUtils || window.CQS.dom);
    if (domUtils && typeof domUtils.getCourseMainContainer === 'function') {
      return domUtils.getCourseMainContainer(document);
    }
    return (
      document.querySelector('main, [role="main"], #rendered-content') ||
      document.body ||
      null
    );
  }

  function isInsideNavOrSidebar(el) {
    if (!el || typeof el.closest !== 'function') return false;
    return Boolean(
      el.closest('nav, aside, [role="navigation"], [data-testid*="sidebar" i], [class*="sidebar" i]')
    );
  }

  function isElementVisible(el) {
    const domUtils = typeof window !== 'undefined' && window.CQS && (window.CQS.domUtils || window.CQS.dom);
    if (domUtils && typeof domUtils.isElementVisible === 'function') {
      return domUtils.isElementVisible(el);
    }
    if (!el || el.isConnected === false) return false;
    if (el.hidden) return false;
    if (typeof el.getAttribute === 'function' && el.getAttribute('aria-hidden') === 'true') {
      return false;
    }
    if (typeof el.closest === 'function' && el.closest('[hidden], [aria-hidden="true"]')) {
      return false;
    }
    if (typeof getComputedStyle === 'function') {
      try {
        const style = getComputedStyle(el);
        if (style && (style.display === 'none' || style.visibility === 'hidden')) {
          return false;
        }
      } catch {
        // Ignore computed style issues on detached/synthetic elements
      }
    }
    return true;
  }

  function isElementEnabled(el) {
    if (!el) return false;
    if (el.disabled) return false;
    if (typeof el.getAttribute === 'function' && el.getAttribute('aria-disabled') === 'true') {
      return false;
    }
    return true;
  }

  function getButtonLabel(el) {
    if (!el) return '';
    const aria = typeof el.getAttribute === 'function' ? el.getAttribute('aria-label') || '' : '';
    return normalizeText(cleanElText(el) || aria);
  }

  function isForbiddenButton(el) {
    const label = getButtonLabel(el);
    return FORBIDDEN_BUTTON_RE.test(label);
  }

  function isCoachDialoguePage() {
    if (typeof document === 'undefined' || typeof location === 'undefined') return false;
    const main = getMainRoot();
    if (!main || !isElementVisible(main)) return false;
    if (
      main === document.body &&
      !Array.from(main.children || []).some((ch) => !isInsideNavOrSidebar(ch) && isElementVisible(ch))
    ) {
      return false;
    }
    const url = location.href || '';
    if (/\/(?:dialogue|coach)(?:\/|$|\?)/i.test(url)) return true;
    const hasDialogueMarkers = Boolean(
      main.querySelector(
        '[data-testid*="dialogue" i], [data-testid*="roleplay" i], [data-testid*="coach" i], [class*="dialogue" i]'
      )
    );
    if (hasDialogueMarkers) return true;
    const buttons = Array.from(main.querySelectorAll('button, a, [role="button"]'));
    return buttons.some((btn) =>
      !isInsideNavOrSidebar(btn) &&
      isElementVisible(btn) &&
      /^(?:start|resume|continue|begin)\s+dialogue$|use\s+text\s+chat|switch\s+to\s+text/i.test(getButtonLabel(btn))
    );
  }

  function isDiscussionPromptPage() {
    if (typeof document === 'undefined' || typeof location === 'undefined') return false;
    const main = getMainRoot();
    if (!main || !isElementVisible(main)) return false;
    if (
      main === document.body &&
      !Array.from(main.children || []).some((ch) => !isInsideNavOrSidebar(ch) && isElementVisible(ch))
    ) {
      return false;
    }
    const url = location.href || '';
    if (/\/discussionPrompt(?:\/|$|\?)|\/discussions?(?:\/|$|\?)/i.test(url)) return true;
    return Boolean(
      main.querySelector('[data-testid*="discussion" i], [class*="discussion" i], [data-testid*="forum" i]')
    );
  }

  function findClickableByPattern(root, pattern) {
    if (!root) return null;
    const candidates = Array.from(root.querySelectorAll('button, [role="button"], a[role="tab"], [role="tab"], a'));
    for (const el of candidates) {
      if (isInsideNavOrSidebar(el)) continue;
      if (!isElementVisible(el) || !isElementEnabled(el)) continue;
      if (isForbiddenButton(el)) continue;
      const label = getButtonLabel(el);
      if (pattern.test(label)) {
        return el;
      }
    }
    return null;
  }

  function isDialogueLoading(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return false;
    const spinners = Array.from(
      root.querySelectorAll('[role="progressbar"], .rc-Loading, [data-testid*="loading" i], [class*="Spinner" i], [class*="Skeleton" i]')
    );
    if (spinners.some((el) => !isInsideNavOrSidebar(el) && isElementVisible(el))) {
      return true;
    }
    const text = cleanElText(root);
    return /^loading\.{0,3}$/i.test(text);
  }

  function selectTextChatMode() {
    const main = getMainRoot();
    const dialog = typeof document !== 'undefined' ? document.querySelector('[role="dialog"]') : null;
    const pattern = /use\s+text\s+chat|switch\s+to\s+text|^text\s+chat$/i;
    const target = findClickableByPattern(main, pattern) || findClickableByPattern(dialog, pattern);
    if (target && typeof target.click === 'function') {
      const label = getButtonLabel(target);
      target.click();
      return { ok: true, switched: true, label };
    }
    return { ok: true, switched: false };
  }

  function isMilestoneCompleted(el) {
    if (!el) return false;
    if (typeof el.getAttribute === 'function') {
      if (el.getAttribute('aria-checked') === 'true' || el.getAttribute('data-completed') === 'true') {
        return true;
      }
    }
    const checkbox = el.querySelector && el.querySelector('input[type="checkbox"]');
    if (checkbox && checkbox.checked) return true;
    const statusIcon = el.querySelector && el.querySelector(
      '[data-testid*="complete" i], [aria-label*="completed" i], [class*="completed" i]'
    );
    return Boolean(statusIcon);
  }

  function classifyMessageRole(el, text) {
    const hints = [
      el.getAttribute && (el.getAttribute('data-testid') || ''),
      el.getAttribute && (el.getAttribute('data-author') || ''),
      el.getAttribute && (el.getAttribute('aria-label') || ''),
      el.className || ''
    ].join(' ').toLowerCase();

    if (/user|student|learner|self|outgoing|\byou\b/.test(hints) || /^you:/i.test(text)) {
      return 'student';
    }
    if (/system|milestone|notice/.test(hints)) {
      return 'system';
    }
    return 'coach';
  }

  function scrapeDialogueContext() {
    const main = getMainRoot();
    if (!main) {
      return {
        title: '',
        overview: '',
        milestones: [],
        messages: [],
        completedCount: 0,
        totalMilestones: 0
      };
    }

    const headings = Array.from(main.querySelectorAll('h1, h2')).filter(
      (h) => !isInsideNavOrSidebar(h) && isElementVisible(h)
    );
    const title = headings.length > 0 ? cleanElText(headings[0]) : '';

    const overviewParts = [];
    const overviewNodes = Array.from(
      main.querySelectorAll(
        '[data-testid*="overview" i], [data-testid*="scenario" i], [data-testid*="prompt" i], [class*="overview" i], [class*="scenario" i]'
      )
    );
    for (const node of overviewNodes) {
      if (isInsideNavOrSidebar(node) || !isElementVisible(node)) continue;
      const txt = cleanElText(node);
      if (txt && !overviewParts.includes(txt)) {
        overviewParts.push(txt);
      }
    }
    if (overviewParts.length === 0) {
      const paragraphs = Array.from(main.querySelectorAll('p')).filter(
        (p) => !isInsideNavOrSidebar(p) && isElementVisible(p) && !p.closest('[role="log"], [data-testid*="message" i]')
      );
      for (const p of paragraphs.slice(0, 4)) {
        const txt = cleanElText(p);
        if (txt && txt.length > 20) overviewParts.push(txt);
      }
    }

    const milestones = [];
    const seenMilestones = new Set();
    const milestoneContainers = Array.from(
      main.querySelectorAll(
        '[data-testid*="task" i], [data-testid*="milestone" i], [data-testid*="checklist" i], [class*="milestone" i], [class*="checklist" i]'
      )
    );
    const milestoneItems = milestoneContainers.length > 0
      ? milestoneContainers.flatMap((c) => Array.from(c.querySelectorAll('li, [role="listitem"]')))
      : Array.from(main.querySelectorAll('ul li, ol li')).filter(
          (li) => !isInsideNavOrSidebar(li) && !li.closest('[role="log"], [data-testid*="message" i]')
        );

    for (const item of milestoneItems) {
      if (isInsideNavOrSidebar(item) || !isElementVisible(item)) continue;
      const txt = cleanElText(item);
      if (!txt || seenMilestones.has(txt)) continue;
      seenMilestones.add(txt);
      milestones.push({
        text: txt,
        completed: isMilestoneCompleted(item)
      });
    }

    const messages = [];
    const seenMsgEls = new Set();
    const msgNodes = Array.from(
      main.querySelectorAll(
        '[data-testid*="message" i], [class*="chat-message" i], [class*="message-bubble" i], [role="log"] > div, [role="log"] > li'
      )
    );
    for (const node of msgNodes) {
      if (seenMsgEls.has(node) || isInsideNavOrSidebar(node) || !isElementVisible(node)) continue;
      if (node.querySelector('textarea, [contenteditable="true"]')) continue;
      seenMsgEls.add(node);
      const txt = cleanElText(node);
      if (!txt) continue;
      messages.push({
        role: classifyMessageRole(node, txt),
        text: txt
      });
    }

    const completedCount = milestones.filter((m) => m.completed).length;
    return {
      title,
      overview: overviewParts.join('\n').slice(0, 2500),
      milestones,
      messages,
      completedCount,
      totalMilestones: milestones.length
    };
  }

  function hasCompletedBanner(main) {
    if (!main) return false;
    const statusEls = Array.from(
      main.querySelectorAll(
        '[data-testid*="complete" i], [data-testid*="banner" i], [role="status"], [aria-live], [class*="complete" i], [class*="banner" i]'
      )
    );
    for (const el of statusEls) {
      if (isInsideNavOrSidebar(el) || !isElementVisible(el)) continue;
      const txt = cleanElText(el);
      if (!txt || /mark\s+as\s+complete/i.test(txt)) continue;
      if (/\b0\s+of\b|\b0\/\d+/i.test(txt)) continue;
      if (
        /^(completed|activity completed|all tasks completed|milestone completed|role\s*play complete)/i.test(txt) ||
        /\b(all tasks completed|all milestones completed|all scenarios?\s+(?:are\s+)?complete|you['’]?ve completed|dialogue completed)\b/i.test(txt)
      ) {
        return true;
      }
    }
    return false;
  }

  function findMarkAsCompletedButton(main) {
    return findClickableByPattern(main, /^mark\s+as\s+completed?$|^complete\s+item$/i);
  }

  function findFinishDialogueButton(main) {
    return findClickableByPattern(main, /^(?:finish(?:\s+dialogue)?|complete\s+dialogue|end\s+dialogue)$/i);
  }

  function isDialogueCompleted() {
    const main = getMainRoot();
    if (!main) return false;
    const markBtn = findMarkAsCompletedButton(main);
    if (markBtn && typeof markBtn.click === 'function') {
      markBtn.click();
      return true;
    }
    const bannerDone = hasCompletedBanner(main);
    const ctx = scrapeDialogueContext();
    const milestonesDone = ctx.totalMilestones > 0 && ctx.completedCount === ctx.totalMilestones;
    if (bannerDone || milestonesDone) {
      const finishBtn = findFinishDialogueButton(main);
      if (finishBtn && typeof finishBtn.click === 'function') {
        finishBtn.click();
      }
      return true;
    }
    const explicitCompleteBtn = findClickableByPattern(main, /^complete\s+dialogue$/i);
    if (explicitCompleteBtn && typeof explicitCompleteBtn.click === 'function') {
      explicitCompleteBtn.click();
      return true;
    }
    return false;
  }

  async function ensureDialogueStarted(main, options = {}) {
    if (!main) return { ok: false };
    if (findChatComposer(main)) {
      return { ok: true, started: false };
    }

    const startPattern = /^(?:start|resume|continue|begin)\s+dialogue$/i;
    const body = typeof document !== 'undefined' ? document.body : null;
    const startBtn = findClickableByPattern(main, startPattern) || findClickableByPattern(body, startPattern);
    if (!startBtn || typeof startBtn.click !== 'function') {
      return { ok: true, started: false };
    }

    startBtn.click();
    const waitLimit = typeof options.startWaitMs === 'number' && options.startWaitMs > 0 ? options.startWaitMs : 8000;
    const deadline = Date.now() + waitLimit;

    while (Date.now() < deadline) {
      if (aborted) {
        return { ok: false, aborted: true };
      }
      await sleepCancellable(250);
      if (aborted) {
        return { ok: false, aborted: true };
      }
      const activeMain = getMainRoot() || main;
      if (isDialogueLoading(activeMain)) {
        continue;
      }
      if (isDialogueCompleted()) {
        return { ok: true, started: true, completed: true };
      }
      const switched = selectTextChatMode();
      if (switched && switched.switched) {
        await sleepCancellable(250);
      }
      if (findChatComposer(getMainRoot() || activeMain)) {
        return { ok: true, started: true };
      }
    }

    return { ok: true, started: true, timedOut: true };
  }

  function findChatComposer(main) {
    if (!main) return null;
    const selectors = [
      'textarea',
      '[contenteditable="true"]',
      '[role="textbox"]',
      'input[type="text"]'
    ];
    const candidates = Array.from(main.querySelectorAll(selectors.join(', ')));
    for (const el of candidates) {
      if (isInsideNavOrSidebar(el)) continue;
      if (!isElementVisible(el) || !isElementEnabled(el)) continue;
      if (el.readOnly) continue;
      const typeAttr = (el.getAttribute && el.getAttribute('type')) || '';
      if (typeAttr.toLowerCase() === 'search') continue;
      const roleAttr = (el.getAttribute && el.getAttribute('role')) || '';
      const placeholder = (el.getAttribute && el.getAttribute('placeholder')) || '';
      const aria = (el.getAttribute && el.getAttribute('aria-label')) || '';
      if (/search/i.test(placeholder) || /search/i.test(aria) || roleAttr === 'searchbox') continue;
      return el;
    }
    return null;
  }

  async function injectComposerText(composer, text) {
    if (!composer) return { ok: false, error: 'Composer not found.' };
    const value = typeof text === 'string' ? text : String(text || '');
    const injectors = window.CQS && window.CQS.injectors;

    if (composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT') {
      if (injectors && typeof injectors.setNativeValue === 'function') {
        injectors.setNativeValue(composer, value);
      } else {
        composer.value = value;
        const win = (composer.ownerDocument && composer.ownerDocument.defaultView) || window;
        const EventCtor = (win && win.Event) || Event;
        composer.dispatchEvent(new EventCtor('input', { bubbles: true }));
        composer.dispatchEvent(new EventCtor('change', { bubbles: true }));
      }
      return { ok: true };
    }

    if (injectors && typeof injectors.insertDraftContent === 'function') {
      return await injectors.insertDraftContent({ elements: [composer], type: 'discussion' }, value);
    }

    // Minimal safe DOM fallback if injectors module is not loaded
    const doc = composer.ownerDocument || document;
    while (composer.firstChild) {
      composer.removeChild(composer.firstChild);
    }
    const p = doc.createElement('p');
    p.appendChild(doc.createTextNode(value));
    composer.appendChild(p);
    composer.dispatchEvent(new Event('input', { bubbles: true }));
    composer.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true };
  }

  function findSendButton(composer, main) {
    const scope = (composer && typeof composer.closest === 'function' && composer.closest('form')) || main;
    const pattern = /^send(\s+message)?$|submit\s+message/i;
    const explicit = findClickableByPattern(scope, pattern) || findClickableByPattern(main, pattern);
    if (explicit) return explicit;

    if (scope) {
      const submitBtns = Array.from(scope.querySelectorAll('button[type="submit"], button[aria-label*="send" i]'));
      for (const btn of submitBtns) {
        if (isInsideNavOrSidebar(btn) || !isElementVisible(btn) || !isElementEnabled(btn)) continue;
        if (isForbiddenButton(btn)) continue;
        return btn;
      }
    }
    return null;
  }

  function waitForDialogueUpdate(main, previousCount, timeoutMs) {
    const limit = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 15000;
    return new Promise((resolve) => {
      if (aborted) {
        resolve({ updated: false, aborted: true });
        return;
      }
      let settled = false;
      let observer = null;
      let timerId = null;

      function finish(result) {
        if (settled) return;
        settled = true;
        if (observer) {
          observer.disconnect();
          activeObservers.delete(observer);
        }
        clearTrackedTimeout(timerId);
        resolve(result);
      }

      function checkNow() {
        if (aborted) {
          finish({ updated: false, aborted: true });
          return;
        }
        if (hasCompletedBanner(main) || findMarkAsCompletedButton(main)) {
          finish({ updated: true, completed: true });
          return;
        }
        const ctx = scrapeDialogueContext();
        const latest = ctx.messages[ctx.messages.length - 1];
        if (ctx.messages.length > previousCount && (!latest || latest.role !== 'student')) {
          finish({ updated: true, completed: false });
        }
      }

      if (typeof MutationObserver === 'function' && main) {
        observer = new MutationObserver(() => checkNow());
        activeObservers.add(observer);
        observer.observe(main, { childList: true, subtree: true, characterData: true });
      }

      timerId = trackTimeout(() => finish({ updated: false, timedOut: true }), limit);
      checkNow();
    });
  }

  function requestAgentCompletion(payload) {
    if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
      return Promise.resolve({ ok: false, error: 'Extension messaging runtime is unavailable.' });
    }
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(
          { type: 'GENERATE_AGENT_COMPLETION', ...payload },
          (response) => {
            const err = chrome.runtime.lastError;
            if (err) {
              resolve({ ok: false, error: err.message || 'Runtime messaging error.' });
              return;
            }
            resolve(response || { ok: false, error: 'Empty response from background script.' });
          }
        );
      } catch (err) {
        resolve({ ok: false, error: err && err.message ? err.message : String(err) });
      }
    });
  }

  function buildCoachPrompts(ctx) {
    const milestoneLines = ctx.milestones.map((m, idx) =>
      `${idx + 1}. [${m.completed ? 'DONE' : 'TODO'}] ${m.text}`
    );
    const recentMsgs = ctx.messages.slice(-8).map((m) => `${m.role.toUpperCase()}: ${m.text}`);

    const systemPrompt =
      'You are an engaged Coursera learner participating in a Coach Role-Play / Socratic dialogue. ' +
      'Respond naturally, concisely (2-4 sentences), professionally, and directly address the Coach\'s latest question or remaining TODO task. ' +
      'Output ONLY the student reply text without quotes or prefixes like "Student:".';

    const userPrompt = [
      ctx.title ? `Activity: ${ctx.title}` : '',
      ctx.overview ? `Scenario Overview:\n${ctx.overview}` : '',
      milestoneLines.length > 0 ? `Task Checklist:\n${milestoneLines.join('\n')}` : '',
      recentMsgs.length > 0 ? `Conversation So Far:\n${recentMsgs.join('\n')}` : 'No prior messages visible; introduce your thoughtful response to the scenario.'
    ].filter(Boolean).join('\n\n');

    return { systemPrompt, userPrompt };
  }

  async function runCoachDialogue(options = {}) {
    aborted = false;
    const maxTurns = clampTurns(options.maxTurns);
    const autoSend = options.autoSend === true;
    let main = getMainRoot();
    if (!main) {
      return { ok: false, error: 'No course content container found on dialogue page.' };
    }

    const startRes = await ensureDialogueStarted(main, options);
    if (aborted || startRes.aborted) {
      return { ok: false, aborted: true, status: 'aborted', turnsUsed: 0 };
    }
    if (startRes.completed) {
      await sleepCancellable(350);
      return { ok: true, status: 'completed', turnsUsed: 0 };
    }

    main = getMainRoot() || main;
    const textSwitch = selectTextChatMode();
    if (textSwitch && textSwitch.switched) {
      await sleepCancellable(250);
    }
    let turnsUsed = 0;

    for (let turn = 0; turn < maxTurns; turn++) {
      if (aborted) {
        return { ok: false, aborted: true, status: 'aborted', turnsUsed };
      }

      main = getMainRoot() || main;
      if (isDialogueCompleted()) {
        await sleepCancellable(350);
        return { ok: true, status: 'completed', turnsUsed };
      }

      const ctx = scrapeDialogueContext();
      let composer = findChatComposer(main);
      if (!composer) {
        const waitComposerMs = typeof options.composerWaitMs === 'number' ? options.composerWaitMs : 1500;
        const composerDeadline = Date.now() + waitComposerMs;
        while (!composer && Date.now() < composerDeadline && !aborted) {
          await sleepCancellable(250);
          selectTextChatMode();
          if (isDialogueCompleted()) {
            await sleepCancellable(350);
            return { ok: true, status: 'completed', turnsUsed };
          }
          main = getMainRoot() || main;
          composer = findChatComposer(main);
        }
      }
      if (!composer) {
        return {
          ok: false,
          error: 'Could not locate visible text chat composer in course workspace.',
          turnsUsed
        };
      }

      const { systemPrompt, userPrompt } = buildCoachPrompts(ctx);
      const llmRes = await requestAgentCompletion({
        systemPrompt,
        userPrompt,
        expectJson: false,
        maxTokens: 350,
        tabId: options.tabId
      });

      if (aborted) {
        return { ok: false, aborted: true, status: 'aborted', turnsUsed };
      }
      if (!llmRes || !llmRes.ok || !normalizeText(llmRes.text)) {
        return {
          ok: false,
          error: (llmRes && llmRes.error) || 'Failed to generate coach dialogue reply.',
          budgetExceeded: Boolean(llmRes && llmRes.budgetExceeded),
          turnsUsed
        };
      }

      const replyText = llmRes.text.trim();
      const injectRes = await injectComposerText(composer, replyText);
      if (!injectRes.ok) {
        return {
          ok: false,
          error: injectRes.error || 'Failed to inject reply into chat composer.',
          draftText: replyText,
          turnsUsed
        };
      }

      if (!autoSend) {
        return {
          ok: true,
          status: 'drafted',
          draftText: replyText,
          turnsUsed: 1
        };
      }

      const delayMs = typeof options.paceDelayMs === 'number'
        ? options.paceDelayMs
        : randomInt(1500, 3500);
      const stayedActive = await sleepCancellable(delayMs);
      if (!stayedActive || aborted) {
        return { ok: false, aborted: true, status: 'aborted', turnsUsed };
      }

      const sendBtn = findSendButton(composer, main);
      if (!sendBtn || typeof sendBtn.click !== 'function') {
        return {
          ok: false,
          error: 'Send button not found or disabled after filling reply.',
          draftText: replyText,
          turnsUsed
        };
      }

      const prevCount = ctx.messages.length;
      sendBtn.click();
      turnsUsed++;

      await waitForDialogueUpdate(main, prevCount, options.replyTimeoutMs || 15000);
      if (aborted) {
        return { ok: false, aborted: true, status: 'aborted', turnsUsed };
      }
      if (isDialogueCompleted()) {
        await sleepCancellable(350);
        return { ok: true, status: 'completed', turnsUsed };
      }
      const finishBtnAfterTurn = findFinishDialogueButton(main);
      if (finishBtnAfterTurn && (hasCompletedBanner(main) || /finish|complete\s+dialogue|end\s+dialogue/i.test(getButtonLabel(finishBtnAfterTurn)))) {
        const ctxAfter = scrapeDialogueContext();
        if (ctxAfter.totalMilestones === 0 || ctxAfter.completedCount === ctxAfter.totalMilestones) {
          finishBtnAfterTurn.click();
          await sleepCancellable(450);
          const markAfter = findMarkAsCompletedButton(main);
          if (markAfter && typeof markAfter.click === 'function') {
            markAfter.click();
            await sleepCancellable(300);
          }
          return { ok: true, status: 'completed', turnsUsed };
        }
      }
    }

    if (isDialogueCompleted()) {
      await sleepCancellable(350);
      return { ok: true, status: 'completed', turnsUsed };
    }
    return { ok: true, status: 'max_turns_reached', turnsUsed };
  }

  function scrapeDiscussionPrompt(main) {
    const headings = Array.from(main.querySelectorAll('h1, h2')).filter(
      (h) => !isInsideNavOrSidebar(h) && isElementVisible(h)
    );
    const title = headings.length > 0 ? cleanElText(headings[0]) : '';

    const sections = Array.from(
      main.querySelectorAll(
        '[data-testid*="prompt" i], [data-testid*="rubric" i], [data-testid*="instruction" i], p, li'
      )
    ).filter((el) => !isInsideNavOrSidebar(el) && isElementVisible(el) && !el.closest('form'));

    const lines = [];
    const seen = new Set();
    for (const el of sections.slice(0, 20)) {
      const txt = cleanElText(el);
      if (txt && txt.length > 10 && !seen.has(txt)) {
        seen.add(txt);
        lines.push(txt);
      }
    }

    return {
      title,
      promptText: lines.join('\n').slice(0, 3500)
    };
  }

  async function runDiscussionPrompt(options = {}) {
    aborted = false;
    const autoPost = options.autoPost === true;
    const main = getMainRoot();
    if (!main) {
      return { ok: false, error: 'No course content container found on discussion page.' };
    }

    if (hasCompletedBanner(main)) {
      return { ok: true, status: 'completed' };
    }

    let composer = findChatComposer(main);
    if (!composer) {
      const revealBtn = findClickableByPattern(
        main,
        /^(reply|create\s+post|add\s+a?\s*reply|write\s+a?\s*post|start\s+a?\s*thread)$/i
      );
      if (revealBtn && typeof revealBtn.click === 'function') {
        revealBtn.click();
        await sleepCancellable(typeof options.revealDelayMs === 'number' ? options.revealDelayMs : 300);
        if (aborted) {
          return { ok: false, aborted: true, status: 'aborted' };
        }
        composer = findChatComposer(main);
      }
    }

    if (!composer) {
      const markBtn = findMarkAsCompletedButton(main);
      if (markBtn && typeof markBtn.click === 'function') {
        markBtn.click();
        return { ok: true, status: 'completed' };
      }
      return { ok: false, error: 'No discussion reply composer or Mark as completed button found.' };
    }

    const { title, promptText } = scrapeDiscussionPrompt(main);
    const systemPrompt =
      'You are a thoughtful university learner posting in a Coursera course discussion forum. ' +
      'Write a clear, original, well-structured response (1-2 concise paragraphs) grounded in the prompt and rubric. ' +
      'Output ONLY the discussion post text.';
    const userPrompt = [
      title ? `Discussion Title: ${title}` : '',
      promptText ? `Prompt & Instructions:\n${promptText}` : 'Provide a thoughtful discussion reply on the current lesson.'
    ].filter(Boolean).join('\n\n');

    const llmRes = await requestAgentCompletion({
      systemPrompt,
      userPrompt,
      expectJson: false,
      maxTokens: 500,
      tabId: options.tabId
    });

    if (aborted) {
      return { ok: false, aborted: true, status: 'aborted' };
    }
    if (!llmRes || !llmRes.ok || !normalizeText(llmRes.text)) {
      return {
        ok: false,
        error: (llmRes && llmRes.error) || 'Failed to generate discussion reply.',
        budgetExceeded: Boolean(llmRes && llmRes.budgetExceeded)
      };
    }

    const draftText = llmRes.text.trim();
    const injectRes = await injectComposerText(composer, draftText);
    if (!injectRes.ok) {
      return {
        ok: false,
        error: injectRes.error || 'Failed to inject discussion reply.',
        draftText
      };
    }

    if (!autoPost) {
      return { ok: true, status: 'drafted', draftText };
    }

    const delayMs = typeof options.paceDelayMs === 'number'
      ? options.paceDelayMs
      : randomInt(1500, 3000);
    const stayedActive = await sleepCancellable(delayMs);
    if (!stayedActive || aborted) {
      return { ok: false, aborted: true, status: 'aborted', draftText };
    }

    const postBtn = findClickableByPattern(
      main,
      /^(post|reply|submit\s+post|publish|submit\s+reply)$/i
    );
    if (!postBtn || typeof postBtn.click !== 'function') {
      return {
        ok: false,
        error: 'Post / Reply button not found or disabled.',
        draftText
      };
    }

    postBtn.click();

    await sleepCancellable(typeof options.postConfirmDelayMs === 'number' ? options.postConfirmDelayMs : 350);
    if (!aborted) {
      const markBtn = findMarkAsCompletedButton(main);
      if (markBtn && typeof markBtn.click === 'function') {
        markBtn.click();
      }
    }

    return { ok: true, status: 'posted', draftText };
  }

  async function run(options = {}) {
    const itemType = (options.itemType || '').toLowerCase();
    if (itemType === 'discussion' || itemType === 'discussion_prompt' || itemType === 'discussionprompt') {
      return runDiscussionPrompt(options);
    }
    if (itemType === 'coach_dialogue' || itemType === 'dialogue' || itemType === 'roleplay') {
      return runCoachDialogue(options);
    }
    if (isDiscussionPromptPage()) {
      return runDiscussionPrompt(options);
    }
    if (isCoachDialoguePage()) {
      return runCoachDialogue(options);
    }
    return { ok: false, error: 'Current page is neither a Coach Dialogue nor a Discussion Prompt.' };
  }

  function abort() {
    aborted = true;
    for (const id of activeTimers) {
      clearTimeout(id);
    }
    activeTimers.clear();
    for (const obs of activeObservers) {
      try {
        obs.disconnect();
      } catch {
        // Ignore observer disconnect errors
      }
    }
    activeObservers.clear();
  }

  function cleanup() {
    abort();
  }

  window.CQS.dialogueAgent = {
    isCoachDialoguePage,
    isDiscussionPromptPage,
    selectTextChatMode,
    ensureDialogueStarted,
    scrapeDialogueContext,
    isDialogueCompleted,
    runCoachDialogue,
    runDiscussionPrompt,
    run,
    abort,
    cleanup
  };
})();
