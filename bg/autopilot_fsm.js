(function (root) {
  'use strict';

  const STORAGE_KEY = 'cqsAutopilotSessions';
  const MAX_LOGS = 200;
  const VALID_STATES = [
    'IDLE',
    'INSPECTING',
    'ENTERING_ITEM',
    'SOLVING',
    'VERIFYING',
    'SUBMITTING',
    'POST_RESULT',
    'ADVANCING',
    'PAUSED',
    'COMPLETED'
  ];
  const VALID_STATE_SET = new Set(VALID_STATES);
  const ACTIVE_STATE_SET = new Set([
    'INSPECTING',
    'ENTERING_ITEM',
    'SOLVING',
    'VERIFYING',
    'SUBMITTING',
    'POST_RESULT',
    'ADVANCING'
  ]);

  let memorySessionsFallback = {};

  function hasChromeStorage() {
    return (
      typeof chrome !== 'undefined' &&
      chrome.storage &&
      chrome.storage.local &&
      typeof chrome.storage.local.get === 'function' &&
      typeof chrome.storage.local.set === 'function'
    );
  }

  function normalizeMode(mode) {
    return mode === 'full_autopilot' ? 'full_autopilot' : 'copilot';
  }

  function normalizeState(state) {
    return VALID_STATE_SET.has(state) ? state : 'IDLE';
  }

  function isSessionActive(session) {
    return Boolean(session && ACTIVE_STATE_SET.has(session.state));
  }

  function appendLog(session, level, message) {
    if (!session || typeof session !== 'object') return session;
    if (!Array.isArray(session.logs)) {
      session.logs = [];
    }
    const entry = {
      ts: Date.now(),
      level: level === 'warn' || level === 'error' ? level : 'info',
      state: normalizeState(session.state),
      message: String(message || '').slice(0, 500)
    };
    session.logs.push(entry);
    if (session.logs.length > MAX_LOGS) {
      session.logs = session.logs.slice(session.logs.length - MAX_LOGS);
    }
    return session;
  }

  function createSession(tabId, mode, url) {
    const now = Date.now();
    const normalizedTabId = typeof tabId === 'number' ? tabId : Number(tabId);
    const session = {
      parentTabId: Number.isFinite(normalizedTabId) ? normalizedTabId : 0,
      childTabId: null,
      state: 'INSPECTING',
      mode: normalizeMode(mode),
      currentUrl: typeof url === 'string' ? url : '',
      currentItemType: 'unknown',
      startedAt: now,
      itemEnteredAt: now,
      apiCallsUsed: 0,
      retriesUsedByUrl: {},
      lastError: null,
      updatedAt: now,
      logs: []
    };
    appendLog(session, 'info', `Autopilot session started in ${session.mode} mode.`);
    return session;
  }

  async function getAllSessions() {
    if (!hasChromeStorage()) {
      return { ...memorySessionsFallback };
    }
    const data = await chrome.storage.local.get(STORAGE_KEY);
    const map = data && data[STORAGE_KEY] && typeof data[STORAGE_KEY] === 'object'
      ? data[STORAGE_KEY]
      : {};
    return { ...map };
  }

  async function writeAllSessions(map) {
    const cleanMap = map && typeof map === 'object' ? map : {};
    if (!hasChromeStorage()) {
      memorySessionsFallback = { ...cleanMap };
      return;
    }
    await chrome.storage.local.set({ [STORAGE_KEY]: cleanMap });
  }

  async function getSession(tabId) {
    const key = String(tabId);
    const all = await getAllSessions();
    return all[key] || null;
  }

  async function saveSession(session) {
    if (!session || session.parentTabId === undefined || session.parentTabId === null) {
      throw new Error('Cannot save session without parentTabId.');
    }
    const key = String(session.parentTabId);
    const all = await getAllSessions();
    const copy = {
      ...session,
      state: normalizeState(session.state),
      mode: normalizeMode(session.mode),
      retriesUsedByUrl: session.retriesUsedByUrl && typeof session.retriesUsedByUrl === 'object'
        ? { ...session.retriesUsedByUrl }
        : {},
      logs: Array.isArray(session.logs) ? session.logs.slice(-MAX_LOGS) : [],
      updatedAt: Date.now()
    };
    all[key] = copy;
    await writeAllSessions(all);
    return copy;
  }

  async function deleteSession(tabId) {
    const key = String(tabId);
    const all = await getAllSessions();
    if (!Object.prototype.hasOwnProperty.call(all, key)) {
      return false;
    }
    delete all[key];
    await writeAllSessions(all);
    return true;
  }

  function hasAnswerPayload(item) {
    if (!item || typeof item !== 'object') return false;
    if (item.answered === false) return false;

    const payloadKeys = [
      'selectedIndices',
      'fieldValues',
      'dropdownSelections',
      'orderedIndices',
      'mathAnswer',
      'draftText',
      'codeText'
    ];
    const hasAnyPayloadKey = payloadKeys.some((k) => Object.prototype.hasOwnProperty.call(item, k));
    if (!hasAnyPayloadKey) {
      return true;
    }

    if (Array.isArray(item.selectedIndices) && item.selectedIndices.length > 0) return true;
    if (Array.isArray(item.fieldValues) && item.fieldValues.some((f) => f && String(f.value || '').trim() !== '')) {
      return true;
    }
    if (Array.isArray(item.dropdownSelections) && item.dropdownSelections.length > 0) return true;
    if (Array.isArray(item.orderedIndices) && item.orderedIndices.length > 0) return true;
    if (typeof item.mathAnswer === 'string' && item.mathAnswer.trim() !== '') return true;
    if (typeof item.draftText === 'string' && item.draftText.trim() !== '') return true;
    if (typeof item.codeText === 'string' && item.codeText.trim() !== '') return true;
    return false;
  }

  function evaluateConfidenceGate(answers, totalQuestions, settings) {
    const total = Number.isInteger(totalQuestions) && totalQuestions > 0 ? totalQuestions : 0;
    if (total === 0) {
      return {
        pass: false,
        answeredCount: 0,
        avgConfidence: 0,
        reason: 'No questions found for confidence evaluation.'
      };
    }

    const thresholdRaw = settings && typeof settings.minConfidenceToSubmit === 'number'
      ? settings.minConfidenceToSubmit
      : 0.85;
    const threshold = Math.min(1, Math.max(0.5, Number.isFinite(thresholdRaw) ? thresholdRaw : 0.85));

    const list = Array.isArray(answers) ? answers : [];
    const seenIndices = new Set();
    const answeredItems = [];
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!item || typeof item !== 'object') continue;
      const idxKey = typeof item.questionIndex === 'number' ? item.questionIndex : `pos_${i}`;
      if (seenIndices.has(idxKey)) continue;
      if (!hasAnswerPayload(item)) continue;
      seenIndices.add(idxKey);
      answeredItems.push(item);
    }

    const answeredCount = answeredItems.length;
    const validScores = [];

    for (const item of answeredItems) {
      if (item.confidence !== null && item.confidence !== undefined && typeof item.confidence === 'number' && Number.isFinite(item.confidence)) {
        const clamped = Math.min(1, Math.max(0, item.confidence));
        validScores.push(clamped);
      }
    }

    const avgConfidence = validScores.length > 0
      ? Math.round((validScores.reduce((sum, v) => sum + v, 0) / validScores.length) * 10000) / 10000
      : null;

    if (answeredCount < total) {
      return {
        pass: false,
        answeredCount,
        avgConfidence: avgConfidence === null ? 0 : avgConfidence,
        reason: `Only ${answeredCount}/${total} questions answered.`
      };
    }

    const lowScore = validScores.find((v) => v < threshold);
    if (lowScore !== undefined) {
      return {
        pass: false,
        answeredCount,
        avgConfidence,
        reason: `Confidence ${lowScore.toFixed(2)} (avg ${avgConfidence.toFixed(2)}) is below threshold ${threshold.toFixed(2)}.`
      };
    }

    if (validScores.length === 0) {
      return {
        pass: true,
        answeredCount,
        avgConfidence: null,
        reason: 'All questions answered (optional confidence score omitted).'
      };
    }

    return {
      pass: true,
      answeredCount,
      avgConfidence,
      reason: `Confidence gate passed (${avgConfidence.toFixed(2)} >= ${threshold.toFixed(2)}).`
    };
  }

  function getRemainingDwellMs(session, settings, now = Date.now()) {
    const rawSec = settings && typeof settings.minQuizDwellSec === 'number'
      ? settings.minQuizDwellSec
      : 25;
    const dwellSec = Math.min(180, Math.max(0, Number.isFinite(rawSec) ? Math.round(rawSec) : 25));
    const requiredMs = dwellSec * 1000;
    if (requiredMs === 0) return 0;

    const enteredAt = session && Number.isFinite(session.itemEnteredAt)
      ? session.itemEnteredAt
      : (session && Number.isFinite(session.startedAt) ? session.startedAt : now);
    const elapsedMs = Math.max(0, now - enteredAt);
    return Math.max(0, requiredMs - elapsedMs);
  }

  async function recordApiCall(tabId, count = 1, maxBudget) {
    const session = await getSession(tabId);
    if (!session) {
      return { ok: false, apiCallsUsed: 0, budgetExceeded: false, error: 'Session not found.' };
    }

    const delta = Number.isFinite(count) && count > 0 ? Math.round(count) : 0;
    const nextUsed = (Number.isFinite(session.apiCallsUsed) ? session.apiCallsUsed : 0) + delta;
    session.apiCallsUsed = nextUsed;

    const budget = Number.isFinite(maxBudget) && maxBudget > 0 ? maxBudget : null;
    const budgetExceeded = budget !== null && nextUsed > budget;

    if (budgetExceeded) {
      session.state = 'PAUSED';
      session.lastError = `API call budget exceeded (${nextUsed}/${budget}).`;
      appendLog(session, 'warn', session.lastError);
    }

    await saveSession(session);
    return {
      ok: !budgetExceeded,
      apiCallsUsed: nextUsed,
      budgetExceeded
    };
  }

  function transitionStep(session, report = {}, settings = {}) {
    if (!session || typeof session !== 'object') {
      throw new Error('transitionStep requires a valid session object.');
    }

    const now = Date.now();
    const next = {
      ...session,
      state: normalizeState(session.state),
      mode: normalizeMode(settings.autopilotMode || session.mode),
      retriesUsedByUrl: session.retriesUsedByUrl && typeof session.retriesUsedByUrl === 'object'
        ? { ...session.retriesUsedByUrl }
        : {},
      logs: Array.isArray(session.logs) ? session.logs.slice(-MAX_LOGS) : [],
      updatedAt: now
    };

    const incomingUrl = typeof report.url === 'string' ? report.url : '';
    if (incomingUrl && incomingUrl !== next.currentUrl) {
      next.currentUrl = incomingUrl;
      next.itemEnteredAt = now;
    }

    if (typeof report.itemType === 'string' && report.itemType) {
      next.currentItemType = report.itemType;
    }

    const event = typeof report.event === 'string' ? report.event : '';
    const itemType = next.currentItemType || 'unsupported';

    if (event === 'END_OF_COURSE') {
      next.state = 'COMPLETED';
      next.lastError = null;
      appendLog(next, 'info', 'Reached end of module/course.');
      return { session: next, nextAction: 'STOP' };
    }

    if (next.state === 'PAUSED') {
      return { session: next, nextAction: 'PAUSE' };
    }

    if (next.state === 'COMPLETED') {
      return { session: next, nextAction: 'STOP' };
    }

    if (event === 'ERROR' || report.error) {
      next.state = 'PAUSED';
      next.lastError = String(report.error || 'Autopilot encountered an error.');
      appendLog(next, 'error', next.lastError);
      return { session: next, nextAction: 'PAUSE' };
    }

    const maxBudget = Number.isFinite(settings.maxApiCallsPerRun) && settings.maxApiCallsPerRun > 0
      ? settings.maxApiCallsPerRun
      : 60;
    if (next.apiCallsUsed >= maxBudget && (itemType === 'quiz_or_assignment' || event === 'QUIZ_ATTEMPT')) {
      next.state = 'PAUSED';
      next.lastError = `API call budget limit reached (${next.apiCallsUsed}/${maxBudget}).`;
      appendLog(next, 'warn', next.lastError);
      return { session: next, nextAction: 'PAUSE' };
    }

    if (report.isCompleted === true || event === 'ITEM_COMPLETED') {
      next.state = 'ADVANCING';
      next.lastError = null;
      appendLog(next, 'info', `Item (${itemType}) completed; advancing.`);
      return { session: next, nextAction: 'ADVANCE_NEXT' };
    }

    if (itemType === 'video' || itemType === 'audio' || itemType === 'reading' || itemType === 'ungraded_plugin') {
      next.state = 'SOLVING';
      appendLog(next, 'info', `Executing Tier 1 completion for ${itemType}.`);
      return { session: next, nextAction: 'COMPLETE_ITEM' };
    }

    if (itemType === 'external_app' || itemType === 'peer_assignment' || itemType === 'code_lab' || itemType === 'unsupported') {
      if (settings.pauseOnAssignments || itemType === 'external_app') {
        next.state = 'PAUSED';
        next.lastError = report.reason || `Manual review required for ${itemType}.`;
        appendLog(next, 'warn', next.lastError);
        return { session: next, nextAction: 'PAUSE' };
      }
      next.state = 'ADVANCING';
      appendLog(next, 'info', `Skipping ${itemType}; advancing.`);
      return { session: next, nextAction: 'ADVANCE_NEXT' };
    }

    if (itemType === 'quiz_or_assignment') {
      if (next.mode !== 'full_autopilot') {
        if (settings.pauseOnAssignments) {
          next.state = 'PAUSED';
          next.lastError = 'Co-Pilot mode paused on quiz/assignment.';
          appendLog(next, 'info', next.lastError);
          return { session: next, nextAction: 'PAUSE' };
        }
        next.state = 'ADVANCING';
        appendLog(next, 'info', 'Co-Pilot mode skipping quiz/assignment.');
        return { session: next, nextAction: 'ADVANCE_NEXT' };
      }

      if (event === 'QUIZ_RESULT') {
        next.state = 'POST_RESULT';
        if (report.quizPassed === true) {
          next.state = 'ADVANCING';
          next.lastError = null;
          appendLog(next, 'info', 'Quiz passed; advancing to next item.');
          return { session: next, nextAction: 'ADVANCE_NEXT' };
        }

        const urlKey = incomingUrl || next.currentUrl || 'unknown';
        const retriesUsed = next.retriesUsedByUrl[urlKey] || 0;
        const maxRetries = Number.isFinite(settings.maxRetriesPerQuiz)
          ? Math.min(3, Math.max(0, Math.round(settings.maxRetriesPerQuiz)))
          : 1;

        if (report.canRetry !== false && retriesUsed < maxRetries) {
          next.retriesUsedByUrl[urlKey] = retriesUsed + 1;
          next.state = 'ENTERING_ITEM';
          next.itemEnteredAt = now;
          appendLog(next, 'warn', `Quiz not passed; starting retry ${retriesUsed + 1}/${maxRetries}.`);
          return { session: next, nextAction: 'CHECK_RESULT_OR_RETRY' };
        }

        next.state = 'PAUSED';
        next.lastError = 'Quiz did not pass and no retries remain.';
        appendLog(next, 'warn', next.lastError);
        return { session: next, nextAction: 'PAUSE' };
      }

      if (event === 'QUIZ_SOLVED') {
        next.state = 'VERIFYING';
        if (settings.autoSubmitQuizzes !== true) {
          next.state = 'PAUSED';
          next.lastError = 'Autopilot paused: autoSubmitQuizzes is disabled.';
          appendLog(next, 'info', next.lastError);
          return { session: next, nextAction: 'PAUSE' };
        }

        const skippedCount = Number(report.skipped || 0);
        const draftCount = Number(report.draftCount || 0);
        if (skippedCount > 0 || draftCount > 0) {
          next.state = 'PAUSED';
          next.lastError = 'Autopilot paused: manual review required for unfilled/draft items.';
          appendLog(next, 'warn', next.lastError);
          return { session: next, nextAction: 'PAUSE' };
        }

        const gate = evaluateConfidenceGate(report.answers, report.totalQuestions, settings);
        if (!gate.pass) {
          next.state = 'PAUSED';
          next.lastError = gate.reason;
          appendLog(next, 'warn', `Confidence gate blocked submit: ${gate.reason}`);
          return { session: next, nextAction: 'PAUSE' };
        }

        next.state = 'SUBMITTING';
        next.lastError = null;
        appendLog(next, 'info', `${gate.reason} Proceeding to dwell & submit.`);
        return { session: next, nextAction: 'WAIT_DWELL_AND_SUBMIT' };
      }

      if (event === 'QUIZ_SUBMITTED') {
        next.state = 'POST_RESULT';
        appendLog(next, 'info', 'Quiz submitted; awaiting results.');
        return { session: next, nextAction: 'CHECK_RESULT_OR_RETRY' };
      }

      if (event === 'QUIZ_ATTEMPT' || report.hasQuizQuestions === true) {
        next.state = 'SOLVING';
        if (!next.itemEnteredAt) {
          next.itemEnteredAt = now;
        }
        appendLog(next, 'info', 'Solving quiz attempt questions.');
        return { session: next, nextAction: 'SOLVE_QUIZ' };
      }

      if (event === 'QUIZ_LANDING' || report.hasEntryButton === true) {
        next.state = 'ENTERING_ITEM';
        next.itemEnteredAt = now;
        appendLog(next, 'info', 'Entering quiz attempt from landing page.');
        return { session: next, nextAction: 'ENTER_QUIZ' };
      }

      next.state = 'INSPECTING';
      return { session: next, nextAction: 'SOLVE_QUIZ' };
    }

    next.state = 'PAUSED';
    next.lastError = `Unhandled item type: ${itemType}`;
    appendLog(next, 'warn', next.lastError);
    return { session: next, nextAction: 'PAUSE' };
  }

  const exported = {
    STORAGE_KEY,
    MAX_LOGS,
    VALID_STATES,
    isSessionActive,
    createSession,
    getSession,
    saveSession,
    deleteSession,
    getAllSessions,
    appendLog,
    evaluateConfidenceGate,
    getRemainingDwellMs,
    recordApiCall,
    transitionStep
  };

  root.CQS_BG = root.CQS_BG || {};
  root.CQS_BG.autopilotFsm = exported;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
