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

  async function handleInsertDraft(message) {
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

    const res = await injectors.insertDraftContent(question, message.content);
    if (res && res.ok) {
      showToast(`Inserted draft for item ${qIdx + 1}. Review before submitting.`, 'success');
      return { ok: true };
    }

    const err = (res && res.error) || 'Failed to insert draft content.';
    showToast(err, 'error');
    return { ok: false, error: err };
  }

  function runModuleAgent(agentKey, label, message, sendResponse) {
    (async () => {
      const agent = window.CQS && window.CQS[agentKey];
      if (!agent || typeof agent.run !== 'function') {
        const err = `${label} module not loaded.`;
        showToast(err, 'error');
        sendResponse({ ok: false, error: err });
        return;
      }
      try {
        const res = await agent.run(message);
        const ok = Boolean(res && res.ok);
        const toastMsg = (res && (res.message || res.error)) || (ok ? `${label} finished.` : `${label} did not complete.`);
        showToast(toastMsg, ok ? 'success' : 'error');
        sendResponse(res && typeof res === 'object' ? res : { ok: false, error: `Invalid ${label} response.` });
      } catch (err) {
        const errMsg = err && err.message ? err.message : `Unexpected error running ${label}.`;
        showToast(errMsg, 'error');
        sendResponse({ ok: false, error: errMsg });
      }
    })();
    return true;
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
      handleInsertDraft(message)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : 'Failed to insert draft.' }));
      return true;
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

    if (message.type === 'GET_SHAREABLE_LINK') {
      const automator = window.CQS && window.CQS.automator;
      if (!automator || typeof automator.getShareableLink !== 'function') {
        sendResponse({ ok: false, error: 'Course Automator module not loaded.' });
        return false;
      }
      try {
        sendResponse(automator.getShareableLink());
      } catch (err) {
        sendResponse({ ok: false, error: err && err.message ? err.message : 'Failed to extract shareable link.' });
      }
      return false;
    }

    if (message.type === 'COMPLETE_CURRENT_ITEM') {
      const automator = window.CQS && window.CQS.automator;
      if (!automator || typeof automator.completeCurrentItem !== 'function') {
        const err = 'Course Automator module not loaded.';
        showToast(err, 'error');
        sendResponse({ ok: false, itemType: 'unsupported', status: 'failed', message: err, error: err });
        return false;
      }
      automator.completeCurrentItem()
        .then((res) => {
          const msg = (res && (res.message || res.error)) || 'Item action finished.';
          showToast(msg, res && res.ok ? 'success' : 'error');
          sendResponse(res);
        })
        .catch((err) => {
          const errMsg = err && err.message ? err.message : 'Unexpected error completing item.';
          showToast(errMsg, 'error');
          sendResponse({ ok: false, itemType: 'unsupported', status: 'failed', message: errMsg, error: errMsg });
        });
      return true;
    }

    if (message.type === 'SET_AUTO_ADVANCE') {
      const automator = window.CQS && window.CQS.automator;
      if (!automator || typeof automator.startAutoAdvance !== 'function' || typeof automator.stopAutoAdvance !== 'function') {
        sendResponse({ ok: false, error: 'Course Automator module not loaded.' });
        return false;
      }
      const enabled = Boolean(message.enabled);
      const opts = { fromBackground: Boolean(message.fromBackground) };
      const action = enabled
        ? automator.startAutoAdvance(opts)
        : automator.stopAutoAdvance(message.reason || 'Auto-Advance stopped.', opts);
      Promise.resolve(action)
        .then((res) => {
          sendResponse({
            ok: true,
            enabled: Boolean(res && res.enabled !== undefined ? res.enabled : enabled),
            message: (res && res.message) || (enabled ? 'Auto-Advance started.' : 'Auto-Advance stopped.')
          });
        })
        .catch((err) => {
          sendResponse({ ok: false, error: err && err.message ? err.message : 'Failed to update Auto-Advance.' });
        });
      return true;
    }

    if (message.type === 'AUTOPILOT_TICK') {
      const automator = window.CQS && window.CQS.automator;
      if (!automator) {
        sendResponse({ ok: false, error: 'Course Automator module not loaded.' });
        return false;
      }
      const status = typeof automator.getAutoAdvanceStatus === 'function'
        ? automator.getAutoAdvanceStatus()
        : { enabled: false };
      if (!status.enabled) {
        const action = typeof automator.resumeAutoAdvanceIfEnabled === 'function'
          ? automator.resumeAutoAdvanceIfEnabled()
          : Promise.resolve({ ok: true, resumed: false });
        Promise.resolve(action)
          .then((res) => sendResponse({ ok: true, ...(res || {}) }))
          .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : 'Autopilot tick failed.' }));
        return true;
      }
      if (typeof automator.runAutoAdvanceStep === 'function') {
        Promise.resolve(automator.runAutoAdvanceStep())
          .then((res) => sendResponse({ ok: true, stepResult: res || null }))
          .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : 'Autopilot step failed.' }));
        return true;
      }
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'RUN_AUTOPILOT_STEP') {
      const automator = window.CQS && window.CQS.automator;
      if (!automator || typeof automator.runAutoAdvanceStep !== 'function') {
        sendResponse({ ok: false, error: 'Course Automator module not loaded.' });
        return false;
      }
      Promise.resolve(automator.runAutoAdvanceStep())
        .then((res) => sendResponse({ ok: true, result: res || null }))
        .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : 'Autopilot step failed.' }));
      return true;
    }

    if (message.type === 'GET_AUTO_ADVANCE_STATUS') {
      const automator = window.CQS && window.CQS.automator;
      if (!automator || typeof automator.getAutoAdvanceStatus !== 'function') {
        sendResponse({ ok: false, error: 'Course Automator module not loaded.' });
        return false;
      }
      try {
        const status = automator.getAutoAdvanceStatus();
        sendResponse({
          ok: true,
          enabled: Boolean(status && status.enabled),
          currentItemType: (status && status.currentItemType) || 'unsupported'
        });
      } catch (err) {
        sendResponse({ ok: false, error: err && err.message ? err.message : 'Failed to get Auto-Advance status.' });
      }
      return false;
    }

    if (message.type === 'RUN_DIALOGUE_AGENT') {
      return runModuleAgent('dialogueAgent', 'Dialogue Agent', message, sendResponse);
    }

    if (message.type === 'RUN_PEER_AGENT') {
      return runModuleAgent('peerAgent', 'Peer Agent', message, sendResponse);
    }

    if (message.type === 'RUN_EMBEDDED_CODE_LOOP') {
      (async () => {
        const automator = window.CQS && window.CQS.automator;
        if (!automator || typeof automator.runEmbeddedCodeLoop !== 'function') {
          const err = 'Course Automator module not loaded.';
          showToast(err, 'error');
          sendResponse({ ok: false, status: 'failed', passed: false, attemptsUsed: 0, error: err });
          return;
        }
        try {
          const res = await automator.runEmbeddedCodeLoop(message);
          const ok = Boolean(res && res.ok);
          const toastMsg = (res && (res.message || res.error)) || (ok ? 'Embedded code loop finished.' : 'Embedded code loop did not complete.');
          showToast(toastMsg, ok ? 'success' : 'error');
          sendResponse(res && typeof res === 'object' ? res : { ok: false, status: 'failed', passed: false, attemptsUsed: 0, error: 'Invalid code loop response.' });
        } catch (err) {
          const errMsg = err && err.message ? err.message : 'Unexpected error running embedded code loop.';
          showToast(errMsg, 'error');
          sendResponse({ ok: false, status: 'failed', passed: false, attemptsUsed: 0, error: errMsg });
        }
      })();
      return true;
    }

    if (message.type === 'EXPORT_ARCHIVE_VAULT') {
      (async () => {
        const archiveExporter = window.CQS && window.CQS.archiveExporter;
        if (!archiveExporter || typeof archiveExporter.exportArchiveVault !== 'function') {
          const err = 'Archive Exporter module not loaded.';
          showToast(err, 'error');
          sendResponse({ ok: false, error: err });
          return;
        }
        try {
          const res = await archiveExporter.exportArchiveVault(message);
          if (!res || res.ok === false) {
            const errMsg = (res && (res.error || res.message)) || 'Failed to export archive vault.';
            showToast(errMsg, 'error');
            sendResponse({ ok: false, error: errMsg });
            return;
          }
          const filename = res.filename || '';
          const fileCount = typeof res.fileCount === 'number' ? res.fileCount : 0;
          const byteLength = typeof res.byteLength === 'number' ? res.byteLength : 0;
          const successMsg = res.message || `Exported ${fileCount} file(s) to ${filename || 'archive vault'}.`;
          showToast(successMsg, 'success');
          sendResponse({
            ok: true,
            filename,
            fileCount,
            byteLength
          });
        } catch (err) {
          const errMsg = err && err.message ? err.message : 'Unexpected error exporting archive vault.';
          showToast(errMsg, 'error');
          sendResponse({ ok: false, error: errMsg });
        }
      })();
      return true;
    }

    return false;
  }

  window.CQS = window.CQS || {};
  window.CQS.showToast = showToast;

  chrome.runtime.onMessage.addListener(handleMessage);
  window.__cqsCleanup = function () {
    if (window.__cqsToastTimer) {
      clearTimeout(window.__cqsToastTimer);
      window.__cqsToastTimer = null;
    }
    window.CQS?.dialogueAgent?.cleanup?.();
    window.CQS?.peerAgent?.cleanup?.();
    window.CQS?.archiveExporter?.cleanup?.();
    window.CQS?.automator?.cleanup?.();
    chrome.runtime.onMessage.removeListener(handleMessage);
  };

  try {
    if (window.CQS.automator && typeof window.CQS.automator.resumeAutoAdvanceIfEnabled === 'function') {
      Promise.resolve(window.CQS.automator.resumeAutoAdvanceIfEnabled()).catch(() => {});
    }
  } catch {
    // Ignore auto-resume initialization errors
  }
})();
