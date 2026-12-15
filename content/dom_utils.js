(function () {
  'use strict';

  if (typeof window !== 'undefined') {
    window.CQS = window.CQS || {};
  }

  function normalizeWhitespace(str) {
    return typeof str === 'string' ? str.replace(/\s+/g, ' ').trim() : '';
  }

  function cleanText(el) {
    if (!el) return '';
    if (typeof el === 'string') return normalizeWhitespace(el);
    const raw = el.innerText || el.textContent || '';
    return normalizeWhitespace(raw);
  }

  function formatLatex(latex, isDisplay) {
    const trimmed = normalizeWhitespace(latex);
    if (!trimmed) return '';
    return isDisplay ? ` $$${trimmed}$$ ` : ` $${trimmed}$ `;
  }

  function replaceNodeWithText(node, text, doc) {
    if (!node || !node.parentNode) return;
    node.parentNode.replaceChild(doc.createTextNode(text), node);
  }

  function extractMathAwareText(rootEl) {
    if (!rootEl) return '';
    if (typeof rootEl === 'string') return normalizeWhitespace(rootEl);

    const doc = rootEl.ownerDocument || document;
    const clone = rootEl.cloneNode(true);

    // 1. KaTeX / MathML annotations with TeX source
    const annotations = Array.from(
      clone.querySelectorAll('annotation[encoding="application/x-tex"]')
    );
    for (const ann of annotations) {
      if (!clone.contains(ann)) continue;
      const latex = (ann.textContent || '').trim();
      if (!latex) continue;

      const wrapper = ann.closest('.katex-display, .katex, mjx-container, .katex-mathml, math');
      if (wrapper && wrapper.parentNode) {
        const isDisplay =
          (wrapper.classList && wrapper.classList.contains('katex-display')) ||
          (wrapper.getAttribute && wrapper.getAttribute('display') === 'block');
        replaceNodeWithText(wrapper, formatLatex(latex, isDisplay), doc);
      }
    }

    // 2. Explicit data-latex attributes
    const dataLatexNodes = Array.from(clone.querySelectorAll('[data-latex]'));
    for (const node of dataLatexNodes) {
      if (!clone.contains(node)) continue;
      const latex = (node.getAttribute('data-latex') || '').trim();
      if (!latex) continue;
      replaceNodeWithText(node, formatLatex(latex, false), doc);
    }

    // 3. MathJax v2 <script type="math/tex">
    const mathScripts = Array.from(clone.querySelectorAll('script[type*="math/tex"]'));
    for (const script of mathScripts) {
      if (!clone.contains(script)) continue;
      const latex = (script.textContent || '').trim();
      if (!latex) continue;
      const typeAttr = script.getAttribute('type') || '';
      const isDisplay = typeAttr.includes('mode=display');
      replaceNodeWithText(script, formatLatex(latex, isDisplay), doc);
    }

    // 4. Remove duplicate assistive MathML when visual math siblings exist
    const assistiveNodes = Array.from(
      clone.querySelectorAll('.katex-mathml, mjx-assistive-mml, .MJX_Assistive_MathML')
    );
    for (const assistive of assistiveNodes) {
      if (!clone.contains(assistive)) continue;
      const parent = assistive.parentElement;
      if (
        parent &&
        parent.querySelector('.katex-html, mjx-math, svg, .MathJax_CHTML, .MathJax')
      ) {
        assistive.remove();
      }
    }

    return cleanText(clone);
  }

  function findByIdSafe(id, container, doc) {
    if (!id) return null;
    const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id;
    if (container && container.querySelector) {
      const inside = container.querySelector(`#${escaped}`);
      if (inside) return inside;
    }
    if (doc && doc.getElementById) {
      return doc.getElementById(id);
    }
    return null;
  }

  function getFieldLabel(el, container) {
    if (!el) return '';
    const doc = el.ownerDocument || document;

    // 1. Enclosing <label>
    const closestLabel = typeof el.closest === 'function' ? el.closest('label') : null;
    if (closestLabel) {
      const text = extractMathAwareText(closestLabel);
      if (text) return text;
    }

    // 2. Explicit <label for="...">
    if (el.id) {
      const escapedId = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(el.id) : el.id;
      const selector = `label[for="${escapedId}"]`;
      const forLabel =
        (container && container.querySelector && container.querySelector(selector)) ||
        (doc.querySelector && doc.querySelector(selector));
      if (forLabel) {
        const text = extractMathAwareText(forLabel);
        if (text) return text;
      }
    }

    // 3. aria-label
    const ariaLabel = normalizeWhitespace(el.getAttribute && el.getAttribute('aria-label'));
    if (ariaLabel) return ariaLabel;

    // 4. aria-labelledby
    const labelledBy = normalizeWhitespace(el.getAttribute && el.getAttribute('aria-labelledby'));
    if (labelledBy) {
      const parts = labelledBy
        .split(/\s+/)
        .map((id) => findByIdSafe(id, container, doc))
        .filter(Boolean)
        .map((refEl) => extractMathAwareText(refEl))
        .filter(Boolean);
      if (parts.length > 0) return normalizeWhitespace(parts.join(' '));
    }

    // 5. placeholder
    const placeholder = normalizeWhitespace(el.getAttribute && el.getAttribute('placeholder'));
    if (placeholder) return placeholder;

    // 6. Nearest preceding sibling or parent element text (excluding interactive controls)
    let prev = el.previousSibling;
    while (prev) {
      if (prev.nodeType === 1) {
        const prevText = extractMathAwareText(prev);
        if (prevText) return prevText;
      } else if (prev.nodeType === 3) {
        const textVal = normalizeWhitespace(prev.textContent);
        if (textVal) return textVal;
      }
      prev = prev.previousSibling;
    }

    if (el.parentElement && el.parentElement !== container) {
      const parentClone = el.parentElement.cloneNode(true);
      const controls = parentClone.querySelectorAll(
        'input, select, textarea, button, [role="combobox"], [role="listbox"]'
      );
      controls.forEach((ctrl) => ctrl.remove());
      const parentText = extractMathAwareText(parentClone);
      if (parentText) return parentText;
    }

    return '';
  }

  function isElementVisible(el) {
    if (!el || el.nodeType !== 1 || el.isConnected === false) return false;
    if (el.hidden === true || (typeof el.hasAttribute === 'function' && el.hasAttribute('hidden'))) {
      return false;
    }
    if (typeof el.getAttribute === 'function' && el.getAttribute('aria-hidden') === 'true') {
      return false;
    }
    if (
      el.classList &&
      typeof el.classList.contains === 'function' &&
      (el.classList.contains('hidden') || el.classList.contains('cqs-hidden'))
    ) {
      return false;
    }
    if (
      typeof el.closest === 'function' &&
      el.closest('[hidden], [aria-hidden="true"], .hidden, .cqs-hidden')
    ) {
      return false;
    }

    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) {
        return false;
      }
      cur = cur.parentElement || (cur.parentNode && cur.parentNode.nodeType === 1 ? cur.parentNode : null);
    }

    const doc = el.ownerDocument || (typeof document !== 'undefined' ? document : null);
    const win = (doc && doc.defaultView) || (typeof window !== 'undefined' ? window : null);
    let computedStyle = null;
    if (win && typeof win.getComputedStyle === 'function') {
      try {
        computedStyle = win.getComputedStyle(el);
        if (
          computedStyle &&
          (computedStyle.display === 'none' || computedStyle.visibility === 'hidden')
        ) {
          return false;
        }
      } catch {
        // Ignore computed style errors on synthetic or detached nodes
      }
    }

    if (typeof el.getBoundingClientRect === 'function') {
      try {
        const rect = el.getBoundingClientRect();
        if (rect && typeof rect.width === 'number' && typeof rect.height === 'number') {
          if (rect.width <= 0 || rect.height <= 0) {
            const allZeros =
              rect.width === 0 &&
              rect.height === 0 &&
              (!rect.top || rect.top === 0) &&
              (!rect.left || rect.left === 0) &&
              (!rect.right || rect.right === 0) &&
              (!rect.bottom || rect.bottom === 0);
            const explicitZero =
              (el.style && (el.style.width === '0px' || el.style.height === '0px')) ||
              (computedStyle && (computedStyle.width === '0px' || computedStyle.height === '0px'));
            if (!allZeros || explicitZero) {
              return false;
            }
          }
        }
      } catch {
        // Ignore layout errors in synthetic DOMs
      }
    }

    return true;
  }

  function isExcludedWorkspaceChrome(el) {
    if (!el || typeof el.closest !== 'function') return false;
    return Boolean(
      el.closest(
        'nav, aside, header, [role="navigation"], [role="banner"], [data-testid*="sidebar" i], [data-testid*="outline" i], [class*="Sidebar" i], [class*="sidebar" i]'
      )
    );
  }

  function getCourseMainContainer(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc) return null;
    const tiers = [
      'main',
      '[role="main"]',
      '[data-testid="item-page-content"], .item-page-content, .rc-ItemBox, [class*="ItemPageContent" i], [class*="item-page" i]',
      '#main-content',
      '#rendered-content',
      '.rc-ItemLayout'
    ];

    for (const selector of tiers) {
      let candidates = [];
      if (typeof doc.querySelectorAll === 'function') {
        candidates = Array.from(doc.querySelectorAll(selector));
      } else if (typeof doc.querySelector === 'function') {
        const single = doc.querySelector(selector);
        if (single) candidates = [single];
      }
      for (const el of candidates) {
        if (isElementVisible(el) && !isExcludedWorkspaceChrome(el)) {
          return el;
        }
      }
    }

    return doc.body || null;
  }

  const domApi = {
    normalizeWhitespace,
    cleanText,
    extractMathAwareText,
    getFieldLabel,
    isElementVisible,
    getCourseMainContainer
  };

  if (typeof window !== 'undefined') {
    window.CQS = window.CQS || {};
    window.CQS.dom = domApi;
    window.CQS.domUtils = domApi;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = domApi;
  }
})();
