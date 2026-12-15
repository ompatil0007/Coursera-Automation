(function () {
  'use strict';

  window.CQS = window.CQS || {};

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

  window.CQS.dom = {
    normalizeWhitespace,
    cleanText,
    extractMathAwareText,
    getFieldLabel
  };
})();
