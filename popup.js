(function () {
  const { GROQ_MODELS, GEMINI_MODELS, DEFAULT_SETTINGS, validateApiKey } = CourseraSolverDefaults;

  const CONTENT_SCRIPT_FILES = [
    'content/dom_utils.js',
    'content/extractors.js',
    'content/injectors.js',
    'content/dialogue_agent.js',
    'content/peer_agent.js',
    'content/archive_exporter.js',
    'content/course_automator.js',
    'content.js'
  ];

  const TYPE_BADGE_LABELS = {
    essay: 'Essay',
    discussion: 'Discussion',
    code_block: 'Code Block',
    lab: 'Lab',
    ordering: 'Ordering',
    math: 'Math',
    dropdown: 'Dropdown'
  };

  const solveQuizBtn = document.getElementById('solveQuizBtn');
  const solveBtnLabel = document.getElementById('solveBtnLabel');
  const completeItemBtn = document.getElementById('completeItemBtn');
  const toggleAutoAdvanceBtn = document.getElementById('toggleAutoAdvanceBtn');
  const shareableLinkBtn = document.getElementById('shareableLinkBtn');
  const providerButtons = Array.from(document.querySelectorAll('.seg-btn[data-provider]'));
  const modelSelectEl = document.getElementById('modelSelect');
  const apiKeyLabelEl = document.getElementById('apiKeyLabel');
  const apiKeyInputEl = document.getElementById('apiKeyInput');
  const toggleKeyBtn = document.getElementById('toggleKeyBtn');
  const saveKeyBtn = document.getElementById('saveKeyBtn');
  const testKeyBtn = document.getElementById('testKeyBtn');
  const backupKeyFieldEl = document.getElementById('backupKeyField');
  const backupApiKeyInputEl = document.getElementById('backupApiKeyInput');
  const toggleBackupKeyBtn = document.getElementById('toggleBackupKeyBtn');
  const saveBackupKeyBtn = document.getElementById('saveBackupKeyBtn');
  const testBackupKeyBtn = document.getElementById('testBackupKeyBtn');
  const statusBoxEl = document.getElementById('statusBox');
  const draftsPanelEl = document.getElementById('draftsPanel');
  const draftsTitleEl = document.getElementById('draftsTitle');
  const clearDraftsBtn = document.getElementById('clearDraftsBtn');
  const draftsListEl = document.getElementById('draftsList');
  const openOptionsBtn = document.getElementById('openOptionsBtn');
  const copyDiagnosticsBtn = document.getElementById('copyDiagnosticsBtn');

  let settings = { ...DEFAULT_SETTINGS };
  let activeTabId = null;
  let autoAdvanceActive = false;

  /**
   * Validate that a tab URL belongs strictly to HTTPS Coursera domains.
   */
  function isCourseraUrl(url) {
    if (!url || typeof url !== 'string') return false;
    try {
      const parsed = new URL(url);
      return (
        parsed.protocol === 'https:' &&
        (parsed.hostname === 'coursera.org' || parsed.hostname.endsWith('.coursera.org'))
      );
    } catch {
      return false;
    }
  }

  function setStatus(message, type = 'info') {
    statusBoxEl.textContent = message;
    statusBoxEl.className = `status show ${type}`;
  }

  function updateAutoAdvanceUi(enabled) {
    autoAdvanceActive = Boolean(enabled);
    settings.autoAdvanceEnabled = autoAdvanceActive;
    toggleAutoAdvanceBtn.textContent = autoAdvanceActive ? 'Auto-Advance: ON' : 'Auto-Advance: OFF';
    toggleAutoAdvanceBtn.classList.toggle('btn-auto-active', autoAdvanceActive);
    toggleAutoAdvanceBtn.setAttribute('aria-pressed', autoAdvanceActive ? 'true' : 'false');
  }

  function wirePasswordToggle(btn, input) {
    btn.addEventListener('click', () => {
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      btn.style.color = showing ? '' : '#a5b4fc';
    });
  }

  wirePasswordToggle(toggleKeyBtn, apiKeyInputEl);
  wirePasswordToggle(toggleBackupKeyBtn, backupApiKeyInputEl);

  function populateModels(provider, selectedModel) {
    const models = provider === 'groq' ? GROQ_MODELS : GEMINI_MODELS;
    modelSelectEl.replaceChildren();
    for (const m of models) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.label;
      modelSelectEl.appendChild(opt);
    }
    const exists = models.some((m) => m.id === selectedModel);
    modelSelectEl.value = exists ? selectedModel : models[0].id;
  }

  function syncUiFromSettings() {
    const provider = settings.llmProvider;
    providerButtons.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.provider === provider);
    });

    if (provider === 'groq') {
      apiKeyLabelEl.textContent = 'Groq API Key';
      apiKeyInputEl.placeholder = 'gsk_...';
      apiKeyInputEl.value = settings.groqApiKey || '';
      backupKeyFieldEl.style.display = 'none';
      populateModels('groq', settings.groqModel);
    } else {
      apiKeyLabelEl.textContent = 'Primary Gemini API Key';
      apiKeyInputEl.placeholder = 'AIza... or AQ....';
      apiKeyInputEl.value = settings.geminiApiKey || '';
      backupKeyFieldEl.style.display = 'block';
      backupApiKeyInputEl.value = settings.geminiBackupApiKey || '';
      populateModels('gemini', settings.geminiModel);
    }
  }

  async function loadSettings() {
    const stored = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
    settings = { ...DEFAULT_SETTINGS, ...stored };
    syncUiFromSettings();
  }

  async function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fallback to textarea selection below
      }
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    ta.remove();
    return copied;
  }

  function createDraftCard(item) {
    const card = document.createElement('div');
    card.className = 'draft-card';

    const topRow = document.createElement('div');
    topRow.className = 'draft-card-top';

    const rawType = typeof item.type === 'string' ? item.type : 'essay';
    const badge = document.createElement('span');
    badge.className = 'draft-badge';
    badge.dataset.type = rawType;
    badge.textContent = TYPE_BADGE_LABELS[rawType] || rawType;

    const indexLabel = document.createElement('span');
    indexLabel.className = 'draft-index';
    const qNum = typeof item.questionIndex === 'number' ? item.questionIndex + 1 : '?';
    indexLabel.textContent = `Item #${qNum}`;

    topRow.appendChild(badge);
    topRow.appendChild(indexLabel);
    card.appendChild(topRow);

    const promptEl = document.createElement('div');
    promptEl.className = 'draft-prompt';
    promptEl.textContent = item.promptPreview || item.title || `Question #${qNum}`;
    card.appendChild(promptEl);

    if (item.note) {
      const noteEl = document.createElement('div');
      noteEl.className = 'draft-note';
      noteEl.textContent = item.note;
      card.appendChild(noteEl);
    }

    if (typeof item.reasoning === 'string' && item.reasoning.trim()) {
      const reasoningEl = document.createElement('div');
      reasoningEl.className = 'draft-reasoning';
      reasoningEl.textContent = item.reasoning.trim();
      card.appendChild(reasoningEl);
    }

    const contentEl = document.createElement('pre');
    contentEl.className = 'draft-content';
    contentEl.textContent = item.content || '';
    card.appendChild(contentEl);

    const actions = document.createElement('div');
    actions.className = 'draft-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn-draft';
    copyBtn.textContent = 'Copy';

    let copyResetTimer = null;
    copyBtn.addEventListener('click', async () => {
      const ok = await copyText(item.content || '');
      if (!ok) {
        setStatus('Could not copy to clipboard.', 'error');
        return;
      }
      copyBtn.textContent = 'Copied!';
      clearTimeout(copyResetTimer);
      copyResetTimer = setTimeout(() => {
        copyBtn.textContent = 'Copy';
      }, 1500);
    });
    actions.appendChild(copyBtn);

    if (item.canInsert === true) {
      const insertBtn = document.createElement('button');
      insertBtn.type = 'button';
      insertBtn.className = 'btn-draft btn-draft-insert';
      insertBtn.textContent = 'Insert';

      insertBtn.addEventListener('click', async () => {
        insertBtn.disabled = true;
        insertBtn.textContent = 'Inserting...';
        try {
          let targetTabId = activeTabId;
          if (targetTabId === null) {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            targetTabId = tab && tab.id ? tab.id : null;
          }
          if (targetTabId === null) {
            throw new Error('No active Coursera tab found.');
          }
          const res = await chrome.tabs.sendMessage(targetTabId, {
            type: 'INSERT_DRAFT',
            questionIndex: item.questionIndex,
            content: item.content || ''
          });
          if (res && res.ok) {
            insertBtn.textContent = 'Inserted';
            setStatus(`Inserted draft for item #${qNum}.`, 'success');
          } else {
            insertBtn.textContent = 'Insert';
            setStatus((res && res.error) || 'Failed to insert draft.', 'error');
          }
        } catch (err) {
          insertBtn.textContent = 'Insert';
          setStatus((err && err.message) || 'Failed to insert draft.', 'error');
        } finally {
          insertBtn.disabled = false;
        }
      });

      actions.appendChild(insertBtn);
    }

    card.appendChild(actions);
    return card;
  }

  function renderDraftItems(draftItems) {
    const items = Array.isArray(draftItems) ? draftItems : [];
    draftsListEl.replaceChildren();
    if (items.length === 0) {
      draftsPanelEl.classList.remove('show');
      draftsTitleEl.textContent = 'Drafts & Manual Review (0)';
      return;
    }

    draftsTitleEl.textContent = `Drafts & Manual Review (${items.length})`;
    for (const item of items) {
      draftsListEl.appendChild(createDraftCard(item));
    }
    draftsPanelEl.classList.add('show');
  }

  function buildSolveSummary(response) {
    const draftCount = Array.isArray(response.draftItems) ? response.draftItems.length : 0;
    const skippedCount = typeof response.skipped === 'number' ? response.skipped : 0;
    const parts = [`Filled ${response.applied}/${response.total}`];
    if (draftCount > 0) {
      parts.push(`${draftCount} draft(s)`);
    }
    if (skippedCount > 0) {
      parts.push(`${skippedCount} skipped`);
    }
    const modelSuffix = response.model ? ` (${response.model})` : '';
    return `${parts.join(' · ')}${modelSuffix}.`;
  }

  async function runKeyTest(btn, provider, keyInput) {
    const key = keyInput.value.trim();
    const originalLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = '...';
    setStatus('Testing API key...', 'info');
    try {
      const result = await chrome.runtime.sendMessage({
        type: 'TEST_API_KEY',
        provider,
        apiKey: key
      });
      setStatus(result?.message || 'Test failed.', result?.ok ? 'success' : 'error');
    } catch (err) {
      setStatus((err && err.message) || 'Test failed.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = originalLabel;
    }
  }

  providerButtons.forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextProvider = btn.dataset.provider;
      if (!nextProvider || nextProvider === settings.llmProvider) return;
      settings.llmProvider = nextProvider;
      await chrome.storage.local.set({ llmProvider: nextProvider });
      syncUiFromSettings();
    });
  });

  modelSelectEl.addEventListener('change', async () => {
    const model = modelSelectEl.value;
    if (settings.llmProvider === 'groq') {
      settings.groqModel = model;
      await chrome.storage.local.set({ groqModel: model });
    } else {
      settings.geminiModel = model;
      await chrome.storage.local.set({ geminiModel: model });
    }
    setStatus(`Model set to ${model}`, 'info');
  });

  saveKeyBtn.addEventListener('click', async () => {
    const provider = settings.llmProvider;
    const key = apiKeyInputEl.value.trim();
    const check = validateApiKey(provider, key);
    if (!check.valid) {
      setStatus(check.error, 'error');
      return;
    }
    if (provider === 'groq') {
      settings.groqApiKey = key;
      await chrome.storage.local.set({ groqApiKey: key });
    } else {
      settings.geminiApiKey = key;
      await chrome.storage.local.set({ geminiApiKey: key });
    }
    setStatus('API key saved.', 'success');
  });

  saveBackupKeyBtn.addEventListener('click', async () => {
    const key = backupApiKeyInputEl.value.trim();
    if (key) {
      const check = validateApiKey('gemini', key);
      if (!check.valid) {
        setStatus(check.error, 'error');
        return;
      }
    }
    settings.geminiBackupApiKey = key;
    await chrome.storage.local.set({ geminiBackupApiKey: key });
    setStatus(key ? 'Backup Gemini key saved.' : 'Backup Gemini key cleared.', 'success');
  });

  testKeyBtn.addEventListener('click', () => {
    runKeyTest(testKeyBtn, settings.llmProvider, apiKeyInputEl);
  });

  testBackupKeyBtn.addEventListener('click', () => {
    runKeyTest(testBackupKeyBtn, 'gemini', backupApiKeyInputEl);
  });

  clearDraftsBtn.addEventListener('click', async () => {
    renderDraftItems([]);
    if (activeTabId !== null) {
      try {
        await chrome.tabs.sendMessage(activeTabId, { type: 'CLEAR_DRAFTS' });
      } catch {
        // Silent no-op if tab is closed or content script is unavailable
      }
    }
  });

  async function getActiveCourseraTab(invalidUrlMessage) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || typeof tab.id !== 'number') {
      setStatus('No active browser tab found.', 'error');
      return null;
    }
    if (!isCourseraUrl(tab.url)) {
      setStatus(invalidUrlMessage, 'error');
      return null;
    }
    activeTabId = tab.id;
    return tab;
  }

  async function sendTabMessageWithInject(tabId, message) {
    try {
      return await chrome.tabs.sendMessage(tabId, message);
    } catch {
      // Inject modular content scripts in manifest dependency order if tab pre-dated extension load
      await chrome.scripting.executeScript({
        target: { tabId },
        files: CONTENT_SCRIPT_FILES
      });
      return await chrome.tabs.sendMessage(tabId, message);
    }
  }

  async function runSolveCurrentQuiz(options = {}) {
    if (solveQuizBtn.disabled) return;

    solveQuizBtn.disabled = true;
    solveQuizBtn.classList.add('loading');
    solveBtnLabel.textContent = 'Solving Quiz...';
    if (options.statusMessage !== null) {
      setStatus(
        typeof options.statusMessage === 'string' && options.statusMessage
          ? options.statusMessage
          : 'Reading quiz questions from Coursera tab...',
        'info'
      );
    }
    renderDraftItems([]);

    try {
      let tab = null;
      if (options && options.tab && typeof options.tab.id === 'number') {
        if (!isCourseraUrl(options.tab.url)) {
          setStatus('Open an HTTPS Coursera quiz page first.', 'error');
          return;
        }
        activeTabId = options.tab.id;
        tab = options.tab;
      } else {
        tab = await getActiveCourseraTab('Open an HTTPS Coursera quiz page first.');
        if (!tab) return;
      }

      const response = await sendTabMessageWithInject(tab.id, { type: 'SOLVE_CURRENT_QUIZ' });

      if (response && response.ok) {
        setStatus(buildSolveSummary(response), 'success');
        renderDraftItems(response.draftItems || []);
      } else {
        setStatus(response?.error || 'Could not solve quiz on this page.', 'error');
      }
    } catch (err) {
      setStatus((err && err.message) || 'Unexpected error.', 'error');
    } finally {
      solveQuizBtn.disabled = false;
      solveQuizBtn.classList.remove('loading');
      solveBtnLabel.textContent = 'Solve This Quiz';
    }
  }

  solveQuizBtn.addEventListener('click', () => runSolveCurrentQuiz());

  completeItemBtn.addEventListener('click', async () => {
    if (completeItemBtn.disabled || solveQuizBtn.disabled) return;
    completeItemBtn.disabled = true;
    setStatus('Completing current course item...', 'info');
    try {
      const tab = await getActiveCourseraTab('Open an HTTPS Coursera course item page first.');
      if (!tab) return;

      const res = await sendTabMessageWithInject(tab.id, { type: 'COMPLETE_CURRENT_ITEM' });
      if (res && res.ok) {
        setStatus(res.message || 'Item completed.', 'success');
      } else if (res && res.itemType === 'quiz_or_assignment' && res.status === 'paused') {
        setStatus('Quiz detected — handing off to AI Quiz Solver...', 'info');
        completeItemBtn.disabled = false;
        await runSolveCurrentQuiz({ tab, statusMessage: null });
      } else if (res && res.itemType === 'peer_assignment') {
        setStatus(
          'Paused: Peer-Graded Assignment detected. Use Shareable Link on the My Submission tab, or Solve This Quiz for essay prompts.',
          'info'
        );
      } else if (res && (res.itemType === 'code_lab' || res.itemType === 'unsupported')) {
        setStatus(res.message || res.error || 'Paused on this item.', 'info');
      } else {
        setStatus(
          res?.error || res?.message || 'Could not complete this item.',
          res?.status === 'disabled_by_setting' ? 'info' : 'error'
        );
      }
    } catch (err) {
      setStatus((err && err.message) || 'Could not complete this item.', 'error');
    } finally {
      completeItemBtn.disabled = false;
    }
  });

  toggleAutoAdvanceBtn.addEventListener('click', async () => {
    if (toggleAutoAdvanceBtn.disabled) return;
    toggleAutoAdvanceBtn.disabled = true;
    try {
      const tab = await getActiveCourseraTab('Open an HTTPS Coursera course page first.');
      if (!tab) return;

      const nextEnabled = !autoAdvanceActive;
      const res = await sendTabMessageWithInject(tab.id, {
        type: 'SET_AUTO_ADVANCE',
        enabled: nextEnabled
      });

      if (res && res.ok) {
        const enabled = Boolean(res.enabled);
        updateAutoAdvanceUi(enabled);
        setStatus(
          res.message || (enabled ? 'Auto-Advance started.' : 'Auto-Advance stopped.'),
          enabled ? 'success' : 'info'
        );
      } else {
        setStatus(res?.error || 'Could not toggle Auto-Advance.', 'error');
      }
    } catch (err) {
      setStatus((err && err.message) || 'Could not toggle Auto-Advance.', 'error');
    } finally {
      toggleAutoAdvanceBtn.disabled = false;
    }
  });

  shareableLinkBtn.addEventListener('click', async () => {
    if (shareableLinkBtn.disabled) return;
    shareableLinkBtn.disabled = true;
    setStatus('Extracting Shareable Link...', 'info');
    try {
      const tab = await getActiveCourseraTab('Open an HTTPS Coursera peer assignment page first.');
      if (!tab) return;

      const res = await sendTabMessageWithInject(tab.id, { type: 'GET_SHAREABLE_LINK' });
      if (res && res.ok && res.url) {
        const copied = await copyText(res.url);
        if (!copied) {
          setStatus('Could not copy Shareable Link to clipboard.', 'error');
          return;
        }
        const message = res.submissionId
          ? `Copied Shareable Link (${res.submissionId}).`
          : 'Copied Shareable Link to clipboard.';
        setStatus(message, 'success');
      } else {
        setStatus(res?.error || 'Open the My Submission tab of a Peer Assignment first.', 'error');
      }
    } catch (err) {
      setStatus((err && err.message) || 'Open the My Submission tab of a Peer Assignment first.', 'error');
    } finally {
      shareableLinkBtn.disabled = false;
    }
  });

  copyDiagnosticsBtn.addEventListener('click', async () => {
    copyDiagnosticsBtn.disabled = true;
    setStatus('Collecting DOM diagnostics...', 'info');
    try {
      const tab = await getActiveCourseraTab('Open an HTTPS Coursera quiz page first.');
      if (!tab) return;

      const res = await sendTabMessageWithInject(tab.id, { type: 'GET_DOM_DIAGNOSTICS' });
      if (!res || !res.ok || !res.snapshot) {
        setStatus((res && res.error) || 'Could not collect DOM diagnostics.', 'error');
        return;
      }

      const copied = await copyText(JSON.stringify(res.snapshot, null, 2));
      if (!copied) {
        setStatus('Could not copy diagnostics to clipboard.', 'error');
        return;
      }

      const detected = typeof res.snapshot.detectedCount === 'number' ? res.snapshot.detectedCount : 0;
      const unmatched = res.snapshot.unmatchedInputs && typeof res.snapshot.unmatchedInputs.count === 'number'
        ? res.snapshot.unmatchedInputs.count
        : 0;
      setStatus(`Copied DOM diagnostics (${detected} detected, ${unmatched} unmatched).`, 'success');
    } catch (err) {
      setStatus((err && err.message) || 'Failed to collect DOM diagnostics.', 'error');
    } finally {
      copyDiagnosticsBtn.disabled = false;
    }
  });

  openOptionsBtn.addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  async function restoreLastDrafts() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab || typeof tab.id !== 'number' || !isCourseraUrl(tab.url)) {
        return;
      }
      const res = await chrome.tabs.sendMessage(tab.id, { type: 'GET_LAST_DRAFTS' });
      if (res?.ok && Array.isArray(res.draftItems) && res.draftItems.length > 0) {
        activeTabId = tab.id;
        renderDraftItems(res.draftItems);
      }
    } catch {
      // Silent no-op: do not inject scripts on passive popup open
    }
  }

  async function syncAutoAdvanceStatus() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab || typeof tab.id !== 'number' || !isCourseraUrl(tab.url)) {
        return;
      }
      const res = await chrome.tabs.sendMessage(tab.id, { type: 'GET_AUTO_ADVANCE_STATUS' });
      if (res && res.ok) {
        activeTabId = tab.id;
        updateAutoAdvanceUi(Boolean(res.enabled));
      }
    } catch {
      // Silent no-op: do not inject scripts on passive popup open
    }
  }

  async function init() {
    await loadSettings();
    updateAutoAdvanceUi(Boolean(settings.autoAdvanceEnabled));
    await restoreLastDrafts();
    await syncAutoAdvanceStatus();
  }

  window.CQS_POPUP = {
    isCourseraUrl,
    CONTENT_SCRIPT_FILES
  };

  init();
})();
