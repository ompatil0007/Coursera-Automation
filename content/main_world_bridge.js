(function () {
  'use strict';

  function normalizeText(str) {
    return typeof str === 'string' ? str.replace(/\s+/g, ' ').trim() : '';
  }

  function normalizeLineEndings(str) {
    return typeof str === 'string' ? str.replace(/\r\n/g, '\n') : '';
  }

  function valuesMatch(actual, expected) {
    const a = normalizeLineEndings(actual);
    const e = normalizeLineEndings(expected);
    if (a === e) return true;
    return normalizeText(a) === normalizeText(e);
  }

  function hasExpectedRichText(el, expected) {
    const expNorm = normalizeText(expected);
    const actualRaw = (el && (el.textContent || el.innerText)) || '';
    const actualNorm = normalizeText(actualRaw);
    if (!expNorm) {
      return actualNorm === '';
    }
    const prefix = expNorm.slice(0, 32);
    if (actualNorm.includes(prefix)) return true;
    const compactActual = actualNorm.replace(/\s+/g, '');
    const compactPrefix = expNorm.replace(/\s+/g, '').slice(0, 32);
    return Boolean(compactPrefix) && compactActual.includes(compactPrefix);
  }

  function dispatchInputAndChange(el) {
    if (!el || typeof el.dispatchEvent !== 'function') return;
    const doc = el.ownerDocument || (typeof document !== 'undefined' ? document : null);
    const win = (doc && doc.defaultView) || (typeof window !== 'undefined' ? window : globalThis);
    const EventCtor = (win && win.Event) || (typeof Event !== 'undefined' ? Event : null);
    if (!EventCtor) return;
    try {
      el.dispatchEvent(new EventCtor('input', { bubbles: true, cancelable: true }));
      el.dispatchEvent(new EventCtor('change', { bubbles: true, cancelable: true }));
    } catch {
      // Ignore synthetic event errors
    }
  }

  function resolveIndex(payload, length) {
    if (!length || length <= 0) return 0;
    const raw = payload && typeof payload.editorIndex === 'number' && Number.isInteger(payload.editorIndex)
      ? payload.editorIndex
      : 0;
    if (raw < 0) return 0;
    if (raw >= length) return length - 1;
    return raw;
  }

  function queryElements(selector, fallbackSelector) {
    if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') {
      return [];
    }
    if (selector && typeof selector === 'string') {
      try {
        const direct = Array.from(document.querySelectorAll(selector));
        if (direct.length > 0) return direct;
      } catch {
        // Invalid selector falls back to default selector
      }
    }
    if (!fallbackSelector) return [];
    try {
      return Array.from(document.querySelectorAll(fallbackSelector));
    } catch {
      return [];
    }
  }

  function findMonacoTarget(payload) {
    const g = typeof window !== 'undefined' ? window : globalThis;
    const monaco = g && g.monaco;
    const editorApi = monaco && monaco.editor;
    if (!editorApi) return null;

    const editors = typeof editorApi.getEditors === 'function' ? (editorApi.getEditors() || []) : [];
    const models = typeof editorApi.getModels === 'function' ? (editorApi.getModels() || []) : [];

    let matchedEditor = null;
    let matchedModel = null;

    if (payload && payload.selector && typeof document !== 'undefined') {
      const nodes = queryElements(payload.selector, '.monaco-editor');
      const targetNode = nodes[resolveIndex(payload, nodes.length)] || null;
      if (targetNode && editors.length > 0) {
        matchedEditor = editors.find((ed) => {
          const domNode = ed && typeof ed.getDomNode === 'function' ? ed.getDomNode() : null;
          return domNode && (domNode === targetNode || targetNode.contains(domNode) || domNode.contains(targetNode));
        }) || null;
      }
    }

    if (!matchedEditor && editors.length > 0) {
      matchedEditor = editors[resolveIndex(payload, editors.length)] || null;
    }

    if (matchedEditor && typeof matchedEditor.getModel === 'function') {
      matchedModel = matchedEditor.getModel() || null;
    }

    if (!matchedModel && models.length > 0) {
      matchedModel = models[resolveIndex(payload, models.length)] || null;
    }

    if (!matchedEditor && !matchedModel) return null;
    return { editor: matchedEditor, model: matchedModel };
  }

  function injectMonaco(payload, codeOrText) {
    const target = findMonacoTarget(payload);
    if (!target) {
      return { ok: false, injected: false, editorType: 'monaco', error: 'Monaco editor or model not found.' };
    }

    const { editor, model } = target;
    let method = '';

    if (model && typeof model.setValue === 'function') {
      model.setValue(codeOrText);
      method = 'monaco.model.setValue';
    } else if (editor && typeof editor.executeEdits === 'function') {
      const fullRange = model && typeof model.getFullModelRange === 'function'
        ? model.getFullModelRange()
        : { startLineNumber: 1, startColumn: 1, endLineNumber: 999999, endColumn: 999999 };
      editor.executeEdits('cqs-main-world', [{ range: fullRange, text: codeOrText, forceMoveMarkers: true }]);
      method = 'monaco.editor.executeEdits';
    } else if (editor && typeof editor.setValue === 'function') {
      editor.setValue(codeOrText);
      method = 'monaco.editor.setValue';
    } else {
      return { ok: false, injected: false, editorType: 'monaco', error: 'No writable Monaco API method exposed.' };
    }

    const verifiedValue = model && typeof model.getValue === 'function'
      ? model.getValue()
      : (editor && typeof editor.getValue === 'function' ? editor.getValue() : null);

    if (typeof verifiedValue === 'string' && valuesMatch(verifiedValue, codeOrText)) {
      const domNode = editor && typeof editor.getDomNode === 'function' ? editor.getDomNode() : null;
      if (domNode) dispatchInputAndChange(domNode);
      return { ok: true, injected: true, editorType: 'monaco', method };
    }

    return { ok: false, injected: false, editorType: 'monaco', error: 'Monaco value verification failed.' };
  }

  function readMonaco(payload) {
    const target = findMonacoTarget(payload);
    if (!target) {
      return { ok: false, value: '', editorType: 'monaco', error: 'Monaco editor or model not found.' };
    }
    const { editor, model } = target;
    if (model && typeof model.getValue === 'function') {
      return { ok: true, value: String(model.getValue() || ''), editorType: 'monaco', method: 'monaco.model.getValue' };
    }
    if (editor && typeof editor.getValue === 'function') {
      return { ok: true, value: String(editor.getValue() || ''), editorType: 'monaco', method: 'monaco.editor.getValue' };
    }
    return { ok: false, value: '', editorType: 'monaco', error: 'Monaco getValue unavailable.' };
  }

  function findCodeMirrorTarget(payload) {
    const nodes = queryElements(payload && payload.selector, '.CodeMirror, .cm-editor');
    if (nodes.length === 0) return null;

    const idx = resolveIndex(payload, nodes.length);
    const ordered = [nodes[idx], ...nodes.filter((_, i) => i !== idx)];

    for (const el of ordered) {
      if (!el) continue;
      if (el.CodeMirror && typeof el.CodeMirror.setValue === 'function') {
        return { kind: 'cm5', el, cm5: el.CodeMirror };
      }
      const cmContent = typeof el.querySelector === 'function' ? el.querySelector('.cm-content') : null;
      const cm6View =
        (el.cmView && el.cmView.view) ||
        (cmContent && cmContent.cmView && cmContent.cmView.view) ||
        null;
      if (cm6View && typeof cm6View.dispatch === 'function' && cm6View.state && cm6View.state.doc) {
        return { kind: 'cm6', el, view: cm6View };
      }
    }
    return null;
  }

  function injectCodeMirror(payload, codeOrText) {
    const target = findCodeMirrorTarget(payload);
    if (!target) {
      return { ok: false, injected: false, editorType: 'codemirror', error: 'CodeMirror 5/6 instance not found.' };
    }

    if (target.kind === 'cm5') {
      target.cm5.setValue(codeOrText);
      const actual = typeof target.cm5.getValue === 'function' ? target.cm5.getValue() : '';
      if (valuesMatch(actual, codeOrText)) {
        dispatchInputAndChange(target.el);
        return { ok: true, injected: true, editorType: 'codemirror', method: 'codemirror5.setValue' };
      }
      return { ok: false, injected: false, editorType: 'codemirror', error: 'CodeMirror 5 verification failed.' };
    }

    const view = target.view;
    const docLen = typeof view.state.doc.length === 'number'
      ? view.state.doc.length
      : String(view.state.doc.toString()).length;

    view.dispatch({
      changes: { from: 0, to: docLen, insert: codeOrText }
    });

    const actual = typeof view.state.doc.toString === 'function' ? view.state.doc.toString() : '';
    if (valuesMatch(actual, codeOrText)) {
      dispatchInputAndChange(target.el);
      return { ok: true, injected: true, editorType: 'codemirror', method: 'codemirror6.dispatch' };
    }
    return { ok: false, injected: false, editorType: 'codemirror', error: 'CodeMirror 6 verification failed.' };
  }

  function readCodeMirror(payload) {
    const target = findCodeMirrorTarget(payload);
    if (!target) {
      return { ok: false, value: '', editorType: 'codemirror', error: 'CodeMirror 5/6 instance not found.' };
    }
    if (target.kind === 'cm5') {
      const val = typeof target.cm5.getValue === 'function' ? target.cm5.getValue() : '';
      return { ok: true, value: String(val || ''), editorType: 'codemirror', method: 'codemirror5.getValue' };
    }
    const val = target.view && target.view.state && target.view.state.doc && typeof target.view.state.doc.toString === 'function'
      ? target.view.state.doc.toString()
      : '';
    return { ok: true, value: String(val || ''), editorType: 'codemirror', method: 'codemirror6.state.doc' };
  }

  function resolveMathQuillInstance(el) {
    if (!el) return null;
    if (el.__mathquill && typeof el.__mathquill.latex === 'function') {
      return el.__mathquill;
    }
    if (el.mathquill && typeof el.mathquill.latex === 'function') {
      return el.mathquill;
    }
    const g = typeof window !== 'undefined' ? window : globalThis;
    const MQ = g && g.MathQuill;
    if (!MQ) return null;

    if (typeof MQ.getInterface === 'function') {
      try {
        const api = MQ.getInterface(2);
        if (api && typeof api.MathField === 'function') {
          const mf = api.MathField(el);
          if (mf && typeof mf.latex === 'function') return mf;
        }
      } catch {
        // Fallback to legacy MathQuill API
      }
    }
    if (typeof MQ.MathField === 'function') {
      try {
        const mf = MQ.MathField(el);
        if (mf && typeof mf.latex === 'function') return mf;
      } catch {
        // Ignore initialization errors
      }
    }
    return null;
  }

  function findMathQuillTarget(payload) {
    const nodes = queryElements(payload && payload.selector, '.mq-editable-field');
    if (nodes.length === 0) return null;
    const idx = resolveIndex(payload, nodes.length);
    const el = nodes[idx];
    const mf = resolveMathQuillInstance(el);
    if (!mf) return null;
    return { el, mf };
  }

  function injectMathQuill(payload, codeOrText) {
    const target = findMathQuillTarget(payload);
    if (!target) {
      return { ok: false, injected: false, editorType: 'mathquill', error: 'MathQuill editable field or API not found.' };
    }

    target.mf.latex(codeOrText);
    dispatchInputAndChange(target.el);
    const innerTextarea = typeof target.el.querySelector === 'function'
      ? target.el.querySelector('textarea')
      : null;
    if (innerTextarea) {
      dispatchInputAndChange(innerTextarea);
    }

    const actual = target.mf.latex();
    if (typeof actual === 'string' && valuesMatch(actual, codeOrText)) {
      return { ok: true, injected: true, editorType: 'mathquill', method: 'mathquill.latex' };
    }
    return { ok: false, injected: false, editorType: 'mathquill', error: 'MathQuill LaTeX verification failed.' };
  }

  function readMathQuill(payload) {
    const target = findMathQuillTarget(payload);
    if (!target) {
      return { ok: false, value: '', editorType: 'mathquill', error: 'MathQuill editable field or API not found.' };
    }
    return { ok: true, value: String(target.mf.latex() || ''), editorType: 'mathquill', method: 'mathquill.latex' };
  }

  function findRichTextTarget(payload) {
    const fallbackSel = [
      '.ql-editor',
      '.ProseMirror',
      '[data-slate-editor="true"]',
      '[data-lexical-editor="true"]',
      '[contenteditable="true"]'
    ].join(', ');
    const rawNodes = queryElements(payload && payload.selector, fallbackSel);
    const filtered = rawNodes.filter((el) => {
      if (!el) return false;
      if (typeof el.closest === 'function' && el.closest('.mq-editable-field, .monaco-editor, .CodeMirror, .cm-editor')) {
        return false;
      }
      return true;
    });
    if (filtered.length === 0) return null;
    return filtered[resolveIndex(payload, filtered.length)] || null;
  }

  function resolveQuillInstance(el) {
    if (!el) return null;
    if (el.__quill && typeof el.__quill.setText === 'function') return el.__quill;
    const container = typeof el.closest === 'function' ? el.closest('.ql-container') : el.parentElement;
    if (container && container.__quill && typeof container.__quill.setText === 'function') {
      return container.__quill;
    }
    if (el.parentElement && el.parentElement.__quill && typeof el.parentElement.__quill.setText === 'function') {
      return el.parentElement.__quill;
    }
    const g = typeof window !== 'undefined' ? window : globalThis;
    if (g && g.Quill && typeof g.Quill.find === 'function') {
      try {
        const q = g.Quill.find(container || el);
        if (q && typeof q.setText === 'function') return q;
      } catch {
        // Ignore Quill.find errors
      }
    }
    return null;
  }

  function injectRichText(payload, codeOrText) {
    const el = findRichTextTarget(payload);
    if (!el) {
      return { ok: false, injected: false, editorType: 'richtext', error: 'Rich-text editor element not found.' };
    }

    const quill = resolveQuillInstance(el);
    if (quill) {
      quill.setText(codeOrText);
      if (hasExpectedRichText(el, codeOrText) || (typeof quill.getText === 'function' && valuesMatch(quill.getText(), codeOrText))) {
        dispatchInputAndChange(el);
        return { ok: true, injected: true, editorType: 'richtext', method: 'quill.setText' };
      }
    }

    const doc = el.ownerDocument || (typeof document !== 'undefined' ? document : null);
    const win = (doc && doc.defaultView) || (typeof window !== 'undefined' ? window : globalThis);

    if (typeof el.focus === 'function') {
      el.focus();
    }

    if (win && typeof win.getSelection === 'function' && doc && typeof doc.createRange === 'function') {
      try {
        const selection = win.getSelection();
        const range = doc.createRange();
        range.selectNodeContents(el);
        selection.removeAllRanges();
        selection.addRange(range);
      } catch {
        // Ignore selection errors in restricted DOMs
      }
    }

    const ClipboardEventCtor = (win && win.ClipboardEvent) || (typeof ClipboardEvent !== 'undefined' ? ClipboardEvent : null);
    const DataTransferCtor = (win && win.DataTransfer) || (typeof DataTransfer !== 'undefined' ? DataTransfer : null);
    if (ClipboardEventCtor && DataTransferCtor) {
      try {
        const dt = new DataTransferCtor();
        dt.setData('text/plain', codeOrText);
        const pasteEvt = new ClipboardEventCtor('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: dt
        });
        if (!pasteEvt.clipboardData) {
          Object.defineProperty(pasteEvt, 'clipboardData', { value: dt });
        }
        el.dispatchEvent(pasteEvt);
        if (hasExpectedRichText(el, codeOrText)) {
          dispatchInputAndChange(el);
          return { ok: true, injected: true, editorType: 'richtext', method: 'richtext.paste' };
        }
      } catch {
        // Continue to execCommand fallback
      }
    }

    if (doc && typeof doc.execCommand === 'function') {
      try {
        doc.execCommand('selectAll', false, null);
        doc.execCommand('insertText', false, codeOrText);
        if (hasExpectedRichText(el, codeOrText)) {
          dispatchInputAndChange(el);
          return { ok: true, injected: true, editorType: 'richtext', method: 'richtext.execCommand' };
        }
      } catch {
        // Verification below will report failure
      }
    }

    return { ok: false, injected: false, editorType: 'richtext', error: 'Rich-text MAIN-world verification failed.' };
  }

  function readRichText(payload) {
    const el = findRichTextTarget(payload);
    if (!el) {
      return { ok: false, value: '', editorType: 'richtext', error: 'Rich-text editor element not found.' };
    }
    const quill = resolveQuillInstance(el);
    if (quill && typeof quill.getText === 'function') {
      return { ok: true, value: String(quill.getText() || ''), editorType: 'richtext', method: 'quill.getText' };
    }
    return { ok: true, value: String(el.textContent || ''), editorType: 'richtext', method: 'richtext.textContent' };
  }

  function detectAutoOrder(payload) {
    const candidates = [];
    if (findMonacoTarget(payload)) candidates.push('monaco');
    if (findCodeMirrorTarget(payload)) candidates.push('codemirror');
    if (findMathQuillTarget(payload)) candidates.push('mathquill');
    if (findRichTextTarget(payload)) candidates.push('richtext');
    return candidates;
  }

  function injectEditor(payload) {
    const req = payload && typeof payload === 'object' ? payload : {};
    const requestedType = typeof req.editorType === 'string' ? req.editorType.toLowerCase() : 'auto';
    const codeOrText = typeof req.codeOrText === 'string' ? req.codeOrText : String(req.codeOrText ?? '');

    try {
      if (requestedType === 'monaco') return injectMonaco(req, codeOrText);
      if (requestedType === 'codemirror') return injectCodeMirror(req, codeOrText);
      if (requestedType === 'mathquill') return injectMathQuill(req, codeOrText);
      if (requestedType === 'richtext') return injectRichText(req, codeOrText);

      if (requestedType === 'auto') {
        const order = detectAutoOrder(req);
        if (order.length === 0) {
          return { ok: false, injected: false, editorType: 'auto', error: 'No supported MAIN-world editor found on page.' };
        }
        let lastFailure = null;
        for (const kind of order) {
          const res = injectEditor({ ...req, editorType: kind, codeOrText });
          if (res && res.ok && res.injected) return res;
          lastFailure = res;
        }
        return lastFailure || { ok: false, injected: false, editorType: 'auto', error: 'MAIN-world injection failed.' };
      }

      return { ok: false, injected: false, editorType: requestedType, error: `Unsupported editorType: ${requestedType}` };
    } catch (err) {
      return {
        ok: false,
        injected: false,
        editorType: requestedType,
        error: err && err.message ? err.message : String(err)
      };
    }
  }

  function readEditor(payload) {
    const req = payload && typeof payload === 'object' ? payload : {};
    const requestedType = typeof req.editorType === 'string' ? req.editorType.toLowerCase() : 'auto';

    try {
      if (requestedType === 'monaco') return readMonaco(req);
      if (requestedType === 'codemirror') return readCodeMirror(req);
      if (requestedType === 'mathquill') return readMathQuill(req);
      if (requestedType === 'richtext') return readRichText(req);

      if (requestedType === 'auto') {
        const order = detectAutoOrder(req);
        for (const kind of order) {
          const res = readEditor({ ...req, editorType: kind });
          if (res && res.ok) return res;
        }
        return { ok: false, value: '', editorType: 'auto', error: 'No supported MAIN-world editor found on page.' };
      }

      return { ok: false, value: '', editorType: requestedType, error: `Unsupported editorType: ${requestedType}` };
    } catch (err) {
      return {
        ok: false,
        value: '',
        editorType: requestedType,
        error: err && err.message ? err.message : String(err)
      };
    }
  }

  const api = {
    injectEditor,
    readEditor
  };

  if (typeof window !== 'undefined') {
    window.__CQS_MAIN_WORLD__ = api;
  } else if (typeof globalThis !== 'undefined') {
    globalThis.__CQS_MAIN_WORLD__ = api;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
