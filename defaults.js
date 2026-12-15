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
    pauseOnAssignments: false,
    autopilotMode: 'copilot',
    autoSubmitQuizzes: false,
    minConfidenceToSubmit: 0.85,
    minQuizDwellSec: 25,
    maxRetriesPerQuiz: 1,
    minItemDelayMs: 2500,
    maxItemDelayMs: 6000,
    enablePlaybackFallback16x: true,
    automateCoachDialogues: true,
    automateDiscussions: true,
    automatePeerAssignments: false,
    automateLabsAndLti: false,
    maxComputerUseTurns: 20,
    maxApiCallsPerRun: 60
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
   * Clamp an integer value to [min, max], returning fallback if non-finite.
   */
  function clampIntRange(val, min, max, fallback) {
    const parsed = typeof val === 'number'
      ? val
      : parseInt(val === null || val === undefined ? '' : String(val), 10);
    if (!Number.isFinite(parsed)) {
      return fallback;
    }
    return Math.min(max, Math.max(min, Math.round(parsed)));
  }

  /**
   * Clamp auto-advance delay (ms) to [1000, 10000], defaulting to 2000.
   */
  function clampAutoAdvanceDelay(val) {
    return clampIntRange(val, 1000, 10000, 2000);
  }

  /**
   * Clamp confidence threshold to [0.50, 1.00], defaulting to 0.85.
   */
  function clampConfidence(val) {
    const parsed = typeof val === 'number'
      ? val
      : parseFloat(val === null || val === undefined ? '' : String(val));
    if (!Number.isFinite(parsed)) {
      return 0.85;
    }
    const clamped = Math.min(1, Math.max(0.5, parsed));
    return Math.round(clamped * 10000) / 10000;
  }

  /**
   * Clamp minimum quiz dwell time (seconds) to [0, 180], defaulting to 25.
   */
  function clampDwellSec(val) {
    return clampIntRange(val, 0, 180, 25);
  }

  /**
   * Clamp randomized item pacing jitter bounds (ms):
   * minItemDelayMs in [1000, 15000], maxItemDelayMs in [minItemDelayMs, 30000].
   */
  function clampItemDelayRange(minVal, maxVal) {
    const minItemDelayMs = clampIntRange(minVal, 1000, 15000, DEFAULT_SETTINGS.minItemDelayMs);
    const maxDefault = Math.max(minItemDelayMs, DEFAULT_SETTINGS.maxItemDelayMs);
    const maxItemDelayMs = clampIntRange(maxVal, minItemDelayMs, 30000, maxDefault);
    return { minItemDelayMs, maxItemDelayMs };
  }

  /**
   * Normalize a partial settings object against all 29 DEFAULT_SETTINGS keys.
   */
  function normalizeSettings(raw) {
    const merged = {
      ...DEFAULT_SETTINGS,
      ...(raw && typeof raw === 'object' ? raw : {})
    };
    const { minItemDelayMs, maxItemDelayMs } = clampItemDelayRange(
      merged.minItemDelayMs,
      merged.maxItemDelayMs
    );

    merged.llmProvider = merged.llmProvider === 'groq' ? 'groq' : 'gemini';
    merged.autopilotMode = merged.autopilotMode === 'full_autopilot' ? 'full_autopilot' : 'copilot';
    merged.autoAdvanceDelayMs = clampAutoAdvanceDelay(merged.autoAdvanceDelayMs);
    merged.minConfidenceToSubmit = clampConfidence(merged.minConfidenceToSubmit);
    merged.minQuizDwellSec = clampDwellSec(merged.minQuizDwellSec);
    merged.maxRetriesPerQuiz = clampIntRange(merged.maxRetriesPerQuiz, 0, 3, DEFAULT_SETTINGS.maxRetriesPerQuiz);
    merged.minItemDelayMs = minItemDelayMs;
    merged.maxItemDelayMs = maxItemDelayMs;
    merged.maxComputerUseTurns = clampIntRange(merged.maxComputerUseTurns, 5, 40, DEFAULT_SETTINGS.maxComputerUseTurns);
    merged.maxApiCallsPerRun = clampIntRange(merged.maxApiCallsPerRun, 10, 300, DEFAULT_SETTINGS.maxApiCallsPerRun);

    merged.includeReasoning = Boolean(merged.includeReasoning);
    merged.autoAdvanceEnabled = Boolean(merged.autoAdvanceEnabled);
    merged.automateVideosAudio = Boolean(merged.automateVideosAudio);
    merged.automateReadings = Boolean(merged.automateReadings);
    merged.automateUngradedPlugins = Boolean(merged.automateUngradedPlugins);
    merged.pauseOnAssignments = Boolean(merged.pauseOnAssignments);
    merged.autoSubmitQuizzes = Boolean(merged.autoSubmitQuizzes);
    merged.enablePlaybackFallback16x = Boolean(merged.enablePlaybackFallback16x);
    merged.automateCoachDialogues = Boolean(merged.automateCoachDialogues);
    merged.automateDiscussions = Boolean(merged.automateDiscussions);
    merged.automatePeerAssignments = Boolean(merged.automatePeerAssignments);
    merged.automateLabsAndLti = Boolean(merged.automateLabsAndLti);

    return merged;
  }

  const exported = {
    GROQ_MODELS,
    GEMINI_MODELS,
    DEFAULT_SETTINGS,
    validateApiKey,
    clampAutoAdvanceDelay,
    clampConfidence,
    clampDwellSec,
    clampItemDelayRange,
    clampIntRange,
    normalizeSettings
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  } else {
    root.CourseraSolverDefaults = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
