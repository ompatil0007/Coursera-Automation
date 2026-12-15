(function (root) {
  const GROQ_MODELS = [
    { id: 'openai/gpt-oss-20b', label: 'GPT-OSS 20B (Best Free Quota & Speed)' },
    { id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B (Higher Accuracy)' },
    { id: 'qwen/qwen3.8-27b', label: 'Qwen 3.8 27B' }
  ];

  const GEMINI_MODELS = [
    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (Best Free Quota)' },
    { id: 'gemini-flash-lite-latest', label: 'Gemini Flash-Lite Latest (Auto-Updated Free)' },
    { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash (Free)' },
    { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash (Free)' },
    { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash (Free)' }
  ];

  const DEFAULT_SETTINGS = {
    llmProvider: 'gemini',
    groqApiKey: '', // Add your Groq API key (gsk_...) in the extension popup or options
    groqModel: 'openai/gpt-oss-20b',
    geminiApiKey: '', // Add your Gemini API key (AIza... or AQ....) in the extension popup or options
    geminiBackupApiKey: '', // Optional backup Gemini API key for automatic failover
    geminiModel: 'gemini-3.5-flash-lite',
    requestTimeoutMs: 30000,
    maxCharsPerBatch: 14000,
    includeReasoning: false,
    autoAdvanceEnabled: false,
    autoAdvanceDelayMs: 2000,
    automateVideosAudio: true,
    automateReadings: true,
    automateUngradedPlugins: true,
    pauseOnAssignments: false
  };

  /**
   * Validate an API key for the given provider.
   * Accepts both AIza... and AQ.... keys for Gemini, and gsk_... keys for Groq.
   */
  function validateApiKey(provider, key) {
    const trimmed = (key || '').trim();
    if (!trimmed) {
      return { valid: false, error: 'Please enter an API key.' };
    }
    if (provider === 'groq') {
      if (!trimmed.startsWith('gsk_')) {
        return { valid: false, error: 'Groq API keys must start with "gsk_".' };
      }
      return { valid: true };
    }
    if (provider === 'gemini') {
      if (!trimmed.startsWith('AIza') && !trimmed.startsWith('AQ.')) {
        return { valid: false, error: 'Gemini API keys must start with "AIza" or "AQ.".' };
      }
      return { valid: true };
    }
    return { valid: false, error: `Unknown provider: ${provider}` };
  }

  /**
   * Clamp auto-advance delay (ms) to [1000, 10000], defaulting to 2000.
   */
  function clampAutoAdvanceDelay(val) {
    const parsed = typeof val === 'number'
      ? val
      : parseInt(val === null || val === undefined ? '' : String(val), 10);
    if (!Number.isFinite(parsed)) {
      return 2000;
    }
    return Math.min(10000, Math.max(1000, Math.round(parsed)));
  }

  const exported = {
    GROQ_MODELS,
    GEMINI_MODELS,
    DEFAULT_SETTINGS,
    validateApiKey,
    clampAutoAdvanceDelay
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  } else {
    root.CourseraSolverDefaults = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
