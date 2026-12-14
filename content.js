(function () {
  if (window.__courseraQuizSolverLoaded) return;
  window.__courseraQuizSolverLoaded = true;

  function showToast(text, type = 'info') {
    let toast = document.getElementById('cqs-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'cqs-toast';
      toast.style.cssText = [
        'position:fixed',
        'bottom:24px',
        'right:24px',
        'z-index:2147483647',
        'padding:13px 18px',
        'border-radius:14px',
        'font-family:Inter,-apple-system,system-ui,sans-serif',
        'font-size:13px',
        'font-weight:600',
        'color:#f8fafc',
        'backdrop-filter:blur(14px)',
        'border:1px solid rgba(255,255,255,0.16)',
        'box-shadow:0 16px 40px rgba(0,0,0,0.45)',
        'transition:opacity 0.28s ease, transform 0.28s cubic-bezier(0.22,1,0.36,1)',
        'transform:translateY(8px)',
        'max-width:360px',
        'line-height:1.4'
      ].join(';');
      document.body.appendChild(toast);
    }

    const bg = type === 'error'
      ? 'linear-gradient(135deg,rgba(153,27,27,0.92),rgba(220,38,38,0.92))'
      : type === 'success'
        ? 'linear-gradient(135deg,rgba(6,95,70,0.92),rgba(16,185,129,0.92))'
        : 'linear-gradient(135deg,rgba(55,48,163,0.92),rgba(99,102,241,0.92))';

    toast.style.background = bg;
    toast.style.opacity = '1';
    toast.style.transform = 'translateY(0)';
    toast.textContent = text;

    clearTimeout(window.__cqsToastTimer);
    window.__cqsToastTimer = setTimeout(() => {
      if (toast) {
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(8px)';
      }
    }, 5000);
  }

  function cleanText(el) {
    return (el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function findQuestionContainers() {
    const selectors = [
      '[data-testid^="part-Submission_"]',
      '.rc-FormPartsQuestion',
      '[role="group"][aria-labelledby]',
      'fieldset'
    ];

    for (const sel of selectors) {
      const found = Array.from(document.querySelectorAll(sel)).filter((el) => {
        const inputs = el.querySelectorAll('input[type="radio"], input[type="checkbox"], input[type="text"], input[type="number"], textarea');
        return inputs.length > 0;
      });
      if (found.length > 0) {
        // Filter out nested containers if a parent already matched
        return found.filter((el) => !found.some((other) => other !== el && other.contains(el)));
      }
    }
    return [];
  }

  function extractPrompt(container, inputs) {
    const clone = container.cloneNode(true);
    clone.querySelectorAll('input, label, [role="radiogroup"], [role="group"]').forEach((n) => {
      if (n.querySelector && n.querySelector('input')) {
        n.remove();
      }
    });
    const text = cleanText(clone);
    if (text) return text;

    const heading = container.querySelector('[data-testid="cml-viewer"], .rc-CML, h3, h4, p, legend');
    if (heading) return cleanText(heading);

    if (inputs[0]?.getAttribute('aria-label')) {
      return inputs[0].getAttribute('aria-label');
    }
    return 'Question';
  }

  function getOptionLabel(input) {
    const labelEl = input.closest('label')
      || (input.id ? document.querySelector(`label[for="${CSS.escape(input.id)}"]`) : null)
      || input.parentElement;
    return cleanText(labelEl);
  }

  function extractQuestions() {
    const containers = findQuestionContainers();
    const questions = [];

    containers.forEach((container) => {
      const radios = Array.from(container.querySelectorAll('input[type="radio"]'));
      const checkboxes = Array.from(container.querySelectorAll('input[type="checkbox"]'));
      const textInputs = Array.from(container.querySelectorAll('input[type="text"], input[type="number"], textarea'));

      if (radios.length > 0) {
        questions.push({
          type: 'single_choice',
          prompt: extractPrompt(container, radios),
          options: radios.map(getOptionLabel),
          elements: radios
        });
      } else if (checkboxes.length > 0) {
        questions.push({
          type: 'multi_choice',
          prompt: extractPrompt(container, checkboxes),
          options: checkboxes.map(getOptionLabel),
          elements: checkboxes
        });
      } else if (textInputs.length > 0) {
        questions.push({
          type: 'text',
          prompt: extractPrompt(container, textInputs),
          options: [],
          elements: textInputs
        });
      }
    });

    return questions;
  }

  function setNativeValue(el, value) {
    const proto = el.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    if (descriptor && descriptor.set) {
      descriptor.set.call(el, value);
    } else {
      el.value = value;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function selectInput(input, shouldCheck) {
    if (input.checked === shouldCheck) return;
    input.click();
    if (input.checked !== shouldCheck) {
      input.checked = shouldCheck;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function applyAnswers(questions, answers) {
    let appliedCount = 0;

    for (const ans of answers) {
      const q = questions[ans.questionIndex];
      if (!q) continue;

      if (q.type === 'single_choice' && Array.isArray(ans.selectedIndices) && ans.selectedIndices.length > 0) {
        const idx = ans.selectedIndices[0];
        const target = q.elements[idx];
        if (target) {
          selectInput(target, true);
          appliedCount++;
        }
      } else if (q.type === 'multi_choice' && Array.isArray(ans.selectedIndices)) {
        const wanted = new Set(ans.selectedIndices);
        q.elements.forEach((el, idx) => {
          selectInput(el, wanted.has(idx));
        });
        if (ans.selectedIndices.length > 0) appliedCount++;
      } else if (q.type === 'text' && typeof ans.textAnswer === 'string' && ans.textAnswer.trim()) {
        setNativeValue(q.elements[0], ans.textAnswer.trim());
        appliedCount++;
      }
    }

    return appliedCount;
  }

  async function solveCurrentQuiz() {
    const questions = extractQuestions();
    if (questions.length === 0) {
      showToast('No quiz questions detected on this page.', 'error');
      return { ok: false, error: 'No quiz questions detected on this page.' };
    }

    showToast(`Solving ${questions.length} question(s)...`, 'info');

    const payload = questions.map(({ type, prompt, options }) => ({ type, prompt, options }));
    const response = await chrome.runtime.sendMessage({
      type: 'SOLVE_QUESTIONS',
      questions: payload
    });

    if (!response || !response.ok) {
      const errMsg = response?.error || 'Failed to solve quiz.';
      showToast(errMsg, 'error');
      return { ok: false, error: errMsg };
    }

    const applied = applyAnswers(questions, response.answers);
    const summary = `Filled ${applied}/${questions.length} answers using ${response.provider} (${response.model}). Review before submitting.`;
    showToast(summary, 'success');
    return { ok: true, applied, total: questions.length, provider: response.provider, model: response.model };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'SOLVE_CURRENT_QUIZ') {
      solveCurrentQuiz()
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }
    return false;
  });
})();
