(function () {
  const {
    GROQ_MODELS,
    GEMINI_MODELS,
    DEFAULT_SETTINGS,
    validateApiKey,
    clampConfidence,
    clampDwellSec,
    clampItemDelayRange,
    clampIntRange,
    normalizeSettings
  } = CourseraSolverDefaults;

  const TIMEOUT_MIN = 5000;
  const TIMEOUT_MAX = 120000;
  const BATCH_MIN = 2000;
  const BATCH_MAX = 60000;
  const AUTO_ADVANCE_DELAY_MIN = 1000;
  const AUTO_ADVANCE_DELAY_MAX = 10000;

  const themeToggleBtn = document.getElementById('themeToggleBtn');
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

  const autopilotModeEl = document.getElementById('autopilotMode');
  const autoSubmitFieldEl = document.getElementById('autoSubmitField');
  const autoSubmitHintEl = document.getElementById('autoSubmitHint');
  const autoSubmitQuizzesEl = document.getElementById('autoSubmitQuizzes');
  const minConfidenceToSubmitEl = document.getElementById('minConfidenceToSubmit');
  const minQuizDwellSecEl = document.getElementById('minQuizDwellSec');
  const maxRetriesPerQuizEl = document.getElementById('maxRetriesPerQuiz');
  const minItemDelayMsEl = document.getElementById('minItemDelayMs');
  const maxItemDelayMsEl = document.getElementById('maxItemDelayMs');

  const enablePlaybackFallback16xEl = document.getElementById('enablePlaybackFallback16x');
  const automateCoachDialoguesEl = document.getElementById('automateCoachDialogues');
  const automateDiscussionsEl = document.getElementById('automateDiscussions');
  const automatePeerAssignmentsEl = document.getElementById('automatePeerAssignments');
  const automateLabsAndLtiEl = document.getElementById('automateLabsAndLti');
  const maxComputerUseTurnsEl = document.getElementById('maxComputerUseTurns');
  const maxApiCallsPerRunEl = document.getElementById('maxApiCallsPerRun');

  const labPermissionStatusEl = document.getElementById('labPermissionStatus');
  const requestLabPermissionBtn = document.getElementById('requestLabPermissionBtn');

  const saveBtn = document.getElementById('saveBtn');
  const resetBtn = document.getElementById('resetBtn');
  const statusEl = document.getElementById('status');

  const DEFAULT_RESET_BTN_TEXT = resetBtn.textContent || 'Reset to Defaults';
  let confirmResetPending = false;
  let resetConfirmTimer = null;

  function getInitialTheme() {
    try {
      if (typeof localStorage !== 'undefined') {
        const saved = localStorage.getItem('cqsTheme');
        if (saved === 'dark' || saved === 'light') return saved;
      }
      if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      }
    } catch {
      // Ignore storage/matchMedia errors in mocked environments
    }
    return 'light';
  }

  function applyTheme(theme) {
    const resolved = theme === 'dark' ? 'dark' : 'light';
    if (document.documentElement && document.documentElement.dataset) {
      document.documentElement.dataset.theme = resolved;
    }
    if (themeToggleBtn) {
      const nextLabel = resolved === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
      themeToggleBtn.setAttribute('aria-label', nextLabel);
      themeToggleBtn.title = nextLabel;
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('cqsTheme', resolved);
      }
    } catch {
      // Ignore storage errors in mocked environments
    }
  }

  function wireInteractiveSurfaces() {
    if (typeof document.querySelectorAll !== 'function') return;
    document.querySelectorAll('.interactive-surface').forEach((el) => {
      if (!el || typeof el.addEventListener !== 'function') return;
      el.addEventListener('pointermove', (e) => {
        if (typeof el.getBoundingClientRect !== 'function' || !el.style) return;
        const rect = el.getBoundingClientRect();
        el.style.setProperty('--mx', `${e.clientX - rect.left}px`);
        el.style.setProperty('--my', `${e.clientY - rect.top}px`);
      });
    });
  }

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

  function syncAutopilotControls() {
    if (!autopilotModeEl || !autoSubmitQuizzesEl) return;
    const isFull = autopilotModeEl.value === 'full_autopilot';
    autoSubmitQuizzesEl.disabled = !isFull;
    if (!isFull) {
      autoSubmitQuizzesEl.checked = false;
    }
    if (autoSubmitFieldEl) {
      autoSubmitFieldEl.classList.toggle('is-disabled', !isFull);
    }
    if (autoSubmitHintEl) {
      autoSubmitHintEl.textContent = isFull
        ? 'Full Autopilot active: submits only when confidence gate & min dwell time pass.'
        : 'Requires Full Autopilot mode above. Disabled in safe Co-Pilot mode.';
    }
    if (pauseOnAssignmentsEl) {
      pauseOnAssignmentsEl.disabled = isFull;
      const pauseTooltip = isFull
        ? 'Ignored in Full Autopilot so quizzes, dialogues & labs run continuously'
        : '';
      pauseOnAssignmentsEl.title = pauseTooltip;
      const pauseWrap = typeof pauseOnAssignmentsEl.closest === 'function'
        ? (pauseOnAssignmentsEl.closest('.field, .checkbox-row, .toggle-row, label') || pauseOnAssignmentsEl.parentElement)
        : pauseOnAssignmentsEl.parentElement;
      if (pauseWrap) {
        if (pauseWrap.classList) {
          pauseWrap.classList.toggle('is-disabled', isFull);
        }
        pauseWrap.title = pauseTooltip;
      }
    }
  }

  if (themeToggleBtn) {
    themeToggleBtn.addEventListener('click', () => {
      const current = document.documentElement?.dataset?.theme === 'dark' ? 'dark' : 'light';
      applyTheme(current === 'dark' ? 'light' : 'dark');
    });
  }

  if (autopilotModeEl) {
    autopilotModeEl.addEventListener('change', syncAutopilotControls);
  }

  document.querySelectorAll('.eye-btn[data-target]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.dataset.target);
      if (!target) return;
      const showing = target.type === 'text';
      target.type = showing ? 'password' : 'text';
      btn.style.color = showing ? '' : 'var(--accent-blue-ink)';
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

  async function refreshLabPermissionStatus() {
    if (!labPermissionStatusEl) return;
    let granted = false;
    try {
      if (typeof chrome !== 'undefined' && chrome.permissions && typeof chrome.permissions.contains === 'function') {
        granted = Boolean(await chrome.permissions.contains({ origins: ['https://*/*'] }));
      }
    } catch {
      granted = false;
    }
    labPermissionStatusEl.textContent = granted ? 'Granted' : 'Not Granted';
    labPermissionStatusEl.classList.toggle('is-granted', granted);
    labPermissionStatusEl.classList.toggle('is-missing', !granted);
    if (requestLabPermissionBtn) {
      requestLabPermissionBtn.textContent = granted ? 'Host Access Granted' : 'Grant Lab Host Access';
    }
  }

  if (requestLabPermissionBtn) {
    requestLabPermissionBtn.addEventListener('click', async () => {
      try {
        if (typeof chrome === 'undefined' || !chrome.permissions || typeof chrome.permissions.request !== 'function') {
          showStatus('Chrome permissions API is unavailable in this environment.', 'error');
          return;
        }
        const granted = await chrome.permissions.request({ origins: ['https://*/*'] });
        await refreshLabPermissionStatus();
        showStatus(
          granted ? 'Lab & LTI host access granted.' : 'Lab & LTI host access was not granted.',
          granted ? 'success' : 'warning'
        );
      } catch (err) {
        showStatus((err && err.message) || 'Could not request Lab host access.', 'error');
      }
    });
  }

  function applySettingsToForm(rawSettings) {
    const s = normalizeSettings(rawSettings);
    defaultProviderEl.value = s.llmProvider;
    geminiKeyEl.value = s.geminiApiKey || '';
    geminiBackupKeyEl.value = s.geminiBackupApiKey || '';
    groqKeyEl.value = s.groqApiKey || '';
    requestTimeoutMsEl.value = String(s.requestTimeoutMs);
    maxCharsPerBatchEl.value = String(s.maxCharsPerBatch);
    includeReasoningEl.checked = Boolean(s.includeReasoning);
    autoAdvanceDelayMsEl.value = String(s.autoAdvanceDelayMs);
    automateVideosAudioEl.checked = Boolean(s.automateVideosAudio);
    automateReadingsEl.checked = Boolean(s.automateReadings);
    automateUngradedPluginsEl.checked = Boolean(s.automateUngradedPlugins);
    pauseOnAssignmentsEl.checked = Boolean(s.pauseOnAssignments);

    if (autopilotModeEl) autopilotModeEl.value = s.autopilotMode;
    if (autoSubmitQuizzesEl) {
      autoSubmitQuizzesEl.checked = s.autopilotMode === 'full_autopilot' && Boolean(s.autoSubmitQuizzes);
    }
    if (minConfidenceToSubmitEl) minConfidenceToSubmitEl.value = String(s.minConfidenceToSubmit);
    if (minQuizDwellSecEl) minQuizDwellSecEl.value = String(s.minQuizDwellSec);
    if (maxRetriesPerQuizEl) maxRetriesPerQuizEl.value = String(s.maxRetriesPerQuiz);
    if (minItemDelayMsEl) minItemDelayMsEl.value = String(s.minItemDelayMs);
    if (maxItemDelayMsEl) maxItemDelayMsEl.value = String(s.maxItemDelayMs);

    if (enablePlaybackFallback16xEl) enablePlaybackFallback16xEl.checked = Boolean(s.enablePlaybackFallback16x);
    if (automateCoachDialoguesEl) automateCoachDialoguesEl.checked = Boolean(s.automateCoachDialogues);
    if (automateDiscussionsEl) automateDiscussionsEl.checked = Boolean(s.automateDiscussions);
    if (automatePeerAssignmentsEl) automatePeerAssignmentsEl.checked = Boolean(s.automatePeerAssignments);
    if (automateLabsAndLtiEl) automateLabsAndLtiEl.checked = Boolean(s.automateLabsAndLti);
    if (maxComputerUseTurnsEl) maxComputerUseTurnsEl.value = String(s.maxComputerUseTurns);
    if (maxApiCallsPerRunEl) maxApiCallsPerRunEl.value = String(s.maxApiCallsPerRun);

    populateSelect(geminiModelEl, GEMINI_MODELS, s.geminiModel);
    populateSelect(groqModelEl, GROQ_MODELS, s.groqModel);
    syncAutopilotControls();
  }

  async function load() {
    applyTheme(getInitialTheme());
    wireInteractiveSurfaces();
    const stored = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
    applySettingsToForm(stored);
    await refreshLabPermissionStatus();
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

    const autopilotMode = autopilotModeEl && autopilotModeEl.value === 'full_autopilot'
      ? 'full_autopilot'
      : 'copilot';
    const autoSubmitQuizzes = autopilotMode === 'full_autopilot' && Boolean(autoSubmitQuizzesEl?.checked);
    const minConfidenceToSubmit = clampConfidence(minConfidenceToSubmitEl?.value);
    const minQuizDwellSec = clampDwellSec(minQuizDwellSecEl?.value);
    const maxRetriesPerQuiz = clampIntRange(
      maxRetriesPerQuizEl?.value,
      0,
      3,
      DEFAULT_SETTINGS.maxRetriesPerQuiz
    );
    const { minItemDelayMs, maxItemDelayMs } = clampItemDelayRange(
      minItemDelayMsEl?.value,
      maxItemDelayMsEl?.value
    );
    const maxComputerUseTurns = clampIntRange(
      maxComputerUseTurnsEl?.value,
      5,
      40,
      DEFAULT_SETTINGS.maxComputerUseTurns
    );
    const maxApiCallsPerRun = clampIntRange(
      maxApiCallsPerRunEl?.value,
      10,
      300,
      DEFAULT_SETTINGS.maxApiCallsPerRun
    );

    const normalized = normalizeSettings({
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
      pauseOnAssignments: Boolean(pauseOnAssignmentsEl.checked),
      autopilotMode,
      autoSubmitQuizzes,
      minConfidenceToSubmit,
      minQuizDwellSec,
      maxRetriesPerQuiz,
      minItemDelayMs,
      maxItemDelayMs,
      enablePlaybackFallback16x: Boolean(enablePlaybackFallback16xEl?.checked),
      automateCoachDialogues: Boolean(automateCoachDialoguesEl?.checked),
      automateDiscussions: Boolean(automateDiscussionsEl?.checked),
      automatePeerAssignments: Boolean(automatePeerAssignmentsEl?.checked),
      automateLabsAndLti: Boolean(automateLabsAndLtiEl?.checked),
      maxComputerUseTurns,
      maxApiCallsPerRun
    });

    const { autoAdvanceEnabled: _preserveAutoAdvance, ...toSave } = normalized;
    await chrome.storage.local.set(toSave);
    applySettingsToForm(normalized);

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
