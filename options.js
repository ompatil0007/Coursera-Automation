(function () {
  const { GROQ_MODELS, GEMINI_MODELS, DEFAULT_SETTINGS, validateApiKey } = CourseraSolverDefaults;

  const defaultProviderEl = document.getElementById('defaultProvider');
  const geminiKeyEl = document.getElementById('geminiKey');
  const geminiBackupKeyEl = document.getElementById('geminiBackupKey');
  const geminiModelEl = document.getElementById('geminiModel');
  const groqKeyEl = document.getElementById('groqKey');
  const groqModelEl = document.getElementById('groqModel');
  const saveBtn = document.getElementById('saveBtn');
  const resetBtn = document.getElementById('resetBtn');
  const statusEl = document.getElementById('status');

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
    selectEl.innerHTML = '';
    for (const m of models) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.label;
      selectEl.appendChild(opt);
    }
    selectEl.value = models.some((m) => m.id === current) ? current : models[0].id;
  }

  async function load() {
    const stored = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
    const s = { ...DEFAULT_SETTINGS, ...stored };
    defaultProviderEl.value = s.llmProvider;
    geminiKeyEl.value = s.geminiApiKey;
    geminiBackupKeyEl.value = s.geminiBackupApiKey || '';
    groqKeyEl.value = s.groqApiKey;
    populateSelect(geminiModelEl, GEMINI_MODELS, s.geminiModel);
    populateSelect(groqModelEl, GROQ_MODELS, s.groqModel);
  }

  saveBtn.addEventListener('click', async () => {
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

    await chrome.storage.local.set({
      llmProvider: defaultProviderEl.value,
      geminiApiKey: geminiKey,
      geminiBackupApiKey: geminiBackupKey,
      geminiModel: geminiModelEl.value,
      groqApiKey: groqKey,
      groqModel: groqModelEl.value
    });

    showStatus('Settings saved successfully.', 'success');
  });

  resetBtn.addEventListener('click', async () => {
    await chrome.storage.local.set({ ...DEFAULT_SETTINGS });
    await load();
    showStatus('Reset to default keys and models.', 'success');
  });

  load();
})();
