(function () {
  'use strict';

  window.CQS = window.CQS || {};

  function normalizeText(str) {
    return typeof str === 'string' ? str.replace(/\s+/g, ' ').trim() : '';
  }

  function getWindowForElement(el) {
    if (el && el.ownerDocument && el.ownerDocument.defaultView) {
      return el.ownerDocument.defaultView;
    }
    return typeof window !== 'undefined' ? window : globalThis;
  }

  function createSafeEvent(win, name, bubbles) {
    const EventCtor = (win && win.Event) || Event;
    return new EventCtor(name, { bubbles: bubbles !== false });
  }

  function setNativeValue(el, value) {
    if (!el) return false;
    const win = getWindowForElement(el);
    let proto = null;
    if (el.tagName === 'TEXTAREA' && win.HTMLTextAreaElement) {
      proto = win.HTMLTextAreaElement.prototype;
    } else if (el.tagName === 'SELECT' && win.HTMLSelectElement) {
      proto = win.HTMLSelectElement.prototype;
    } else if (win.HTMLInputElement) {
      proto = win.HTMLInputElement.prototype;
    }

    const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(el, value);
    } else {
      el.value = value;
    }

    el.dispatchEvent(createSafeEvent(win, 'input', true));
    el.dispatchEvent(createSafeEvent(win, 'change', true));
    return true;
  }

  function selectInput(input, shouldCheck) {
    if (!input) return false;
    const win = getWindowForElement(input);
    const targetState = Boolean(shouldCheck);
    if (Boolean(input.checked) === targetState) return true;

    if (typeof input.click === 'function') {
      input.click();
    }
    if (Boolean(input.checked) !== targetState) {
      input.checked = targetState;
      input.dispatchEvent(createSafeEvent(win, 'input', true));
      input.dispatchEvent(createSafeEvent(win, 'change', true));
    }
    return Boolean(input.checked) === targetState;
  }

  function buildSelectableOptions(selectEl) {
    const rawOptions = Array.from(selectEl.options || []);
    const selectable = [];
    rawOptions.forEach((opt, domIdx) => {
      const text = normalizeText(opt.textContent);
      const value = opt.value !== undefined ? String(opt.value) : text;
      if (opt.disabled && value === '' && /select|choose/i.test(text)) {
        return;
      }
      selectable.push({ domIdx, opt, text, value });
    });
    return selectable;
  }

  function matchOptionRecord(records, optionIndex, optionText) {
    const targetText = normalizeText(optionText).toLowerCase();

    if (targetText) {
      const exactText = records.find((r) => r.text.toLowerCase() === targetText);
      if (exactText) return exactText;

      const exactValue = records.find((r) => r.value.toLowerCase() === targetText);
      if (exactValue) return exactValue;
    }

    if (typeof optionIndex === 'number' && Number.isInteger(optionIndex) && optionIndex >= 0 && optionIndex < records.length) {
      return records[optionIndex];
    }

    if (targetText) {
      const partial = records.find((r) => r.text.toLowerCase().includes(targetText));
      if (partial) return partial;
    }

    return null;
  }

  function findAriaListbox(triggerEl) {
    const doc = (triggerEl && triggerEl.ownerDocument) || document;
    if (triggerEl.getAttribute && triggerEl.getAttribute('role') === 'listbox') {
      return triggerEl;
    }
    const refId = triggerEl.getAttribute && (triggerEl.getAttribute('aria-controls') || triggerEl.getAttribute('aria-owns'));
    if (refId) {
      const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(refId) : refId;
      const byId = doc.querySelector(`#${escaped}`) || (doc.getElementById && doc.getElementById(refId));
      if (byId) return byId;
    }
    return doc.querySelector('[role="listbox"]');
  }

  async function selectDropdown(el, optionIndex, optionText) {
    if (!el) return { ok: false, fallbackToDraft: true };

    if (el.tagName === 'SELECT') {
      const selectable = buildSelectableOptions(el);
      const match = matchOptionRecord(selectable, optionIndex, optionText);
      if (!match) {
        return { ok: false, fallbackToDraft: true };
      }
      el.selectedIndex = match.domIdx;
      setNativeValue(el, match.opt.value);
      return { ok: true };
    }

    // Custom ARIA dropdown ([role="combobox"], [aria-haspopup="listbox"], [role="listbox"])
    let listbox = findAriaListbox(el);
    let optionNodes = listbox
      ? Array.from(listbox.querySelectorAll('[role="option"], li[role="menuitem"]'))
      : [];

    if (optionNodes.length === 0 && typeof el.click === 'function') {
      el.click();
      await new Promise((resolve) => setTimeout(resolve, 120));
      listbox = findAriaListbox(el);
      if (listbox) {
        optionNodes = Array.from(listbox.querySelectorAll('[role="option"], li[role="menuitem"]'));
      }
      if (optionNodes.length === 0) {
        const doc = el.ownerDocument || document;
        optionNodes = Array.from(doc.querySelectorAll('[role="listbox"] [role="option"], [role="option"]'));
      }
    }

    if (optionNodes.length === 0) {
      return { ok: false, fallbackToDraft: true };
    }

    const records = optionNodes.map((node, idx) => ({
      domIdx: idx,
      node,
      text: normalizeText(node.textContent),
      value: normalizeText(node.getAttribute ? node.getAttribute('data-value') || '' : '')
    }));

    const match = matchOptionRecord(records, optionIndex, optionText);
    if (!match || !match.node || typeof match.node.click !== 'function') {
      return { ok: false, fallbackToDraft: true };
    }

    match.node.click();
    return { ok: true };
  }

  function formatOrderedList(question, orderedIndices) {
    const items = Array.isArray(question.items) ? question.items : [];
    const seen = new Set();
    const lines = [];

    for (const idx of orderedIndices) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= items.length || seen.has(idx)) continue;
      seen.add(idx);
      const label = items[idx] && items[idx].text ? items[idx].text : `Item ${idx + 1}`;
      lines.push(`${lines.length + 1}. ${label}`);
    }

    return lines.join('\n');
  }

  async function applyOrdering(question, orderedIndices, options = {}) {
    const items = Array.isArray(question && question.items) ? question.items : [];
    if (items.length < 2) {
      return { status: 'skipped' };
    }

    const elements = Array.isArray(question.elements) ? question.elements : [];
    const seen = new Set();
    const validOrder = [];
    if (Array.isArray(orderedIndices)) {
      for (const idx of orderedIndices) {
        if (Number.isInteger(idx) && idx >= 0 && idx < items.length && !seen.has(idx)) {
          seen.add(idx);
          validOrder.push(idx);
        }
      }
    }
    if (validOrder.length === 0) {
      return { status: 'skipped' };
    }

    const formatted = formatOrderedList(question, validOrder);

    if (elements.length !== items.length) {
      return { status: 'draft', content: formatted };
    }

    // 1. Deterministic <select> rank pickers (one <select> per item row)
    const rowSelects = elements.map((row) =>
      row && row.tagName === 'SELECT' ? row : (row && row.querySelector ? row.querySelector('select') : null)
    );
    if (rowSelects.every(Boolean)) {
      let allApplied = true;
      let mutatedCount = 0;
      for (let rankPos = 0; rankPos < validOrder.length; rankPos++) {
        const itemIdx = validOrder[rankPos];
        const selectEl = rowSelects[itemIdx];
        if (!selectEl || selectEl.disabled) {
          allApplied = false;
          break;
        }
        const prevValue = selectEl.value;
        const prevIdx = selectEl.selectedIndex;
        const rankStr = String(rankPos + 1);
        const res = await selectDropdown(selectEl, rankPos, rankStr);
        if (!res.ok) {
          allApplied = false;
          break;
        }
        if (selectEl.value !== prevValue || selectEl.selectedIndex !== prevIdx) {
          mutatedCount++;
        }
      }
      if (allApplied && mutatedCount >= 1) {
        return { status: 'applied' };
      }
    }

    // 2. Deterministic synchronous up/down buttons when items share a direct parent and do not use drag-only libs
    const parent = elements[0] && elements[0].parentElement;
    const isDraggable = elements.some(
      (el) => el && el.getAttribute && (el.getAttribute('draggable') === 'true' || el.getAttribute('aria-roledescription') === 'sortable')
    );

    if (parent && !isDraggable && elements.every((el) => el && el.parentElement === parent)) {
      const hasUpButtons = elements.every(
        (el) => el.querySelector && el.querySelector('button[aria-label*="up" i]')
      );
      if (hasUpButtons) {
        const desiredElements = validOrder.map((idx) => elements[idx]);
        let movedSynchronously = true;
        const maxSteps = elements.length * elements.length;
        let steps = 0;

        for (let targetPos = 0; targetPos < desiredElements.length; targetPos++) {
          const targetEl = desiredElements[targetPos];
          while (steps < maxSteps) {
            const currentChildren = Array.from(parent.children).filter((ch) => elements.includes(ch));
            const currentPos = currentChildren.indexOf(targetEl);
            if (currentPos === -1) {
              movedSynchronously = false;
              break;
            }
            if (currentPos <= targetPos) break;
            const upBtn = targetEl.querySelector('button[aria-label*="up" i]');
            if (!upBtn || upBtn.disabled || typeof upBtn.click !== 'function') {
              movedSynchronously = false;
              break;
            }
            upBtn.click();
            steps++;
            const afterChildren = Array.from(parent.children).filter((ch) => elements.includes(ch));
            if (afterChildren.indexOf(targetEl) >= currentPos) {
              movedSynchronously = false;
              break;
            }
          }
          if (!movedSynchronously) break;
        }

        if (movedSynchronously && steps >= 1) {
          return { status: 'applied' };
        }
      }
    }

    // 3. Tier-3 CDP Drag Ordering fallback (Full Autopilot opt-in only)
    if (
      options &&
      options.useCdpDrag === true &&
      validOrder.length === items.length &&
      typeof chrome !== 'undefined' &&
      chrome.runtime &&
      typeof chrome.runtime.sendMessage === 'function'
    ) {
      const measured = elements.map((el, idx) => {
        if (!el || typeof el.getBoundingClientRect !== 'function') return null;
        try {
          const rect = el.getBoundingClientRect();
          if (
            !rect ||
            !Number.isFinite(rect.left) ||
            !Number.isFinite(rect.top) ||
            !Number.isFinite(rect.width) ||
            !Number.isFinite(rect.height) ||
            rect.width <= 0 ||
            rect.height <= 0
          ) {
            return null;
          }
          return { idx, rect };
        } catch {
          return null;
        }
      });

      if (measured.length === elements.length && measured.every(Boolean)) {
        const slotEntries = measured.slice().sort((a, b) => (
          Math.abs(a.rect.top - b.rect.top) > 4 ? a.rect.top - b.rect.top : a.rect.left - b.rect.left
        ));
        const slotCenters = slotEntries.map((entry) => ({
          x: Math.round(entry.rect.left + entry.rect.width / 2),
          y: Math.round(entry.rect.top + entry.rect.height / 2)
        }));
        const simOrder = slotEntries.map((entry) => entry.idx);
        const moves = [];

        for (let targetPos = 0; targetPos < validOrder.length; targetPos++) {
          const wantedIdx = validOrder[targetPos];
          const curPos = simOrder.indexOf(wantedIdx);
          if (curPos !== -1 && curPos !== targetPos) {
            moves.push({
              fromX: slotCenters[curPos].x,
              fromY: slotCenters[curPos].y,
              toX: slotCenters[targetPos].x,
              toY: slotCenters[targetPos].y
            });
            const [moved] = simOrder.splice(curPos, 1);
            simOrder.splice(targetPos, 0, moved);
          }
        }

        if (moves.length === 0) {
          return { status: 'applied' };
        }

        try {
          const res = await chrome.runtime.sendMessage({
            type: 'CDP_DRAG_ORDERING',
            moves
          });
          if (res && res.ok === true && res.movesExecuted > 0) {
            return { status: 'applied' };
          }
        } catch {
          // Fall back cleanly to draft ordering guide
        }
      }
    }

    return { status: 'draft', content: formatted };
  }

  async function requestMainWorldInjection(editorType, codeOrText, extra = {}) {
    if (
      typeof chrome === 'undefined' ||
      !chrome.runtime ||
      typeof chrome.runtime.sendMessage !== 'function'
    ) {
      return { ok: false, injected: false, error: 'Runtime messaging unavailable.' };
    }
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'INJECT_MAIN_WORLD_EDITOR',
        editorType: editorType || 'auto',
        codeOrText: typeof codeOrText === 'string' ? codeOrText : String(codeOrText ?? ''),
        ...extra
      });
      if (response && typeof response === 'object') {
        return response;
      }
      return { ok: false, injected: false, error: 'Empty response from background bridge.' };
    } catch (err) {
      return {
        ok: false,
        injected: false,
        error: err && err.message ? err.message : 'MAIN-world injection failed.'
      };
    }
  }

  function getElementIndexInDocument(el, selector) {
    const doc = (el && el.ownerDocument) || (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.querySelectorAll !== 'function') return 0;
    try {
      const nodes = Array.from(doc.querySelectorAll(selector));
      const idx = nodes.indexOf(el);
      return idx >= 0 ? idx : 0;
    } catch {
      return 0;
    }
  }

  function isCodeEditorElement(el) {
    return Boolean(
      el &&
      el.classList &&
      (el.classList.contains('monaco-editor') ||
        el.classList.contains('CodeMirror') ||
        el.classList.contains('cm-editor'))
    );
  }

  async function applyMath(question, answer) {
    const fields = Array.isArray(question.fields) ? question.fields : [];
    const elements = Array.isArray(question.elements) ? question.elements : [];
    const mqEl = elements.find((el) => el && el.classList && el.classList.contains('mq-editable-field')) || null;
    const hasCustomWidget =
      elements.length === 0 ||
      fields.some((f) => f && f.isCustomMathWidget) ||
      Boolean(mqEl);

    const fieldValues = Array.isArray(answer.fieldValues) ? answer.fieldValues : [];
    const mathText = normalizeText(
      answer.mathAnswer ||
        (fieldValues[0] && fieldValues[0].value) ||
        answer.draftText ||
        ''
    );

    let filled = 0;
    if (!hasCustomWidget) {
      if (fieldValues.length > 0) {
        for (const fv of fieldValues) {
          const el = elements[fv.fieldIndex];
          if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && typeof fv.value === 'string' && fv.value.trim()) {
            setNativeValue(el, fv.value.trim());
            filled++;
          }
        }
      } else if (mathText && elements[0] && (elements[0].tagName === 'INPUT' || elements[0].tagName === 'TEXTAREA')) {
        setNativeValue(elements[0], mathText);
        filled++;
      }
    } else {
      for (const el of elements) {
        if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && mathText) {
          setNativeValue(el, mathText);
          filled++;
          break;
        }
      }
    }

    if (filled > 0) {
      return { status: 'applied' };
    }

    if (mqEl && mathText) {
      const editorIndex = getElementIndexInDocument(mqEl, '.mq-editable-field');
      const mwRes = await requestMainWorldInjection('mathquill', mathText, { editorIndex });
      if (mwRes && mwRes.ok && mwRes.injected) {
        return { status: 'applied' };
      }
    }

    return { status: 'draft', content: mathText };
  }

  function cleanElText(el) {
    if (!el) return '';
    return normalizeText(el.innerText || el.textContent || '');
  }

  function hasExpectedInsertedText(el, content) {
    const expectedNorm = normalizeText(content);
    if (!expectedNorm) return true;
    const currentNorm = cleanElText(el);
    const prefix = expectedNorm.slice(0, 32);
    if (currentNorm.includes(prefix)) return true;
    // Block elements (<p>) concatenate without spaces when innerText is unavailable (e.g. synthetic DOM)
    const compactCurrent = currentNorm.replace(/\s+/g, '');
    const compactPrefix = expectedNorm.replace(/\s+/g, '').slice(0, 32);
    return Boolean(compactPrefix) && compactCurrent.includes(compactPrefix);
  }

  function isEditableElement(el) {
    if (!el) return false;
    if (el.isContentEditable) return true;
    const ce = el.getAttribute && el.getAttribute('contenteditable');
    if (ce !== null && ce !== undefined && ce !== 'false') return true;
    if (
      el.classList &&
      (el.classList.contains('ProseMirror') ||
        el.classList.contains('ql-editor') ||
        el.classList.contains('public-DraftEditor-content') ||
        el.classList.contains('cke_editable'))
    ) {
      return true;
    }
    if (
      el.getAttribute &&
      (el.getAttribute('data-lexical-editor') === 'true' ||
        el.getAttribute('data-slate-editor') === 'true')
    ) {
      return true;
    }
    return false;
  }

  function canInsertDraft(question) {
    if (!question || !Array.isArray(question.elements) || question.elements.length === 0) {
      return false;
    }
    if (question.type === 'lab') return false;
    const el = question.elements[0];
    if (!el || el.isConnected === false) return false;
    if (el.tagName === 'IFRAME') return false;
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return true;
    if (isCodeEditorElement(el)) return true;
    return isEditableElement(el);
  }

  async function insertDraftContent(question, text) {
    if (!question || !Array.isArray(question.elements) || question.elements.length === 0) {
      return { ok: false, error: 'Target editor no longer found on page.' };
    }

    const el = question.elements[0];
    if (!el || el.isConnected === false) {
      return { ok: false, error: 'Target editor no longer found on page.' };
    }

    if (question.type === 'lab' || el.tagName === 'IFRAME') {
      return { ok: false, error: 'Editor requires manual paste. Use Copy instead.' };
    }

    const content = typeof text === 'string' ? text : String(text || '');

    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      setNativeValue(el, content);
      return { ok: true };
    }

    if (isCodeEditorElement(el) || (question.type === 'code_block' && !isEditableElement(el))) {
      let editorType = 'auto';
      let editorIndex = 0;
      if (el.classList && el.classList.contains('monaco-editor')) {
        editorType = 'monaco';
        editorIndex = getElementIndexInDocument(el, '.monaco-editor');
      } else if (el.classList && (el.classList.contains('CodeMirror') || el.classList.contains('cm-editor'))) {
        editorType = 'codemirror';
        editorIndex = getElementIndexInDocument(el, '.CodeMirror, .cm-editor');
      }

      const mwRes = await requestMainWorldInjection(editorType, content, { editorIndex });
      if (mwRes && mwRes.ok && mwRes.injected) {
        return { ok: true, method: mwRes.method };
      }
      return { ok: false, error: 'Editor requires manual paste. Use Copy instead.' };
    }

    if (!isEditableElement(el)) {
      return { ok: false, error: 'Editor requires manual paste. Use Copy instead.' };
    }

    const doc = el.ownerDocument || document;
    const win = getWindowForElement(el);

    if (typeof el.focus === 'function') {
      el.focus();
    }

    if (typeof win.getSelection === 'function' && typeof doc.createRange === 'function') {
      try {
        const selection = win.getSelection();
        const range = doc.createRange();
        range.selectNodeContents(el);
        selection.removeAllRanges();
        selection.addRange(range);
      } catch {
        // Ignore selection errors in restricted or synthetic DOM environments
      }
    }

    let inserted = false;

    // Method A: Synthetic ClipboardEvent('paste') supported by Lexical, Slate, ProseMirror, Draft.js
    const ClipboardEventCtor = win.ClipboardEvent || (typeof ClipboardEvent !== 'undefined' ? ClipboardEvent : null);
    const DataTransferCtor = win.DataTransfer || (typeof DataTransfer !== 'undefined' ? DataTransfer : null);
    if (ClipboardEventCtor && DataTransferCtor) {
      try {
        const dt = new DataTransferCtor();
        dt.setData('text/plain', content);
        const pasteEvt = new ClipboardEventCtor('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: dt
        });
        if (!pasteEvt.clipboardData) {
          Object.defineProperty(pasteEvt, 'clipboardData', { value: dt });
        }
        el.dispatchEvent(pasteEvt);
        if (hasExpectedInsertedText(el, content)) {
          inserted = true;
        }
      } catch {
        inserted = false;
      }
    }

    // Method B: document.execCommand('insertText') fallback
    if (!inserted && typeof doc.execCommand === 'function') {
      try {
        doc.execCommand('selectAll', false, null);
        const ok = doc.execCommand('insertText', false, content);
        if (ok && hasExpectedInsertedText(el, content)) {
          inserted = true;
        }
      } catch {
        inserted = false;
      }
    }

    // Method C: Safe <p> text nodes + bubbling beforeinput/input events (never innerHTML)
    if (!inserted) {
      while (el.firstChild) {
        el.removeChild(el.firstChild);
      }

      const lines = content.split(/\r?\n/);
      for (const line of lines) {
        const p = doc.createElement('p');
        if (line.length > 0) {
          p.appendChild(doc.createTextNode(line));
        } else {
          p.appendChild(doc.createElement('br'));
        }
        el.appendChild(p);
      }

      if (typeof win.getSelection === 'function' && typeof doc.createRange === 'function') {
        try {
          const selection = win.getSelection();
          const range = doc.createRange();
          range.selectNodeContents(el);
          range.collapse(false);
          selection.removeAllRanges();
          selection.addRange(range);
        } catch {
          // Ignore selection errors in restricted or synthetic DOM environments
        }
      }

      const InputEventCtor = win.InputEvent || (typeof InputEvent !== 'undefined' ? InputEvent : null);
      if (InputEventCtor) {
        el.dispatchEvent(new InputEventCtor('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: content }));
      } else {
        el.dispatchEvent(createSafeEvent(win, 'beforeinput', true));
      }
      el.dispatchEvent(createSafeEvent(win, 'input', true));
    }

    el.dispatchEvent(createSafeEvent(win, 'change', true));

    // Verify post-insert; if isolated-world write failed, try MAIN-world richtext adapter
    if (!hasExpectedInsertedText(el, content)) {
      const richSelector = '.ql-editor, .ProseMirror, [data-slate-editor="true"], [data-lexical-editor="true"], [contenteditable="true"]';
      const docRef = el.ownerDocument || document;
      const allRich = docRef && typeof docRef.querySelectorAll === 'function'
        ? Array.from(docRef.querySelectorAll(richSelector)).filter(
            (n) => !n.closest || !n.closest('.mq-editable-field, .monaco-editor, .CodeMirror, .cm-editor')
          )
        : [];
      const idx = allRich.indexOf(el);
      const mwRes = await requestMainWorldInjection('richtext', content, { editorIndex: idx >= 0 ? idx : 0 });
      if (mwRes && mwRes.ok && mwRes.injected) {
        return { ok: true, method: mwRes.method };
      }
      return {
        ok: false,
        error: 'Rich-text editor requires manual paste. Click Copy and press Ctrl+V.'
      };
    }

    return { ok: true };
  }

  function makePromptPreview(prompt) {
    const clean = normalizeText(prompt || 'Question');
    if (clean.length <= 140) return clean;
    return `${clean.slice(0, 137)}...`;
  }

  function createDraftItem(q, type, content, canInsert, note, reasoning) {
    const item = {
      questionIndex: q.questionIndex,
      type,
      title: normalizeText(q.prompt || 'Question'),
      promptPreview: makePromptPreview(q.prompt),
      content,
      canInsert: Boolean(canInsert),
      note: note || ''
    };
    if (typeof reasoning === 'string' && reasoning.trim()) {
      item.reasoning = reasoning.trim();
    }
    return item;
  }

  async function applyAnswers(questions, answers, options = {}) {
    const qList = Array.isArray(questions) ? questions : [];
    const aList = Array.isArray(answers) ? answers : [];

    const questionByIndex = new Map();
    qList.forEach((q, idx) => {
      const qIdx = typeof q.questionIndex === 'number' ? q.questionIndex : idx;
      questionByIndex.set(qIdx, { ...q, questionIndex: qIdx });
    });

    let applied = 0;
    let skipped = 0;
    const draftItems = [];
    const handledIndices = new Set();

    for (const ans of aList) {
      if (!ans || typeof ans.questionIndex !== 'number') continue;
      if (handledIndices.has(ans.questionIndex)) continue;

      const q = questionByIndex.get(ans.questionIndex);
      if (!q) continue;
      handledIndices.add(ans.questionIndex);

      if (q.type === 'single_choice') {
        const idx = Array.isArray(ans.selectedIndices) && ans.selectedIndices.length > 0
          ? ans.selectedIndices[0]
          : null;
        const target = typeof idx === 'number' && q.elements ? q.elements[idx] : null;
        if (target && selectInput(target, true)) {
          applied++;
        } else {
          skipped++;
        }
      } else if (q.type === 'multi_choice') {
        const elements = Array.isArray(q.elements) ? q.elements : [];
        if (Array.isArray(ans.selectedIndices) && elements.length > 0) {
          const wanted = new Set(
            ans.selectedIndices.filter((i) => Number.isInteger(i) && i >= 0 && i < elements.length)
          );
          elements.forEach((el, idx) => {
            selectInput(el, wanted.has(idx));
          });
          if (wanted.size > 0) {
            applied++;
          } else {
            skipped++;
          }
        } else {
          skipped++;
        }
      } else if (q.type === 'short_answer' || q.type === 'text') {
        const elements = Array.isArray(q.elements) ? q.elements : [];
        let filledAny = 0;

        if (Array.isArray(ans.fieldValues) && ans.fieldValues.length > 0) {
          for (const fv of ans.fieldValues) {
            if (!fv || typeof fv.fieldIndex !== 'number') continue;
            const target = elements[fv.fieldIndex];
            if (target && typeof fv.value === 'string' && fv.value.trim() !== '') {
              setNativeValue(target, fv.value.trim());
              filledAny++;
            }
          }
        } else {
          const fallbackShort = typeof ans.textAnswer === 'string' && ans.textAnswer.trim() !== ''
            ? ans.textAnswer.trim()
            : (typeof ans.draftText === 'string' && ans.draftText.trim() !== '' ? ans.draftText.trim() : '');
          if (fallbackShort && elements[0]) {
            setNativeValue(elements[0], fallbackShort);
            filledAny++;
          }
        }

        if (filledAny > 0) {
          applied++;
        } else {
          skipped++;
        }
      } else if (q.type === 'dropdown') {
        const elements = Array.isArray(q.elements) ? q.elements : [];
        const selections = Array.isArray(ans.dropdownSelections) ? ans.dropdownSelections : [];
        let filledCount = 0;
        const fallbackLines = [];

        for (const sel of selections) {
          if (!sel || typeof sel.fieldIndex !== 'number') continue;
          const targetEl = elements[sel.fieldIndex];
          if (!targetEl) continue;

          const res = await selectDropdown(targetEl, sel.optionIndex, sel.optionText);
          if (res.ok) {
            filledCount++;
          } else if (res.fallbackToDraft) {
            const label =
              q.fields && q.fields[sel.fieldIndex] && q.fields[sel.fieldIndex].label
                ? `${q.fields[sel.fieldIndex].label}: `
                : '';
            const textChoice = normalizeText(sel.optionText || '');
            if (textChoice) {
              fallbackLines.push(`${label}${textChoice}`);
            }
          }
        }

        if (filledCount > 0 && fallbackLines.length === 0) {
          applied++;
        } else if (fallbackLines.length > 0) {
          draftItems.push(
            createDraftItem(
              q,
              'dropdown',
              fallbackLines.join('\n'),
              false,
              'Custom dropdown could not be selected automatically; choose manually.',
              ans.reasoning
            )
          );
        } else {
          skipped++;
        }
      } else if (q.type === 'ordering') {
        const ordered = Array.isArray(ans.orderedIndices) ? ans.orderedIndices : [];
        if (ordered.length === 0) {
          skipped++;
        } else {
          const res = await applyOrdering(q, ordered, options);
          if (res.status === 'applied') {
            applied++;
          } else if (res.content) {
            draftItems.push(
              createDraftItem(
                q,
                'ordering',
                res.content,
                false,
                'Arrange items in this exact order before submitting.',
                ans.reasoning
              )
            );
          } else {
            skipped++;
          }
        }
      } else if (q.type === 'math') {
        const res = await applyMath(q, ans);
        if (res.status === 'applied') {
          applied++;
        } else if (res.status === 'draft' && res.content) {
          draftItems.push(
            createDraftItem(
              q,
              'math',
              res.content,
              false,
              'Enter this math expression into the equation editor.',
              ans.reasoning
            )
          );
        } else {
          skipped++;
        }
      } else if (q.type === 'essay' || q.type === 'discussion' || q.type === 'rich_text' || q.type === 'ai_graded_essay') {
        const fallbackFieldText =
          Array.isArray(ans.fieldValues) && ans.fieldValues[0] && typeof ans.fieldValues[0].value === 'string'
            ? ans.fieldValues[0].value
            : '';
        const content = (ans.draftText || ans.textAnswer || fallbackFieldText || '').trim();
        if (!content) {
          skipped++;
        } else {
          const canInsert = canInsertDraft(q);
          if (options && options.autoInsertDrafts === true && canInsert) {
            const insertRes = await insertDraftContent(q, content);
            if (insertRes && insertRes.ok) {
              applied++;
              continue;
            }
          }
          draftItems.push(
            createDraftItem(
              q,
              q.type,
              content,
              canInsert,
              canInsert
                ? 'Review draft and click Insert or Copy.'
                : 'Review draft and paste manually into the editor.',
              ans.reasoning
            )
          );
        }
      } else if (q.type === 'code_block' || q.type === 'lab') {
        const content = (ans.codeText || ans.draftText || '').trimEnd();
        if (!content.trim()) {
          skipped++;
        } else {
          const canInsert = canInsertDraft(q);
          draftItems.push(
            createDraftItem(
              q,
              q.type,
              content,
              canInsert,
              q.type === 'lab'
                ? 'External lab requires manual copy/paste.'
                : (canInsert
                    ? 'Review code and click Insert or Copy.'
                    : 'Complex code editor requires manual copy/paste.'),
              ans.reasoning
            )
          );
        }
      } else {
        skipped++;
      }
    }

    // Count any questions omitted from LLM response as skipped
    for (const qIdx of questionByIndex.keys()) {
      if (!handledIndices.has(qIdx)) {
        skipped++;
      }
    }

    return { applied, skipped, draftItems };
  }

  window.CQS.injectors = {
    setNativeValue,
    selectInput,
    selectDropdown,
    applyOrdering,
    applyMath,
    insertDraftContent,
    requestMainWorldInjection,
    applyAnswers
  };
})();
