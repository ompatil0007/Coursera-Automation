(function () {
  'use strict';

  window.CQS = window.CQS || {};

  function getDom() {
    return window.CQS && window.CQS.dom
      ? window.CQS.dom
      : {
          normalizeWhitespace: (s) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : ''),
          cleanText: (el) => ((el && (el.innerText || el.textContent)) || '').replace(/\s+/g, ' ').trim(),
          extractMathAwareText: (el) => ((el && (el.innerText || el.textContent)) || '').replace(/\s+/g, ' ').trim(),
          getFieldLabel: () => ''
        };
  }

  const CONTAINER_SELECTORS = [
    '[data-testid^="part-Submission_"]',
    '.rc-FormPartsQuestion',
    '[data-testid="assessment-question"]',
    '[data-testid="quiz-question"]',
    '[role="group"][aria-labelledby]',
    'fieldset',
    '[data-testid="discussion-prompt"]',
    '.rc-DiscussionPrompt',
    '.rc-CodeBlock',
    '[data-testid="code-block-container"]'
  ];

  const RICH_EDITOR_SELECTOR = [
    '[contenteditable="true"]',
    '[contenteditable=""]',
    '[contenteditable="plaintext-only"]',
    '[role="textbox"][contenteditable="true"]',
    '[data-lexical-editor="true"]',
    '[data-slate-editor="true"]',
    '.ProseMirror',
    '.ql-editor',
    '.public-DraftEditor-content',
    '.cke_editable'
  ].join(', ');

  const TOOLBAR_SELECTOR = [
    '[role="toolbar"]',
    '.ql-toolbar',
    '.ProseMirror-menubar',
    '[class*="toolbar" i]',
    '[data-testid*="toolbar" i]'
  ].join(', ');

  const PROMPT_CONTENT_SELECTOR = '[data-testid="cml-viewer"], .rc-CML';

  const REORDER_ARIA_RE = /^(?:move\s+(?:item\s+)?(?:up|down)|shift\s+(?:up|down)|reorder(?:\s+item)?|up|down)$|\b(?:move\s+(?:item\s+)?(?:up|down)|shift\s+(?:up|down)|reorder\s+(?:item|up|down))\b/i;

  const WIDGET_SELECTOR = [
    'input:not([type="hidden"])',
    'textarea',
    'select',
    '[role="combobox"]',
    '[role="listbox"]',
    '[contenteditable]:not([contenteditable="false"])',
    '[role="textbox"]',
    '.ProseMirror',
    '.ql-editor',
    '.public-DraftEditor-content',
    '.cke_editable',
    '[data-lexical-editor="true"]',
    '[data-slate-editor="true"]',
    '.monaco-editor',
    '.CodeMirror',
    '.cm-editor',
    '.mq-editable-field',
    '[data-testid*="order"]',
    '[aria-roledescription="sortable"]',
    'iframe[src*="labs.coursera.org"]',
    'iframe[src*="jupyter"]'
  ].join(', ');

  function isInsideToolbar(el) {
    if (!el || typeof el.closest !== 'function') return false;
    return Boolean(el.closest(TOOLBAR_SELECTOR));
  }

  function isInsidePromptContent(el) {
    if (!el || typeof el.closest !== 'function') return false;
    return Boolean(el.closest(PROMPT_CONTENT_SELECTOR));
  }

  function isExcludedPortalChrome(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const tag = cur.tagName ? cur.tagName.toUpperCase() : '';
      if (tag === 'NAV' || tag === 'HEADER' || tag === 'FOOTER' || tag === 'ASIDE') {
        return true;
      }
      const role = cur.getAttribute ? (cur.getAttribute('role') || '').toLowerCase() : '';
      if (role === 'navigation' || role === 'banner' || role === 'contentinfo') {
        return true;
      }
      const id = typeof cur.id === 'string' ? cur.id : (cur.getAttribute ? cur.getAttribute('id') || '' : '');
      if (id.startsWith('cqs-')) {
        return true;
      }
      cur = cur.parentElement || (cur.parentNode && cur.parentNode.nodeType === 1 ? cur.parentNode : null);
    }
    return false;
  }

  function isHonorCodeCheckboxControl(el) {
    if (!el || el.tagName !== 'INPUT') return false;
    const type = ((el.getAttribute && el.getAttribute('type')) || '').toLowerCase();
    if (type !== 'checkbox') return false;
    const aria = ((el.getAttribute && el.getAttribute('aria-label')) || '').toLowerCase();
    const tid = ((el.getAttribute && el.getAttribute('data-testid')) || '').toLowerCase();
    const lbl = typeof el.closest === 'function' ? el.closest('label') : null;
    const lblText = (lbl && lbl.textContent ? lbl.textContent : '').toLowerCase();
    const combined = `${aria} ${tid} ${lblText}`;
    return /honor\s*code|academic\s*integrity|understand.*submitting|agree\s+to\s+the/i.test(combined);
  }

  function isVisibleInteractiveControl(el) {
    if (!el) return false;
    if (el.tagName === 'INPUT') {
      const type = ((el.getAttribute && el.getAttribute('type')) || 'text').toLowerCase();
      if (type === 'hidden' || type === 'file') return false;
    }
    if (el.disabled === true || (el.hasAttribute && el.hasAttribute('disabled'))) return false;
    if (el.readOnly === true || (el.hasAttribute && el.hasAttribute('readonly'))) return false;
    if (el.getAttribute) {
      if (el.getAttribute('aria-disabled') === 'true') return false;
      if (el.getAttribute('aria-readonly') === 'true') return false;
      if (el.getAttribute('aria-hidden') === 'true') return false;
    }
    if (el.hasAttribute && el.hasAttribute('hidden')) return false;
    if (typeof el.closest === 'function' && el.closest('[hidden], [aria-hidden="true"]')) return false;
    if (el.style && (el.style.display === 'none' || el.style.visibility === 'hidden')) return false;

    const win = (el.ownerDocument && el.ownerDocument.defaultView) || (typeof window !== 'undefined' ? window : null);
    if (win && typeof win.getComputedStyle === 'function') {
      try {
        const cs = win.getComputedStyle(el);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
      } catch {
        // Ignore computed style failures in synthetic DOMs
      }
    }
    if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) {
      return false;
    }
    if (typeof el.getBoundingClientRect === 'function') {
      try {
        const rect = el.getBoundingClientRect();
        if (rect && rect.width === 0 && rect.height === 0) return false;
      } catch {
        // Ignore layout failures in synthetic DOMs
      }
    }
    return true;
  }

  function sortAndDedupeContainers(matched) {
    // Deduplicate nested containers (keep outermost container)
    const topLevel = matched.filter(
      (el) => !matched.some((other) => other !== el && other.contains(el))
    );

    // Sort in document order so questionIndex is deterministic top-to-bottom
    if (typeof Node !== 'undefined') {
      topLevel.sort((a, b) => {
        if (a === b || typeof a.compareDocumentPosition !== 'function') return 0;
        const pos = a.compareDocumentPosition(b);
        if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
        if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
        return 0;
      });
    }

    return topLevel;
  }

  function findQuestionContainers(searchRoot) {
    const root = searchRoot || document;
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    const matched = [];
    const seen = new Set();

    for (const sel of CONTAINER_SELECTORS) {
      const nodes = root.querySelectorAll(sel);
      for (const el of nodes) {
        if (seen.has(el) || isExcludedPortalChrome(el)) continue;
        const widgets = Array.from(el.querySelectorAll(WIDGET_SELECTOR));
        if (!widgets.some((w) => !isExcludedPortalChrome(w))) continue;
        seen.add(el);
        matched.push(el);
      }
    }

    return sortAndDedupeContainers(matched);
  }

  function resolvePortalQuestionBlock(startEl, root) {
    let cur = startEl;
    let best = startEl;
    const boundary = root && root !== document ? root : document.body;
    while (cur && cur !== boundary && cur !== document.body && cur !== document.documentElement) {
      if (isExcludedPortalChrome(cur)) return null;
      const hasPromptText = Boolean(
        cur.querySelector &&
        cur.querySelector('p, h1, h2, h3, h4, legend, [data-testid="cml-viewer"], .rc-CML')
      );
      if (hasPromptText) {
        best = cur;
        break;
      }
      if (
        cur.parentElement &&
        cur.parentElement !== boundary &&
        cur.parentElement !== document.body &&
        !isExcludedPortalChrome(cur.parentElement)
      ) {
        const siblingGroups = cur.parentElement.querySelectorAll('[role="radiogroup"], [data-testid*="question" i]');
        if (siblingGroups.length <= 1) {
          best = cur.parentElement;
        } else {
          break;
        }
      } else {
        break;
      }
      cur = cur.parentElement;
    }
    return best;
  }

  function findFallbackPortalContainers(searchRoot) {
    const root = searchRoot || document.body || document;
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    const matched = [];
    const seen = new Set();
    const addContainer = (el) => {
      if (!el || el === root || el === document.body || el === document.documentElement) return;
      if (seen.has(el) || isExcludedPortalChrome(el)) return;
      seen.add(el);
      matched.push(el);
    };

    const portalCandidates = Array.from(
      root.querySelectorAll('[data-testid*="question" i], [class*="FormPartsQuestion" i], [role="radiogroup"]')
    );
    for (const el of portalCandidates) {
      if (isExcludedPortalChrome(el)) continue;
      const widgets = Array.from(el.querySelectorAll(WIDGET_SELECTOR)).filter(
        (w) => !isExcludedPortalChrome(w) && isVisibleInteractiveControl(w) && !isHonorCodeCheckboxControl(w)
      );
      if (widgets.length === 0) continue;
      const resolved = el.getAttribute && el.getAttribute('role') === 'radiogroup'
        ? resolvePortalQuestionBlock(el, root)
        : el;
      addContainer(resolved || el);
    }

    if (matched.length > 0) {
      return sortAndDedupeContainers(matched);
    }

    const radioGroups = new Map();
    const radios = Array.from(root.querySelectorAll('input[type="radio"]')).filter(
      (el) => !isExcludedPortalChrome(el) && isVisibleInteractiveControl(el) && !isInsideToolbar(el)
    );
    for (const r of radios) {
      const key = (r.getAttribute && r.getAttribute('name')) || `__anon_${matched.length}`;
      if (!radioGroups.has(key)) radioGroups.set(key, []);
      radioGroups.get(key).push(r);
    }
    for (const group of radioGroups.values()) {
      const host = group[0] && (group[0].closest('fieldset, [role="radiogroup"], [role="group"], div, section') || group[0].parentElement);
      const resolved = host ? resolvePortalQuestionBlock(host, root) : null;
      addContainer(resolved || host);
    }

    const extraControls = Array.from(
      root.querySelectorAll(
        `${RICH_EDITOR_SELECTOR}, textarea, select, [role="combobox"], input[type="checkbox"]`
      )
    ).filter(
      (el) =>
        !isExcludedPortalChrome(el) &&
        isVisibleInteractiveControl(el) &&
        !isInsideToolbar(el) &&
        !isHonorCodeCheckboxControl(el)
    );
    for (const ctrl of extraControls) {
      if (matched.some((c) => c.contains(ctrl))) continue;
      const host = ctrl.closest('fieldset, [role="group"], div, section') || ctrl.parentElement;
      const resolved = host ? resolvePortalQuestionBlock(host, root) : null;
      addContainer(resolved || host);
    }

    return sortAndDedupeContainers(matched);
  }

  function extractPrompt(container, fallbackInputs) {
    const dom = getDom();
    const clone = container.cloneNode(true);

    // Strip editor wrapper / placeholder nodes that do not wrap prompt text
    clone
      .querySelectorAll(
        '[data-testid*="editor" i], [class*="editor" i], [class*="placeholder" i], .ql-container, .DraftEditor-root, .DraftEditor-editorContainer, .public-DraftEditorPlaceholder-root, [data-slate-placeholder="true"]'
      )
      .forEach((node) => {
        if (node === clone) return;
        const tid = ((node.getAttribute && node.getAttribute('data-testid')) || '').toLowerCase();
        if (tid.startsWith('part-submission_')) return;
        if (node.querySelector && node.querySelector('[data-testid="cml-viewer"], .rc-CML, .q-prompt, h1, h2, h3, h4, legend')) {
          return;
        }
        node.remove();
      });

    const stripSelectors = [
      '[role="radiogroup"]',
      'select',
      'textarea',
      '.monaco-editor',
      '.CodeMirror',
      '.cm-editor',
      '[contenteditable]:not([contenteditable="false"])',
      '.ProseMirror',
      '.ql-editor',
      '.ql-container',
      '.ql-toolbar',
      '.public-DraftEditor-content',
      '.public-DraftEditorPlaceholder-root',
      '.DraftEditor-root',
      '.DraftEditor-editorContainer',
      '.cke_editable',
      '[data-lexical-editor="true"]',
      '[data-slate-editor="true"]',
      '[data-slate-placeholder="true"]',
      '[role="textbox"]',
      TOOLBAR_SELECTOR,
      '.mq-editable-field',
      '[role="listbox"]',
      '[role="combobox"]'
    ];
    clone.querySelectorAll(stripSelectors.join(', ')).forEach((n) => n.remove());

    clone.querySelectorAll('label, [role="group"]').forEach((n) => {
      if (n.querySelector('input, select, textarea')) {
        n.remove();
      }
    });

    const text = dom.extractMathAwareText(clone);
    if (text) return text;

    const headings = Array.from(
      container.querySelectorAll('[data-testid="cml-viewer"], .rc-CML, h3, h4, p, legend')
    );
    for (const heading of headings) {
      if (isInsideToolbar(heading)) continue;
      if (typeof heading.closest === 'function' && heading.closest(RICH_EDITOR_SELECTOR)) continue;
      const headingText = dom.extractMathAwareText(heading);
      if (headingText) return headingText;
    }

    if (fallbackInputs && fallbackInputs[0] && fallbackInputs[0].getAttribute) {
      const aria = dom.normalizeWhitespace(fallbackInputs[0].getAttribute('aria-label'));
      if (aria) return aria;
    }

    return 'Question';
  }

  function extractNativeSelectOptions(selectEl) {
    const dom = getDom();
    const rawOptions = Array.from(selectEl.options || []);
    const options = [];
    let optIdx = 0;

    for (const opt of rawOptions) {
      const text = dom.extractMathAwareText(opt) || dom.normalizeWhitespace(opt.textContent);
      const value = opt.value !== undefined ? String(opt.value) : text;
      if (opt.disabled && value === '' && /select|choose/i.test(text)) {
        continue;
      }
      options.push({ index: optIdx++, value, text });
    }
    return options;
  }

  function extractAriaDropdownOptions(el, container) {
    const dom = getDom();
    const doc = el.ownerDocument || document;
    let listbox = el.getAttribute('role') === 'listbox' ? el : null;

    if (!listbox) {
      const refId = el.getAttribute('aria-controls') || el.getAttribute('aria-owns');
      if (refId) {
        const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(refId) : refId;
        listbox =
          (container && container.querySelector(`#${escaped}`)) ||
          doc.getElementById(refId);
      }
    }

    if (!listbox) return [];

    const optionNodes = Array.from(listbox.querySelectorAll('[role="option"]'));
    return optionNodes.map((opt, idx) => ({
      index: idx,
      value: opt.getAttribute('data-value') || dom.extractMathAwareText(opt),
      text: dom.extractMathAwareText(opt)
    }));
  }

  const ORDER_TESTID_RE = /(?:^|[-_])(order|ordering|reorder|rank|ranking|sort|sortable)(?:$|[-_])/i;

  function isExcludedOrderingNode(el) {
    if (!el) return true;
    if (isInsideToolbar(el) || isInsidePromptContent(el)) return true;
    if (typeof el.closest === 'function' && el.closest(RICH_EDITOR_SELECTOR)) return true;
    return false;
  }

  function filterLeafElements(nodes) {
    return nodes.filter(
      (el) => !nodes.some((other) => other !== el && typeof el.contains === 'function' && el.contains(other))
    );
  }

  function isRankSelectControl(selectEl) {
    if (!selectEl || selectEl.tagName !== 'SELECT') return false;
    const dom = getDom();
    const aria = dom.normalizeWhitespace(
      (selectEl.getAttribute && (selectEl.getAttribute('aria-label') || selectEl.getAttribute('name'))) || ''
    ).toLowerCase();
    const opts = extractNativeSelectOptions(selectEl);
    if (opts.length < 2) return false;
    const allNumeric = opts.every((o) => /^(?:rank\s*)?\d+$/i.test(dom.normalizeWhitespace(o.text || o.value)));
    if (allNumeric) return true;
    return /\b(rank|order|position|step)\b/i.test(aria) && opts.length <= 20;
  }

  function findSortableZone(container) {
    const containerTestId = ((container.getAttribute && container.getAttribute('data-testid')) || '').toLowerCase();
    if (containerTestId.includes('richtext')) return null;

    const byAria = Array.from(container.querySelectorAll('[aria-roledescription="sortable"]')).find(
      (node) => !isExcludedOrderingNode(node)
    );
    if (byAria) return byAria;

    const testIdNodes = Array.from(container.querySelectorAll('[data-testid]'));
    for (const node of testIdNodes) {
      if (isExcludedOrderingNode(node)) continue;
      if (node.tagName === 'BUTTON') continue;
      const tid = (node.getAttribute ? node.getAttribute('data-testid') || '' : '').toLowerCase();
      if (tid.includes('richtext') || tid.includes('ordered-list') || tid.includes('unordered-list')) continue;
      if (ORDER_TESTID_RE.test(tid)) {
        return node;
      }
    }

    if (ORDER_TESTID_RE.test(containerTestId)) {
      return container;
    }
    return null;
  }

  function detectOrderingItems(container) {
    const dom = getDom();
    const containerTestId = ((container.getAttribute && container.getAttribute('data-testid')) || '').toLowerCase();
    if (containerTestId.includes('richtext')) return null;

    // 1. Explicit sortable / draggable items outside toolbars & static prompt content
    const rawSortableItems = Array.from(
      container.querySelectorAll('[aria-roledescription="sortable"], [draggable="true"]')
    ).filter((el) => isVisibleInteractiveControl(el) && !isExcludedOrderingNode(el));
    const sortableItems = filterLeafElements(rawSortableItems);

    // 2. Explicit reorder buttons outside toolbars & static prompt content
    const reorderButtons = Array.from(container.querySelectorAll('button[aria-label]')).filter(
      (btn) => {
        if (!isVisibleInteractiveControl(btn) || isExcludedOrderingNode(btn)) return false;
        const label = dom.normalizeWhitespace(btn.getAttribute('aria-label') || '');
        return REORDER_ARIA_RE.test(label);
      }
    );
    const reorderRows = [];
    for (const btn of reorderButtons) {
      const row = btn.closest('li, [role="listitem"], [draggable="true"], [aria-roledescription="sortable"], div');
      if (
        row &&
        row !== container &&
        !isExcludedOrderingNode(row) &&
        !row.querySelector(RICH_EDITOR_SELECTOR) &&
        !reorderRows.includes(row)
      ) {
        reorderRows.push(row);
      }
    }

    // 3. Explicit rank <select> controls outside toolbars & static prompt content
    const allSelects = Array.from(container.querySelectorAll('select')).filter(
      (sel) => isVisibleInteractiveControl(sel) && !isExcludedOrderingNode(sel)
    );
    const rankSelects = allSelects.filter(isRankSelectControl);
    const rankRows = [];
    if (rankSelects.length >= 2) {
      for (const sel of rankSelects) {
        const row = sel.closest('li, [role="listitem"], [draggable="true"], [aria-roledescription="sortable"], div') || sel;
        if (
          row !== container &&
          !isExcludedOrderingNode(row) &&
          !row.querySelector(RICH_EDITOR_SELECTOR) &&
          !rankRows.includes(row)
        ) {
          rankRows.push(row);
        }
      }
    }

    // 4. Explicit ordering testId zone (never matching static prompt lists inside cml-viewer / .rc-CML)
    const sortableZone = findSortableZone(container);
    let zoneCandidates = [];
    if (sortableZone) {
      const rawZoneItems = Array.from(
        sortableZone.querySelectorAll('[aria-roledescription="sortable"], [draggable="true"], li, [role="listitem"]')
      ).filter((el) => isVisibleInteractiveControl(el) && !isExcludedOrderingNode(el) && !el.querySelector(RICH_EDITOR_SELECTOR));
      zoneCandidates = filterLeafElements(rawZoneItems);
      if (zoneCandidates.length < 2) {
        const zoneSelects = Array.from(sortableZone.querySelectorAll('select')).filter(
          (sel) => isVisibleInteractiveControl(sel) && !isExcludedOrderingNode(sel)
        );
        const parents = [];
        for (const ctrl of zoneSelects) {
          const row = ctrl.closest('li, [role="listitem"], div') || ctrl;
          if (row !== container && !isExcludedOrderingNode(row) && !parents.includes(row)) {
            parents.push(row);
          }
        }
        zoneCandidates = parents;
      }
    }

    let candidates = [];
    if (sortableItems.length >= 2) {
      candidates = sortableItems;
    } else if (reorderRows.length >= 2) {
      candidates = reorderRows;
    } else if (rankRows.length >= 2) {
      candidates = rankRows;
    } else if (zoneCandidates.length >= 2) {
      candidates = zoneCandidates;
    }

    if (candidates.length < 2) return null;

    const items = candidates.map((itemEl, idx) => {
      const clone = itemEl.cloneNode(true);
      clone.querySelectorAll('button, select').forEach((b) => b.remove());
      return {
        index: idx,
        text: dom.extractMathAwareText(clone)
      };
    });

    return { items, elements: candidates };
  }

  function detectCodeOrLab(container) {
    const dom = getDom();
    const monaco = Array.from(container.querySelectorAll('.monaco-editor')).find(
      (el) => isVisibleInteractiveControl(el) && !isInsideToolbar(el)
    ) || null;
    const codeMirror = Array.from(container.querySelectorAll('.CodeMirror, .cm-editor')).find(
      (el) => isVisibleInteractiveControl(el) && !isInsideToolbar(el)
    ) || null;
    const labIframe = Array.from(
      container.querySelectorAll('iframe[src*="labs.coursera.org"], iframe[src*="jupyter"]')
    ).find((el) => !isInsideToolbar(el)) || null;
    const isCodeContainer =
      (container.matches && container.matches('.rc-CodeBlock, [data-testid="code-block-container"]')) ||
      Boolean(container.querySelector('.rc-CodeBlock, [data-testid="code-block-container"]'));
    const codeTextarea = isCodeContainer
      ? Array.from(container.querySelectorAll('textarea')).find(
          (el) => isVisibleInteractiveControl(el) && !isInsideToolbar(el)
        ) || null
      : null;

    if (!monaco && !codeMirror && !labIframe && !codeTextarea) return null;

    const isLab = Boolean(labIframe);
    const codeEl = Array.from(container.querySelectorAll('pre code, pre, .CodeMirror-code, .cm-content, .view-lines')).find(
      (el) => !isInsideToolbar(el)
    );
    const starterCode = codeEl
      ? (codeEl.innerText || codeEl.textContent || '').trim()
      : (codeTextarea ? (codeTextarea.value || '').trim() : '');

    let languageHint = '';
    const langNode = container.querySelector('[data-language], [class*="language-"]');
    if (langNode && !isInsideToolbar(langNode)) {
      languageHint = langNode.getAttribute('data-language') || '';
      if (!languageHint) {
        const match = (langNode.className || '').match(/language-([a-z0-9_+-]+)/i);
        if (match) languageHint = match[1];
      }
    }

    const elements = [codeTextarea, monaco, codeMirror, labIframe].filter(Boolean);
    return {
      type: isLab ? 'lab' : 'code_block',
      prompt: extractPrompt(container, elements),
      languageHint: dom.normalizeWhitespace(languageHint),
      starterCode,
      elements
    };
  }

  function findRichEditors(container) {
    const raw = Array.from(container.querySelectorAll(RICH_EDITOR_SELECTOR));
    const valid = raw.filter((el) => {
      if (!isVisibleInteractiveControl(el) || isInsideToolbar(el)) return false;
      const role = el.getAttribute ? el.getAttribute('role') : '';
      if (role === 'combobox' || role === 'listbox') return false;
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return false;
      if (typeof el.closest === 'function' && el.closest('.mq-editable-field')) return false;
      if (el.getAttribute && el.getAttribute('contenteditable') === 'false') return false;
      return true;
    });
    // Keep outermost editable node when nested editable spans exist inside a rich editor
    return valid.filter(
      (el) => !valid.some((other) => other !== el && typeof other.contains === 'function' && other.contains(el))
    );
  }

  function detectRichTextEditor(container) {
    const editors = findRichEditors(container);
    return editors[0] || null;
  }

  function isDiscussionContainer(container) {
    return Boolean(
      (container.matches && container.matches('[data-testid="discussion-prompt"], .rc-DiscussionPrompt')) ||
      container.querySelector('[data-testid="discussion-prompt"], .rc-DiscussionPrompt')
    );
  }

  function buildEssayOrDiscussion(container, elements) {
    const dom = getDom();
    const isDiscussion = isDiscussionContainer(container);
    const rubricEl = container.querySelector('[data-testid*="rubric"], .rc-Rubric');
    const wordLimitEl = container.querySelector('[data-testid*="word-limit"], [class*="wordCount"]');

    return {
      type: isDiscussion ? 'discussion' : 'essay',
      prompt: extractPrompt(container, elements),
      rubricHint: rubricEl ? dom.extractMathAwareText(rubricEl) : '',
      wordLimitHint: wordLimitEl ? dom.extractMathAwareText(wordLimitEl) : '',
      elements
    };
  }

  function detectEssayOrDiscussion(container) {
    const richEditor = detectRichTextEditor(container);
    const largeTextarea = Array.from(container.querySelectorAll('textarea')).find((ta) => {
      if (!isVisibleInteractiveControl(ta) || isInsideToolbar(ta)) return false;
      const rows = parseInt(ta.getAttribute('rows') || '0', 10);
      return rows >= 3 || (ta.clientHeight && ta.clientHeight >= 60);
    });

    const isDiscussion = isDiscussionContainer(container);

    if (!richEditor && !largeTextarea && !isDiscussion) return null;

    const elements = [richEditor, largeTextarea].filter(Boolean);
    return buildEssayOrDiscussion(container, elements);
  }

  function detectMathQuestion(container, options = {}) {
    const dom = getDom();
    const mathQuill = Array.from(container.querySelectorAll('.mq-editable-field')).filter(
      (el) => isVisibleInteractiveControl(el) && !isInsideToolbar(el)
    );
    const mathTestIdInputs = options.mathQuillOnly
      ? []
      : Array.from(
          container.querySelectorAll('[data-testid*="math"] input, [data-testid*="math"] textarea')
        ).filter((el) => isVisibleInteractiveControl(el) && !isInsideToolbar(el));

    if (mathQuill.length === 0 && mathTestIdInputs.length === 0) return null;

    const elements = [...mathQuill, ...mathTestIdInputs];
    const fields = elements.map((el, idx) => ({
      fieldIndex: idx,
      label: dom.getFieldLabel(el, container),
      isCustomMathWidget: el.classList.contains('mq-editable-field')
    }));

    return {
      type: 'math',
      prompt: extractPrompt(container, elements),
      fields,
      elements
    };
  }

  function extractContainerQuestion(container) {
    const dom = getDom();
    const testId = ((container.getAttribute && container.getAttribute('data-testid')) || '').toLowerCase();

    // 1. Single-choice (radio)
    const radios = Array.from(container.querySelectorAll('input[type="radio"]')).filter(
      (el) => isVisibleInteractiveControl(el) && !isInsideToolbar(el)
    );
    if (radios.length > 0) {
      return {
        type: 'single_choice',
        prompt: extractPrompt(container, radios),
        options: radios.map((el) => dom.getFieldLabel(el, container)),
        elements: radios
      };
    }

    // 2. Multi-choice (checkbox)
    const checkboxes = Array.from(container.querySelectorAll('input[type="checkbox"]')).filter(
      (el) => isVisibleInteractiveControl(el) && !isInsideToolbar(el)
    );
    if (checkboxes.length > 0) {
      return {
        type: 'multi_choice',
        prompt: extractPrompt(container, checkboxes),
        options: checkboxes.map((el) => dom.getFieldLabel(el, container)),
        elements: checkboxes
      };
    }

    // 3. Explicit Coursera RichTextQuestion routing (e.g. part-Submission_RichTextQuestion)
    const richEditor = detectRichTextEditor(container);
    if (testId.includes('richtextquestion')) {
      const elements = richEditor
        ? [richEditor]
        : Array.from(container.querySelectorAll('textarea')).filter(
            (ta) => isVisibleInteractiveControl(ta) && !isInsideToolbar(ta)
          );
      return buildEssayOrDiscussion(container, elements);
    }

    // 4. Code block / Lab
    const codeOrLab = detectCodeOrLab(container);
    if (codeOrLab) return codeOrLab;

    // 5. MathQuill custom math widget (checked before generic rich-text detection because MathQuill uses editable elements)
    const mathQuillQ = detectMathQuestion(container, { mathQuillOnly: true });
    if (mathQuillQ) return mathQuillQ;

    // 6. Visible rich-text editor -> essay / discussion BEFORE checking ordering, dropdown, math, or short_answer
    if (richEditor) {
      return buildEssayOrDiscussion(container, [richEditor]);
    }

    // 7. Standard math input ([data-testid*="math"] input/textarea)
    const mathQ = detectMathQuestion(container);
    if (mathQ) return mathQ;

    // 8. Essay / Discussion via large textarea or discussion prompt
    const essayOrDisc = detectEssayOrDiscussion(container);
    if (essayOrDisc) return essayOrDisc;

    // 9. Ordering / Ranking (checked before dropdown because ordering widgets may use rank <select>s)
    const ordering = detectOrderingItems(container);
    if (ordering) {
      return {
        type: 'ordering',
        prompt: extractPrompt(container, ordering.elements),
        items: ordering.items,
        elements: ordering.elements
      };
    }

    // 10. Dropdown (<select> or ARIA combobox/listbox), excluding editor toolbar/hidden controls
    const isGenuineDropdownControl = (el) =>
      isVisibleInteractiveControl(el) &&
      !isInsideToolbar(el) &&
      !(typeof el.closest === 'function' && el.closest(RICH_EDITOR_SELECTOR));

    const selects = Array.from(container.querySelectorAll('select')).filter(isGenuineDropdownControl);
    const ariaDropdowns = Array.from(
      container.querySelectorAll('[role="combobox"], [role="listbox"]')
    ).filter(isGenuineDropdownControl);

    const dropdownEls = selects.length > 0 ? selects : ariaDropdowns;
    if (dropdownEls.length > 0) {
      const fields = dropdownEls.map((el, idx) => ({
        fieldIndex: idx,
        label: dom.getFieldLabel(el, container),
        options:
          el.tagName === 'SELECT'
            ? extractNativeSelectOptions(el)
            : extractAriaDropdownOptions(el, container)
      }));
      return {
        type: 'dropdown',
        prompt: extractPrompt(container, dropdownEls),
        fields,
        elements: dropdownEls
      };
    }

    // 11. Short answer (single or multi-blank text/number/short textarea)
    const textInputs = Array.from(
      container.querySelectorAll('input[type="text"], input[type="number"], input:not([type]), textarea')
    ).filter((el) => isVisibleInteractiveControl(el) && !isInsideToolbar(el));
    if (textInputs.length > 0) {
      const fields = textInputs.map((el, idx) => ({
        fieldIndex: idx,
        label: dom.getFieldLabel(el, container),
        placeholder: dom.normalizeWhitespace(el.getAttribute('placeholder')),
        inputType: el.tagName === 'TEXTAREA' ? 'textarea' : (el.getAttribute('type') || 'text').toLowerCase()
      }));
      return {
        type: 'short_answer',
        prompt: extractPrompt(container, textInputs),
        fields,
        elements: textInputs
      };
    }

    return null;
  }

  function parsePositivePx(val) {
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) return val;
    if (typeof val !== 'string') return 0;
    const trimmed = val.trim();
    if (!trimmed || trimmed.endsWith('%')) return 0;
    const parsed = parseFloat(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  function getVisualMediaDimensions(el) {
    let width = 0;
    let height = 0;

    if (el && typeof el.getAttribute === 'function') {
      width = parsePositivePx(el.getAttribute('width'));
      height = parsePositivePx(el.getAttribute('height'));
    }
    if ((!width || !height) && el) {
      if (typeof el.naturalWidth === 'number' && el.naturalWidth > 0) width = width || el.naturalWidth;
      if (typeof el.naturalHeight === 'number' && el.naturalHeight > 0) height = height || el.naturalHeight;
      if (typeof el.width === 'number' && el.width > 0) width = width || el.width;
      if (typeof el.height === 'number' && el.height > 0) height = height || el.height;
    }
    if ((!width || !height) && el && typeof el.getBoundingClientRect === 'function') {
      try {
        const rect = el.getBoundingClientRect();
        if (rect && rect.width > 0 && rect.height > 0) {
          width = width || rect.width;
          height = height || rect.height;
        }
      } catch {
        // Ignore layout errors in synthetic DOMs
      }
    }
    if ((!width || !height) && el && el.tagName && el.tagName.toLowerCase() === 'svg' && typeof el.getAttribute === 'function') {
      const vb = el.getAttribute('viewBox') || '';
      const parts = vb.trim().split(/[\s,]+/).map(Number);
      if (parts.length === 4 && Number.isFinite(parts[2]) && Number.isFinite(parts[3]) && parts[2] > 0 && parts[3] > 0) {
        width = width || parts[2];
        height = height || parts[3];
      }
    }
    return { width, height };
  }

  function isTinyIconDimensions(dims) {
    return Boolean(dims && dims.width > 0 && dims.height > 0 && dims.width <= 24 && dims.height <= 24);
  }

  function isHiddenOrIgnoredVisualNode(el) {
    if (!el) return true;
    if (el.hidden === true || (el.hasAttribute && el.hasAttribute('hidden'))) return true;
    if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return true;
    if (el.style && (el.style.display === 'none' || el.style.visibility === 'hidden')) return true;
    if (isInsideToolbar(el)) return true;
    if (typeof el.closest === 'function') {
      if (el.closest('[hidden], [aria-hidden="true"], button, [role="button"], .mq-editable-field, .monaco-editor, .CodeMirror, .cm-editor')) {
        return true;
      }
      if (el.closest(RICH_EDITOR_SELECTOR)) {
        return true;
      }
    }
    return false;
  }

  function hasVisualDiagramMedia(container) {
    if (!container || typeof container.querySelectorAll !== 'function') return false;

    const images = Array.from(container.querySelectorAll('img'));
    for (const img of images) {
      if (isHiddenOrIgnoredVisualNode(img)) continue;
      const dims = getVisualMediaDimensions(img);
      if (isTinyIconDimensions(dims)) continue;
      return true;
    }

    const canvases = Array.from(container.querySelectorAll('canvas'));
    for (const canvas of canvases) {
      if (isHiddenOrIgnoredVisualNode(canvas)) continue;
      const dims = getVisualMediaDimensions(canvas);
      if (isTinyIconDimensions(dims)) continue;
      return true;
    }

    const svgs = Array.from(container.querySelectorAll('svg'));
    for (const svg of svgs) {
      if (isHiddenOrIgnoredVisualNode(svg)) continue;
      const classAttr = svg.getAttribute ? (svg.getAttribute('class') || '') : '';
      const testIdAttr = svg.getAttribute ? (svg.getAttribute('data-testid') || '') : '';
      if (/\bicon\b|icon[-_]|[-_]icon/i.test(classAttr) || /\bicon\b|icon[-_]|[-_]icon/i.test(testIdAttr)) {
        continue;
      }
      const dims = getVisualMediaDimensions(svg);
      if (isTinyIconDimensions(dims)) continue;
      return true;
    }

    return false;
  }

  function isExcludedContextNode(el, containers) {
    if (!el) return true;
    if (typeof el.closest === 'function') {
      if (el.closest('nav, aside, header, footer, [role="navigation"], [role="banner"], [role="contentinfo"], [data-testid*="sidebar" i], [data-testid*="outline" i], [class*="Sidebar" i], [class*="ItemList" i], #cqs-auto-pill, #cqs-toast')) {
        return true;
      }
      if (el.closest('button, [role="button"], form input, form select, form textarea')) {
        return true;
      }
    }
    if (Array.isArray(containers)) {
      for (const c of containers) {
        if (c === el || (typeof c.contains === 'function' && c.contains(el)) || (typeof el.contains === 'function' && el.contains(c))) {
          return true;
        }
      }
    }
    return false;
  }

  function extractAssignmentPageContext(containers, contextRootOverride) {
    if (typeof document === 'undefined') return '';
    const dom = getDom();
    const pathname = typeof window !== 'undefined' && window.location && typeof window.location.pathname === 'string'
      ? window.location.pathname
      : '';
    const hash = typeof window !== 'undefined' && window.location && typeof window.location.hash === 'string'
      ? window.location.hash
      : '';
    const isAssignmentSubmission = /\/assignment-submission\//i.test(pathname) || /\/assignment-submission\//i.test(hash);

    const domUtils = typeof window !== 'undefined' && window.CQS && (window.CQS.domUtils || window.CQS.dom);
    const mainRoot =
      contextRootOverride ||
      (domUtils && typeof domUtils.getCourseMainContainer === 'function'
        ? domUtils.getCourseMainContainer(document)
        : document.querySelector('main, [role="main"], #main-content, #rendered-content, .rc-ItemLayout')) ||
      document.body;
    if (!mainRoot || typeof mainRoot.querySelectorAll !== 'function') return '';

    const sectionHeadingRe = /^(?:overview|goals?|scenario|instructions?|background|context)\b/i;
    const explicitHeadings = Array.from(mainRoot.querySelectorAll('h1, h2, h3, h4')).filter((h) => {
      if (isExcludedContextNode(h, containers) || !isVisibleInteractiveOrTextNode(h)) return false;
      return sectionHeadingRe.test(dom.normalizeWhitespace(h.textContent));
    });

    if (!isAssignmentSubmission && explicitHeadings.length === 0) {
      return '';
    }

    const parts = [];
    const seenTexts = new Set();
    const addPart = (raw) => {
      const txt = dom.normalizeWhitespace(raw);
      if (!txt || txt.length < 10) return;
      if (/^(?:loading\.{0,3}|back|next|submit|save\s+draft|honor\s+code)$/i.test(txt)) return;
      if (seenTexts.has(txt)) return;
      for (const existing of seenTexts) {
        if (existing.includes(txt)) return;
      }
      seenTexts.add(txt);
      parts.push(txt);
    };

    const priorityNodes = Array.from(
      mainRoot.querySelectorAll(
        '[data-testid*="overview" i], [data-testid*="scenario" i], [data-testid*="instruction" i], [data-testid*="background" i], [data-testid*="context" i], [class*="overview" i], [class*="scenario" i], [data-testid="cml-viewer"], .rc-CML'
      )
    );
    for (const node of priorityNodes) {
      if (isExcludedContextNode(node, containers) || !isVisibleInteractiveOrTextNode(node)) continue;
      addPart(dom.extractMathAwareText(node));
    }

    for (const h of explicitHeadings) {
      const section = typeof h.closest === 'function' ? h.closest('section, article, [data-testid], div') : null;
      if (section && section !== mainRoot && !isExcludedContextNode(section, containers)) {
        addPart(dom.extractMathAwareText(section));
        continue;
      }
      addPart(dom.extractMathAwareText(h));
      let sib = h.nextElementSibling;
      let steps = 0;
      while (sib && steps < 6) {
        if (isExcludedContextNode(sib, containers)) break;
        if (/^H[1-4]$/i.test(sib.tagName || '')) break;
        if (isVisibleInteractiveOrTextNode(sib)) {
          addPart(dom.extractMathAwareText(sib));
        }
        sib = sib.nextElementSibling;
        steps++;
      }
    }

    if (parts.length === 0 && isAssignmentSubmission) {
      const fallbackBlocks = Array.from(mainRoot.querySelectorAll('p, li')).filter(
        (el) => !isExcludedContextNode(el, containers) && isVisibleInteractiveOrTextNode(el)
      );
      for (const el of fallbackBlocks.slice(0, 12)) {
        addPart(dom.extractMathAwareText(el));
      }
    }

    return parts.join('\n').slice(0, 2500);
  }

  function isVisibleInteractiveOrTextNode(el) {
    if (!el) return false;
    if (el.hidden === true || (el.hasAttribute && el.hasAttribute('hidden'))) return false;
    if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return false;
    if (typeof el.closest === 'function' && el.closest('[hidden], [aria-hidden="true"]')) return false;
    if (el.style && (el.style.display === 'none' || el.style.visibility === 'hidden')) return false;
    const win = (el.ownerDocument && el.ownerDocument.defaultView) || (typeof window !== 'undefined' ? window : null);
    if (win && typeof win.getComputedStyle === 'function') {
      try {
        const cs = win.getComputedStyle(el);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
      } catch {
        // Ignore computed style issues in synthetic DOMs
      }
    }
    return true;
  }

  function extractFromContainersList(containers, questions, extractedContainers) {
    for (const container of containers) {
      const extracted = extractContainerQuestion(container);
      if (!extracted) continue;
      extracted.questionIndex = questions.length;
      if (hasVisualDiagramMedia(container)) {
        extracted.hasVisualMedia = true;
      }
      questions.push(extracted);
      extractedContainers.push(container);
    }
  }

  function extractQuestionsWithContainers() {
    const domUtils = typeof window !== 'undefined' && window.CQS && (window.CQS.domUtils || window.CQS.dom);
    const mainRoot =
      (domUtils && typeof domUtils.getCourseMainContainer === 'function'
        ? domUtils.getCourseMainContainer(document)
        : null) ||
      document.querySelector('main, [role="main"], #main-content, #rendered-content, .rc-ItemLayout') ||
      document.body;

    const questions = [];
    const extractedContainers = [];
    let usedRoot = mainRoot || document.body || document;

    if (usedRoot) {
      const primaryContainers = findQuestionContainers(usedRoot);
      extractFromContainersList(primaryContainers, questions, extractedContainers);
      if (questions.length === 0) {
        const fallbackInRoot = findFallbackPortalContainers(usedRoot);
        extractFromContainersList(fallbackInRoot, questions, extractedContainers);
      }
    }

    if (questions.length === 0 && typeof document !== 'undefined' && document.body && usedRoot !== document.body) {
      usedRoot = document.body;
      const bodyContainers = findQuestionContainers(document.body);
      extractFromContainersList(bodyContainers, questions, extractedContainers);
      if (questions.length === 0) {
        const fallbackBody = findFallbackPortalContainers(document.body);
        extractFromContainersList(fallbackBody, questions, extractedContainers);
      }
    }

    if (questions.some((q) => q.type === 'essay' || q.type === 'discussion' || q.type === 'short_answer')) {
      const pageContext = extractAssignmentPageContext(extractedContainers, usedRoot);
      if (pageContext) {
        for (const q of questions) {
          if (
            (q.type === 'essay' || q.type === 'discussion' || q.type === 'short_answer') &&
            typeof q.prompt === 'string' &&
            !q.prompt.startsWith('[Assignment Context]')
          ) {
            q.prompt = `[Assignment Context]\n${pageContext}\n\n[Question]\n${q.prompt}`;
          }
        }
      }
    }

    return { questions, containers: extractedContainers };
  }

  function extractQuestions() {
    return extractQuestionsWithContainers().questions;
  }

  function countContainerInputs(container) {
    const counts = {
      radio: 0,
      checkbox: 0,
      text: 0,
      select: 0,
      combobox: 0,
      contenteditable: 0,
      iframe: 0
    };
    if (!container || typeof container.querySelectorAll !== 'function') {
      return counts;
    }

    const inputAndTextareas = container.querySelectorAll('input, textarea');
    for (const el of inputAndTextareas) {
      if (el.tagName === 'TEXTAREA') {
        counts.text++;
        continue;
      }
      const type = ((el.getAttribute && el.getAttribute('type')) || 'text').toLowerCase();
      if (type === 'hidden') continue;
      if (type === 'radio') counts.radio++;
      else if (type === 'checkbox') counts.checkbox++;
      else if (!['button', 'submit', 'reset', 'file', 'image'].includes(type)) counts.text++;
    }

    counts.select = container.querySelectorAll('select').length;
    counts.combobox = container.querySelectorAll('[role="combobox"]').length;
    counts.contenteditable = container.querySelectorAll('[contenteditable]:not([contenteditable="false"])').length;
    counts.iframe = container.querySelectorAll('iframe').length;
    return counts;
  }

  function isElementVisibleForDiagnostics(el) {
    if (!el) return false;
    if (el.tagName === 'INPUT') {
      const type = ((el.getAttribute && el.getAttribute('type')) || 'text').toLowerCase();
      if (type === 'hidden') return false;
    }
    if (el.hasAttribute && el.hasAttribute('hidden')) return false;
    if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return false;
    if (typeof el.closest === 'function' && el.closest('[hidden], [aria-hidden="true"]')) return false;
    if (el.style && (el.style.display === 'none' || el.style.visibility === 'hidden')) return false;

    const win = (el.ownerDocument && el.ownerDocument.defaultView) || (typeof window !== 'undefined' ? window : null);
    if (win && typeof win.getComputedStyle === 'function') {
      try {
        const cs = win.getComputedStyle(el);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
      } catch {
        // Ignore computed style failures in synthetic DOMs
      }
    }
    if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) {
      return false;
    }
    return true;
  }

  function buildDiagnosticSnapshot() {
    const { questions, containers } = extractQuestionsWithContainers();
    const typeBreakdown = {};
    const containerSummaries = [];

    questions.forEach((q, idx) => {
      typeBreakdown[q.type] = (typeBreakdown[q.type] || 0) + 1;
      const container = containers[idx];
      containerSummaries.push({
        questionIndex: q.questionIndex,
        type: q.type,
        tagName: container && container.tagName ? container.tagName.toLowerCase() : '',
        testId: container && container.getAttribute ? (container.getAttribute('data-testid') || '') : '',
        role: container && container.getAttribute ? (container.getAttribute('role') || '') : '',
        inputCounts: countContainerInputs(container),
        promptLength: typeof q.prompt === 'string' ? q.prompt.length : 0
      });
    });

    const candidates = document.querySelectorAll(
      'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="combobox"]'
    );
    const seenUnmatched = new Set();
    const samples = [];
    let unmatchedCount = 0;

    for (const el of candidates) {
      if (seenUnmatched.has(el)) continue;
      seenUnmatched.add(el);
      if (!isElementVisibleForDiagnostics(el)) continue;

      const insideExtracted = containers.some(
        (c) => c === el || (typeof c.contains === 'function' && c.contains(el))
      );
      if (insideExtracted) continue;

      unmatchedCount++;
      if (samples.length < 20) {
        samples.push({
          tagName: el.tagName ? el.tagName.toLowerCase() : '',
          type: el.tagName === 'INPUT'
            ? ((el.getAttribute && el.getAttribute('type')) || 'text').toLowerCase()
            : '',
          role: (el.getAttribute && el.getAttribute('role')) || '',
          testId: (el.getAttribute && el.getAttribute('data-testid')) || ''
        });
      }
    }

    const urlPath =
      typeof window !== 'undefined' && window.location && typeof window.location.pathname === 'string'
        ? window.location.pathname
        : '';

    return {
      urlPath,
      detectedCount: questions.length,
      typeBreakdown,
      containers: containerSummaries,
      unmatchedInputs: {
        count: unmatchedCount,
        samples
      }
    };
  }

  function serializeForBackground(questions) {
    if (!Array.isArray(questions)) return [];

    return questions.map((q, idx) => {
      const base = {
        questionIndex: typeof q.questionIndex === 'number' ? q.questionIndex : idx,
        type: q.type,
        prompt: q.prompt || ''
      };
      if (q.hasVisualMedia) {
        base.hasVisualMedia = true;
      }

      if (q.type === 'single_choice' || q.type === 'multi_choice') {
        base.options = Array.isArray(q.options) ? q.options.slice() : [];
      } else if (q.type === 'short_answer') {
        base.fields = Array.isArray(q.fields)
          ? q.fields.map((f, fIdx) => ({
              fieldIndex: typeof f.fieldIndex === 'number' ? f.fieldIndex : fIdx,
              label: f.label || '',
              placeholder: f.placeholder || '',
              inputType: f.inputType || 'text'
            }))
          : [];
      } else if (q.type === 'dropdown') {
        base.fields = Array.isArray(q.fields)
          ? q.fields.map((f, fIdx) => ({
              fieldIndex: typeof f.fieldIndex === 'number' ? f.fieldIndex : fIdx,
              label: f.label || '',
              options: Array.isArray(f.options)
                ? f.options.map((o, oIdx) => ({
                    index: typeof o.index === 'number' ? o.index : oIdx,
                    value: o.value !== undefined ? String(o.value) : '',
                    text: o.text || ''
                  }))
                : []
            }))
          : [];
      } else if (q.type === 'ordering') {
        base.items = Array.isArray(q.items)
          ? q.items.map((item, iIdx) => ({
              index: typeof item.index === 'number' ? item.index : iIdx,
              text: item.text || ''
            }))
          : [];
      } else if (q.type === 'math') {
        base.fields = Array.isArray(q.fields)
          ? q.fields.map((f, fIdx) => ({
              fieldIndex: typeof f.fieldIndex === 'number' ? f.fieldIndex : fIdx,
              label: f.label || '',
              isCustomMathWidget: Boolean(f.isCustomMathWidget)
            }))
          : [];
      } else if (q.type === 'essay' || q.type === 'discussion') {
        if (q.rubricHint) base.rubricHint = q.rubricHint;
        if (q.wordLimitHint) base.wordLimitHint = q.wordLimitHint;
      } else if (q.type === 'code_block' || q.type === 'lab') {
        if (q.languageHint) base.languageHint = q.languageHint;
        if (q.starterCode) base.starterCode = q.starterCode;
      }

      return base;
    });
  }

  window.CQS.extractors = {
    findQuestionContainers,
    extractQuestions,
    hasVisualDiagramMedia,
    serializeForBackground,
    buildDiagnosticSnapshot
  };
})();
