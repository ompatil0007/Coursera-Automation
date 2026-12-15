(function () {
  'use strict';

  if (typeof window.__cqsCleanup === 'function') {
    window.__cqsCleanup();
  }

  let lastExtractedQuestions = [];
  let lastDraftItems = [];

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

  async function solveCurrentQuiz() {
    lastDraftItems = [];
    const extractors = window.CQS && window.CQS.extractors;
    const injectors = window.CQS && window.CQS.injectors;

    if (!extractors || !injectors) {
      const err = 'Extension modules not loaded. Reload the extension or refresh the tab.';
      showToast(err, 'error');
      return { ok: false, error: err };
    }

    const questions = extractors.extractQuestions();
    lastExtractedQuestions = questions;

    if (questions.length === 0) {
      showToast('No quiz questions detected on this page.', 'error');
      return { ok: false, error: 'No quiz questions detected on this page.' };
    }

    showToast(`Solving ${questions.length} question(s)...`, 'info');

    const payload = extractors.serializeForBackground(questions);
    const response = await chrome.runtime.sendMessage({
      type: 'SOLVE_QUESTIONS',
      questions: payload
    });

    if (!response || !response.ok) {
      const errMsg = (response && response.error) || 'Failed to solve quiz.';
      showToast(errMsg, 'error');
      return { ok: false, error: errMsg };
    }

    const result = await injectors.applyAnswers(questions, response.answers || []);
    lastDraftItems = Array.isArray(result.draftItems) ? result.draftItems : [];
    const draftCount = lastDraftItems.length;
    const batchCount = response.batchCount || 1;

    const summary = draftCount > 0
      ? `Filled ${result.applied}/${questions.length} items (${draftCount} draft(s) ready in popup) using ${response.provider} (${response.model}). Review before submitting.`
      : `Filled ${result.applied}/${questions.length} answers using ${response.provider} (${response.model}). Review before submitting.`;

    showToast(summary, 'success');

    return {
      ok: true,
      applied: result.applied,
      total: questions.length,
      skipped: result.skipped,
      provider: response.provider,
      model: response.model,
      batchCount,
      draftItems: lastDraftItems
    };
  }

  function handleInsertDraft(message) {
    const injectors = window.CQS && window.CQS.injectors;
    if (!injectors) {
      return { ok: false, error: 'Extension modules not loaded.' };
    }

    const qIdx = message.questionIndex;
    if (typeof qIdx !== 'number' || !Number.isInteger(qIdx)) {
      return { ok: false, error: 'Invalid question index for draft insertion.' };
    }

    const question = lastExtractedQuestions.find(
      (q, i) => (typeof q.questionIndex === 'number' ? q.questionIndex : i) === qIdx
    );

    if (!question) {
      const err = 'Target editor no longer found on page.';
      showToast(err, 'error');
      return { ok: false, error: err };
    }

    const res = injectors.insertDraftContent(question, message.content);
    if (res.ok) {
      showToast(`Inserted draft for item ${qIdx + 1}. Review before submitting.`, 'success');
      return { ok: true };
    }

    const err = res.error || 'Failed to insert draft content.';
    showToast(err, 'error');
    return { ok: false, error: err };
  }

  function handleMessage(message, _sender, sendResponse) {
    if (!message || !message.type) return false;

    if (message.type === 'SOLVE_CURRENT_QUIZ') {
      solveCurrentQuiz()
        .then((res) => sendResponse(res))
        .catch((err) => {
          const errMsg = err && err.message ? err.message : 'Unexpected error solving quiz.';
          showToast(errMsg, 'error');
          sendResponse({ ok: false, error: errMsg });
        });
      return true;
    }

    if (message.type === 'INSERT_DRAFT') {
      try {
        sendResponse(handleInsertDraft(message));
      } catch (err) {
        sendResponse({ ok: false, error: err && err.message ? err.message : 'Failed to insert draft.' });
      }
      return false;
    }

    if (message.type === 'GET_LAST_DRAFTS') {
      sendResponse({ ok: true, draftItems: lastDraftItems });
      return false;
    }

    if (message.type === 'CLEAR_DRAFTS') {
      lastDraftItems = [];
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'GET_DOM_DIAGNOSTICS') {
      const extractors = window.CQS && window.CQS.extractors;
      if (!extractors || typeof extractors.buildDiagnosticSnapshot !== 'function') {
        sendResponse({ ok: false, error: 'Extension modules not loaded.' });
        return false;
      }
      try {
        sendResponse({ ok: true, snapshot: extractors.buildDiagnosticSnapshot() });
      } catch (err) {
        sendResponse({ ok: false, error: err && err.message ? err.message : 'Failed to build diagnostics.' });
      }
      return false;
    }

    return false;
  }

  chrome.runtime.onMessage.addListener(handleMessage);
  window.__cqsCleanup = function () {
    chrome.runtime.onMessage.removeListener(handleMessage);
  };
})();
