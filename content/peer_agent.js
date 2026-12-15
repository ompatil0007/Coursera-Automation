(function () {
  'use strict';

  window.CQS = window.CQS || {};

  if (window.CQS.peerAgent && typeof window.CQS.peerAgent.cleanup === 'function') {
    try {
      window.CQS.peerAgent.cleanup();
    } catch {
      // Ignore cleanup errors from prior injection
    }
  }

  const activeTimers = new Set();
  const activeObservers = new Set();
  let aborted = false;

  const TRACKING_EXACT_PARAMS = new Set([
    'fbclid',
    'gclid',
    'mc_cid',
    'mc_eid',
    'ref',
    'source'
  ]);

  const MIME_BY_EXT = {
    '.txt': 'text/plain;charset=utf-8',
    '.md': 'text/markdown;charset=utf-8',
    '.csv': 'text/csv;charset=utf-8',
    '.py': 'text/x-python;charset=utf-8',
    '.json': 'application/json;charset=utf-8',
    '.pdf': 'application/pdf'
  };

  const FORBIDDEN_SUBMIT_RE = /honor\s*code|submit\s*(quiz|exam|assignment|test|review)|preview\s*and\s*submit/i;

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

  function getFieldLabel(el, container) {
    if (!el) return '';
    if (window.CQS.dom && typeof window.CQS.dom.getFieldLabel === 'function') {
      return window.CQS.dom.getFieldLabel(el, container);
    }
    return normalizeText(
      (el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('placeholder'))) || ''
    );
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
        // Ignore computed style errors on synthetic DOM nodes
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

  function getCleanUrl(rawUrl) {
    const source = rawUrl || (typeof location !== 'undefined' ? location.href : '');
    if (!source || typeof source !== 'string') return '';
    try {
      const parsed = new URL(source);
      if (parsed.protocol === 'http:') {
        parsed.protocol = 'https:';
      }
      if (parsed.protocol !== 'https:') {
        return parsed.toString();
      }
      const keysToDelete = [];
      for (const key of parsed.searchParams.keys()) {
        const lower = key.toLowerCase();
        if (
          lower.startsWith('utm_') ||
          lower.startsWith('trk') ||
          TRACKING_EXACT_PARAMS.has(lower)
        ) {
          keysToDelete.push(key);
        }
      }
      for (const key of keysToDelete) {
        parsed.searchParams.delete(key);
      }
      return parsed.toString();
    } catch {
      return '';
    }
  }

  function sanitizePdfAscii(text) {
    return String(text || '')
      .replace(/[^\x20-\x7E\r\n]/g, '?')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n');
  }

  function escapePdfString(line) {
    return line
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)');
  }

  function wrapLines(text, maxChars) {
    const safe = sanitizePdfAscii(text);
    const rawLines = safe.split('\n');
    const wrapped = [];
    for (const rawLine of rawLines) {
      if (rawLine.length <= maxChars) {
        wrapped.push(rawLine);
        continue;
      }
      const words = rawLine.split(/\s+/);
      let current = '';
      for (const word of words) {
        if (!current) {
          current = word;
        } else if (current.length + 1 + word.length <= maxChars) {
          current += ` ${word}`;
        } else {
          wrapped.push(current);
          current = word;
        }
      }
      if (current) {
        wrapped.push(current);
      }
    }
    return wrapped.length > 0 ? wrapped : [''];
  }

  function buildMinimalPdfBytes(text) {
    const encoder = new TextEncoder();
    const allLines = wrapLines(text, 85);
    const linesPerPage = 45;
    const pageChunks = [];
    for (let i = 0; i < allLines.length; i += linesPerPage) {
      pageChunks.push(allLines.slice(i, i + linesPerPage));
    }
    if (pageChunks.length === 0) {
      pageChunks.push(['']);
    }

    // Object numbering:
    // 1: Catalog
    // 2: Pages
    // 3: Font (Helvetica)
    // For each page idx (0..P-1):
    //   pageObj = 4 + idx * 2
    //   contentObj = 5 + idx * 2
    const pageCount = pageChunks.length;
    const pageRefs = [];
    for (let i = 0; i < pageCount; i++) {
      pageRefs.push(`${4 + i * 2} 0 R`);
    }

    const objects = [];
    objects.push({
      id: 1,
      body: '<< /Type /Catalog /Pages 2 0 R >>'
    });
    objects.push({
      id: 2,
      body: `<< /Type /Pages /Kids [${pageRefs.join(' ')}] /Count ${pageCount} >>`
    });
    objects.push({
      id: 3,
      body: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
    });

    for (let i = 0; i < pageCount; i++) {
      const pageId = 4 + i * 2;
      const contentId = 5 + i * 2;
      const chunk = pageChunks[i];
      const streamOps = ['BT', '/F1 11 Tf', '54 738 Td', '14 TL'];
      chunk.forEach((line, lineIdx) => {
        const escaped = escapePdfString(line);
        if (lineIdx === 0) {
          streamOps.push(`(${escaped}) Tj`);
        } else {
          streamOps.push('T*');
          streamOps.push(`(${escaped}) Tj`);
        }
      });
      streamOps.push('ET');
      const streamText = streamOps.join('\n');
      const streamByteLength = encoder.encode(streamText).length;

      objects.push({
        id: pageId,
        body:
          `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ` +
          `/Contents ${contentId} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`
      });
      objects.push({
        id: contentId,
        body: `<< /Length ${streamByteLength} >>\nstream\n${streamText}\nendstream`
      });
    }

    const parts = [];
    let offset = 0;
    const pushStr = (str) => {
      const bytes = encoder.encode(str);
      parts.push(bytes);
      offset += bytes.length;
    };

    pushStr('%PDF-1.4\n');

    const offsets = new Array(objects.length + 1).fill(0);
    for (const obj of objects) {
      offsets[obj.id] = offset;
      pushStr(`${obj.id} 0 obj\n${obj.body}\nendobj\n`);
    }

    const xrefOffset = offset;
    pushStr(`xref\n0 ${objects.length + 1}\n`);
    pushStr('0000000000 65535 f \n');
    for (let id = 1; id <= objects.length; id++) {
      const padded = String(offsets[id]).padStart(10, '0');
      pushStr(`${padded} 00000 n \n`);
    }

    pushStr(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`);
    pushStr(`startxref\n${xrefOffset}\n%%EOF`);

    const totalLen = parts.reduce((sum, arr) => sum + arr.length, 0);
    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (const arr of parts) {
      out.set(arr, pos);
      pos += arr.length;
    }
    return out;
  }

  function resolveExtension(spec) {
    const rawName = (spec && spec.filename ? String(spec.filename) : '').trim();
    const rawExt = (spec && spec.extension ? String(spec.extension) : '').trim().toLowerCase();
    let ext = '';

    if (rawExt) {
      ext = rawExt.startsWith('.') ? rawExt : `.${rawExt}`;
    } else if (rawName.includes('.')) {
      ext = rawName.slice(rawName.lastIndexOf('.')).toLowerCase();
    }

    if (!MIME_BY_EXT[ext]) {
      ext = '.txt';
    }
    const base = rawName
      ? rawName.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/\.[^.]+$/, '') || 'submission'
      : 'submission';
    return {
      ext,
      filename: `${base}${ext}`,
      mimeType: (spec && spec.mimeType) || MIME_BY_EXT[ext]
    };
  }

  function generateAttachmentFile(spec = {}) {
    const { ext, filename, mimeType } = resolveExtension(spec);
    let rawContent = spec && spec.content !== undefined && spec.content !== null
      ? spec.content
      : '';

    let payload;
    if (ext === '.pdf') {
      const text = typeof rawContent === 'string' ? rawContent : JSON.stringify(rawContent, null, 2);
      payload = buildMinimalPdfBytes(text || filename);
    } else if (ext === '.json') {
      if (typeof rawContent === 'string') {
        try {
          JSON.parse(rawContent);
          payload = rawContent;
        } catch {
          payload = JSON.stringify({ content: rawContent }, null, 2);
        }
      } else {
        payload = JSON.stringify(rawContent, null, 2);
      }
    } else {
      payload = typeof rawContent === 'string' ? rawContent : JSON.stringify(rawContent, null, 2);
    }

    if (typeof File === 'function') {
      return new File([payload], filename, { type: mimeType });
    }
    if (typeof Blob === 'function') {
      const blob = new Blob([payload], { type: mimeType });
      try {
        Object.defineProperty(blob, 'name', { value: filename, configurable: true });
      } catch {
        blob.name = filename;
      }
      return blob;
    }
    return {
      name: filename,
      type: mimeType,
      size: typeof payload === 'string' ? payload.length : payload.byteLength,
      data: payload
    };
  }

  function attachFileToInput(fileInput, file) {
    if (!fileInput || !file) {
      return { ok: false, error: 'Missing file input or file object.' };
    }
    const win = (fileInput.ownerDocument && fileInput.ownerDocument.defaultView) ||
      (typeof window !== 'undefined' ? window : globalThis);
    const DataTransferCtor = (win && win.DataTransfer) ||
      (typeof DataTransfer !== 'undefined' ? DataTransfer : null);
    if (!DataTransferCtor) {
      return { ok: false, error: 'DataTransfer API is unavailable.' };
    }

    try {
      const dt = new DataTransferCtor();
      dt.items.add(file);
      fileInput.files = dt.files;

      const EventCtor = (win && win.Event) || Event;
      fileInput.dispatchEvent(new EventCtor('input', { bubbles: true }));
      fileInput.dispatchEvent(new EventCtor('change', { bubbles: true }));
      return { ok: true, filename: file.name || 'attachment', size: file.size || 0 };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  }

  function inferExtensionFromInput(fileInput, promptText) {
    const accept = ((fileInput && fileInput.getAttribute && fileInput.getAttribute('accept')) || '').toLowerCase();
    const combined = `${accept} ${promptText || ''}`.toLowerCase();

    if (accept.includes('.pdf') || accept.includes('application/pdf')) return '.pdf';
    if (accept.includes('.csv') || accept.includes('text/csv')) return '.csv';
    if (accept.includes('.py') || accept.includes('python')) return '.py';
    if (accept.includes('.json') || accept.includes('application/json')) return '.json';
    if (accept.includes('.md') || accept.includes('markdown')) return '.md';
    if (accept.includes('.txt') || accept.includes('text/plain')) return '.txt';

    if (/\bpdf\b/.test(combined)) return '.pdf';
    if (/\bcsv\b/.test(combined)) return '.csv';
    if (/\bpython\b|\.py\b/.test(combined)) return '.py';
    if (/\bjson\b/.test(combined)) return '.json';
    if (/\bmarkdown\b|\.md\b/.test(combined)) return '.md';

    return accept ? '.txt' : '.pdf';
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

  async function setTextFieldValue(el, text) {
    const value = typeof text === 'string' ? text : String(text || '');
    const injectors = window.CQS && window.CQS.injectors;
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      if (injectors && typeof injectors.setNativeValue === 'function') {
        injectors.setNativeValue(el, value);
      } else {
        el.value = value;
        const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
        const EventCtor = (win && win.Event) || Event;
        el.dispatchEvent(new EventCtor('input', { bubbles: true }));
        el.dispatchEvent(new EventCtor('change', { bubbles: true }));
      }
      return { ok: true };
    }
    if (injectors && typeof injectors.insertDraftContent === 'function') {
      return await injectors.insertDraftContent({ elements: [el], type: 'essay' }, value);
    }
    const doc = el.ownerDocument || document;
    while (el.firstChild) el.removeChild(el.firstChild);
    const p = doc.createElement('p');
    p.appendChild(doc.createTextNode(value));
    el.appendChild(p);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true };
  }

  function isHonorCodeControl(el, main) {
    const label = getFieldLabel(el, main);
    const containerText = el.parentElement ? cleanElText(el.parentElement) : '';
    const combined = `${label} ${containerText}`;
    return /honor\s*code|academic\s*integrity|i\s+understand\s+that\s+submitting|type\s+your\s+(full\s+)?name/i.test(combined);
  }

  function scrapePeerSubmissionForm(main) {
    const headings = Array.from(main.querySelectorAll('h1, h2')).filter(
      (h) => !isInsideNavOrSidebar(h) && isElementVisible(h)
    );
    const title = headings.length > 0 ? cleanElText(headings[0]) : '';

    const instructionParts = [];
    const seenTexts = new Set();
    const instructionEls = Array.from(
      main.querySelectorAll(
        '[data-testid*="instruction" i], [data-testid*="rubric" i], [data-testid*="prompt" i], p, li'
      )
    ).filter((el) => !isInsideNavOrSidebar(el) && isElementVisible(el));
    for (const el of instructionEls.slice(0, 30)) {
      const txt = cleanElText(el);
      if (txt && txt.length > 10 && !seenTexts.has(txt)) {
        seenTexts.add(txt);
        instructionParts.push(txt);
      }
    }

    const textInputs = [];
    const fileInputs = [];
    let honorCheckbox = null;
    let honorNameInput = null;

    const candidates = Array.from(
      main.querySelectorAll('textarea, [contenteditable="true"], input[type="text"], input:not([type]), input[type="file"], input[type="checkbox"]')
    );

    for (const el of candidates) {
      if (isInsideNavOrSidebar(el)) continue;
      const typeAttr = ((el.getAttribute && el.getAttribute('type')) || '').toLowerCase();

      if (typeAttr === 'checkbox') {
        if (isHonorCodeControl(el, main)) {
          honorCheckbox = el;
        }
        continue;
      }

      if (typeAttr === 'file') {
        if (!el.disabled) {
          fileInputs.push({
            element: el,
            accept: (el.getAttribute && el.getAttribute('accept')) || '',
            label: getFieldLabel(el, main)
          });
        }
        continue;
      }

      if (!isElementVisible(el) || !isElementEnabled(el) || el.readOnly) continue;
      if (typeAttr === 'search' || (el.getAttribute && el.getAttribute('role') === 'searchbox')) continue;

      if (isHonorCodeControl(el, main)) {
        honorNameInput = el;
        continue;
      }

      textInputs.push({
        element: el,
        label: getFieldLabel(el, main) || `Prompt ${textInputs.length + 1}`
      });
    }

    return {
      title,
      instructions: instructionParts.join('\n').slice(0, 4500),
      textInputs,
      fileInputs,
      honorCheckbox,
      honorNameInput
    };
  }

  function extractShareableLink(main) {
    if (main) {
      const linkInput = main.querySelector('input[readonly][value*="coursera.org"], input[aria-label*="share" i]');
      if (linkInput && linkInput.value) {
        const clean = getCleanUrl(linkInput.value);
        if (clean) return clean;
      }
      const shareAnchor = main.querySelector('a[href*="/peer/"][href*="submission"], a[data-testid*="share" i]');
      if (shareAnchor && shareAnchor.href) {
        const clean = getCleanUrl(shareAnchor.href);
        if (clean) return clean;
      }
    }
    return getCleanUrl();
  }

  function findMatchingButton(main, pattern, allowSubmitButton) {
    if (!main) return null;
    const buttons = Array.from(main.querySelectorAll('button, [role="button"]'));
    for (const btn of buttons) {
      if (isInsideNavOrSidebar(btn) || !isElementVisible(btn) || !isElementEnabled(btn)) continue;
      const label = normalizeText(cleanElText(btn) || (btn.getAttribute && btn.getAttribute('aria-label')) || '');
      if (!allowSubmitButton && FORBIDDEN_SUBMIT_RE.test(label)) continue;
      if (pattern.test(label)) return btn;
    }
    return null;
  }

  async function runPeerSubmission(options = {}) {
    aborted = false;
    const autoSubmit = options.autoSubmit === true;
    const main = getMainRoot();
    if (!main) {
      return { ok: false, error: 'No course content container found on peer assignment page.' };
    }

    const form = scrapePeerSubmissionForm(main);
    if (form.textInputs.length === 0 && form.fileInputs.length === 0) {
      return { ok: false, error: 'No editable peer submission prompts or file inputs found.' };
    }

    const textSpecLines = form.textInputs.map((f, idx) => `text[${idx}]: ${f.label}`);
    const fileSpecLines = form.fileInputs.map(
      (f, idx) => `file[${idx}]: label="${f.label || 'Attachment'}" accept="${f.accept || 'any'}"`
    );

    const systemPrompt =
      'You are completing a Coursera Peer-Graded Assignment accurately and thoroughly. ' +
      'Respond with strictly valid JSON matching: ' +
      '{"textResponses":[{"fieldIndex":0,"value":"..."}],"attachments":[{"fileIndex":0,"filename":"report.pdf","extension":".pdf","content":"..."}]}.';

    const userPrompt = [
      form.title ? `Assignment Title: ${form.title}` : '',
      form.instructions ? `Instructions & Rubric:\n${form.instructions}` : '',
      textSpecLines.length > 0 ? `Text Fields:\n${textSpecLines.join('\n')}` : '',
      fileSpecLines.length > 0 ? `File Upload Fields:\n${fileSpecLines.join('\n')}` : ''
    ].filter(Boolean).join('\n\n');

    const llmRes = await requestAgentCompletion({
      systemPrompt,
      userPrompt,
      expectJson: true,
      maxTokens: 1600,
      tabId: options.tabId
    });

    if (aborted) {
      return { ok: false, aborted: true, status: 'aborted' };
    }
    if (!llmRes || !llmRes.ok) {
      return {
        ok: false,
        error: (llmRes && llmRes.error) || 'Failed to generate peer submission content.',
        budgetExceeded: Boolean(llmRes && llmRes.budgetExceeded)
      };
    }

    const parsed = llmRes.parsed && typeof llmRes.parsed === 'object' ? llmRes.parsed : {};
    const textResponses = Array.isArray(parsed.textResponses) ? parsed.textResponses : [];
    const attachments = Array.isArray(parsed.attachments) ? parsed.attachments : [];

    let filledTextCount = 0;
    for (let i = 0; i < form.textInputs.length; i++) {
      const match = textResponses.find((r) => r && r.fieldIndex === i) || textResponses[i];
      const value = match && typeof match.value === 'string' && match.value.trim()
        ? match.value.trim()
        : (form.textInputs.length === 1 && llmRes.text ? llmRes.text.trim() : '');
      if (value) {
        const res = await setTextFieldValue(form.textInputs[i].element, value);
        if (res.ok) filledTextCount++;
      }
    }

    const attachedFiles = [];
    for (let i = 0; i < form.fileInputs.length; i++) {
      const fileSpec = attachments.find((a) => a && a.fileIndex === i) || attachments[i] || {};
      const inputInfo = form.fileInputs[i];
      const inferredExt = inferExtensionFromInput(inputInfo.element, `${inputInfo.label} ${form.instructions}`);
      const ext = fileSpec.extension || inferredExt;
      const fallbackContent = textResponses[0] && textResponses[0].value
        ? textResponses[0].value
        : `${form.title || 'Coursera Assignment'}\n\nCompleted assignment submission.`;
      const file = generateAttachmentFile({
        filename: fileSpec.filename || `assignment_${i + 1}${ext}`,
        extension: ext,
        content: fileSpec.content || fallbackContent
      });
      const attachRes = attachFileToInput(inputInfo.element, file);
      if (attachRes.ok) {
        attachedFiles.push(attachRes.filename);
      }
    }

    const shareUrl = extractShareableLink(main);

    if (!autoSubmit) {
      return {
        ok: true,
        status: 'drafted',
        filledTextCount,
        attachedFiles,
        shareUrl
      };
    }

    const delayMs = typeof options.paceDelayMs === 'number'
      ? options.paceDelayMs
      : randomInt(1500, 3000);
    const stayedActive = await sleepCancellable(delayMs);
    if (!stayedActive || aborted) {
      return { ok: false, aborted: true, status: 'aborted', filledTextCount, attachedFiles, shareUrl };
    }

    if (form.honorCheckbox && !form.honorCheckbox.checked) {
      const injectors = window.CQS && window.CQS.injectors;
      if (injectors && typeof injectors.selectInput === 'function') {
        injectors.selectInput(form.honorCheckbox, true);
      } else if (typeof form.honorCheckbox.click === 'function') {
        form.honorCheckbox.click();
      }
    }

    if (form.honorNameInput && !normalizeText(form.honorNameInput.value)) {
      const learnerName = typeof options.learnerName === 'string' && options.learnerName.trim()
        ? options.learnerName.trim()
        : 'Learner';
      await setTextFieldValue(form.honorNameInput, learnerName);
    }

    const submitBtn = findMatchingButton(
      main,
      /^(submit|submit\s+assignment|preview\s+and\s+submit)$/i,
      true
    );
    if (!submitBtn || typeof submitBtn.click !== 'function') {
      return {
        ok: false,
        error: 'Submit button not found or disabled after filling peer submission.',
        filledTextCount,
        attachedFiles,
        shareUrl
      };
    }

    submitBtn.click();

    await sleepCancellable(typeof options.confirmDelayMs === 'number' ? options.confirmDelayMs : 400);
    if (!aborted) {
      const confirmSubmitBtn = findMatchingButton(main, /^submit(\s+assignment)?$/i, true);
      if (confirmSubmitBtn && confirmSubmitBtn !== submitBtn && typeof confirmSubmitBtn.click === 'function') {
        confirmSubmitBtn.click();
      }
    }

    return {
      ok: true,
      status: 'submitted',
      filledTextCount,
      attachedFiles,
      shareUrl: extractShareableLink(main) || shareUrl
    };
  }

  function scrapePeerReviewPage(main) {
    const submissionBlocks = Array.from(
      main.querySelectorAll(
        '[data-testid*="submission" i], [data-testid*="peer-response" i], [class*="submission" i], article'
      )
    ).filter((el) => !isInsideNavOrSidebar(el) && isElementVisible(el) && !el.closest('form'));

    const submissionText = submissionBlocks
      .map((el) => cleanElText(el))
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 4500);

    // Group radio inputs by name or nearest fieldset/radiogroup
    const radios = Array.from(main.querySelectorAll('input[type="radio"]')).filter(
      (r) => !isInsideNavOrSidebar(r) && isElementEnabled(r)
    );
    const groupMap = new Map();
    for (const radio of radios) {
      const groupContainer = radio.closest('fieldset, [role="radiogroup"], [data-testid*="rubric" i]');
      const key = radio.name || groupContainer || radio;
      if (!groupMap.has(key)) {
        const promptEl = groupContainer
          ? groupContainer.querySelector('legend, h3, h4, p, [data-testid*="criterion" i]')
          : null;
        groupMap.set(key, {
          criterion: promptEl ? cleanElText(promptEl) : `Criterion ${groupMap.size + 1}`,
          options: []
        });
      }
      groupMap.get(key).options.push({
        element: radio,
        label: getFieldLabel(radio, main) || radio.value || `Option ${groupMap.get(key).options.length + 1}`
      });
    }
    const rubricGroups = Array.from(groupMap.values());

    const feedbackInputs = Array.from(
      main.querySelectorAll('textarea, [contenteditable="true"]')
    )
      .filter((el) => !isInsideNavOrSidebar(el) && isElementVisible(el) && isElementEnabled(el) && !el.readOnly)
      .map((el, idx) => ({
        element: el,
        label: getFieldLabel(el, main) || `Feedback ${idx + 1}`
      }));

    return {
      submissionText,
      rubricGroups,
      feedbackInputs
    };
  }

  function waitForNextReviewLoad(main, previousSnapshot, timeoutMs) {
    const limit = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 10000;
    return new Promise((resolve) => {
      if (aborted) {
        resolve(false);
        return;
      }
      let settled = false;
      let observer = null;
      let timerId = null;

      function finish(changed) {
        if (settled) return;
        settled = true;
        if (observer) {
          observer.disconnect();
          activeObservers.delete(observer);
        }
        clearTrackedTimeout(timerId);
        resolve(changed);
      }

      function checkNow() {
        if (aborted) {
          finish(false);
          return;
        }
        const current = scrapePeerReviewPage(main);
        if (current.submissionText && current.submissionText !== previousSnapshot) {
          finish(true);
        }
      }

      if (typeof MutationObserver === 'function' && main) {
        observer = new MutationObserver(() => checkNow());
        activeObservers.add(observer);
        observer.observe(main, { childList: true, subtree: true, characterData: true });
      }
      timerId = trackTimeout(() => finish(false), limit);
    });
  }

  async function runPeerReviews(options = {}) {
    aborted = false;
    const autoSubmit = options.autoSubmit === true;
    const targetCount = Math.min(10, Math.max(1, parseInt(options.reviewCount || 3, 10) || 3));
    const main = getMainRoot();
    if (!main) {
      return { ok: false, error: 'No course content container found on peer review page.' };
    }

    let reviewsCompleted = 0;
    const loopCap = autoSubmit ? targetCount : 1;

    for (let i = 0; i < loopCap; i++) {
      if (aborted) {
        return { ok: false, aborted: true, status: 'aborted', reviewsCompleted };
      }

      const review = scrapePeerReviewPage(main);
      if (review.rubricGroups.length === 0 && review.feedbackInputs.length === 0) {
        if (reviewsCompleted > 0) {
          return { ok: true, status: 'completed', reviewsCompleted };
        }
        return { ok: false, error: 'No rubric radio criteria or feedback inputs found on review page.' };
      }

      const criteriaLines = review.rubricGroups.map((g, idx) => {
        const opts = g.options.map((o, oi) => `(${oi}) ${o.label}`).join(' | ');
        return `criterion[${idx}] "${g.criterion}": ${opts}`;
      });
      const feedbackLines = review.feedbackInputs.map((f, idx) => `feedback[${idx}]: ${f.label}`);

      const systemPrompt =
        'You are a fair, constructive peer reviewer on Coursera. Evaluate the peer submission strictly against the rubric criteria. ' +
        'Output strictly valid JSON: ' +
        '{"selections":[{"criterionIndex":0,"optionIndex":0}],"feedbacks":[{"fieldIndex":0,"text":"..."}]}.';

      const userPrompt = [
        review.submissionText ? `Peer Submission:\n${review.submissionText}` : 'Peer submission content is brief or attached; provide fair, constructive rubric evaluation.',
        criteriaLines.length > 0 ? `Rubric Criteria:\n${criteriaLines.join('\n')}` : '',
        feedbackLines.length > 0 ? `Feedback Fields:\n${feedbackLines.join('\n')}` : ''
      ].filter(Boolean).join('\n\n');

      const llmRes = await requestAgentCompletion({
        systemPrompt,
        userPrompt,
        expectJson: true,
        maxTokens: 900,
        tabId: options.tabId
      });

      if (aborted) {
        return { ok: false, aborted: true, status: 'aborted', reviewsCompleted };
      }
      if (!llmRes || !llmRes.ok) {
        return {
          ok: false,
          error: (llmRes && llmRes.error) || 'Failed to generate peer review evaluation.',
          budgetExceeded: Boolean(llmRes && llmRes.budgetExceeded),
          reviewsCompleted
        };
      }

      const parsed = llmRes.parsed && typeof llmRes.parsed === 'object' ? llmRes.parsed : {};
      const selections = Array.isArray(parsed.selections) ? parsed.selections : [];
      const feedbacks = Array.isArray(parsed.feedbacks) ? parsed.feedbacks : [];

      const injectors = window.CQS && window.CQS.injectors;
      for (let c = 0; c < review.rubricGroups.length; c++) {
        const group = review.rubricGroups[c];
        if (group.options.length === 0) continue;
        const sel = selections.find((s) => s && s.criterionIndex === c) || selections[c];
        const optIdx = sel && Number.isInteger(sel.optionIndex) && sel.optionIndex >= 0 && sel.optionIndex < group.options.length
          ? sel.optionIndex
          : group.options.length - 1;
        const targetRadio = group.options[optIdx].element;
        if (injectors && typeof injectors.selectInput === 'function') {
          injectors.selectInput(targetRadio, true);
        } else if (typeof targetRadio.click === 'function') {
          targetRadio.click();
        }
      }

      for (let f = 0; f < review.feedbackInputs.length; f++) {
        const fb = feedbacks.find((item) => item && item.fieldIndex === f) || feedbacks[f];
        const text = fb && typeof fb.text === 'string' && fb.text.trim()
          ? fb.text.trim()
          : 'Clear and well-structured submission addressing the assignment requirements.';
        await setTextFieldValue(review.feedbackInputs[f].element, text);
      }

      if (!autoSubmit) {
        return { ok: true, status: 'drafted', reviewsCompleted: 0, draftedCount: 1 };
      }

      const delayMs = typeof options.paceDelayMs === 'number'
        ? options.paceDelayMs
        : randomInt(1500, 3500);
      const stayedActive = await sleepCancellable(delayMs);
      if (!stayedActive || aborted) {
        return { ok: false, aborted: true, status: 'aborted', reviewsCompleted };
      }

      const submitReviewBtn = findMatchingButton(
        main,
        /^(submit\s+review|submit\s+feedback|submit)$/i,
        true
      );
      if (!submitReviewBtn || typeof submitReviewBtn.click !== 'function') {
        return {
          ok: false,
          error: 'Submit review button not found or disabled.',
          reviewsCompleted
        };
      }

      const prevSnapshot = review.submissionText;
      submitReviewBtn.click();
      reviewsCompleted++;

      if (i < loopCap - 1) {
        await waitForNextReviewLoad(main, prevSnapshot, options.nextReviewTimeoutMs || 8000);
      }
    }

    return { ok: true, status: 'completed', reviewsCompleted };
  }

  function isPeerReviewView() {
    const url = typeof location !== 'undefined' ? location.href || '' : '';
    if (/\/give-feedback(?:\/|$|\?)|[?&]tab=review/i.test(url)) return true;
    const main = getMainRoot();
    if (!main) return false;
    return Boolean(main.querySelector('input[type="radio"]')) && !main.querySelector('input[type="file"]');
  }

  async function run(options = {}) {
    const mode = (options.mode || 'auto').toLowerCase();
    if (mode === 'review') {
      return runPeerReviews(options);
    }
    if (mode === 'submit') {
      return runPeerSubmission(options);
    }
    if (isPeerReviewView()) {
      return runPeerReviews(options);
    }
    return runPeerSubmission(options);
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

  window.CQS.peerAgent = {
    getCleanUrl,
    generateAttachmentFile,
    attachFileToInput,
    runPeerSubmission,
    runPeerReviews,
    run,
    abort,
    cleanup
  };
})();
