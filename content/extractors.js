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

  const WIDGET_SELECTOR = [
    'input:not([type="hidden"])',
    'textarea',
    'select',
    '[role="combobox"]',
    '[role="listbox"]',
    '[contenteditable="true"]',
    '.monaco-editor',
    '.CodeMirror',
    '.mq-editable-field',
    '[data-testid*="order"]',
    '[aria-roledescription="sortable"]',
    'iframe[src*="labs.coursera.org"]',
    'iframe[src*="jupyter"]'
  ].join(', ');

  function findQuestionContainers() {
    const matched = [];
    const seen = new Set();

    for (const sel of CONTAINER_SELECTORS) {
      const nodes = document.querySelectorAll(sel);
      for (const el of nodes) {
        if (seen.has(el)) continue;
        if (!el.querySelector(WIDGET_SELECTOR)) continue;
        seen.add(el);
        matched.push(el);
      }
    }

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

  function extractPrompt(container, fallbackInputs) {
    const dom = getDom();
    const clone = container.cloneNode(true);

    const stripSelectors = [
      '[role="radiogroup"]',
      'select',
      'textarea',
      '.monaco-editor',
      '.CodeMirror',
      '[contenteditable="true"]',
      '.ProseMirror',
      '.ql-editor',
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

    const heading = container.querySelector(
      '[data-testid="cml-viewer"], .rc-CML, h3, h4, p, legend'
    );
    if (heading) {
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

  function detectOrderingItems(container) {
    const dom = getDom();
    const sortableZone = container.querySelector(
      '[data-testid*="order"], [aria-roledescription="sortable"]'
    );
    const reorderButtons = Array.from(
      container.querySelectorAll(
        'button[aria-label*="up" i], button[aria-label*="down" i], button[aria-label*="move" i]'
      )
    );

    if (!sortableZone && reorderButtons.length < 2) return null;

    const listRoot = sortableZone || container;
    let candidates = Array.from(
      listRoot.querySelectorAll('[aria-roledescription="sortable"], [draggable="true"], li')
    );

    if (candidates.length === 0 && (reorderButtons.length >= 2 || sortableZone)) {
      const controlSource = reorderButtons.length >= 2
        ? reorderButtons
        : Array.from(listRoot.querySelectorAll('select'));
      const parents = [];
      for (const ctrl of controlSource) {
        const row = ctrl.closest('li, [role="listitem"], div');
        if (row && !parents.includes(row)) parents.push(row);
      }
      candidates = parents;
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
    const monaco = container.querySelector('.monaco-editor');
    const codeMirror = container.querySelector('.CodeMirror');
    const labIframe = container.querySelector(
      'iframe[src*="labs.coursera.org"], iframe[src*="jupyter"]'
    );
    const isCodeContainer =
      (container.matches && container.matches('.rc-CodeBlock, [data-testid="code-block-container"]')) ||
      Boolean(container.querySelector('.rc-CodeBlock, [data-testid="code-block-container"]'));
    const codeTextarea = isCodeContainer ? container.querySelector('textarea') : null;

    if (!monaco && !codeMirror && !labIframe && !codeTextarea) return null;

    const isLab = Boolean(labIframe);
    const codeEl = container.querySelector('pre code, pre, .CodeMirror-code, .view-lines');
    const starterCode = codeEl
      ? (codeEl.innerText || codeEl.textContent || '').trim()
      : (codeTextarea ? (codeTextarea.value || '').trim() : '');

    let languageHint = '';
    const langNode = container.querySelector('[data-language], [class*="language-"]');
    if (langNode) {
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

  function detectEssayOrDiscussion(container) {
    const dom = getDom();
    const richEditor = container.querySelector(
      '[contenteditable="true"], .ProseMirror, .ql-editor'
    );
    const largeTextarea = Array.from(container.querySelectorAll('textarea')).find((ta) => {
      const rows = parseInt(ta.getAttribute('rows') || '0', 10);
      return rows >= 4 || (ta.clientHeight && ta.clientHeight >= 100);
    });

    const isDiscussion = Boolean(
      container.matches('[data-testid="discussion-prompt"], .rc-DiscussionPrompt') ||
      container.querySelector('[data-testid="discussion-prompt"], .rc-DiscussionPrompt')
    );

    if (!richEditor && !largeTextarea && !isDiscussion) return null;

    const elements = [richEditor, largeTextarea].filter(Boolean);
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

  function detectMathQuestion(container) {
    const dom = getDom();
    const mathQuill = Array.from(container.querySelectorAll('.mq-editable-field'));
    const mathTestIdInputs = Array.from(
      container.querySelectorAll('[data-testid*="math"] input, [data-testid*="math"] textarea')
    );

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

    // 1. Single-choice (radio)
    const radios = Array.from(container.querySelectorAll('input[type="radio"]'));
    if (radios.length > 0) {
      return {
        type: 'single_choice',
        prompt: extractPrompt(container, radios),
        options: radios.map((el) => dom.getFieldLabel(el, container)),
        elements: radios
      };
    }

    // 2. Multi-choice (checkbox)
    const checkboxes = Array.from(container.querySelectorAll('input[type="checkbox"]'));
    if (checkboxes.length > 0) {
      return {
        type: 'multi_choice',
        prompt: extractPrompt(container, checkboxes),
        options: checkboxes.map((el) => dom.getFieldLabel(el, container)),
        elements: checkboxes
      };
    }

    // 3. Ordering / Ranking (checked before dropdown because ordering widgets may use rank <select>s)
    const ordering = detectOrderingItems(container);
    if (ordering) {
      return {
        type: 'ordering',
        prompt: extractPrompt(container, ordering.elements),
        items: ordering.items,
        elements: ordering.elements
      };
    }

    // 4. Dropdown (<select> or ARIA combobox/listbox)
    const selects = Array.from(container.querySelectorAll('select'));
    const ariaDropdowns = Array.from(
      container.querySelectorAll('[role="combobox"], [role="listbox"]')
    );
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

    // 5. Code block / Lab
    const codeOrLab = detectCodeOrLab(container);
    if (codeOrLab) return codeOrLab;

    // 6. Math widget
    const mathQ = detectMathQuestion(container);
    if (mathQ) return mathQ;

    // 7. Essay / Discussion
    const essayOrDisc = detectEssayOrDiscussion(container);
    if (essayOrDisc) return essayOrDisc;

    // 8. Short answer (single or multi-blank text/number/short textarea)
    const textInputs = Array.from(
      container.querySelectorAll('input[type="text"], input[type="number"], input:not([type]), textarea')
    );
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

  function extractQuestionsWithContainers() {
    const containers = findQuestionContainers();
    const questions = [];
    const extractedContainers = [];

    for (const container of containers) {
      const extracted = extractContainerQuestion(container);
      if (!extracted) continue;
      extracted.questionIndex = questions.length;
      questions.push(extracted);
      extractedContainers.push(container);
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
    counts.contenteditable = container.querySelectorAll('[contenteditable="true"]').length;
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
      'input, textarea, select, [contenteditable="true"], [role="combobox"]'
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
    serializeForBackground,
    buildDiagnosticSnapshot
  };
})();
