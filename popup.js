(function () {
  const { GROQ_MODELS, GEMINI_MODELS, DEFAULT_SETTINGS, validateApiKey } = CourseraSolverDefaults;

  const solveQuizBtn = document.getElementById('solveQuizBtn');
  const solveBtnLabel = document.getElementById('solveBtnLabel');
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
  const statusBoxEl = document.getElementById('statusBox');
  const openOptionsBtn = document.getElementById('openOptionsBtn');

  let settings = { ...DEFAULT_SETTINGS };

  function setStatus(message, type = 'info') {
    statusBoxEl.textContent = message;
    statusBoxEl.className = `status show ${type}`;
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
    modelSelectEl.innerHTML = '';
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

  testKeyBtn.addEventListener('click', async () => {
    const provider = settings.llmProvider;
    const key = apiKeyInputEl.value.trim();
    testKeyBtn.disabled = true;
    testKeyBtn.textContent = '...';
    setStatus('Testing API key...', 'info');
    try {
      const result = await chrome.runtime.sendMessage({
        type: 'TEST_API_KEY',
        provider,
        apiKey: key
      });
      setStatus(result?.message || 'Test failed.', result?.ok ? 'success' : 'error');
    } finally {
      testKeyBtn.disabled = false;
      testKeyBtn.textContent = 'Test';
    }
  });

  solveQuizBtn.addEventListener('click', async () => {
    solveQuizBtn.disabled = true;
    solveQuizBtn.classList.add('loading');
    solveBtnLabel.textContent = 'Solving Quiz...';
    setStatus('Reading quiz questions from Coursera tab...', 'info');

    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab || !tab.id) {
        setStatus('No active browser tab found.', 'error');
        return;
      }
      if (!tab.url || !tab.url.includes('coursera.org')) {
        setStatus('Open a Coursera quiz page first.', 'error');
        return;
      }

      let response;
      try {
        response = await chrome.tabs.sendMessage(tab.id, { type: 'SOLVE_CURRENT_QUIZ' });
      } catch {
        // Inject content.js if the tab was open before the extension loaded
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['content.js']
        });
        response = await chrome.tabs.sendMessage(tab.id, { type: 'SOLVE_CURRENT_QUIZ' });
      }

      if (response && response.ok) {
        setStatus(`Filled ${response.applied}/${response.total} answers (${response.model}).`, 'success');
      } else {
        setStatus(response?.error || 'Could not solve quiz on this page.', 'error');
      }
    } catch (err) {
      setStatus(err.message || 'Unexpected error.', 'error');
    } finally {
      solveQuizBtn.disabled = false;
      solveQuizBtn.classList.remove('loading');
      solveBtnLabel.textContent = 'Solve This Quiz';
    }
  });

  openOptionsBtn.addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  loadSettings();
})();
