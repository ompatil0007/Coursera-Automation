importScripts('defaults.js');

const { DEFAULT_SETTINGS, validateApiKey } = CourseraSolverDefaults;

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

function buildQuizPrompt(questions) {
  const formatted = questions.map((q, idx) => {
    if (q.type === 'text') {
      return `Question ${idx} (type: text_input):\n${q.prompt}`;
    }
    const opts = q.options.map((opt, oIdx) => `  [${oIdx}] ${opt}`).join('\n');
    return `Question ${idx} (type: ${q.type}):\n${q.prompt}\nOptions:\n${opts}`;
  }).join('\n\n');

  return [
    'You are an expert academic tutor solving a Coursera quiz.',
    'Solve each question carefully and return ONLY valid JSON matching this schema:',
    '{',
    '  "answers": [',
    '    {',
    '      "questionIndex": <integer>,',
    '      "selectedIndices": [<integer>, ...],',
    '      "textAnswer": "<string>"',
    '    }',
    '  ]',
    '}',
    'Rules:',
    '- For "single_choice", "selectedIndices" must contain exactly 1 integer index.',
    '- For "multi_choice", "selectedIndices" must contain all correct integer indices.',
    '- For "text_input", set "selectedIndices" to [] and put the concise exact answer in "textAnswer".',
    '- Do not include markdown fences or any text outside the JSON object.',
    '',
    'Questions:',
    formatted
  ].join('\n');
}

function extractJsonFromText(raw) {
  const trimmed = (raw || '').trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    }
    throw new Error('Model did not return valid JSON.');
  }
}

async function callGroq(apiKey, model, prompt) {
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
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
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Groq API error (${response.status}): ${errText.slice(0, 200)}`);
  }

  const data = await response.json();
  const content = data?.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error('Groq API returned an empty response.');
  }
  return extractJsonFromText(content);
}

async function callGemini(apiKey, model, prompt) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const response = await fetch(url, {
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
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Gemini API error (${response.status}): ${errText.slice(0, 200)}`);
  }

  const data = await response.json();
  const content = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!content) {
    throw new Error('Gemini API returned an empty response.');
  }
  return extractJsonFromText(content);
}

async function callGeminiWithFailover(keys, model, prompt) {
  const validKeys = keys.map((k) => (k || '').trim()).filter(Boolean);
  let lastError = null;
  for (let i = 0; i < validKeys.length; i++) {
    try {
      return await callGemini(validKeys[i], model, prompt);
    } catch (err) {
      lastError = err;
      if (i < validKeys.length - 1) {
        console.warn(`Primary Gemini key failed (${err.message}); failing over to backup Gemini key.`);
      }
    }
  }
  throw lastError || new Error('No Gemini API key configured.');
}

async function solveQuestions(questions) {
  const settings = await getSettings();
  const provider = settings.llmProvider;
  const model = provider === 'groq' ? settings.groqModel : settings.geminiModel;
  const prompt = buildQuizPrompt(questions);

  let parsed;
  if (provider === 'groq') {
    const check = validateApiKey('groq', settings.groqApiKey);
    if (!check.valid) throw new Error(check.error);
    parsed = await callGroq(settings.groqApiKey.trim(), model, prompt);
  } else {
    const candidateKeys = [settings.geminiApiKey, settings.geminiBackupApiKey]
      .map((k) => (k || '').trim())
      .filter((k) => k && validateApiKey('gemini', k).valid);
    if (candidateKeys.length === 0) {
      throw new Error('Please enter a valid Gemini API key (starts with "AIza" or "AQ.").');
    }
    parsed = await callGeminiWithFailover(candidateKeys, model, prompt);
  }

  if (!parsed || !Array.isArray(parsed.answers)) {
    throw new Error('Response JSON is missing the "answers" array.');
  }
  return { answers: parsed.answers, provider, model };
}

async function testApiKey(provider, apiKey) {
  const check = validateApiKey(provider, apiKey);
  if (!check.valid) {
    return { ok: false, message: check.error };
  }

  const key = apiKey.trim();
  if (provider === 'groq') {
    const res = await fetch('https://api.groq.com/openai/v1/models', {
      headers: { 'Authorization': `Bearer ${key}` }
    });
    if (!res.ok) {
      return { ok: false, message: `Groq rejected the key (HTTP ${res.status}).` };
    }
    return { ok: true, message: 'Groq API key is valid and active.' };
  }

  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`);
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
