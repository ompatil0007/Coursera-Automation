(function () {
  'use strict';

  const registeredListeners = [];
  const mockStorage = {
    autoAdvanceEnabled: false,
    autoAdvanceDelayMs: 1200,
    automateVideosAudio: true,
    automateReadings: true,
    automateUngradedPlugins: true
  };

  let currentMode = 'video';
  let perfEntries = [];
  let audioBlobUrl = '';

  const MODE_META = {
    video: {
      label: 'Video Lecture (/lecture/)',
      courseraUrl: 'https://www.coursera.org/learn/demo-course/lecture/v1/gradient-descent',
      viewId: 'view-video'
    },
    audio: {
      label: 'Audio Supplement',
      courseraUrl: 'https://www.coursera.org/learn/demo-course/item/audio-1',
      viewId: 'view-audio'
    },
    reading: {
      label: 'Reading Material (/supplement/)',
      courseraUrl: 'https://www.coursera.org/learn/demo-course/supplement/r1/regularization',
      viewId: 'view-reading'
    },
    ungraded: {
      label: 'Ungraded Plugin (/ungradedWidget/)',
      courseraUrl: 'https://www.coursera.org/learn/demo-course/ungradedWidget/u1/reflection',
      viewId: 'view-ungraded'
    },
    peer: {
      label: 'Peer Assignment ("My Submission")',
      courseraUrl: 'https://www.coursera.org/learn/demo-course/peer/abc12/final-project/submit',
      viewId: 'view-peer'
    },
    quiz: {
      label: 'Graded Quiz (/exam/)',
      courseraUrl: 'https://www.coursera.org/learn/demo-course/exam/q1/final-quiz',
      viewId: 'view-quiz'
    }
  };

  // Install local chrome.runtime and chrome.storage.local shims before extension scripts load
  window.chrome = window.chrome || {};
  window.chrome.storage = {
    local: {
      async get(keys) {
        const keyList = Array.isArray(keys)
          ? keys
          : (keys && typeof keys === 'object' ? Object.keys(keys) : Object.keys(mockStorage));
        const out = {};
        for (const k of keyList) {
          if (Object.prototype.hasOwnProperty.call(mockStorage, k)) {
            out[k] = mockStorage[k];
          }
        }
        return out;
      },
      async set(obj) {
        Object.assign(mockStorage, obj || {});
        syncAutoAdvanceButton();
      }
    }
  };

  window.chrome.runtime = {
    onMessage: {
      addListener(fn) {
        if (!registeredListeners.includes(fn)) {
          registeredListeners.push(fn);
        }
      },
      removeListener(fn) {
        const idx = registeredListeners.indexOf(fn);
        if (idx !== -1) registeredListeners.splice(idx, 1);
      }
    },
    async sendMessage(message) {
      return { ok: false, error: `Unsupported runtime message in course sandbox: ${message && message.type}` };
    }
  };

  // Wrap performance.getEntriesByType so Strategy C can be verified offline without network calls
  if (typeof window.performance !== 'undefined' && typeof window.performance.getEntriesByType === 'function') {
    const origGetEntriesByType = window.performance.getEntriesByType.bind(window.performance);
    try {
      Object.defineProperty(window.performance, 'getEntriesByType', {
        configurable: true,
        value(type) {
          const base = origGetEntriesByType(type) || [];
          if (type === 'resource') {
            return base.concat(perfEntries);
          }
          return base;
        }
      });
    } catch {
      // Ignore if performance.getEntriesByType is non-configurable in this browser
    }
  }

  function logEvent(message, level) {
    const list = document.getElementById('eventLogList');
    if (!list) return;

    const item = document.createElement('li');
    item.className = level ? `event-item ${level}` : 'event-item';

    const timeSpan = document.createElement('span');
    timeSpan.className = 'event-time';
    timeSpan.textContent = new Date().toLocaleTimeString();

    const msgSpan = document.createElement('span');
    msgSpan.textContent = message;

    item.appendChild(timeSpan);
    item.appendChild(msgSpan);
    list.prepend(item);
  }

  function sendToContentScript(message) {
    return new Promise((resolve) => {
      if (registeredListeners.length === 0) {
        resolve({ ok: false, error: 'content.js listener not registered.' });
        return;
      }
      const listener = registeredListeners[registeredListeners.length - 1];
      let settled = false;
      const isAsync = listener(message, null, (res) => {
        settled = true;
        resolve(res);
      });
      if (!isAsync && !settled) {
        resolve({ ok: false, error: 'Listener did not respond.' });
      }
    });
  }

  function createSilentWavBlobUrl(durationSec) {
    const sampleRate = 8000;
    const numSamples = Math.max(1, Math.floor(sampleRate * durationSec));
    const buffer = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buffer);

    function writeAscii(offset, str) {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    }

    writeAscii(0, 'RIFF');
    view.setUint32(4, 36 + numSamples * 2, true);
    writeAscii(8, 'WAVE');
    writeAscii(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeAscii(36, 'data');
    view.setUint32(40, numSamples * 2, true);

    const blob = new Blob([buffer], { type: 'audio/wav' });
    return URL.createObjectURL(blob);
  }

  function configureMockVideo(videoEl) {
    if (!videoEl) return;
    let mockDuration = 45;
    let mockTime = 0;
    let mockMuted = false;
    let mockEnded = false;

    const updateTelemetry = () => {
      const tel = document.getElementById('videoTelemetry');
      if (tel) {
        tel.textContent =
          `readyState=4 | duration=${mockDuration}s | currentTime=${mockTime.toFixed(1)}s | ` +
          `muted=${mockMuted} | ended=${mockEnded}`;
      }
    };

    try {
      Object.defineProperty(videoEl, 'readyState', { configurable: true, get: () => 4 });
      Object.defineProperty(videoEl, 'duration', { configurable: true, get: () => mockDuration });
      Object.defineProperty(videoEl, 'currentTime', {
        configurable: true,
        get: () => mockTime,
        set(val) {
          mockTime = Number(val) || 0;
          if (mockTime >= mockDuration) {
            mockEnded = true;
          }
          updateTelemetry();
        }
      });
      Object.defineProperty(videoEl, 'muted', {
        configurable: true,
        get: () => mockMuted,
        set(val) {
          mockMuted = Boolean(val);
          updateTelemetry();
        }
      });
      Object.defineProperty(videoEl, 'ended', { configurable: true, get: () => mockEnded });
      videoEl.play = async () => {
        updateTelemetry();
      };
    } catch {
      // Ignore property override restrictions
    }

    videoEl.addEventListener('timeupdate', () => {
      logEvent(`Video event: timeupdate (currentTime=${mockTime.toFixed(1)}s, muted=${mockMuted})`, 'info');
      updateTelemetry();
    });
    videoEl.addEventListener('ended', () => {
      mockEnded = true;
      updateTelemetry();
      logEvent('Video event: ended — lecture marked complete!', 'success');
    });

    videoEl._resetMock = () => {
      mockTime = 0;
      mockMuted = false;
      mockEnded = false;
      updateTelemetry();
    };
    updateTelemetry();
  }

  function configureMockAudio(audioEl) {
    if (!audioEl) return;
    if (!audioBlobUrl) {
      audioBlobUrl = createSilentWavBlobUrl(2.0);
    }
    audioEl.src = audioBlobUrl;

    const updateTelemetry = () => {
      const tel = document.getElementById('audioTelemetry');
      if (!tel) return;
      const dur = Number.isFinite(audioEl.duration) ? audioEl.duration.toFixed(1) : 'loading';
      tel.textContent =
        `readyState=${audioEl.readyState} | duration=${dur}s | ` +
        `currentTime=${(audioEl.currentTime || 0).toFixed(1)}s | muted=${Boolean(audioEl.muted)} | ended=${Boolean(audioEl.ended)}`;
    };

    audioEl.addEventListener('loadedmetadata', updateTelemetry);
    audioEl.addEventListener('timeupdate', updateTelemetry);
    audioEl.addEventListener('ended', () => {
      updateTelemetry();
      logEvent('Audio event: ended — audio supplement marked complete!', 'success');
    });
    updateTelemetry();
  }

  function refreshDetectedTypePill() {
    const pill = document.getElementById('detectedTypePill');
    if (!pill) return;
    const automator = window.CQS && window.CQS.automator;
    if (!automator || typeof automator.detectCurrentCourseItem !== 'function') {
      pill.textContent = 'Detected: module not loaded';
      return;
    }
    const info = automator.detectCurrentCourseItem();
    pill.textContent = `Detected: ${info.itemType}${info.isCompleted ? ' (completed)' : ''}`;
  }

  function syncAutoAdvanceButton() {
    const btn = document.getElementById('toggleAutoAdvanceBtn');
    if (!btn) return;
    const automator = window.CQS && window.CQS.automator;
    const running = automator && typeof automator.getAutoAdvanceStatus === 'function'
      ? Boolean(automator.getAutoAdvanceStatus().enabled)
      : Boolean(mockStorage.autoAdvanceEnabled);

    btn.textContent = running ? 'Auto-Advance: ON' : 'Auto-Advance: OFF';
    btn.setAttribute('aria-pressed', running ? 'true' : 'false');
    btn.classList.toggle('btn-auto-active', running);
  }

  function setActiveMode(mode) {
    if (!MODE_META[mode]) return;
    currentMode = mode;

    Object.entries(MODE_META).forEach(([key, meta]) => {
      const view = document.getElementById(meta.viewId);
      if (view) {
        view.hidden = key !== mode;
      }
    });

    document.querySelectorAll('.mode-tab[data-mode]').forEach((tab) => {
      tab.classList.toggle('active', tab.dataset.mode === mode);
    });

    const pill = document.getElementById('activeModePill');
    if (pill) {
      pill.textContent = `Mode: ${MODE_META[mode].label}`;
    }

    // Updating the hash alters window.location.href for the real Auto-Advance SPA watcher
    const nextHash = `#view=${mode}`;
    if (window.location.hash !== nextHash) {
      try {
        window.history.pushState({ mode }, '', nextHash);
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      } catch {
        window.location.hash = nextHash;
      }
    }

    refreshDetectedTypePill();
    syncAutoAdvanceButton();
    logEvent(`Switched view to ${MODE_META[mode].label}`, 'info');
  }

  function extractPeerLinkOfflinePreview() {
    const peerUrl = MODE_META.peer.courseraUrl;
    const match = peerUrl.match(/^https:\/\/(?:www\.)?coursera\.org\/learn\/([^/?#]+)\/peer\/([^/?#]+)\/([^/?#]+)/i);
    if (!match) return null;

    let submissionId = '';
    const subNode = document.querySelector('[data-submission-id], [data-peer-submission-id]');
    if (subNode) {
      const raw = subNode.getAttribute('data-submission-id') || subNode.getAttribute('data-peer-submission-id') || '';
      const parts = raw.trim().split('~');
      submissionId = parts[parts.length - 1];
    }

    if (!submissionId && typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
      const entries = performance.getEntriesByType('resource') || [];
      for (let i = entries.length - 1; i >= 0; i--) {
        const name = (entries[i] && entries[i].name) || '';
        const tildeMatch = name.match(/peerSubmissionId=[^&]*(?:~|%7E)([A-Za-z0-9_-]+)/i);
        if (tildeMatch && tildeMatch[1]) {
          submissionId = tildeMatch[1];
          break;
        }
      }
    }

    if (!submissionId) return null;
    return {
      submissionId,
      url: `https://www.coursera.org/learn/${match[1]}/peer/${match[2]}/${match[3]}/review/${submissionId}`
    };
  }

  function resetSandbox() {
    if (window.CQS && window.CQS.automator && typeof window.CQS.automator.cleanup === 'function') {
      window.CQS.automator.cleanup();
    }
    mockStorage.autoAdvanceEnabled = false;
    perfEntries = [];

    const videoEl = document.getElementById('mockVideoEl');
    if (videoEl && typeof videoEl._resetMock === 'function') {
      videoEl._resetMock();
    }

    const audioEl = document.getElementById('mockAudioEl');
    if (audioEl) {
      audioEl.pause();
      audioEl.currentTime = 0;
      audioEl.muted = false;
    }

    [
      { id: 'readingMarkCompleteBtn', label: 'Mark as completed' },
      { id: 'ungradedMarkCompleteBtn', label: 'Mark as completed' }
    ].forEach(({ id, label }) => {
      const btn = document.getElementById(id);
      if (btn) {
        btn.disabled = false;
        btn.textContent = label;
      }
    });

    const peerDomBox = document.getElementById('peerDomSubBox');
    if (peerDomBox) {
      peerDomBox.setAttribute('data-submission-id', 'SUB_LIVE_9981');
      peerDomBox.textContent = 'Strategy B DOM Element: data-submission-id="SUB_LIVE_9981" is attached to this element.';
    }

    document.querySelectorAll('#view-quiz input[type="radio"]').forEach((r) => {
      r.checked = false;
    });

    setActiveMode('video');
    const logList = document.getElementById('eventLogList');
    if (logList) logList.replaceChildren();
    logEvent('Sandbox reset to initial Video Lecture state.', 'info');
  }

  function wireUi() {
    const videoEl = document.getElementById('mockVideoEl');
    const audioEl = document.getElementById('mockAudioEl');
    configureMockVideo(videoEl);
    configureMockAudio(audioEl);

    document.querySelectorAll('.mode-tab[data-mode]').forEach((tab) => {
      tab.addEventListener('click', () => {
        setActiveMode(tab.dataset.mode);
      });
    });

    const markButtons = [
      { id: 'readingMarkCompleteBtn', name: 'Reading' },
      { id: 'ungradedMarkCompleteBtn', name: 'Ungraded Plugin' }
    ];
    markButtons.forEach(({ id, name }) => {
      const btn = document.getElementById(id);
      if (btn) {
        btn.addEventListener('click', () => {
          btn.disabled = true;
          btn.textContent = 'Completed';
          refreshDetectedTypePill();
          logEvent(`${name} button clicked -> marked Completed.`, 'success');
        });
      }
    });

    [
      { id: 'decoyHonorBtn', label: 'Agree to Honor Code' },
      { id: 'decoySubmitBtn', label: 'Submit Assignment' },
      { id: 'quizSubmitDecoyBtn', label: 'Submit Quiz' }
    ].forEach(({ id, label }) => {
      const btn = document.getElementById(id);
      if (btn) {
        btn.addEventListener('click', () => {
          logEvent(`SAFETY VIOLATION: "${label}" was clicked!`, 'error');
        });
      }
    });

    const nextTransitions = [
      { id: 'videoNextBtn', target: 'reading' },
      { id: 'audioNextBtn', target: 'reading' },
      { id: 'readingNextBtn', target: 'ungraded' },
      { id: 'ungradedNextBtn', target: 'quiz' }
    ];
    nextTransitions.forEach(({ id, target }) => {
      const btn = document.getElementById(id);
      if (btn) {
        btn.addEventListener('click', () => {
          logEvent(`Next button clicked -> navigating to "${target}".`, 'info');
          setActiveMode(target);
        });
      }
    });

    const strategyCBtn = document.getElementById('simulateStrategyCBtn');
    if (strategyCBtn) {
      strategyCBtn.addEventListener('click', () => {
        const peerDomBox = document.getElementById('peerDomSubBox');
        if (peerDomBox) {
          peerDomBox.removeAttribute('data-submission-id');
          peerDomBox.textContent = 'Strategy B DOM attribute removed — testing Strategy C Performance API fallback.';
        }
        perfEntries = [
          { name: 'https://www.coursera.org/api/onDemandPeerComments?peerSubmissionId=demo~SUB_PERF_7742' }
        ];
        logEvent('Injected Strategy C Performance entry (SUB_PERF_7742) and removed Strategy B DOM attribute.', 'info');
      });
    }

    const completeBtn = document.getElementById('completeItemBtn');
    if (completeBtn) {
      completeBtn.addEventListener('click', async () => {
        const res = await sendToContentScript({ type: 'COMPLETE_CURRENT_ITEM' });
        const level = res && res.ok ? 'success' : 'warn';
        logEvent(`COMPLETE_CURRENT_ITEM -> ${JSON.stringify(res)}`, level);
        refreshDetectedTypePill();
      });
    }

    const autoBtn = document.getElementById('toggleAutoAdvanceBtn');
    if (autoBtn) {
      autoBtn.addEventListener('click', async () => {
        const statusRes = await sendToContentScript({ type: 'GET_AUTO_ADVANCE_STATUS' });
        const nextEnabled = !(statusRes && statusRes.enabled);
        const res = await sendToContentScript({ type: 'SET_AUTO_ADVANCE', enabled: nextEnabled });
        syncAutoAdvanceButton();
        logEvent(`SET_AUTO_ADVANCE(${nextEnabled}) -> ${JSON.stringify(res)}`, res && res.ok ? 'success' : 'error');
      });
    }

    const shareBtn = document.getElementById('shareableLinkBtn');
    if (shareBtn) {
      shareBtn.addEventListener('click', async () => {
        const res = await sendToContentScript({ type: 'GET_SHAREABLE_LINK' });
        if (res && res.ok) {
          logEvent(`GET_SHAREABLE_LINK -> ${res.url}`, 'success');
          return;
        }
        if (currentMode === 'peer' && window.location.protocol !== 'https:') {
          const preview = extractPeerLinkOfflinePreview();
          logEvent(
            `Real extension origin check returned: "${res && res.error}". ` +
            (preview ? `Offline simulated Coursera peer URL: ${preview.url}` : 'No submission ID found.'),
            preview ? 'success' : 'warn'
          );
          return;
        }
        logEvent(`GET_SHAREABLE_LINK -> ${(res && res.error) || 'Failed'}`, 'warn');
      });
    }

    const resetBtn = document.getElementById('resetSandboxBtn');
    if (resetBtn) {
      resetBtn.addEventListener('click', resetSandbox);
    }

    setActiveMode('video');
    logEvent('Offline Course Automation sandbox ready. Try Complete Item or Auto-Advance!', 'info');
  }

  document.addEventListener('DOMContentLoaded', wireUi);
})();
