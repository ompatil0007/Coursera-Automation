importScripts('defaults.js', 'bg/prompt_builder.js', 'bg/response_parser.js', 'bg/autopilot_fsm.js', 'bg/jupyter_solver.js', 'bg/cdp_controller.js', 'bg/computer_use_agent.js');

const { DEFAULT_SETTINGS, validateApiKey, normalizeSettings } = CourseraSolverDefaults;
const { promptBuilder, responseParser, autopilotFsm, jupyterSolver, cdpController, computerUseAgent } = CQS_BG;

const AUTOPILOT_ALARM_NAME = 'cqs-autopilot-heartbeat';

const FAILOVER_ELIGIBLE_STATUSES = new Set([429, 401, 403, 500, 502, 503, 504]);
const TRANSIENT_RETRY_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const GEMINI_FALLBACK_MODEL = 'gemini-2.5-flash';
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

async function getSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  return normalizeSettings ? normalizeSettings(stored) : { ...DEFAULT_SETTINGS, ...stored };
}

chrome.runtime.onInstalled.addListener(async () => {
  const current = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  const toSet = {};
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    if (typeof value === 'boolean' || typeof value === 'number') {
      if (current[key] === undefined) {
        toSet[key] = value;
      }
    } else if (value === '') {
      if (current[key] === undefined) {
        toSet[key] = value;
      }
    } else if (current[key] === undefined || current[key] === '') {
      toSet[key] = value;
    }
  }
  if (Object.keys(toSet).length > 0) {
    await chrome.storage.local.set(toSet);
  }
});

async function fetchWithTimeout(url, options = {}, timeoutMs = DEFAULT_SETTINGS.requestTimeoutMs) {
  const effectiveTimeout = typeof timeoutMs === 'number' && timeoutMs > 0
    ? timeoutMs
    : DEFAULT_SETTINGS.requestTimeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), effectiveTimeout);

  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal
    });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      const timeoutErr = new Error(`Request timed out after ${Math.round(effectiveTimeout / 1000)}s.`);
      timeoutErr.name = 'AbortError';
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function isFailoverEligible(err) {
  if (!err) return false;
  if (err.name === 'AbortError') return true;
  return typeof err.status === 'number' && FAILOVER_ELIGIBLE_STATUSES.has(err.status);
}

function isTransientError(err) {
  if (!err) return false;
  if (typeof err.status === 'number') {
    return TRANSIENT_RETRY_STATUSES.has(err.status);
  }
  if (err.name === 'AbortError' || err.name === 'TypeError') return true;
  return /network|fetch|timeout|econnreset|etimedout|socket|unavailable/i.test(err.message || '');
}

async function callGroq(apiKey, model, prompt, timeoutMs, options = {}) {
  const expectJson = options.expectJson !== false;
  const defaultSystem = expectJson
    ? 'You output strictly valid JSON with no extra commentary.'
    : 'You are a helpful, concise assistant.';
  const systemContent = typeof options.systemPrompt === 'string' && options.systemPrompt.trim()
    ? options.systemPrompt.trim()
    : defaultSystem;
  const payload = {
    model,
    temperature: typeof options.temperature === 'number'
      ? options.temperature
      : (options.rawText ? 0.3 : 0.1),
    messages: [
      { role: 'system', content: systemContent },
      { role: 'user', content: prompt }
    ]
  };
  if (typeof options.maxTokens === 'number' && Number.isFinite(options.maxTokens) && options.maxTokens > 0) {
    payload.max_tokens = Math.round(options.maxTokens);
  }

  const response = await fetchWithTimeout(
    'https://api.groq.com/openai/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify(payload)
    },
    timeoutMs
  );

  if (!response.ok) {
    const errText = await response.text();
    const err = new Error(`Groq API error (${response.status}): ${errText.slice(0, 200)}`);
    err.status = response.status;
    throw err;
  }

  const data = await response.json();
  const content = data?.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error('Groq API returned an empty response.');
  }
  return options.rawText ? content : responseParser.extractJsonFromText(content);
}

async function callGemini(apiKey, model, prompt, timeoutMs, options = {}) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const generationConfig = {
    temperature: typeof options.temperature === 'number'
      ? options.temperature
      : (options.rawText ? 0.3 : 0.1)
  };
  if (!options.rawText || options.expectJson === true) {
    generationConfig.responseMimeType = 'application/json';
  }
  if (typeof options.maxTokens === 'number' && Number.isFinite(options.maxTokens) && options.maxTokens > 0) {
    generationConfig.maxOutputTokens = Math.round(options.maxTokens);
  }

  const userParts = [{ text: prompt }];
  if (typeof options.imageBase64 === 'string' && options.imageBase64.length > 0) {
    userParts.push({
      inline_data: {
        mime_type: options.imageMimeType || 'image/png',
        data: options.imageBase64
      }
    });
  }

  const body = options.rawBody && typeof options.rawBody === 'object'
    ? options.rawBody
    : {
        contents: [
          {
            role: 'user',
            parts: userParts
          }
        ],
        generationConfig
      };
  if (!options.rawBody && typeof options.systemPrompt === 'string' && options.systemPrompt.trim()) {
    body.systemInstruction = {
      parts: [{ text: options.systemPrompt.trim() }]
    };
  }

  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    },
    timeoutMs
  );

  if (!response.ok) {
    const errText = await response.text();
    const err = new Error(`Gemini API error (${response.status}): ${errText.slice(0, 200)}`);
    err.status = response.status;
    throw err;
  }

  const data = await response.json();
  if (options.rawResponse === true) {
    return data;
  }
  const content = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!content) {
    throw new Error('Gemini API returned an empty response.');
  }
  return options.rawText ? content : responseParser.extractJsonFromText(content);
}

async function callGeminiWithRetry(apiKey, model, payload, timeoutMs, options = {}) {
  const maxAttempts = Number.isInteger(options.maxAttempts) && options.maxAttempts > 0
    ? options.maxAttempts
    : 3;
  const testDelays = typeof globalThis !== 'undefined' && Array.isArray(globalThis.__CQS_TEST_RETRY_DELAYS_MS__)
    ? globalThis.__CQS_TEST_RETRY_DELAYS_MS__
    : null;
  const baseDelays = Array.isArray(options.retryDelaysMs) && options.retryDelaysMs.length > 0
    ? options.retryDelaysMs
    : (testDelays && testDelays.length > 0 ? testDelays : [1500, 3000, 6000]);
  const sleepFn = typeof options.sleepFn === 'function'
    ? options.sleepFn
    : (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  let lastError = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await callGemini(apiKey, model, payload, timeoutMs, options);
    } catch (err) {
      lastError = err;
      if (attempt >= maxAttempts - 1 || !isTransientError(err)) {
        throw err;
      }
      const baseDelay = typeof baseDelays[attempt] === 'number'
        ? baseDelays[attempt]
        : (baseDelays[baseDelays.length - 1] || 1500);
      const jitter = typeof options.retryJitterMs === 'number'
        ? options.retryJitterMs
        : (Array.isArray(options.retryDelaysMs) || testDelays ? 0 : Math.floor(Math.random() * 350));
      await sleepFn(Math.max(0, baseDelay + jitter));
    }
  }
  throw lastError || new Error('Gemini API request failed.');
}

async function callGeminiWithFailover(keys, model, prompt, timeoutMs, options = {}) {
  const validKeys = keys.map((k) => (k || '').trim()).filter(Boolean);
  if (validKeys.length === 0) {
    throw new Error('No Gemini API key configured.');
  }
  const meta = options._meta && typeof options._meta === 'object' ? options._meta : null;
  let lastError = null;

  for (let i = 0; i < validKeys.length; i++) {
    try {
      const res = await callGeminiWithRetry(validKeys[i], model, prompt, timeoutMs, options);
      if (meta) {
        meta.usedProvider = 'gemini';
        meta.usedModel = model;
      }
      return res;
    } catch (err) {
      lastError = err;
      if (i < validKeys.length - 1 && isFailoverEligible(err)) {
        console.warn(`Primary Gemini key failed (${err.message}); failing over to backup Gemini key.`);
        continue;
      }
      if (!isTransientError(err)) {
        throw err;
      }
    }
  }

  if (lastError && isTransientError(lastError) && model !== GEMINI_FALLBACK_MODEL && !options.disableModelFallback) {
    for (let i = 0; i < validKeys.length; i++) {
      try {
        console.warn(`Gemini model ${model} unavailable (${lastError.message}); falling back to ${GEMINI_FALLBACK_MODEL}.`);
        const res = await callGeminiWithRetry(validKeys[i], GEMINI_FALLBACK_MODEL, prompt, timeoutMs, options);
        if (meta) {
          meta.usedProvider = 'gemini';
          meta.usedModel = GEMINI_FALLBACK_MODEL;
          meta.fallbackNote = `Gemini ${model} unavailable; succeeded on ${GEMINI_FALLBACK_MODEL}.`;
        }
        return res;
      } catch (err) {
        lastError = err;
        if (!isTransientError(err) && !isFailoverEligible(err)) {
          throw err;
        }
      }
    }
  }

  const groqKey = typeof options.groqApiKey === 'string' ? options.groqApiKey.trim() : '';
  const isTextRequest = !options.rawBody && !options.imageBase64;
  if (lastError && isTransientError(lastError) && isTextRequest && groqKey && validateApiKey('groq', groqKey).valid) {
    const groqModel = (typeof options.groqModel === 'string' && options.groqModel.trim())
      ? options.groqModel.trim()
      : DEFAULT_SETTINGS.groqModel;
    console.warn(`All Gemini attempts failed (${lastError.message}); failing over to Groq (${groqModel}).`);
    const res = await callGroq(groqKey, groqModel, prompt, timeoutMs, options);
    if (meta) {
      meta.usedProvider = 'groq';
      meta.usedModel = groqModel;
      meta.fallbackNote = `Gemini unavailable (${lastError.message}); failed over to Groq (${groqModel}).`;
    }
    return res;
  }

  throw lastError || new Error('Gemini API request failed.');
}

async function solveQuestions(questions, tabId, windowId) {
  const settings = await getSettings();
  const provider = settings.llmProvider;
  const model = provider === 'groq' ? settings.groqModel : settings.geminiModel;
  const timeoutMs = settings.requestTimeoutMs;
  const maxCharsPerBatch = settings.maxCharsPerBatch;

  const hasTabId = typeof tabId === 'number' && Number.isFinite(tabId);
  const hasWindowId = typeof windowId === 'number' && Number.isFinite(windowId);
  if (hasTabId && autopilotFsm) {
    const activeSession = await autopilotFsm.getSession(tabId);
    if (activeSession && autopilotFsm.isSessionActive(activeSession) && activeSession.apiCallsUsed >= settings.maxApiCallsPerRun) {
      activeSession.state = 'PAUSED';
      activeSession.lastError = `API call budget limit reached (${activeSession.apiCallsUsed}/${settings.maxApiCallsPerRun}).`;
      autopilotFsm.appendLog(activeSession, 'warn', activeSession.lastError);
      await autopilotFsm.saveSession(activeSession);
      await syncAutopilotAlarm();
      throw new Error(activeSession.lastError);
    }
  }

  let candidateGeminiKeys = [];
  if (provider === 'groq') {
    const check = validateApiKey('groq', settings.groqApiKey);
    if (!check.valid) throw new Error(check.error);
  } else {
    candidateGeminiKeys = [settings.geminiApiKey, settings.geminiBackupApiKey]
      .map((k) => (k || '').trim())
      .filter((k) => k && validateApiKey('gemini', k).valid);
    if (candidateGeminiKeys.length === 0) {
      throw new Error('Please enter a valid Gemini API key (starts with "AIza" or "AQ.").');
    }
  }

  const batches = promptBuilder.batchQuestions(questions, maxCharsPerBatch);
  if (batches.length === 0) {
    return { answers: [], provider, model, batchCount: 0 };
  }

  const mergedByIndex = new Map();

  const includeReasoning = Boolean(settings.includeReasoning);
  let attemptedVisionCapture = false;
  let capturedPngBase64 = '';
  let effectiveProvider = provider;
  let effectiveModel = model;

  for (const batch of batches) {
    if (hasTabId && autopilotFsm) {
      const budgetRes = await autopilotFsm.recordApiCall(tabId, 1, settings.maxApiCallsPerRun);
      if (budgetRes.budgetExceeded) {
        await syncAutopilotAlarm();
        throw new Error(`API call budget exceeded (${budgetRes.apiCallsUsed}/${settings.maxApiCallsPerRun}).`);
      }
    }

    const batchHasVisualMedia = Array.isArray(batch) && batch.some((q) => q && q.hasVisualMedia === true);
    if (
      batchHasVisualMedia &&
      provider === 'gemini' &&
      hasWindowId &&
      !attemptedVisionCapture &&
      chrome.tabs &&
      typeof chrome.tabs.captureVisibleTab === 'function'
    ) {
      attemptedVisionCapture = true;
      try {
        const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
        if (typeof dataUrl === 'string' && dataUrl.length > 0) {
          capturedPngBase64 = dataUrl.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '').trim();
        }
      } catch {
        capturedPngBase64 = '';
      }
    }

    let prompt = promptBuilder.buildQuizPrompt(batch, { includeReasoning });
    const failoverMeta = {};
    const geminiOptions = {
      groqApiKey: settings.groqApiKey,
      groqModel: settings.groqModel,
      _meta: failoverMeta
    };
    if (batchHasVisualMedia && provider === 'gemini' && capturedPngBase64) {
      prompt += '\n\n[Visual Media Attached] Inspect any visible charts, diagrams, graphs, or math images in the attached screenshot when answering questions with hasVisualMedia.';
      geminiOptions.imageBase64 = capturedPngBase64;
      geminiOptions.imageMimeType = 'image/png';
    }

    const parsed = provider === 'groq'
      ? await callGroq(settings.groqApiKey.trim(), model, prompt, timeoutMs)
      : await callGeminiWithFailover(candidateGeminiKeys, model, prompt, timeoutMs, geminiOptions);

    if (failoverMeta.usedProvider) {
      effectiveProvider = failoverMeta.usedProvider;
    }
    if (failoverMeta.usedModel) {
      effectiveModel = failoverMeta.usedModel;
    }
    if (failoverMeta.fallbackNote && hasTabId && autopilotFsm) {
      const s = await autopilotFsm.getSession(tabId);
      if (s) {
        autopilotFsm.appendLog(s, 'warn', failoverMeta.fallbackNote);
        await autopilotFsm.saveSession(s);
      }
    }

    const normalized = responseParser.validateAnswersPayload(parsed);
    for (const ans of normalized) {
      if (!mergedByIndex.has(ans.questionIndex)) {
        mergedByIndex.set(ans.questionIndex, ans);
      }
    }
  }

  const answers = Array.from(mergedByIndex.values()).sort(
    (a, b) => a.questionIndex - b.questionIndex
  );

  return { answers, provider: effectiveProvider, model: effectiveModel, batchCount: batches.length };
}

async function generateAgentCompletion(message, sender) {
  const userPrompt = typeof message?.userPrompt === 'string' ? message.userPrompt.trim() : '';
  if (!userPrompt) {
    return { ok: false, error: 'Missing userPrompt for agent completion.' };
  }

  const systemPrompt = typeof message?.systemPrompt === 'string' ? message.systemPrompt.trim() : '';
  const expectJson = Boolean(message?.expectJson);
  const maxTokens = typeof message?.maxTokens === 'number' && Number.isFinite(message.maxTokens)
    ? message.maxTokens
    : undefined;

  const settings = await getSettings();
  const provider = settings.llmProvider;
  const model = provider === 'groq' ? settings.groqModel : settings.geminiModel;
  const timeoutMs = settings.requestTimeoutMs;

  let candidateGeminiKeys = [];
  if (provider === 'groq') {
    const check = validateApiKey('groq', settings.groqApiKey);
    if (!check.valid) {
      return { ok: false, error: check.error };
    }
  } else {
    candidateGeminiKeys = [settings.geminiApiKey, settings.geminiBackupApiKey]
      .map((k) => (k || '').trim())
      .filter((k) => k && validateApiKey('gemini', k).valid);
    if (candidateGeminiKeys.length === 0) {
      return { ok: false, error: 'Please enter a valid Gemini API key (starts with "AIza" or "AQ.").' };
    }
  }

  const tabId = typeof message?.tabId === 'number' && Number.isFinite(message.tabId)
    ? message.tabId
    : (sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null);

  if (tabId !== null && autopilotFsm) {
    const activeSession = await autopilotFsm.getSession(tabId);
    if (activeSession && autopilotFsm.isSessionActive(activeSession)) {
      if (activeSession.apiCallsUsed >= settings.maxApiCallsPerRun) {
        activeSession.state = 'PAUSED';
        activeSession.lastError = 'API call budget exceeded for this run.';
        autopilotFsm.appendLog(activeSession, 'warn', activeSession.lastError);
        await autopilotFsm.saveSession(activeSession);
        await syncAutopilotAlarm();
        return { ok: false, error: 'API call budget exceeded for this run.', budgetExceeded: true };
      }
      const budgetRes = await autopilotFsm.recordApiCall(tabId, 1, settings.maxApiCallsPerRun);
      if (budgetRes && budgetRes.budgetExceeded) {
        await syncAutopilotAlarm();
        return { ok: false, error: 'API call budget exceeded for this run.', budgetExceeded: true };
      }
    }
  }

  const failoverMeta = {};
  const llmOptions = {
    rawText: true,
    systemPrompt,
    expectJson,
    maxTokens,
    groqApiKey: settings.groqApiKey,
    groqModel: settings.groqModel,
    _meta: failoverMeta
  };

  try {
    const text = provider === 'groq'
      ? await callGroq(settings.groqApiKey.trim(), model, userPrompt, timeoutMs, llmOptions)
      : await callGeminiWithFailover(candidateGeminiKeys, model, userPrompt, timeoutMs, llmOptions);

    if (failoverMeta.fallbackNote && tabId !== null && autopilotFsm) {
      const s = await autopilotFsm.getSession(tabId);
      if (s) {
        autopilotFsm.appendLog(s, 'warn', failoverMeta.fallbackNote);
        await autopilotFsm.saveSession(s);
      }
    }

    let parsed = null;
    if (expectJson) {
      try {
        parsed = responseParser.extractJsonFromText(text);
      } catch {
        parsed = null;
      }
    }

    return {
      ok: true,
      text,
      parsed,
      provider: failoverMeta.usedProvider || provider,
      model: failoverMeta.usedModel || model
    };
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : String(err)
    };
  }
}

async function testApiKey(provider, apiKey) {
  const check = validateApiKey(provider, apiKey);
  if (!check.valid) {
    return { ok: false, message: check.error };
  }

  const settings = await getSettings();
  const timeoutMs = settings.requestTimeoutMs;
  const key = apiKey.trim();

  if (provider === 'groq') {
    const res = await fetchWithTimeout(
      'https://api.groq.com/openai/v1/models',
      {
        headers: { 'Authorization': `Bearer ${key}` }
      },
      timeoutMs
    );
    if (!res.ok) {
      return { ok: false, message: `Groq rejected the key (HTTP ${res.status}).` };
    }
    return { ok: true, message: 'Groq API key is valid and active.' };
  }

  const res = await fetchWithTimeout(
    `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`,
    {},
    timeoutMs
  );
  if (!res.ok) {
    return { ok: false, message: `Gemini rejected the key (HTTP ${res.status}).` };
  }
  return { ok: true, message: 'Gemini API key is valid and active.' };
}

async function resolveTargetTab(message, sender) {
  if (message && typeof message.tabId === 'number' && Number.isFinite(message.tabId)) {
    try {
      return await chrome.tabs.get(message.tabId);
    } catch {
      return { id: message.tabId, url: message.url || '' };
    }
  }
  if (sender && sender.tab && typeof sender.tab.id === 'number') {
    return sender.tab;
  }
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return activeTab || null;
}

async function sendMessageWithContentFallback(tabId, payload) {
  try {
    return await chrome.tabs.sendMessage(tabId, payload);
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: CONTENT_SCRIPT_FILES
    });
    return await chrome.tabs.sendMessage(tabId, payload);
  }
}

async function syncAutopilotAlarm() {
  if (!chrome.alarms || !autopilotFsm) return;
  const sessions = await autopilotFsm.getAllSessions();
  const hasActive = Object.values(sessions).some((s) => autopilotFsm.isSessionActive(s));
  if (hasActive) {
    await chrome.alarms.create(AUTOPILOT_ALARM_NAME, { periodInMinutes: 0.5 });
  } else {
    await chrome.alarms.clear(AUTOPILOT_ALARM_NAME);
  }
}

async function handleStartAutopilot(message, sender) {
  const tab = await resolveTargetTab(message, sender);
  if (!tab || typeof tab.id !== 'number') {
    return { ok: false, error: 'No active tab found for Autopilot.' };
  }
  const settings = await getSettings();
  const mode = message.mode === 'full_autopilot' || message.mode === 'copilot'
    ? message.mode
    : settings.autopilotMode;
  if (chrome.storage && chrome.storage.local && typeof chrome.storage.local.set === 'function') {
    try {
      await chrome.storage.local.set({ autopilotMode: mode });
    } catch {
      // Ignore storage write errors in restricted contexts
    }
  }
  const existing = await autopilotFsm.getSession(tab.id);
  let session;
  if (existing && (message.fromContent || message.resume)) {
    existing.mode = mode;
    if (message.url || tab.url) {
      existing.url = message.url || tab.url;
    }
    if (existing.state === 'PAUSED' || existing.state === 'IDLE' || !autopilotFsm.isSessionActive(existing)) {
      existing.state = 'INSPECTING';
      existing.lastError = null;
      existing.retriesForCurrentItem = 0;
      autopilotFsm.appendLog(existing, 'info', `Resumed autopilot session in ${mode} mode [INSPECTING].`);
    } else {
      autopilotFsm.appendLog(existing, 'info', `Refreshed autopilot session in ${mode} mode.`);
    }
    session = await autopilotFsm.saveSession(existing);
  } else {
    session = autopilotFsm.createSession(tab.id, mode, message.url || tab.url || '');
    await autopilotFsm.saveSession(session);
  }
  await syncAutopilotAlarm();

  if (!message.fromContent && isCourseraUrl(tab.url || message.url || '')) {
    try {
      await sendMessageWithContentFallback(tab.id, {
        type: 'SET_AUTO_ADVANCE',
        enabled: true,
        mode,
        fromBackground: true,
        session
      });
    } catch (err) {
      autopilotFsm.appendLog(session, 'warn', `Could not notify tab content script: ${err.message || err}`);
      await autopilotFsm.saveSession(session);
    }
  }

  return { ok: true, session };
}

async function handleStopAutopilot(message, sender) {
  const tab = await resolveTargetTab(message, sender);
  if (!tab || typeof tab.id !== 'number') {
    return { ok: false, error: 'No target tab found.' };
  }
  const reason = (message && message.reason) || 'Autopilot stopped.';
  if (computerUseAgent && typeof computerUseAgent.abortTask === 'function') {
    computerUseAgent.abortTask(tab.id);
  }
  if (cdpController && typeof cdpController.detach === 'function') {
    await cdpController.detach(tab.id);
  }
  let session = await autopilotFsm.getSession(tab.id);
  if (session && typeof session.childTabId === 'number') {
    if (computerUseAgent && typeof computerUseAgent.abortTask === 'function') {
      computerUseAgent.abortTask(session.childTabId);
    }
    if (cdpController && typeof cdpController.detach === 'function') {
      await cdpController.detach(session.childTabId);
    }
  }
  if (session) {
    session.state = 'PAUSED';
    session.lastError = message && message.isError ? reason : null;
    autopilotFsm.appendLog(session, 'info', reason);
    session = await autopilotFsm.saveSession(session);
  }
  await syncAutopilotAlarm();

  if (!message.fromContent && isCourseraUrl(tab.url || '')) {
    try {
      await chrome.tabs.sendMessage(tab.id, {
        type: 'SET_AUTO_ADVANCE',
        enabled: false,
        reason,
        fromBackground: true
      });
    } catch {
      // Tab may already be closed or navigated away
    }
  }

  return { ok: true, session, message: reason };
}

async function handleInjectMainWorldEditor(message, sender) {
  const editorType = typeof message?.editorType === 'string' ? message.editorType : 'auto';
  const codeOrText = typeof message?.codeOrText === 'string'
    ? message.codeOrText
    : String(message?.codeOrText ?? '');
  const targetTabId = typeof message?.tabId === 'number' && Number.isFinite(message.tabId)
    ? message.tabId
    : (sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null);

  if (targetTabId === null) {
    return { ok: false, injected: false, editorType, error: 'No target tab ID available for MAIN-world injection.' };
  }

  let tabUrl = sender && sender.tab && typeof sender.tab.url === 'string' ? sender.tab.url : '';
  if (!tabUrl && chrome.tabs && typeof chrome.tabs.get === 'function') {
    try {
      const tab = await chrome.tabs.get(targetTabId);
      tabUrl = tab && typeof tab.url === 'string' ? tab.url : '';
    } catch {
      tabUrl = '';
    }
  }

  if (tabUrl && !isCourseraUrl(tabUrl)) {
    return {
      ok: false,
      injected: false,
      editorType,
      error: 'Refused MAIN-world editor injection outside Coursera HTTPS origin.'
    };
  }

  const payload = {
    editorType,
    codeOrText
  };
  if (typeof message?.selector === 'string' && message.selector.trim()) {
    payload.selector = message.selector.trim();
  }
  if (typeof message?.editorIndex === 'number' && Number.isInteger(message.editorIndex)) {
    payload.editorIndex = message.editorIndex;
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      world: 'MAIN',
      files: ['content/main_world_bridge.js']
    });

    const execResults = await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      world: 'MAIN',
      func: (p) => (
        window.__CQS_MAIN_WORLD__ && typeof window.__CQS_MAIN_WORLD__.injectEditor === 'function'
          ? window.__CQS_MAIN_WORLD__.injectEditor(p)
          : { ok: false, injected: false, error: 'Main world bridge unavailable.' }
      ),
      args: [payload]
    });

    const res = Array.isArray(execResults) && execResults[0] ? execResults[0].result : null;
    if (!res || typeof res !== 'object') {
      return { ok: false, injected: false, editorType, error: 'Main world bridge returned empty result.' };
    }
    return {
      ok: Boolean(res.ok),
      injected: Boolean(res.injected),
      editorType: res.editorType || editorType,
      method: res.method || '',
      ...(res.error ? { error: res.error } : {})
    };
  } catch (err) {
    return {
      ok: false,
      injected: false,
      editorType,
      error: err && err.message ? err.message : String(err)
    };
  }
}

async function handleFsmStepReport(message, sender) {
  const tab = await resolveTargetTab(message, sender);
  if (!tab || typeof tab.id !== 'number') {
    return { ok: false, error: 'No target tab found for FSM report.' };
  }
  const settings = await getSettings();
  let session = await autopilotFsm.getSession(tab.id);
  if (!session) {
    session = autopilotFsm.createSession(tab.id, settings.autopilotMode, (message.report && message.report.url) || tab.url || '');
  }
  const rawReport = message.report || {};
  const report = !rawReport.event && rawReport.status === 'paused'
    ? { ...rawReport, event: 'ERROR', error: rawReport.error || rawReport.details || 'Autopilot paused.' }
    : rawReport;
  const detailsText = typeof report.details === 'string' ? report.details.trim() : '';

  if (report.event === 'STEP_LOG') {
    if (detailsText) {
      autopilotFsm.appendLog(session, report.level || 'info', detailsText);
    }
    const saved = await autopilotFsm.saveSession(session);
    await syncAutopilotAlarm();
    const isHalted =
      saved.state === 'PAUSED' ||
      saved.state === 'IDLE' ||
      saved.state === 'STOPPED' ||
      saved.state === 'COMPLETED';
    return { ok: true, nextAction: isHalted ? 'PAUSE' : 'CONTINUE', session: saved };
  }

  const { session: nextSession, nextAction } = autopilotFsm.transitionStep(
    session,
    report,
    settings
  );
  if (detailsText) {
    const logs = Array.isArray(nextSession.logs) ? nextSession.logs : [];
    const lastMsg = logs.length > 0 && logs[logs.length - 1] ? String(logs[logs.length - 1].message || '') : '';
    if (!lastMsg.includes(detailsText)) {
      autopilotFsm.appendLog(nextSession, 'info', detailsText);
    }
  }
  const saved = await autopilotFsm.saveSession(nextSession);
  await syncAutopilotAlarm();
  return { ok: true, nextAction, session: saved };
}

if (chrome.alarms && chrome.alarms.onAlarm) {
  chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (!alarm || alarm.name !== AUTOPILOT_ALARM_NAME) return;
    const sessions = await autopilotFsm.getAllSessions();
    for (const session of Object.values(sessions)) {
      if (!autopilotFsm.isSessionActive(session)) continue;
      let tab = null;
      try {
        tab = await chrome.tabs.get(session.parentTabId);
      } catch {
        await autopilotFsm.deleteSession(session.parentTabId);
        continue;
      }
      if (!tab || !isCourseraUrl(tab.url)) continue;
      try {
        await sendMessageWithContentFallback(tab.id, {
          type: 'AUTOPILOT_TICK',
          session
        });
      } catch {
        // Ignore transient navigation errors; next alarm tick will retry
      }
    }
    await syncAutopilotAlarm();
  });
}

async function findSessionForTab(tabId) {
  if (typeof tabId !== 'number' || !Number.isFinite(tabId) || !autopilotFsm) {
    return null;
  }
  const direct = await autopilotFsm.getSession(tabId);
  if (direct) return direct;
  const all = await autopilotFsm.getAllSessions();
  return Object.values(all).find((s) => s && s.childTabId === tabId) || null;
}

async function waitForTabReady(tabId, timeoutMs = 5000) {
  if (typeof tabId !== 'number' || !Number.isFinite(tabId) || !chrome.tabs || typeof chrome.tabs.get !== 'function') {
    return null;
  }
  const deadline = Date.now() + (Number.isFinite(timeoutMs) ? Math.max(0, timeoutMs) : 5000);
  let latestTab = null;
  while (Date.now() <= deadline) {
    try {
      latestTab = await chrome.tabs.get(tabId);
    } catch {
      return latestTab;
    }
    const url = latestTab && typeof latestTab.url === 'string' ? latestTab.url.trim() : '';
    const isHttp = /^https?:/i.test(url) && !/^about:blank/i.test(url);
    const isComplete = !latestTab?.status || latestTab.status === 'complete';
    if (isHttp && isComplete) {
      return latestTab;
    }
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return latestTab;
}

async function handleRunJupyterSolver(message, sender) {
  if (!jupyterSolver || typeof jupyterSolver.solveNotebook !== 'function') {
    return {
      ok: false,
      status: 'failed',
      passed: false,
      solvedCells: 0,
      attemptsUsed: 0,
      error: 'Jupyter solver module is not loaded.'
    };
  }

  const senderTabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;
  let session = senderTabId !== null ? await findSessionForTab(senderTabId) : null;

  let targetTabId = typeof message?.tabId === 'number' && Number.isFinite(message.tabId)
    ? message.tabId
    : null;

  if (targetTabId === null && session && typeof session.childTabId === 'number') {
    targetTabId = session.childTabId;
  }
  if (targetTabId === null && senderTabId !== null) {
    targetTabId = senderTabId;
  }
  if (targetTabId === null && chrome.tabs && typeof chrome.tabs.query === 'function') {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTab && typeof activeTab.id === 'number') {
      targetTabId = activeTab.id;
    }
  }

  if (!session && targetTabId !== null) {
    session = await findSessionForTab(targetTabId);
  }

  let labUrl = typeof message?.labUrl === 'string' && message.labUrl.trim()
    ? message.labUrl.trim()
    : '';
  if ((!labUrl || /^about:blank/i.test(labUrl)) && targetTabId !== null && chrome.tabs && typeof chrome.tabs.get === 'function') {
    const isChildTab = Boolean(session && session.childTabId === targetTabId);
    const targetTab = isChildTab
      ? await waitForTabReady(targetTabId, 5000)
      : await chrome.tabs.get(targetTabId).catch(() => null);
    if (targetTab && typeof targetTab.url === 'string' && targetTab.url.trim()) {
      labUrl = targetTab.url.trim();
    }
  }

  if (
    message?.allowComputerUseFallback === true &&
    labUrl &&
    /^https:/i.test(labUrl) &&
    typeof jupyterSolver.parseJupyterLabUrl === 'function' &&
    !jupyterSolver.parseJupyterLabUrl(labUrl).isJupyter
  ) {
    return await handleRunComputerUseTask({
      ...message,
      tabId: targetTabId,
      url: labUrl,
      autoRouteJupyter: false
    }, sender);
  }

  const settings = await getSettings();
  const budgetTabId = session ? session.parentTabId : targetTabId;

  if (session && autopilotFsm.isSessionActive(session)) {
    if (session.apiCallsUsed >= settings.maxApiCallsPerRun) {
      session.state = 'PAUSED';
      session.lastError = `API call budget limit reached (${session.apiCallsUsed}/${settings.maxApiCallsPerRun}).`;
      autopilotFsm.appendLog(session, 'warn', session.lastError);
      await autopilotFsm.saveSession(session);
      await syncAutopilotAlarm();
      return {
        ok: false,
        status: 'paused',
        passed: false,
        solvedCells: 0,
        attemptsUsed: 0,
        error: session.lastError
      };
    }
    autopilotFsm.appendLog(session, 'info', `Starting JupyterLab solver on tab ${targetTabId}${labUrl ? ` (${labUrl})` : ''}.`);
    await autopilotFsm.saveSession(session);
  }

  const llmGenerate = async (promptOpts = {}) => {
    return await generateAgentCompletion({
      userPrompt: promptOpts.userPrompt,
      systemPrompt: promptOpts.systemPrompt || '',
      expectJson: promptOpts.expectJson !== false,
      maxTokens: promptOpts.maxTokens,
      tabId: budgetTabId
    }, sender);
  };

  const result = await jupyterSolver.solveNotebook({
    tabId: targetTabId,
    labUrl,
    notebookPath: message?.notebookPath,
    settings,
    llmGenerate,
    maxRetries: message?.maxRetries
  });

  if (session) {
    const refreshed = await autopilotFsm.getSession(session.parentTabId);
    if (refreshed) {
      if (
        message?.closeChildTabOnDone === true &&
        result &&
        result.ok &&
        (result.status === 'submitted' || result.status === 'no_exercises') &&
        refreshed.childTabId === targetTabId
      ) {
        try {
          if (chrome.tabs && typeof chrome.tabs.remove === 'function') {
            await chrome.tabs.remove(targetTabId);
          }
        } catch {
          // Ignore tab close failure if child tab was already closed
        }
        refreshed.childTabId = null;
        autopilotFsm.appendLog(refreshed, 'info', `Closed child tab ${targetTabId} after JupyterLab completion.`);
      }
      const level = result && result.ok ? 'info' : 'warn';
      const summary = result && result.ok
        ? `JupyterLab solver finished (${result.status}, solvedCells=${result.solvedCells}, attempts=${result.attemptsUsed}).`
        : `JupyterLab solver did not complete: ${(result && result.error) || 'unknown error'}`;
      autopilotFsm.appendLog(refreshed, level, summary);
      await autopilotFsm.saveSession(refreshed);
    }
  }

  return result;
}

if (chrome.debugger && chrome.debugger.onDetach && typeof chrome.debugger.onDetach.addListener === 'function') {
  chrome.debugger.onDetach.addListener((source) => {
    if (cdpController && typeof cdpController.handleExternalDetach === 'function') {
      cdpController.handleExternalDetach(source);
    }
  });
}

async function handleRunComputerUseTask(message, sender) {
  if (!computerUseAgent || typeof computerUseAgent.runTask !== 'function' || !cdpController) {
    return {
      ok: false,
      status: 'failed',
      completed: false,
      turnsUsed: 0,
      error: 'Tier-3 Computer Use or CDP controller module is not loaded.'
    };
  }

  const senderTabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;
  let session = senderTabId !== null ? await findSessionForTab(senderTabId) : null;

  let targetTabId = typeof message?.tabId === 'number' && Number.isFinite(message.tabId)
    ? message.tabId
    : null;
  if (targetTabId === null && session && typeof session.childTabId === 'number') {
    targetTabId = session.childTabId;
  }
  if (targetTabId === null && senderTabId !== null) {
    targetTabId = senderTabId;
  }
  if (targetTabId === null && chrome.tabs && typeof chrome.tabs.query === 'function') {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTab && typeof activeTab.id === 'number') {
      targetTabId = activeTab.id;
    }
  }
  if (!session && targetTabId !== null) {
    session = await findSessionForTab(targetTabId);
  }
  if (targetTabId === null) {
    return {
      ok: false,
      status: 'failed',
      completed: false,
      turnsUsed: 0,
      error: 'No target tab found for Computer Use task.'
    };
  }

  let tabUrl = typeof message?.url === 'string' ? message.url.trim() : '';
  if (chrome.tabs && typeof chrome.tabs.get === 'function') {
    const isChildTab = Boolean(session && session.childTabId === targetTabId);
    const tab = (isChildTab && (!tabUrl || /^about:blank/i.test(tabUrl)))
      ? await waitForTabReady(targetTabId, 5000)
      : await chrome.tabs.get(targetTabId).catch(() => null);
    if (tab && typeof tab.url === 'string' && tab.url.trim()) {
      tabUrl = tab.url.trim();
    }
  }

  if (
    message?.autoRouteJupyter !== false &&
    tabUrl &&
    jupyterSolver &&
    typeof jupyterSolver.parseJupyterLabUrl === 'function' &&
    jupyterSolver.parseJupyterLabUrl(tabUrl).isJupyter
  ) {
    return await handleRunJupyterSolver({
      ...message,
      tabId: targetTabId,
      labUrl: tabUrl,
      allowComputerUseFallback: false
    }, sender);
  }

  let parsedOrigin = '';
  try {
    const parsedUrl = new URL(tabUrl);
    if (parsedUrl.protocol !== 'https:') {
      return {
        ok: false,
        status: 'failed',
        completed: false,
        turnsUsed: 0,
        error: 'Computer Use only supports active HTTPS tabs.'
      };
    }
    parsedOrigin = parsedUrl.origin;
  } catch {
    return {
      ok: false,
      status: 'failed',
      completed: false,
      turnsUsed: 0,
      error: 'Could not determine valid HTTPS URL for target tab.'
    };
  }

  const settings = await getSettings();
  const candidateGeminiKeys = [settings.geminiApiKey, settings.geminiBackupApiKey]
    .map((k) => (k || '').trim())
    .filter((k) => k && validateApiKey('gemini', k).valid);

  if (candidateGeminiKeys.length === 0) {
    return {
      ok: false,
      status: 'failed',
      completed: false,
      turnsUsed: 0,
      error: 'A valid Gemini API key is required for Tier-3 Computer Use.'
    };
  }

  if (!isCourseraUrl(tabUrl) && chrome.permissions && typeof chrome.permissions.contains === 'function') {
    let hasPermission = false;
    try {
      hasPermission = await chrome.permissions.contains({ origins: [`${parsedOrigin}/*`] });
    } catch {
      hasPermission = false;
    }
    if (!hasPermission) {
      return {
        ok: false,
        status: 'paused',
        completed: false,
        turnsUsed: 0,
        permissionRequired: true,
        origin: parsedOrigin,
        error: 'Optional host permission required for external app origin.'
      };
    }
  }

  const budgetTabId = session ? session.parentTabId : targetTabId;
  if (session && autopilotFsm.isSessionActive(session)) {
    if (session.apiCallsUsed >= settings.maxApiCallsPerRun) {
      session.state = 'PAUSED';
      session.lastError = `API call budget limit reached (${session.apiCallsUsed}/${settings.maxApiCallsPerRun}).`;
      autopilotFsm.appendLog(session, 'warn', session.lastError);
      await autopilotFsm.saveSession(session);
      await syncAutopilotAlarm();
      return {
        ok: false,
        status: 'budget_exceeded',
        completed: false,
        budgetExceeded: true,
        turnsUsed: 0,
        error: session.lastError
      };
    }
    autopilotFsm.appendLog(session, 'info', `Starting Tier-3 Computer Use on tab ${targetTabId} (${parsedOrigin}).`);
    await autopilotFsm.saveSession(session);
  }

  const cuModel = (typeof message?.model === 'string' && message.model.trim()) || settings.geminiModel;
  const callGeminiApi = async (requestBody) => {
    return await callGeminiWithFailover(
      candidateGeminiKeys,
      cuModel,
      '',
      settings.requestTimeoutMs,
      { rawBody: requestBody, rawResponse: true }
    );
  };

  const recordApiCall = async () => {
    if (!session || !autopilotFsm || !autopilotFsm.isSessionActive(session)) {
      return { ok: true, budgetExceeded: false };
    }
    const res = await autopilotFsm.recordApiCall(budgetTabId, 1, settings.maxApiCallsPerRun);
    if (res && res.budgetExceeded) {
      await syncAutopilotAlarm();
      return {
        ok: false,
        budgetExceeded: true,
        error: `API call budget exceeded (${res.apiCallsUsed}/${settings.maxApiCallsPerRun}).`
      };
    }
    return { ok: true, budgetExceeded: false };
  };

  const result = await computerUseAgent.runTask({
    tabId: targetTabId,
    goal: message?.goal,
    settings,
    maxTurns: message?.maxTurns,
    cdp: cdpController,
    callGeminiApi,
    recordApiCall
  });

  if (session) {
    const refreshed = await autopilotFsm.getSession(session.parentTabId);
    if (refreshed) {
      if (message?.closeChildTabOnDone === true && result.completed && refreshed.childTabId === targetTabId) {
        try {
          if (chrome.tabs && typeof chrome.tabs.remove === 'function') {
            await chrome.tabs.remove(targetTabId);
          }
        } catch {
          // Ignore tab close failure if user already closed child tab
        }
        refreshed.childTabId = null;
        autopilotFsm.appendLog(refreshed, 'info', `Closed child tab ${targetTabId} after Computer Use completion.`);
      }
      const level = result.ok ? 'info' : 'warn';
      const summaryMsg = result.ok
        ? `Computer Use completed in ${result.turnsUsed} turn(s): ${result.summary || 'done'}`
        : `Computer Use stopped (${result.status}): ${result.error || 'incomplete'}`;
      autopilotFsm.appendLog(refreshed, level, summaryMsg);
      await autopilotFsm.saveSession(refreshed);
    }
  }

  return {
    ok: Boolean(result.ok),
    status: result.status || (result.ok ? 'completed' : 'failed'),
    completed: Boolean(result.completed),
    turnsUsed: Number.isFinite(result.turnsUsed) ? result.turnsUsed : 0,
    ...(result.summary ? { summary: result.summary } : {}),
    ...(result.budgetExceeded ? { budgetExceeded: true } : {}),
    ...(result.error ? { error: result.error } : {})
  };
}

async function handleCdpDragOrdering(message, sender) {
  if (!cdpController) {
    return { ok: false, movesExecuted: 0, error: 'CDP controller unavailable.' };
  }

  const targetTabId = typeof message?.tabId === 'number' && Number.isFinite(message.tabId)
    ? message.tabId
    : (sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null);
  if (targetTabId === null) {
    return { ok: false, movesExecuted: 0, error: 'No target tab found for CDP drag ordering.' };
  }

  let tabUrl = sender && sender.tab && typeof sender.tab.url === 'string' ? sender.tab.url : '';
  if (!tabUrl && chrome.tabs && typeof chrome.tabs.get === 'function') {
    try {
      const tab = await chrome.tabs.get(targetTabId);
      tabUrl = tab && typeof tab.url === 'string' ? tab.url : '';
    } catch {
      tabUrl = '';
    }
  }
  if (!isCourseraUrl(tabUrl)) {
    return { ok: false, movesExecuted: 0, error: 'Refused CDP drag ordering outside Coursera HTTPS origin.' };
  }

  const moves = Array.isArray(message?.moves)
    ? message.moves.filter(
        (m) => m && [m.fromX, m.fromY, m.toX, m.toY].every((v) => typeof v === 'number' && Number.isFinite(v))
      )
    : [];
  if (moves.length === 0) {
    return { ok: false, movesExecuted: 0, error: 'No valid drag moves provided.' };
  }

  let movesExecuted = 0;
  try {
    await cdpController.attach(targetTabId);
    for (const move of moves) {
      await cdpController.dragAndDrop(targetTabId, move.fromX, move.fromY, move.toX, move.toY, move.steps || 12);
      movesExecuted++;
    }
    return { ok: true, movesExecuted };
  } catch (err) {
    return {
      ok: false,
      movesExecuted,
      error: err && err.message ? err.message : String(err)
    };
  } finally {
    await cdpController.detach(targetTabId);
  }
}

if (chrome.tabs && chrome.tabs.onCreated) {
  chrome.tabs.onCreated.addListener(async (tab) => {
    if (!tab || typeof tab.id !== 'number' || typeof tab.openerTabId !== 'number') return;
    const session = await autopilotFsm.getSession(tab.openerTabId);
    if (!session || !autopilotFsm.isSessionActive(session)) return;
    session.childTabId = tab.id;
    const tabUrl = tab.pendingUrl || tab.url || '';
    autopilotFsm.appendLog(
      session,
      'info',
      `Child tab ${tab.id} bound to parent session ${session.parentTabId}${tabUrl ? ` (${tabUrl})` : ''}.`
    );
    await autopilotFsm.saveSession(session);
  });
}

if (chrome.tabs && chrome.tabs.onUpdated) {
  chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
    if (!changeInfo || (!changeInfo.url && changeInfo.status !== 'complete')) return;
    const sessions = await autopilotFsm.getAllSessions();
    let matched = Object.values(sessions).find(
      (s) => s && autopilotFsm.isSessionActive(s) && s.childTabId === tabId
    );
    if (!matched && tab && typeof tab.openerTabId === 'number') {
      const openerSession = sessions[String(tab.openerTabId)];
      if (openerSession && autopilotFsm.isSessionActive(openerSession) && openerSession.childTabId === null) {
        openerSession.childTabId = tabId;
        matched = openerSession;
        autopilotFsm.appendLog(
          matched,
          'info',
          `Child tab ${tabId} bound on update to parent session ${matched.parentTabId}.`
        );
      }
    }
    if (!matched) return;
    if (changeInfo.url) {
      autopilotFsm.appendLog(matched, 'info', `Child tab ${tabId} URL: ${changeInfo.url}`);
      await autopilotFsm.saveSession(matched);
    } else if (tab && tab.openerTabId === matched.parentTabId) {
      await autopilotFsm.saveSession(matched);
    }
  });
}

if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener(async (tabId) => {
    if (computerUseAgent && typeof computerUseAgent.abortTask === 'function') {
      computerUseAgent.abortTask(tabId);
    }
    if (cdpController && typeof cdpController.detach === 'function') {
      await cdpController.detach(tabId);
    }
    const sessions = await autopilotFsm.getAllSessions();
    const parentSession = sessions[String(tabId)];
    const isParentSession = Object.prototype.hasOwnProperty.call(sessions, String(tabId));
    if (isParentSession) {
      if (parentSession && typeof parentSession.childTabId === 'number') {
        if (computerUseAgent && typeof computerUseAgent.abortTask === 'function') {
          computerUseAgent.abortTask(parentSession.childTabId);
        }
        if (cdpController && typeof cdpController.detach === 'function') {
          await cdpController.detach(parentSession.childTabId);
        }
      }
      await autopilotFsm.deleteSession(tabId);
    }
    for (const session of Object.values(sessions)) {
      if (session && session.parentTabId !== tabId && session.childTabId === tabId) {
        session.childTabId = null;
        autopilotFsm.appendLog(session, 'info', `Child tab ${tabId} closed.`);
        await autopilotFsm.saveSession(session);
      }
    }
    await syncAutopilotAlarm();
  });
}

async function handleUpdateAutopilotMode(message, sender) {
  const mode = message?.mode === 'full_autopilot' ? 'full_autopilot' : 'copilot';
  if (chrome.storage && chrome.storage.local && typeof chrome.storage.local.set === 'function') {
    try {
      await chrome.storage.local.set({ autopilotMode: mode });
    } catch {
      // Ignore storage write errors in restricted contexts
    }
  }
  const tab = await resolveTargetTab(message, sender);
  if (!tab || typeof tab.id !== 'number' || !autopilotFsm) {
    return { ok: true, mode, session: null };
  }
  let session = await autopilotFsm.getSession(tab.id);
  if (session) {
    session.mode = mode;
    const settings = await getSettings();
    const shouldResume = Boolean(message?.resume) || Boolean(settings.autoAdvanceEnabled);
    if ((session.state === 'PAUSED' || session.state === 'IDLE') && shouldResume) {
      session.state = 'INSPECTING';
      session.lastError = null;
      session.retriesForCurrentItem = 0;
      autopilotFsm.appendLog(session, 'info', `Switched autopilot mode to ${mode} and resumed [INSPECTING].`);
    } else {
      autopilotFsm.appendLog(session, 'info', `Switched autopilot mode to ${mode}.`);
    }
    session = await autopilotFsm.saveSession(session);
    await syncAutopilotAlarm();
  }
  return { ok: true, mode, session };
}

async function handleRunLabOrAppTask(message, sender) {
  const senderTabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;
  let session = senderTabId !== null ? await findSessionForTab(senderTabId) : null;
  let targetTabId = typeof message?.tabId === 'number' && Number.isFinite(message.tabId)
    ? message.tabId
    : null;

  if (targetTabId === null && session && typeof session.childTabId === 'number') {
    targetTabId = session.childTabId;
  }
  if (targetTabId === null && senderTabId !== null) {
    targetTabId = senderTabId;
  }
  if (!session && targetTabId !== null) {
    session = await findSessionForTab(targetTabId);
  }

  let resolvedUrl = typeof message?.labUrl === 'string' && message.labUrl.trim()
    ? message.labUrl.trim()
    : (typeof message?.url === 'string' ? message.url.trim() : '');

  if (targetTabId !== null && (!resolvedUrl || /^about:blank/i.test(resolvedUrl))) {
    const loadedTab = await waitForTabReady(targetTabId, 5000);
    if (loadedTab && typeof loadedTab.url === 'string' && loadedTab.url.trim()) {
      resolvedUrl = loadedTab.url.trim();
    }
  }

  if (
    resolvedUrl &&
    jupyterSolver &&
    typeof jupyterSolver.parseJupyterLabUrl === 'function' &&
    jupyterSolver.parseJupyterLabUrl(resolvedUrl).isJupyter
  ) {
    return await handleRunJupyterSolver({
      ...message,
      tabId: targetTabId,
      labUrl: resolvedUrl,
      allowComputerUseFallback: false
    }, sender);
  }

  return await handleRunComputerUseTask({
    ...message,
    tabId: targetTabId,
    url: resolvedUrl,
    autoRouteJupyter: false
  }, sender);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === 'SOLVE_QUESTIONS') {
    const senderTabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;
    const senderWindowId = sender && sender.tab && typeof sender.tab.windowId === 'number' ? sender.tab.windowId : undefined;
    solveQuestions(message.questions || [], senderTabId, senderWindowId)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === 'INJECT_MAIN_WORLD_EDITOR') {
    handleInjectMainWorldEditor(message, sender)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({
        ok: false,
        injected: false,
        editorType: message.editorType || 'auto',
        error: err && err.message ? err.message : String(err)
      }));
    return true;
  }

  if (message.type === 'GENERATE_AGENT_COMPLETION') {
    generateAgentCompletion(message, sender)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));
    return true;
  }

  if (message.type === 'TEST_API_KEY') {
    testApiKey(message.provider, message.apiKey)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, message: err.message }));
    return true;
  }

  if (message.type === 'START_AUTOPILOT') {
    handleStartAutopilot(message, sender)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === 'STOP_AUTOPILOT') {
    handleStopAutopilot(message, sender)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === 'GET_AUTOPILOT_STATE') {
    resolveTargetTab(message, sender)
      .then(async (tab) => {
        if (!tab || typeof tab.id !== 'number') {
          sendResponse({ ok: true, session: null });
          return;
        }
        const session = await autopilotFsm.getSession(tab.id);
        sendResponse({ ok: true, session });
      })
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === 'GET_EXECUTION_LOGS') {
    resolveTargetTab(message, sender)
      .then(async (tab) => {
        if (!tab || typeof tab.id !== 'number') {
          sendResponse({ ok: true, logs: [], apiCallsUsed: 0 });
          return;
        }
        const session = await autopilotFsm.getSession(tab.id);
        sendResponse({
          ok: true,
          state: session && session.state ? session.state : 'IDLE',
          session: session || null,
          logs: session && Array.isArray(session.logs) ? session.logs : [],
          apiCallsUsed: session && Number.isFinite(session.apiCallsUsed) ? session.apiCallsUsed : 0
        });
      })
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === 'FSM_STEP_REPORT') {
    handleFsmStepReport(message, sender)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === 'RUN_LAB_OR_APP_TASK') {
    handleRunLabOrAppTask(message, sender)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({
        ok: false,
        status: 'failed',
        completed: false,
        error: err && err.message ? err.message : String(err)
      }));
    return true;
  }

  if (message.type === 'UPDATE_AUTOPILOT_MODE') {
    handleUpdateAutopilotMode(message, sender)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));
    return true;
  }

  if (message.type === 'RUN_JUPYTER_SOLVER') {
    handleRunJupyterSolver(message, sender)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({
        ok: false,
        status: 'failed',
        passed: false,
        solvedCells: 0,
        attemptsUsed: 0,
        error: err && err.message ? err.message : String(err)
      }));
    return true;
  }

  if (message.type === 'RUN_COMPUTER_USE_TASK') {
    handleRunComputerUseTask(message, sender)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({
        ok: false,
        status: 'failed',
        completed: false,
        turnsUsed: 0,
        error: err && err.message ? err.message : String(err)
      }));
    return true;
  }

  if (message.type === 'CDP_DRAG_ORDERING') {
    handleCdpDragOrdering(message, sender)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({
        ok: false,
        movesExecuted: 0,
        error: err && err.message ? err.message : String(err)
      }));
    return true;
  }

  if (message.type === 'REQUEST_OPTIONAL_PERMISSIONS') {
    const origins = Array.isArray(message.origins) && message.origins.length > 0
      ? message.origins
      : ['https://*/*'];
    chrome.permissions.request({ origins })
      .then((granted) => sendResponse({ ok: true, granted: Boolean(granted) }))
      .catch((err) => sendResponse({ ok: false, granted: false, error: err.message }));
    return true;
  }

  return false;
});

async function handleSolveCommand() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || typeof tab.id !== 'number' || !isCourseraUrl(tab.url)) {
    return;
  }

  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'SOLVE_CURRENT_QUIZ' });
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: CONTENT_SCRIPT_FILES
    });
    await chrome.tabs.sendMessage(tab.id, { type: 'SOLVE_CURRENT_QUIZ' });
  }
}

if (chrome.commands && chrome.commands.onCommand) {
  chrome.commands.onCommand.addListener(async (command) => {
    if (command !== 'solve-current-quiz') return;
    try {
      await handleSolveCommand();
    } catch (err) {
      console.warn('Keyboard shortcut solve failed:', err && err.message ? err.message : err);
    }
  });
}
