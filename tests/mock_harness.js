(function () {
  'use strict';

  const registeredListeners = [];

  function buildMockAnswers(questions) {
    return questions.map((q) => {
      const idx = q.questionIndex;
      if (q.type === 'single_choice') {
        return { questionIndex: idx, selectedIndices: [2] };
      }
      if (q.type === 'multi_choice') {
        // Option 0 is pre-checked wrong on page; select 1 and 2 so unchecking is verified
        return { questionIndex: idx, selectedIndices: [1, 2] };
      }
      if (q.type === 'short_answer') {
        return {
          questionIndex: idx,
          fieldValues: [
            { fieldIndex: 0, value: 'HTTPS' },
            { fieldIndex: 1, value: '443' }
          ]
        };
      }
      if (q.type === 'dropdown') {
        const firstField = q.fields && q.fields[0];
        const options = firstField && Array.isArray(firstField.options) ? firstField.options : [];
        const hasOlogN = options.some((o) => /O\(log n\)/i.test(o.text));
        if (hasOlogN) {
          return {
            questionIndex: idx,
            dropdownSelections: [{ fieldIndex: 0, optionIndex: 2, optionText: 'O(log n)' }]
          };
        }
        return {
          questionIndex: idx,
          dropdownSelections: [{ fieldIndex: 0, optionIndex: 1, optionText: 'Shortest Job First (SJF)' }]
        };
      }
      if (q.type === 'ordering') {
        // Reverse/specific permutation depending on item count
        const count = Array.isArray(q.items) ? q.items.length : 0;
        if (count === 3) {
          return { questionIndex: idx, orderedIndices: [1, 2, 0] };
        }
        return {
          questionIndex: idx,
          orderedIndices: Array.from({ length: count }, (_, i) => count - 1 - i)
        };
      }
      if (q.type === 'math') {
        const isCustom = Array.isArray(q.fields) && q.fields.some((f) => f.isCustomMathWidget);
        if (isCustom) {
          return { questionIndex: idx, mathAnswer: '3x^2 + 2' };
        }
        return {
          questionIndex: idx,
          fieldValues: [{ fieldIndex: 0, value: '1/3' }],
          mathAnswer: '1/3'
        };
      }
      if (q.type === 'essay') {
        return {
          questionIndex: idx,
          draftText:
            'The bias-variance tradeoff describes the balance between underfitting and overfitting.\n' +
            'High-bias models make strong assumptions and miss underlying patterns, while high-variance models memorize noise in the training set.\n' +
            'Cross-validation and regularization help select model complexity that minimizes generalization error.'
        };
      }
      if (q.type === 'discussion') {
        return {
          questionIndex: idx,
          draftText:
            'In production ML pipelines, dataset shift and subgroup calibration must be monitored continuously.\n' +
            'Transparent model cards and human-in-the-loop review mitigate disparate impact before automated decisions affect users.'
        };
      }
      if (q.type === 'code_block') {
        return {
          questionIndex: idx,
          codeText:
            'def two_sum(nums, target):\n' +
            '    seen = {}\n' +
            '    for i, num in enumerate(nums):\n' +
            '        comp = target - num\n' +
            '        if comp in seen:\n' +
            '            return [seen[comp], i]\n' +
            '        seen[num] = i\n' +
            '    return []'
        };
      }
      if (q.type === 'lab') {
        return {
          questionIndex: idx,
          codeText:
            'import numpy as np\n\n' +
            'def gradient_descent(X, y, lr=0.01, epochs=100):\n' +
            '    w = np.zeros(X.shape[1])\n' +
            '    for _ in range(epochs):\n' +
            '        grad = (X.T @ (X @ w - y)) / len(y)\n' +
            '        w -= lr * grad\n' +
            '    return w'
        };
      }
      return { questionIndex: idx };
    });
  }

  // Install local chrome.runtime shim before content.js loads
  window.chrome = window.chrome || {};
  window.chrome.runtime = {
    onMessage: {
      addListener(fn) {
        if (!registeredListeners.includes(fn)) {
          registeredListeners.push(fn);
        }
      },
      removeListener(fn) {
        const idx = registeredListeners.indexOf(fn);
        if (idx !== -1) registeredListeners.splice(idx, 1);
      }
    },
    async sendMessage(message) {
      if (!message || message.type !== 'SOLVE_QUESTIONS') {
        return { ok: false, error: 'Unsupported mock runtime message.' };
      }

      const questions = Array.isArray(message.questions) ? message.questions : [];
      window.__cqsLastMockExtractedPayload = questions;

      const payloadBadge = document.getElementById('harnessPayloadSummary');
      if (payloadBadge) {
        const typeCounts = {};
        for (const q of questions) {
          typeCounts[q.type] = (typeCounts[q.type] || 0) + 1;
        }
        const summaryParts = Object.entries(typeCounts).map(([t, c]) => `${t}: ${c}`);
        payloadBadge.textContent = `Extracted ${questions.length} items (${summaryParts.join(', ')})`;
      }

      return {
        ok: true,
        provider: 'local-mock',
        model: '0-token-sandbox',
        batchCount: 1,
        answers: buildMockAnswers(questions)
      };
    }
  };

  function sendToContentScript(message) {
    return new Promise((resolve) => {
      if (registeredListeners.length === 0) {
        resolve({ ok: false, error: 'content.js listener not registered.' });
        return;
      }
      const listener = registeredListeners[registeredListeners.length - 1];
      let settled = false;
      const isAsync = listener(message, null, (res) => {
        settled = true;
        resolve(res);
      });
      if (!isAsync && !settled) {
        resolve({ ok: false, error: 'Listener did not respond.' });
      }
    });
  }

  function wireInteractiveWidgets() {
    // 1. Short-answer live React-style bubbling event capture
    const saContainer = document.querySelector('[data-testid="part-Submission_TextQuestion"]');
    if (saContainer) {
      const inputs = Array.from(saContainer.querySelectorAll('input'));
      inputs.forEach((inp, idx) => {
        const indicator = document.getElementById(`react-capture-${idx}`);
        const updateCapture = (evt) => {
          if (indicator) {
            indicator.textContent = `React event captured: ${evt.target.value}`;
            indicator.classList.add('captured');
          }
        };
        // Listen on container to prove bubbling: true works
        saContainer.addEventListener('input', (evt) => {
          if (evt.target === inp) updateCapture(evt);
        });
        saContainer.addEventListener('change', (evt) => {
          if (evt.target === inp) updateCapture(evt);
        });
      });
    }

    // 2. Custom ARIA combobox + portal listbox interaction
    const combo = document.getElementById('aria-combo-q4');
    const listbox = document.getElementById('aria-listbox-q4');
    const comboStatus = document.getElementById('aria-combo-status');
    if (combo && listbox) {
      combo.addEventListener('click', () => {
        const willOpen = listbox.hidden;
        listbox.hidden = !willOpen;
        combo.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      });

      const opts = Array.from(listbox.querySelectorAll('[role="option"]'));
      opts.forEach((opt) => {
        opt.addEventListener('click', () => {
          opts.forEach((o) => o.setAttribute('aria-selected', 'false'));
          opt.setAttribute('aria-selected', 'true');
          combo.textContent = opt.textContent;
          combo.setAttribute('aria-expanded', 'false');
          listbox.hidden = true;
          if (comboStatus) {
            comboStatus.textContent = `Selected via ARIA option click: ${opt.textContent}`;
            comboStatus.classList.add('captured');
          }
        });
      });
    }
  }

  function renderDraftCards(draftItems) {
    const panel = document.getElementById('harnessDraftsPanel');
    const list = document.getElementById('harnessDraftsList');
    const title = document.getElementById('harnessDraftsTitle');
    if (!panel || !list || !title) return;

    list.replaceChildren();
    if (!Array.isArray(draftItems) || draftItems.length === 0) {
      panel.hidden = true;
      title.textContent = 'Draft & Review Queue (0)';
      return;
    }

    panel.hidden = false;
    title.textContent = `Draft & Review Queue (${draftItems.length})`;

    for (const item of draftItems) {
      const card = document.createElement('div');
      card.className = 'harness-draft-card';

      const header = document.createElement('div');
      header.className = 'harness-draft-head';

      const badge = document.createElement('span');
      badge.className = 'harness-draft-badge';
      badge.textContent = `Q${item.questionIndex + 1} · ${item.type.toUpperCase()}`;

      const insertCapability = document.createElement('span');
      insertCapability.className = item.canInsert ? 'cap-pill cap-yes' : 'cap-pill cap-no';
      insertCapability.textContent = item.canInsert ? 'canInsert: true' : 'canInsert: false (Copy-only)';

      header.appendChild(badge);
      header.appendChild(insertCapability);

      const preview = document.createElement('div');
      preview.className = 'harness-draft-preview';
      preview.textContent = item.promptPreview || item.title;

      const note = document.createElement('div');
      note.className = 'harness-draft-note';
      note.textContent = item.note || '';

      const pre = document.createElement('pre');
      pre.className = 'harness-draft-content';
      pre.textContent = item.content || '';

      const actions = document.createElement('div');
      actions.className = 'harness-draft-actions';

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'bar-btn bar-btn-secondary';
      copyBtn.textContent = 'Copy';
      copyBtn.addEventListener('click', async () => {
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(item.content || '');
          }
          copyBtn.textContent = 'Copied!';
          setTimeout(() => {
            copyBtn.textContent = 'Copy';
          }, 1500);
        } catch {
          copyBtn.textContent = 'Copy failed';
        }
      });
      actions.appendChild(copyBtn);

      if (item.canInsert) {
        const insertBtn = document.createElement('button');
        insertBtn.type = 'button';
        insertBtn.className = 'bar-btn bar-btn-primary';
        insertBtn.textContent = 'Insert Draft';
        insertBtn.addEventListener('click', async () => {
          const res = await sendToContentScript({
            type: 'INSERT_DRAFT',
            questionIndex: item.questionIndex,
            content: item.content
          });
          if (res && res.ok) {
            insertBtn.textContent = 'Inserted!';
            insertBtn.disabled = true;
          } else {
            insertBtn.textContent = (res && res.error) || 'Insert failed';
          }
        });
        actions.appendChild(insertBtn);
      }

      card.appendChild(header);
      card.appendChild(preview);
      card.appendChild(note);
      card.appendChild(pre);
      card.appendChild(actions);
      list.appendChild(card);
    }
  }

  function resetQuizDom() {
    document.querySelectorAll('input[type="radio"]').forEach((r) => {
      r.checked = false;
    });
    const checkboxes = Array.from(document.querySelectorAll('input[type="checkbox"]'));
    checkboxes.forEach((cb, i) => {
      // Restore wrong pre-checked state on option 0
      cb.checked = i === 0;
    });
    document.querySelectorAll('input[type="text"], input[type="number"], textarea').forEach((el) => {
      el.value = '';
    });
    document.querySelectorAll('select').forEach((sel) => {
      sel.selectedIndex = 0;
    });
    document.querySelectorAll('[contenteditable="true"].ProseMirror').forEach((ed) => {
      ed.replaceChildren();
    });
    const combo = document.getElementById('aria-combo-q4');
    if (combo) {
      combo.textContent = 'Choose scheduling algorithm...';
      combo.setAttribute('aria-expanded', 'false');
    }
    const listbox = document.getElementById('aria-listbox-q4');
    if (listbox) {
      listbox.hidden = true;
      listbox.querySelectorAll('[role="option"]').forEach((o) => o.setAttribute('aria-selected', 'false'));
    }
    const comboStatus = document.getElementById('aria-combo-status');
    if (comboStatus) {
      comboStatus.textContent = 'Waiting for ARIA selection...';
      comboStatus.classList.remove('captured');
    }
    [0, 1].forEach((idx) => {
      const cap = document.getElementById(`react-capture-${idx}`);
      if (cap) {
        cap.textContent = 'Waiting for bubbling input/change event...';
        cap.classList.remove('captured');
      }
    });

    const status = document.getElementById('harnessStatus');
    if (status) {
      status.textContent = 'Quiz state reset. Click "Run Local Mock Solve (0 API Tokens)" to test all 8 types.';
    }
    const payloadBadge = document.getElementById('harnessPayloadSummary');
    if (payloadBadge) {
      payloadBadge.textContent = 'Not yet extracted';
    }
    renderDraftCards([]);
  }

  document.addEventListener('DOMContentLoaded', () => {
    wireInteractiveWidgets();

    const runBtn = document.getElementById('runMockSolveBtn');
    const resetBtn = document.getElementById('resetSandboxBtn');
    const clearDraftsBtn = document.getElementById('clearHarnessDraftsBtn');
    const status = document.getElementById('harnessStatus');

    if (runBtn) {
      runBtn.addEventListener('click', async () => {
        runBtn.disabled = true;
        if (status) status.textContent = 'Running local mock solve...';
        try {
          const res = await sendToContentScript({ type: 'SOLVE_CURRENT_QUIZ' });
          if (res && res.ok) {
            if (status) {
              status.textContent =
                `Applied ${res.applied}/${res.total} auto-fill items | ` +
                `${(res.draftItems || []).length} Draft & Review cards | ` +
                `Skipped: ${res.skipped}`;
            }
            renderDraftCards(res.draftItems || []);
          } else {
            if (status) status.textContent = `Error: ${(res && res.error) || 'Mock solve failed'}`;
          }
        } finally {
          runBtn.disabled = false;
        }
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        resetQuizDom();
      });
    }

    if (clearDraftsBtn) {
      clearDraftsBtn.addEventListener('click', async () => {
        await sendToContentScript({ type: 'CLEAR_DRAFTS' });
        renderDraftCards([]);
      });
    }
  });
})();
