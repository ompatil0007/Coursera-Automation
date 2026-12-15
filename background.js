importScripts('defaults.js', 'bg/prompt_builder.js', 'bg/response_parser.js');

const { DEFAULT_SETTINGS, validateApiKey } = CourseraSolverDefaults;
const { promptBuilder, responseParser } = CQS_BG;

const FAILOVER_ELIGIBLE_STATUSES = new Set([429, 401, 403, 500, 502, 503, 504]);
const CONTENT_SCRIPT_FILES = [
  'content/dom_utils.js',
  'content/extractors.js',
  'content/injectors.js',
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
  return { ...DEFAULT_SETTINGS, ...stored };
}

chrome.runtime.onInstalled.addListener(async () => {
  const current = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  const toSet = {};
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    if (current[key] === undefined || current[key] === '') {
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

async function callGroq(apiKey, model, prompt, timeoutMs) {
  const response = await fetchWithTimeout(
    'https://api.groq.com/openai/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        messages: [
          { role: 'system', content: 'You output strictly valid JSON with no extra commentary.' },
          { role: 'user', content: prompt }
        ]
      })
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
  return responseParser.extractJsonFromText(content);
}

async function callGemini(apiKey, model, prompt, timeoutMs) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const response = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [{ text: prompt }]
          }
        ],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json'
        }
      })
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
  const content = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!content) {
    throw new Error('Gemini API returned an empty response.');
  }
  return responseParser.extractJsonFromText(content);
}

async function callGeminiWithFailover(keys, model, prompt, timeoutMs) {
  const validKeys = keys.map((k) => (k || '').trim()).filter(Boolean);
  let lastError = null;
  for (let i = 0; i < validKeys.length; i++) {
    try {
      return await callGemini(validKeys[i], model, prompt, timeoutMs);
    } catch (err) {
      lastError = err;
      if (i < validKeys.length - 1 && isFailoverEligible(err)) {
        console.warn(`Primary Gemini key failed (${err.message}); failing over to backup Gemini key.`);
        continue;
      }
      throw err;
    }
  }
  throw lastError || new Error('No Gemini API key configured.');
}

async function solveQuestions(questions) {
  const settings = await getSettings();
  const provider = settings.llmProvider;
  const model = provider === 'groq' ? settings.groqModel : settings.geminiModel;
  const timeoutMs = settings.requestTimeoutMs;
  const maxCharsPerBatch = settings.maxCharsPerBatch;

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

  for (const batch of batches) {
    const prompt = promptBuilder.buildQuizPrompt(batch, { includeReasoning });
    const parsed = provider === 'groq'
      ? await callGroq(settings.groqApiKey.trim(), model, prompt, timeoutMs)
      : await callGeminiWithFailover(candidateGeminiKeys, model, prompt, timeoutMs);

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

  return { answers, provider, model, batchCount: batches.length };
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

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === 'SOLVE_QUESTIONS') {
    solveQuestions(message.questions || [])
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === 'TEST_API_KEY') {
    testApiKey(message.provider, message.apiKey)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, message: err.message }));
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
