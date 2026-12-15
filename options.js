(function () {
  const { GROQ_MODELS, GEMINI_MODELS, DEFAULT_SETTINGS, validateApiKey } = CourseraSolverDefaults;

  const TIMEOUT_MIN = 5000;
  const TIMEOUT_MAX = 120000;
  const BATCH_MIN = 2000;
  const BATCH_MAX = 60000;
  const AUTO_ADVANCE_DELAY_MIN = 1000;
  const AUTO_ADVANCE_DELAY_MAX = 10000;

  const defaultProviderEl = document.getElementById('defaultProvider');
  const geminiKeyEl = document.getElementById('geminiKey');
  const geminiBackupKeyEl = document.getElementById('geminiBackupKey');
  const geminiModelEl = document.getElementById('geminiModel');
  const groqKeyEl = document.getElementById('groqKey');
  const groqModelEl = document.getElementById('groqModel');
  const requestTimeoutMsEl = document.getElementById('requestTimeoutMs');
  const maxCharsPerBatchEl = document.getElementById('maxCharsPerBatch');
  const includeReasoningEl = document.getElementById('includeReasoning');
  const autoAdvanceDelayMsEl = document.getElementById('autoAdvanceDelayMs');
  const automateVideosAudioEl = document.getElementById('automateVideosAudio');
  const automateReadingsEl = document.getElementById('automateReadings');
  const automateUngradedPluginsEl = document.getElementById('automateUngradedPlugins');
  const pauseOnAssignmentsEl = document.getElementById('pauseOnAssignments');
  const saveBtn = document.getElementById('saveBtn');
  const resetBtn = document.getElementById('resetBtn');
  const statusEl = document.getElementById('status');

  const DEFAULT_RESET_BTN_TEXT = resetBtn.textContent || 'Reset to Defaults';
  let confirmResetPending = false;
  let resetConfirmTimer = null;

  function clearResetConfirmation() {
    confirmResetPending = false;
    if (resetConfirmTimer !== null) {
      clearTimeout(resetConfirmTimer);
      resetConfirmTimer = null;
    }
    resetBtn.textContent = DEFAULT_RESET_BTN_TEXT;
  }

  function showStatus(msg, type = 'success') {
    statusEl.textContent = msg;
    statusEl.className = `status show ${type}`;
  }

  document.querySelectorAll('.eye-btn[data-target]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.dataset.target);
      if (!target) return;
      const showing = target.type === 'text';
      target.type = showing ? 'password' : 'text';
      btn.style.color = showing ? '' : '#a5b4fc';
    });
  });

  function populateSelect(selectEl, models, current) {
    selectEl.replaceChildren();
    for (const m of models) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.label;
      selectEl.appendChild(opt);
    }
    selectEl.value = models.some((m) => m.id === current) ? current : models[0].id;
  }

  function parseBoundedInteger(inputEl, label, min, max) {
    const raw = inputEl.value.trim();
    if (!raw) {
      return { valid: false, error: `${label} is required (${min}–${max}).` };
    }
    const num = Number(raw);
    if (!Number.isFinite(num) || !Number.isInteger(num) || num < min || num > max) {
      return { valid: false, error: `${label} must be a whole number between ${min} and ${max}.` };
    }
    return { valid: true, value: num };
  }

  async function load() {
    const stored = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
    const s = { ...DEFAULT_SETTINGS, ...stored };
    defaultProviderEl.value = s.llmProvider;
    geminiKeyEl.value = s.geminiApiKey;
    geminiBackupKeyEl.value = s.geminiBackupApiKey || '';
    groqKeyEl.value = s.groqApiKey;
    requestTimeoutMsEl.value = String(s.requestTimeoutMs);
    maxCharsPerBatchEl.value = String(s.maxCharsPerBatch);
    includeReasoningEl.checked = Boolean(s.includeReasoning);
    autoAdvanceDelayMsEl.value = String(s.autoAdvanceDelayMs);
    automateVideosAudioEl.checked = Boolean(s.automateVideosAudio);
    automateReadingsEl.checked = Boolean(s.automateReadings);
    automateUngradedPluginsEl.checked = Boolean(s.automateUngradedPlugins);
    pauseOnAssignmentsEl.checked = Boolean(s.pauseOnAssignments);
    populateSelect(geminiModelEl, GEMINI_MODELS, s.geminiModel);
    populateSelect(groqModelEl, GROQ_MODELS, s.groqModel);
  }

  saveBtn.addEventListener('click', async () => {
    clearResetConfirmation();
    const geminiKey = geminiKeyEl.value.trim();
    const geminiBackupKey = geminiBackupKeyEl.value.trim();
    const groqKey = groqKeyEl.value.trim();

    if (geminiKey) {
      const gCheck = validateApiKey('gemini', geminiKey);
      if (!gCheck.valid) {
        showStatus(gCheck.error, 'error');
        return;
      }
    }
    if (geminiBackupKey) {
      const gbCheck = validateApiKey('gemini', geminiBackupKey);
      if (!gbCheck.valid) {
        showStatus(gbCheck.error, 'error');
        return;
      }
    }
    if (groqKey) {
      const qCheck = validateApiKey('groq', groqKey);
      if (!qCheck.valid) {
        showStatus(qCheck.error, 'error');
        return;
      }
    }

    const timeoutCheck = parseBoundedInteger(
      requestTimeoutMsEl,
      'Request Timeout (ms)',
      TIMEOUT_MIN,
      TIMEOUT_MAX
    );
    if (!timeoutCheck.valid) {
      showStatus(timeoutCheck.error, 'error');
      return;
    }

    const batchCheck = parseBoundedInteger(
      maxCharsPerBatchEl,
      'Max Characters per Batch',
      BATCH_MIN,
      BATCH_MAX
    );
    if (!batchCheck.valid) {
      showStatus(batchCheck.error, 'error');
      return;
    }

    const delayCheck = parseBoundedInteger(
      autoAdvanceDelayMsEl,
      'Auto-Advance Delay (ms)',
      AUTO_ADVANCE_DELAY_MIN,
      AUTO_ADVANCE_DELAY_MAX
    );
    if (!delayCheck.valid) {
      showStatus(delayCheck.error, 'error');
      return;
    }

    await chrome.storage.local.set({
      llmProvider: defaultProviderEl.value,
      geminiApiKey: geminiKey,
      geminiBackupApiKey: geminiBackupKey,
      geminiModel: geminiModelEl.value,
      groqApiKey: groqKey,
      groqModel: groqModelEl.value,
      requestTimeoutMs: timeoutCheck.value,
      maxCharsPerBatch: batchCheck.value,
      includeReasoning: Boolean(includeReasoningEl.checked),
      autoAdvanceDelayMs: delayCheck.value,
      automateVideosAudio: Boolean(automateVideosAudioEl.checked),
      automateReadings: Boolean(automateReadingsEl.checked),
      automateUngradedPlugins: Boolean(automateUngradedPluginsEl.checked),
      pauseOnAssignments: Boolean(pauseOnAssignmentsEl.checked)
    });

    showStatus('Settings saved successfully.', 'success');
  });

  resetBtn.addEventListener('click', async () => {
    if (!confirmResetPending) {
      confirmResetPending = true;
      resetBtn.textContent = 'Click again to confirm reset';
      showStatus(
        'Warning: Click again within 4 seconds to reset all settings and API keys to defaults.',
        'warning'
      );
      resetConfirmTimer = setTimeout(() => {
        clearResetConfirmation();
      }, 4000);
      return;
    }

    clearResetConfirmation();
    await chrome.storage.local.set({ ...DEFAULT_SETTINGS });
    await load();
    showStatus('Reset to default settings.', 'success');
  });

  load();
})();
