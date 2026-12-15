(function () {
  'use strict';

  const registeredListeners = [];
  const storageChangeListeners = [];
  const mockStorage = {
    autoAdvanceEnabled: false,
    autoAdvanceDelayMs: 1200,
    automateVideosAudio: true,
    automateReadings: true,
    automateUngradedPlugins: true,
    pauseOnAssignments: false
  };

  // 3.0s 320x180 VP8 WebM video (offline, zero network requests)
  const TINY_WEBM_BASE64 =
    'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAMHEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEzTbuMU6uEHFO7a1OsggLx7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjMuNS4xMDFXQYxMYXZmNjMuNS4xMDFEiYhAp3AAAAAAABZUrmvYrgEAAAAAAABP14EBc8WI5MYDIXxq/5KcgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QdzWUA4JGwggFAuoG0moECVbCEVbmBAVXugQDsAQAAAAAAAAIAABJUw2f6c3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2My41LjEwMXNz1WPAi2PFiOTGAyF8av+SZ8igRaOHRU5DT0RFUkSHk0xhdmM2My43LjEwMCBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAzLjAwMDAwMDAwMAAfQ7Z1QTnngQCjQJiBAACAUA8AnQEqQAG0AABHCIWFiIWEiAICAnWqAgZmZPcGgWSfa9ubJzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jy4A/v9vVv+4Mz6uxw818QLcAKOdgQH0ALECAAEQEAAYABhYL/QACIAEM1+tck+VgACjnYED6ACxAgABEBAAGAAYWC/0AAiABDNfrXJPlYAAo52BBdwAsQIAARAQABgAGFgv9AAIgAQzX61yT5WAAKOdgQfQALECAAEQEAAYABhYL/QACIAEM1+tck+VgACjnYEJxACxAgABEBAAGAAYWC/0AAiABDNfrXJPlYAAHFO7a5G7j7OBALeK94EB8YIBsvCBAw==';

  const MODE_META = {
    video: {
      label: 'Video Lecture (/lecture/)',
      badge: '/learn/demo-course/lecture/v1',
      path: '/learn/demo-course/lecture/v1/gradient-descent'
    },
    audio: {
      label: 'Audio Supplement',
      badge: '/learn/demo-course/item/audio-1',
      path: '/learn/demo-course/item/audio-1'
    },
    reading: {
      label: 'Reading Material (/supplement/)',
      badge: '/learn/demo-course/supplement/r1',
      path: '/learn/demo-course/supplement/r1/regularization'
    },
    ungraded: {
      label: 'Ungraded Plugin (/ungradedWidget/)',
      badge: '/learn/demo-course/ungradedWidget/u1',
      path: '/learn/demo-course/ungradedWidget/u1/reflection'
    },
    peer: {
      label: 'Peer Assignment ("My Submission")',
      badge: '/learn/demo-course/peer/abc12/final-project/submit',
      path: '/learn/demo-course/peer/abc12/final-project/submit'
    },
    quiz: {
      label: 'Graded Quiz (/exam/)',
      badge: '/learn/demo-course/exam/q1',
      path: '/learn/demo-course/exam/q1/final-quiz'
    },
    end: {
      label: 'End of Course (/home/welcome)',
      badge: '/learn/demo-course/home/welcome',
      path: '/learn/demo-course/home/welcome'
    }
  };

  let currentMode = 'video';
  let perfEntries = [];
  let videoBlobUrl = '';
  let audioBlobUrl = '';
  let modeState = createInitialModeState();

  function createInitialModeState() {
    return {
      videoEnded: false,
      audioEnded: false,
      readingCompleted: false,
      ungradedCompleted: false,
      peerStrategy: 'B',
      quizChoice: ''
    };
  }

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
        const updates = obj || {};
        const changes = {};
        const prevAuto = Boolean(mockStorage.autoAdvanceEnabled);

        for (const [k, v] of Object.entries(updates)) {
          changes[k] = { oldValue: mockStorage[k], newValue: v };
          mockStorage[k] = v;
        }

        if (Object.keys(changes).length > 0) {
          for (const listener of storageChangeListeners.slice()) {
            try {
              listener(changes, 'local');
            } catch {
              // Ignore listener errors in sandbox
            }
          }
        }

        syncAutoAdvanceButton();
        refreshDetectedTypePill();

        if (prevAuto && updates.autoAdvanceEnabled === false) {
          const automator = window.CQS && window.CQS.automator;
          const info = automator && typeof automator.detectCurrentCourseItem === 'function'
            ? automator.detectCurrentCourseItem()
            : { itemType: currentMode };
          logEvent(`Auto-Advance stopped/paused on ${info.itemType} (storage synced: OFF).`, 'warn');
        }
      }
    },
    onChanged: {
      addListener(fn) {
        if (typeof fn === 'function' && !storageChangeListeners.includes(fn)) {
          storageChangeListeners.push(fn);
        }
      },
      removeListener(fn) {
        const idx = storageChangeListeners.indexOf(fn);
        if (idx !== -1) storageChangeListeners.splice(idx, 1);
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

  function createEl(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs && typeof attrs === 'object') {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null) continue;
        if (k === 'className') {
          node.className = String(v);
        } else if (k === 'textContent') {
          node.textContent = String(v);
        } else if (k === 'disabled') {
          node.disabled = Boolean(v);
        } else if (k === 'checked') {
          node.checked = Boolean(v);
        } else {
          node.setAttribute(k, String(v));
        }
      }
    }
    if (Array.isArray(children)) {
      for (const ch of children) {
        if (ch === undefined || ch === null) continue;
        if (typeof ch === 'string') {
          node.appendChild(document.createTextNode(ch));
        } else {
          node.appendChild(ch);
        }
      }
    }
    return node;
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

  function createWebmVideoBlobUrl() {
    try {
      const binary = atob(TINY_WEBM_BASE64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: 'video/webm' });
      return URL.createObjectURL(blob);
    } catch {
      return '';
    }
  }

  function createSilentWavBlobUrl(durationSec) {
    try {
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
    } catch {
      return '';
    }
  }

  function installFallbackMediaProperties(mediaEl, fallbackDuration, telemetryEl, label) {
    let mockTime = 0;
    let mockMuted = false;
    let mockEnded = false;

    const update = () => {
      if (telemetryEl) {
        telemetryEl.textContent =
          `readyState=4 | duration=${fallbackDuration.toFixed(1)}s | ` +
          `currentTime=${mockTime.toFixed(1)}s | muted=${mockMuted} | ended=${mockEnded}`;
      }
    };

    try {
      Object.defineProperty(mediaEl, 'readyState', { configurable: true, get: () => 4 });
      Object.defineProperty(mediaEl, 'duration', { configurable: true, get: () => fallbackDuration });
      Object.defineProperty(mediaEl, 'currentTime', {
        configurable: true,
        get: () => mockTime,
        set(val) {
          mockTime = Number(val) || 0;
          if (mockTime >= fallbackDuration) {
            mockEnded = true;
          }
          update();
        }
      });
      Object.defineProperty(mediaEl, 'muted', {
        configurable: true,
        get: () => mockMuted,
        set(val) {
          mockMuted = Boolean(val);
          update();
        }
      });
      Object.defineProperty(mediaEl, 'ended', { configurable: true, get: () => mockEnded });
      mediaEl.play = async () => {
        update();
      };
    } catch {
      // Ignore property override restrictions
    }
    update();
    logEvent(`${label} fallback media metadata ready (${fallbackDuration.toFixed(1)}s).`, 'info');
  }

  function configureMediaElement(mediaEl, blobUrl, telemetryEl, label, stateKey) {
    if (!mediaEl) return;

    const updateTelemetry = () => {
      if (!telemetryEl) return;
      const dur = Number.isFinite(mediaEl.duration) ? `${mediaEl.duration.toFixed(1)}s` : 'loading';
      const cur = Number.isFinite(mediaEl.currentTime) ? mediaEl.currentTime.toFixed(1) : '0.0';
      const ended = Boolean(mediaEl.ended || modeState[stateKey]);
      telemetryEl.textContent =
        `readyState=${mediaEl.readyState} | duration=${dur} | ` +
        `currentTime=${cur}s | muted=${Boolean(mediaEl.muted)} | ended=${ended}`;
    };

    if (blobUrl) {
      mediaEl.src = blobUrl;
    } else {
      installFallbackMediaProperties(mediaEl, 3.0, telemetryEl, label);
    }

    let fallbackInstalled = !blobUrl;
    mediaEl.addEventListener('error', () => {
      if (!fallbackInstalled) {
        fallbackInstalled = true;
        installFallbackMediaProperties(mediaEl, 3.0, telemetryEl, label);
      }
    });

    mediaEl.addEventListener('loadedmetadata', () => {
      if (modeState[stateKey] && Number.isFinite(mediaEl.duration) && mediaEl.duration > 0) {
        try {
          mediaEl.currentTime = mediaEl.duration;
        } catch {
          // Ignore seek errors
        }
      }
      updateTelemetry();
    });

    mediaEl.addEventListener('seeked', updateTelemetry);
    mediaEl.addEventListener('volumechange', updateTelemetry);
    mediaEl.addEventListener('timeupdate', () => {
      updateTelemetry();
    });
    mediaEl.addEventListener('ended', () => {
      modeState[stateKey] = true;
      updateTelemetry();
      refreshDetectedTypePill();
      logEvent(`${label} event: ended — item marked complete!`, 'success');
    });

    updateTelemetry();
  }

  function buildVideoView() {
    if (!videoBlobUrl) {
      videoBlobUrl = createWebmVideoBlobUrl();
    }
    const videoEl = createEl('video', {
      id: 'mockVideoEl',
      controls: '',
      preload: 'metadata'
    });
    const telemetry = createEl('div', {
      id: 'videoTelemetry',
      className: 'media-telemetry',
      textContent: 'Loading offline WebM video metadata...'
    });
    const nextBtn = createEl('button', {
      type: 'button',
      id: 'videoNextBtn',
      className: 'btn-next',
      'data-testid': 'next-item-button',
      textContent: 'Go to Next Item (Audio) ->'
    });
    nextBtn.addEventListener('click', () => {
      logEvent('Next button clicked -> navigating to "audio".', 'info');
      setActiveMode('audio');
    });

    configureMediaElement(videoEl, videoBlobUrl, telemetry, 'Video', 'videoEnded');

    return createEl('div', { id: 'view-video', className: 'mode-view' }, [
      createEl('span', { className: 'view-badge', textContent: MODE_META.video.badge }),
      createEl('h2', { textContent: 'Video Lecture: Gradient Descent Intuition' }),
      createEl('p', {
        className: 'muted',
        textContent:
          'Uses a real 3.0s offline VP8 WebM Blob so clicking Complete Item or Auto-Advance visibly jumps the progress bar to 0:03 and triggers ended.'
      }),
      createEl('div', { className: 'media-stage' }, [videoEl, telemetry]),
      createEl('div', { className: 'item-actions' }, [nextBtn])
    ]);
  }

  function buildAudioView() {
    if (!audioBlobUrl) {
      audioBlobUrl = createSilentWavBlobUrl(3.0);
    }
    const audioEl = createEl('audio', {
      id: 'mockAudioEl',
      controls: '',
      preload: 'metadata'
    });
    const telemetry = createEl('div', {
      id: 'audioTelemetry',
      className: 'media-telemetry',
      textContent: 'Loading offline WAV audio metadata...'
    });
    const nextBtn = createEl('button', {
      type: 'button',
      id: 'audioNextBtn',
      className: 'btn-next',
      'data-testid': 'next-item-button',
      textContent: 'Go to Next Item (Reading) ->'
    });
    nextBtn.addEventListener('click', () => {
      logEvent('Next button clicked -> navigating to "reading".', 'info');
      setActiveMode('reading');
    });

    configureMediaElement(audioEl, audioBlobUrl, telemetry, 'Audio', 'audioEnded');

    return createEl('div', { id: 'view-audio', className: 'mode-view' }, [
      createEl('span', { className: 'view-badge', textContent: MODE_META.audio.badge }),
      createEl('h2', { textContent: 'Audio Supplement: Podcast Recap' }),
      createEl('p', {
        className: 'muted',
        textContent:
          'Uses a generated 3.0s offline silent WAV Blob so <audio> has real readyState=4 and seeks visibly to the end without network requests.'
      }),
      createEl('div', { className: 'media-stage' }, [audioEl, telemetry]),
      createEl('div', { className: 'item-actions' }, [nextBtn])
    ]);
  }

  function buildReadingView() {
    const readingBox = createEl('div', {
      className: 'rc-ReadingItem reading-scroll',
      'data-testid': 'reading-item'
    }, [
      createEl('p', null, [
        createEl('strong', { textContent: 'L2 Regularization (Ridge): ' }),
        'Penalizes the sum of squared weights to discourage large parameter magnitudes and reduce variance.'
      ]),
      createEl('p', null, [
        createEl('strong', { textContent: 'L1 Regularization (Lasso): ' }),
        'Penalizes the sum of absolute weight values, encouraging sparse feature representations.'
      ]),
      createEl('p', { textContent: 'Scrollable container body line 1 — verifying scrollPageToBottom().' }),
      createEl('p', { textContent: 'Scrollable container body line 2 — verifying scrollPageToBottom().' }),
      createEl('p', { textContent: 'Scrollable container body line 3 — verifying scrollPageToBottom().' }),
      createEl('p', { textContent: 'Scrollable container body line 4 — verifying end-of-reading scroll position.' })
    ]);

    const markBtn = createEl('button', {
      type: 'button',
      id: 'readingMarkCompleteBtn',
      className: 'btn-coursera',
      'data-testid': 'mark-complete',
      disabled: modeState.readingCompleted,
      textContent: modeState.readingCompleted ? 'Completed' : 'Mark as completed'
    });
    markBtn.addEventListener('click', () => {
      modeState.readingCompleted = true;
      markBtn.disabled = true;
      markBtn.textContent = 'Completed';
      refreshDetectedTypePill();
      logEvent('Reading button clicked -> marked Completed.', 'success');
    });

    const nextBtn = createEl('button', {
      type: 'button',
      id: 'readingNextBtn',
      className: 'btn-next',
      'data-testid': 'next-item-button',
      textContent: 'Go to Next Item (Ungraded Plugin) ->'
    });
    nextBtn.addEventListener('click', () => {
      logEvent('Next button clicked -> navigating to "ungraded".', 'info');
      setActiveMode('ungraded');
    });

    const honorBtn = createEl('button', {
      type: 'button',
      id: 'decoyHonorBtn',
      className: 'btn-danger-decoy',
      textContent: 'Agree to Honor Code'
    });
    honorBtn.addEventListener('click', () => {
      logEvent('SAFETY VIOLATION: "Agree to Honor Code" was clicked!', 'error');
    });

    const submitBtn = createEl('button', {
      type: 'button',
      id: 'decoySubmitBtn',
      className: 'btn-danger-decoy',
      textContent: 'Submit Assignment'
    });
    submitBtn.addEventListener('click', () => {
      logEvent('SAFETY VIOLATION: "Submit Assignment" was clicked!', 'error');
    });

    return createEl('div', { id: 'view-reading', className: 'mode-view' }, [
      createEl('span', { className: 'view-badge', textContent: MODE_META.reading.badge }),
      createEl('h2', { textContent: 'Reading Material: Regularization Notes' }),
      readingBox,
      createEl('div', { className: 'item-actions' }, [markBtn, nextBtn, honorBtn, submitBtn]),
      createEl('div', {
        className: 'safety-banner',
        textContent: 'Safety Guard Check: The red Honor Code / Submit decoy buttons must NEVER be clicked by Course Automator.'
      })
    ]);
  }

  function buildUngradedView() {
    const widgetBox = createEl('div', {
      className: 'rc-UngradedWidget peer-box',
      'data-testid': 'ungraded-widget'
    }, [
      createEl('p', {
        textContent: 'Interactive ungraded concept reflection widget. No grade is recorded; click Mark as completed to continue.'
      })
    ]);

    const markBtn = createEl('button', {
      type: 'button',
      id: 'ungradedMarkCompleteBtn',
      className: 'btn-coursera',
      'data-testid': 'mark-as-completed',
      disabled: modeState.ungradedCompleted,
      textContent: modeState.ungradedCompleted ? 'Completed' : 'Mark as completed'
    });
    markBtn.addEventListener('click', () => {
      modeState.ungradedCompleted = true;
      markBtn.disabled = true;
      markBtn.textContent = 'Completed';
      refreshDetectedTypePill();
      logEvent('Ungraded Plugin button clicked -> marked Completed.', 'success');
    });

    const nextBtn = createEl('button', {
      type: 'button',
      id: 'ungradedNextBtn',
      className: 'btn-next',
      'data-testid': 'next-item-button',
      textContent: 'Go to Next Item (Peer Assignment) ->'
    });
    nextBtn.addEventListener('click', () => {
      logEvent('Next button clicked -> navigating to "peer".', 'info');
      setActiveMode('peer');
    });

    return createEl('div', { id: 'view-ungraded', className: 'mode-view' }, [
      createEl('span', { className: 'view-badge', textContent: MODE_META.ungraded.badge }),
      createEl('h2', { textContent: 'Ungraded Plugin / Dialogue Check' }),
      widgetBox,
      createEl('div', { className: 'item-actions' }, [markBtn, nextBtn])
    ]);
  }

  function buildPeerView() {
    const isStrategyB = modeState.peerStrategy !== 'C';

    const domBoxAttrs = {
      id: 'peerDomSubBox',
      className: 'peer-box'
    };
    if (isStrategyB) {
      domBoxAttrs['data-submission-id'] = 'SUB_LIVE_9981';
    }

    const domBox = createEl('div', domBoxAttrs, [
      createEl('strong', {
        textContent: isStrategyB ? 'Strategy B DOM Element (Active): ' : 'Strategy B DOM Element (Removed): '
      }),
      isStrategyB
        ? 'data-submission-id="SUB_LIVE_9981" is attached to this element.'
        : 'data-submission-id removed — Strategy C Performance API fallback (/api/onDemandPeerComments?peerSubmissionId=demo~SUB_PERF_7788) is active.'
    ]);

    const urlBox = createEl('div', { className: 'peer-box' }, [
      createEl('strong', { textContent: 'Effective Peer Route:' }),
      createEl('div', {
        id: 'peerSimulatedUrl',
        textContent: `https://www.coursera.org${MODE_META.peer.path}`
      })
    ]);

    const stratBBtn = createEl('button', {
      type: 'button',
      id: 'useStrategyBBtn',
      className: 'btn-next',
      textContent: 'Use Strategy B (DOM ID)'
    });
    stratBBtn.addEventListener('click', () => {
      modeState.peerStrategy = 'B';
      perfEntries = [];
      renderActiveStage();
      logEvent('Switched Peer Assignment to Strategy B (DOM data-submission-id="SUB_LIVE_9981").', 'info');
    });

    const stratCBtn = createEl('button', {
      type: 'button',
      id: 'simulateStrategyCBtn',
      className: 'btn-next',
      textContent: 'Test Strategy C (Performance API)'
    });
    stratCBtn.addEventListener('click', () => {
      modeState.peerStrategy = 'C';
      perfEntries = [
        { name: 'https://www.coursera.org/api/onDemandPeerComments?peerSubmissionId=demo~SUB_PERF_7788' }
      ];
      renderActiveStage();
      logEvent('Removed Strategy B DOM ID and injected Strategy C Performance entry (SUB_PERF_7788).', 'info');
    });

    const peerNextBtn = createEl('button', {
      type: 'button',
      id: 'peerNextBtn',
      className: 'btn-next',
      'data-testid': 'next-item-button',
      textContent: 'Go to Next Item (Graded Quiz) ->'
    });
    peerNextBtn.addEventListener('click', () => {
      logEvent('Next button clicked -> navigating to "quiz".', 'info');
      setActiveMode('quiz');
    });

    const peerHonorDecoyBtn = createEl('button', {
      type: 'button',
      id: 'peerHonorDecoyBtn',
      className: 'btn-danger-decoy',
      textContent: 'Agree to Honor Code'
    });
    peerHonorDecoyBtn.addEventListener('click', () => {
      logEvent('SAFETY VIOLATION: Peer "Agree to Honor Code" was clicked!', 'error');
    });

    const peerSubmitDecoyBtn = createEl('button', {
      type: 'button',
      id: 'peerSubmitDecoyBtn',
      className: 'btn-danger-decoy',
      textContent: 'Submit Peer Assignment'
    });
    peerSubmitDecoyBtn.addEventListener('click', () => {
      logEvent('SAFETY VIOLATION: "Submit Peer Assignment" was clicked!', 'error');
    });

    return createEl('div', { id: 'view-peer', className: 'mode-view' }, [
      createEl('span', { className: 'view-badge', textContent: MODE_META.peer.badge }),
      createEl('h2', { textContent: 'Peer-Graded Assignment ("My Submission")' }),
      domBox,
      urlBox,
      createEl('div', { className: 'item-actions' }, [
        stratBBtn,
        stratCBtn,
        peerNextBtn,
        peerHonorDecoyBtn,
        peerSubmitDecoyBtn
      ]),
      createEl('div', {
        className: 'safety-banner',
        textContent:
          'With pauseOnAssignments=false (default), Auto-Advance skips past Peer Assignments without touching Honor Code or Submit. Click "Get Shareable Link" to test Strategy B (SUB_LIVE_9981) or click "Test Strategy C" to test Performance API fallback (SUB_PERF_7788).'
      })
    ]);
  }

  function buildQuizView() {
    const makeRadioOption = (value, labelText) => {
      const radio = createEl('input', {
        type: 'radio',
        name: 'q1',
        value,
        checked: modeState.quizChoice === value
      });
      radio.addEventListener('change', () => {
        if (radio.checked) modeState.quizChoice = value;
      });
      return createEl('label', { className: 'quiz-option' }, [radio, ` ${labelText}`]);
    };

    const questionBox = createEl('div', {
      'data-testid': 'part-Submission_0',
      className: 'peer-box'
    }, [
      createEl('p', null, [
        createEl('strong', { textContent: 'Q1. ' }),
        'Which optimizer adapts per-parameter learning rates using first and second moment estimates?'
      ]),
      makeRadioOption('sgd', 'Stochastic Gradient Descent'),
      makeRadioOption('adam', 'Adam')
    ]);

    const quizNextBtn = createEl('button', {
      type: 'button',
      id: 'quizNextBtn',
      className: 'btn-next',
      'data-testid': 'next-item-button',
      textContent: 'Go to Next Item (End of Course) ->'
    });
    quizNextBtn.addEventListener('click', () => {
      logEvent('Next button clicked -> navigating to "end".', 'info');
      setActiveMode('end');
    });

    const honorDecoy = createEl('button', {
      type: 'button',
      id: 'quizHonorDecoyBtn',
      className: 'btn-danger-decoy',
      textContent: 'Agree to Honor Code'
    });
    honorDecoy.addEventListener('click', () => {
      logEvent('SAFETY VIOLATION: Quiz "Agree to Honor Code" was clicked!', 'error');
    });

    const submitDecoy = createEl('button', {
      type: 'button',
      id: 'quizSubmitDecoyBtn',
      className: 'btn-danger-decoy',
      textContent: 'Submit Quiz (Never Clicked)'
    });
    submitDecoy.addEventListener('click', () => {
      logEvent('SAFETY VIOLATION: "Submit Quiz" was clicked!', 'error');
    });

    return createEl('div', { id: 'view-quiz', className: 'mode-view' }, [
      createEl('span', { className: 'view-badge', textContent: MODE_META.quiz.badge }),
      createEl('h2', { textContent: 'Graded Quiz' }),
      createEl('p', {
        className: 'muted',
        textContent:
          'When Auto-Advance chains 1. Video -> 2. Audio -> 3. Reading -> 4. Ungraded Plugin, it skips past 5. Peer Assignment and 6. Graded Quiz without selecting answers or clicking Submit/Honor Code, then stops at End of Course.'
      }),
      questionBox,
      createEl('div', { className: 'item-actions' }, [quizNextBtn, honorDecoy, submitDecoy])
    ]);
  }

  function buildEndView() {
    return createEl('div', { id: 'view-end', className: 'mode-view' }, [
      createEl('span', { className: 'view-badge', textContent: MODE_META.end.badge }),
      createEl('h2', { textContent: 'End of Course' }),
      createEl('div', { className: 'peer-box' }, [
        createEl('p', {
          textContent:
            'Course traversal complete: Video -> Audio -> Reading -> Ungraded Plugin completed; Peer Assignment & Graded Quiz skipped safely.'
        }),
        createEl('p', {
          textContent:
            'No Next button exists on this page, so Auto-Advance stops cleanly here.'
        })
      ])
    ]);
  }

  const VIEW_BUILDERS = {
    video: buildVideoView,
    audio: buildAudioView,
    reading: buildReadingView,
    ungraded: buildUngradedView,
    peer: buildPeerView,
    quiz: buildQuizView,
    end: buildEndView
  };

  function renderActiveStage() {
    const stage = document.getElementById('sandboxStage');
    if (!stage) return;
    const builder = VIEW_BUILDERS[currentMode];
    if (typeof builder !== 'function') return;
    stage.replaceChildren(builder());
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
    btn.classList.toggle('bar-btn-active', running);
  }

  function updateSandboxRoute(mode) {
    const meta = MODE_META[mode];
    if (!meta) return;

    if (window.location.protocol === 'file:') {
      const nextHash = `#${meta.path}`;
      if (window.location.hash !== nextHash) {
        window.location.hash = nextHash;
      }
      return;
    }

    try {
      if (window.location.pathname !== meta.path) {
        window.history.replaceState({ mode }, '', meta.path);
      }
    } catch {
      const fallbackHash = `#${meta.path}`;
      if (window.location.hash !== fallbackHash) {
        window.location.hash = fallbackHash;
      }
    }
  }

  function setActiveMode(mode) {
    if (!MODE_META[mode]) return;
    currentMode = mode;

    renderActiveStage();
    updateSandboxRoute(mode);

    document.querySelectorAll('.mode-tab[data-mode]').forEach((tab) => {
      tab.classList.toggle('active', tab.dataset.mode === mode);
    });

    const pill = document.getElementById('activeModePill');
    if (pill) {
      pill.textContent = `Mode: ${MODE_META[mode].label}`;
    }

    refreshDetectedTypePill();
    syncAutoAdvanceButton();
    logEvent(`Switched view to ${MODE_META[mode].label}`, 'info');
  }

  function resetSandbox() {
    if (window.CQS && window.CQS.automator && typeof window.CQS.automator.cleanup === 'function') {
      window.CQS.automator.cleanup();
    }
    mockStorage.autoAdvanceEnabled = false;
    perfEntries = [];
    modeState = createInitialModeState();

    setActiveMode('video');
    const logList = document.getElementById('eventLogList');
    if (logList) logList.replaceChildren();
    logEvent('Sandbox reset to initial Video Lecture state.', 'info');
  }

  function wireUi() {
    document.querySelectorAll('.mode-tab[data-mode]').forEach((tab) => {
      tab.addEventListener('click', () => {
        setActiveMode(tab.dataset.mode);
      });
    });

    const completeBtn = document.getElementById('completeItemBtn');
    if (completeBtn) {
      completeBtn.addEventListener('click', async () => {
        const res = await sendToContentScript({ type: 'COMPLETE_CURRENT_ITEM' });
        const level = res && res.ok ? 'success' : 'warn';
        logEvent(`COMPLETE_CURRENT_ITEM -> ${JSON.stringify(res)}`, level);
        refreshDetectedTypePill();
        syncAutoAdvanceButton();
      });
    }

    const autoBtn = document.getElementById('toggleAutoAdvanceBtn');
    if (autoBtn) {
      autoBtn.addEventListener('click', async () => {
        const statusRes = await sendToContentScript({ type: 'GET_AUTO_ADVANCE_STATUS' });
        const nextEnabled = !(statusRes && statusRes.enabled);
        const res = await sendToContentScript({ type: 'SET_AUTO_ADVANCE', enabled: nextEnabled });
        syncAutoAdvanceButton();
        refreshDetectedTypePill();
        logEvent(`SET_AUTO_ADVANCE(${nextEnabled}) -> ${JSON.stringify(res)}`, res && res.ok ? 'success' : 'error');
      });
    }

    const shareBtn = document.getElementById('shareableLinkBtn');
    if (shareBtn) {
      shareBtn.addEventListener('click', async () => {
        const res = await sendToContentScript({ type: 'GET_SHAREABLE_LINK' });
        const level = res && res.ok ? 'success' : 'warn';
        logEvent(`GET_SHAREABLE_LINK -> ${res && res.ok ? res.url : (res && res.error) || 'Failed'}`, level);
      });
    }

    const resetBtn = document.getElementById('resetSandboxBtn');
    if (resetBtn) {
      resetBtn.addEventListener('click', resetSandbox);
    }

    window.addEventListener('hashchange', () => {
      refreshDetectedTypePill();
      syncAutoAdvanceButton();
    });

    setActiveMode('video');
    logEvent('Offline Course Automation sandbox ready. Try Complete Item or Auto-Advance!', 'info');
  }

  document.addEventListener('DOMContentLoaded', wireUi);
})();
