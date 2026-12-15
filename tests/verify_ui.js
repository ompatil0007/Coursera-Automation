'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function collectHtmlIds(html) {
  const ids = new Set();
  const re = /\bid\s*=\s*"([^"]+)"/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    ids.add(m[1]);
  }
  return ids;
}

function collectDataTargets(html) {
  const targets = [];
  const re = /\bdata-target\s*=\s*"([^"]+)"/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    targets.push(m[1]);
  }
  return targets;
}

function collectJsGetElementByIds(js) {
  const ids = [];
  const re = /document\.getElementById\(\s*['"]([^'"]+)['"]\s*\)/g;
  let m;
  while ((m = re.exec(js)) !== null) {
    ids.push(m[1]);
  }
  return ids;
}

function createFakeElement(tagName = 'div') {
  const listeners = new Map();
  const attributes = new Map();
  const children = [];
  const classSet = new Set();
  const el = {
    tagName: tagName.toUpperCase(),
    id: '',
    value: '',
    type: 'text',
    textContent: '',
    disabled: false,
    placeholder: '',
    style: {},
    dataset: {},
    children,
    classList: {
      add(...cls) {
        cls.forEach((c) => classSet.add(c));
      },
      remove(...cls) {
        cls.forEach((c) => classSet.delete(c));
      },
      toggle(c, force) {
        if (force === undefined) {
          if (classSet.has(c)) classSet.delete(c);
          else classSet.add(c);
        } else if (force) {
          classSet.add(c);
        } else {
          classSet.delete(c);
        }
      },
      contains(c) {
        return classSet.has(c);
      }
    },
    set className(v) {
      classSet.clear();
      String(v).split(/\s+/).filter(Boolean).forEach((c) => classSet.add(c));
    },
    get className() {
      return Array.from(classSet).join(' ');
    },
    setAttribute(name, val) {
      attributes.set(name, String(val));
    },
    getAttribute(name) {
      return attributes.has(name) ? attributes.get(name) : null;
    },
    select() {},
    remove() {},
    appendChild(child) {
      children.push(child);
      return child;
    },
    replaceChildren(...nodes) {
      children.length = 0;
      children.push(...nodes);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    async trigger(type) {
      const list = listeners.get(type) || [];
      for (const fn of list) {
        await fn({ target: el });
      }
    }
  };
  return el;
}

async function run() {
  // 1. Verify HTML IDs and data-targets
  const popupHtml = readRepoFile('popup.html');
  const popupJs = readRepoFile('popup.js');
  const optionsHtml = readRepoFile('options.html');
  const optionsJs = readRepoFile('options.js');
  const manifest = JSON.parse(readRepoFile('manifest.json'));

  const popupHtmlIds = collectHtmlIds(popupHtml);
  const popupJsIds = collectJsGetElementByIds(popupJs);
  assert.strictEqual(popupJsIds.length, 23, 'Expected all 23 getElementById calls in popup.js');
  for (const id of popupJsIds) {
    assert.ok(popupHtmlIds.has(id), `popup.js references missing id="${id}" in popup.html`);
  }
  assert.ok(popupHtmlIds.has('completeItemBtn'), 'popup.html must contain #completeItemBtn');
  assert.ok(popupHtmlIds.has('toggleAutoAdvanceBtn'), 'popup.html must contain #toggleAutoAdvanceBtn');
  assert.ok(popupHtmlIds.has('shareableLinkBtn'), 'popup.html must contain #shareableLinkBtn');
  assert.ok(popupHtmlIds.has('copyDiagnosticsBtn'), 'popup.html must contain #copyDiagnosticsBtn');
  assert.ok(popupHtml.includes('>v4.2<'), 'popup.html header pill must show v4.2');
  assert.strictEqual(manifest.version, '5.0.0', 'manifest.json version must be 5.0.0');
  assert.ok(manifest.commands && manifest.commands['solve-current-quiz'], 'manifest.json must define solve-current-quiz command');
  console.log(`PASS: All ${popupJsIds.length} DOM IDs in popup.js exist in popup.html (v5.0.0 + commands verified).`);

  const optionsHtmlIds = collectHtmlIds(optionsHtml);
  const optionsJsIds = collectJsGetElementByIds(optionsJs);
  const optionsDataTargets = collectDataTargets(optionsHtml);
  assert.strictEqual(optionsJsIds.length, 17, 'Expected all 17 getElementById calls in options.js');
  for (const id of optionsJsIds) {
    assert.ok(optionsHtmlIds.has(id), `options.js references missing id="${id}" in options.html`);
  }
  assert.ok(optionsHtmlIds.has('includeReasoning'), 'options.html must contain #includeReasoning');
  assert.ok(optionsHtmlIds.has('autoAdvanceDelayMs'), 'options.html must contain #autoAdvanceDelayMs');
  assert.ok(optionsHtmlIds.has('automateVideosAudio'), 'options.html must contain #automateVideosAudio');
  assert.ok(optionsHtmlIds.has('automateReadings'), 'options.html must contain #automateReadings');
  assert.ok(optionsHtmlIds.has('automateUngradedPlugins'), 'options.html must contain #automateUngradedPlugins');
  assert.ok(optionsHtmlIds.has('pauseOnAssignments'), 'options.html must contain #pauseOnAssignments');
  for (const target of optionsDataTargets) {
    assert.ok(optionsHtmlIds.has(target), `options.html data-target="${target}" missing matching id`);
  }
  console.log(`PASS: All ${optionsJsIds.length} DOM IDs and ${optionsDataTargets.length} data-target attributes exist in options.html.`);

  // 2. Verify Forbidden Patterns Scan across all 21 extension JS and HTML files
  const scanFiles = [
    'defaults.js',
    'background.js',
    'bg/prompt_builder.js',
    'bg/response_parser.js',
    'bg/autopilot_fsm.js',
    'bg/jupyter_solver.js',
    'bg/cdp_controller.js',
    'bg/computer_use_agent.js',
    'content/dom_utils.js',
    'content/extractors.js',
    'content/injectors.js',
    'content/main_world_bridge.js',
    'content/dialogue_agent.js',
    'content/peer_agent.js',
    'content/archive_exporter.js',
    'content/course_automator.js',
    'content.js',
    'popup.js',
    'options.js',
    'popup.html',
    'options.html'
  ];
  assert.strictEqual(scanFiles.length, 21, 'Expected 21 runtime JS/HTML files in security scan');
  const forbidden = [
    { name: '.innerHTML', re: /\.innerHTML\b/ },
    { name: '.outerHTML', re: /\.outerHTML\b/ },
    { name: 'insertAdjacentHTML', re: /\binsertAdjacentHTML\b/ },
    { name: 'eval(', re: /\beval\s*\(/ },
    { name: 'new Function(', re: /\bnew\s+Function\s*\(/ }
  ];
  for (const rel of scanFiles) {
    const src = readRepoFile(rel);
    for (const rule of forbidden) {
      assert.strictEqual(rule.re.test(src), false, `Forbidden pattern ${rule.name} found in ${rel}`);
    }
  }
  console.log(`PASS: Zero forbidden patterns across all ${scanFiles.length} JS/HTML files.`);

  // 3. Verify popup.js executeScript array & isCourseraUrl() & draft UI behavior
  const defaults = require(path.join(ROOT, 'defaults.js'));
  const popupElements = new Map();
  for (const id of popupHtmlIds) {
    popupElements.set(id, createFakeElement(id.includes('Select') ? 'select' : 'div'));
  }
  const segGemini = createFakeElement('button');
  segGemini.dataset.provider = 'gemini';
  const segGroq = createFakeElement('button');
  segGroq.dataset.provider = 'groq';

  let injectedFiles = null;
  let sentTabMessages = [];
  let solveAttempts = 0;
  let diagAttempts = 0;
  let completeAttempts = 0;
  let nextCompleteResponse = null;
  let statusDuringSolve = null;
  let solveBtnDisabledDuringSolve = null;
  let autoAdvanceAttempts = 0;
  let shareLinkAttempts = 0;
  let copiedTexts = [];
  let popupStorage = { ...defaults.DEFAULT_SETTINGS };

  const popupContext = {
    URL,
    CourseraSolverDefaults: defaults,
    setTimeout,
    clearTimeout,
    navigator: {
      clipboard: {
        async writeText(text) {
          copiedTexts.push(text);
        }
      }
    },
    document: {
      body: createFakeElement('body'),
      getElementById(id) {
        return popupElements.get(id) || null;
      },
      querySelectorAll(sel) {
        if (sel === '.seg-btn[data-provider]') return [segGemini, segGroq];
        return [];
      },
      createElement(tag) {
        return createFakeElement(tag);
      }
    },
    chrome: {
      storage: {
        local: {
          async get(keys) {
            const out = {};
            for (const k of keys) {
              if (Object.prototype.hasOwnProperty.call(popupStorage, k)) out[k] = popupStorage[k];
            }
            return out;
          },
          async set(obj) {
            Object.assign(popupStorage, obj);
          }
        }
      },
      tabs: {
        async query() {
          return [{ id: 101, url: 'https://www.coursera.org/learn/ml/exam/abc' }];
        },
        async sendMessage(tabId, msg) {
          sentTabMessages.push({ tabId, msg });
          if (msg.type === 'GET_LAST_DRAFTS') {
            return { ok: true, draftItems: [] };
          }
          if (msg.type === 'GET_AUTO_ADVANCE_STATUS') {
            return { ok: true, enabled: false, currentItemType: 'quiz_or_assignment' };
          }
          if (msg.type === 'CLEAR_DRAFTS') {
            return { ok: true };
          }
          if (msg.type === 'COMPLETE_CURRENT_ITEM') {
            completeAttempts++;
            if (completeAttempts === 1) {
              throw new Error('Receiving end does not exist');
            }
            if (nextCompleteResponse) {
              return nextCompleteResponse;
            }
            return { ok: true, itemType: 'reading', status: 'completed', message: 'Marked item as completed.' };
          }
          if (msg.type === 'SET_AUTO_ADVANCE') {
            autoAdvanceAttempts++;
            if (autoAdvanceAttempts === 1) {
              throw new Error('Receiving end does not exist');
            }
            return {
              ok: true,
              enabled: Boolean(msg.enabled),
              message: msg.enabled ? 'Auto-Advance started.' : 'Auto-Advance stopped.'
            };
          }
          if (msg.type === 'GET_SHAREABLE_LINK') {
            shareLinkAttempts++;
            if (shareLinkAttempts === 1) {
              throw new Error('Receiving end does not exist');
            }
            return {
              ok: true,
              url: 'https://www.coursera.org/learn/ml/peer/abc/proj/review/SUB_999',
              submissionId: 'SUB_999'
            };
          }
          if (msg.type === 'SOLVE_CURRENT_QUIZ') {
            solveAttempts++;
            statusDuringSolve = popupElements.get('statusBox').textContent;
            solveBtnDisabledDuringSolve = popupElements.get('solveQuizBtn').disabled;
            if (solveAttempts === 1) {
              throw new Error('Receiving end does not exist');
            }
            return {
              ok: true,
              applied: 4,
              total: 6,
              skipped: 0,
              provider: 'gemini',
              model: 'gemini-3.5-flash-lite',
              batchCount: 1,
              draftItems: [
                {
                  questionIndex: 4,
                  type: 'essay',
                  promptPreview: 'Explain bias-variance tradeoff',
                  note: 'Review draft and click Insert or Copy.',
                  reasoning: 'Balances underfitting and overfitting.',
                  content: 'Bias-variance tradeoff balances underfitting and overfitting.',
                  canInsert: true
                },
                {
                  questionIndex: 5,
                  type: 'lab',
                  promptPreview: 'Complete lab notebook',
                  note: 'External lab requires manual copy/paste.',
                  content: 'print("ok")',
                  canInsert: false
                }
              ]
            };
          }
          if (msg.type === 'GET_DOM_DIAGNOSTICS') {
            diagAttempts++;
            if (diagAttempts === 1) {
              throw new Error('Receiving end does not exist');
            }
            return {
              ok: true,
              snapshot: {
                urlPath: '/learn/ml/exam/abc',
                detectedCount: 2,
                typeBreakdown: { single_choice: 2 },
                containers: [],
                unmatchedInputs: { count: 1, samples: [{ tagName: 'input', type: 'text', role: '', testId: 'extra' }] }
              }
            };
          }
          if (msg.type === 'INSERT_DRAFT') {
            return { ok: true };
          }
          return { ok: false };
        }
      },
      scripting: {
        async executeScript({ files }) {
          injectedFiles = files;
        }
      },
      runtime: {
        async sendMessage() {
          return { ok: true, message: 'OK' };
        },
        openOptionsPage() {}
      }
    }
  };
  popupContext.window = popupContext;
  vm.createContext(popupContext);
  vm.runInContext(popupJs, popupContext, { filename: 'popup.js' });

  const { isCourseraUrl, CONTENT_SCRIPT_FILES } = popupContext.window.CQS_POPUP;

  // Check exact 8-file load order match with manifest.json content_scripts[0].js
  const expectedContentScriptFiles = [
    'content/dom_utils.js',
    'content/extractors.js',
    'content/injectors.js',
    'content/dialogue_agent.js',
    'content/peer_agent.js',
    'content/archive_exporter.js',
    'content/course_automator.js',
    'content.js'
  ];
  assert.deepStrictEqual(
    manifest.content_scripts[0].js,
    expectedContentScriptFiles,
    'manifest.json content_scripts[0].js must match 8-file load order'
  );
  assert.strictEqual(
    manifest.content_scripts[0].js.includes('content/main_world_bridge.js'),
    false,
    'content/main_world_bridge.js must NOT be listed in manifest.json content_scripts[0].js'
  );
  assert.deepStrictEqual(
    Array.from(CONTENT_SCRIPT_FILES),
    expectedContentScriptFiles,
    'popup.js CONTENT_SCRIPT_FILES must match 8-file load order'
  );
  console.log('PASS: popup.js fallback executeScript 8-file list matches manifest.json in exact order.');

  // Check isCourseraUrl()
  assert.strictEqual(isCourseraUrl('https://www.coursera.org/learn/ml/exam/1'), true);
  assert.strictEqual(isCourseraUrl('https://coursera.org/'), true);
  assert.strictEqual(isCourseraUrl('http://coursera.org/learn/ml'), false);
  assert.strictEqual(isCourseraUrl('https://evil.com/?coursera.org'), false);
  assert.strictEqual(isCourseraUrl('https://notcoursera.org/learn/ml'), false);
  assert.strictEqual(isCourseraUrl('chrome://extensions'), false);
  assert.strictEqual(isCourseraUrl(''), false);
  console.log('PASS: isCourseraUrl() strictly validates HTTPS Coursera origins.');

  // Trigger Solve Quiz -> verify multi-file fallback + draft panel rendering + Insert
  await popupElements.get('solveQuizBtn').trigger('click');
  assert.deepStrictEqual(Array.from(injectedFiles), manifest.content_scripts[0].js);
  assert.strictEqual(popupElements.get('draftsPanel').classList.contains('show'), true);
  assert.strictEqual(popupElements.get('draftsTitle').textContent, 'Drafts & Manual Review (2)');
  assert.strictEqual(popupElements.get('draftsList').children.length, 2);
  assert.ok(popupElements.get('statusBox').textContent.includes('4/6'));
  assert.ok(popupElements.get('statusBox').textContent.includes('2 draft(s)'));

  const essayCard = popupElements.get('draftsList').children[0];
  const labCard = popupElements.get('draftsList').children[1];
  const reasoningEl = essayCard.children.find((c) => c.className === 'draft-reasoning');
  assert.ok(reasoningEl, 'Draft card with reasoning must render .draft-reasoning');
  assert.strictEqual(reasoningEl.textContent, 'Balances underfitting and overfitting.');
  assert.strictEqual(
    labCard.children.some((c) => c.className === 'draft-reasoning'),
    false,
    'Draft card without reasoning must not render .draft-reasoning'
  );
  const essayActions = essayCard.children[essayCard.children.length - 1];
  const labActions = labCard.children[labCard.children.length - 1];
  assert.strictEqual(essayActions.children.length, 2, 'Essay with canInsert:true should have Copy and Insert');
  assert.strictEqual(labActions.children.length, 1, 'Lab with canInsert:false should have Copy only');

  await essayActions.children[1].trigger('click');
  const insertMsg = sentTabMessages.find((m) => m.msg.type === 'INSERT_DRAFT');
  assert.ok(insertMsg, 'Clicking Insert must send INSERT_DRAFT');
  assert.strictEqual(insertMsg.msg.questionIndex, 4);
  assert.strictEqual(essayActions.children[1].textContent, 'Inserted');

  await popupElements.get('clearDraftsBtn').trigger('click');
  assert.strictEqual(popupElements.get('draftsPanel').classList.contains('show'), false);
  assert.strictEqual(popupElements.get('draftsList').children.length, 0);
  assert.ok(
    sentTabMessages.some((m) => m.tabId === 101 && m.msg.type === 'CLEAR_DRAFTS'),
    'Clicking Clear must send CLEAR_DRAFTS to activeTabId'
  );

  // Trigger Diagnostics button -> verify fallback injection, clipboard copy, and status text
  injectedFiles = null;
  copiedTexts = [];
  await popupElements.get('copyDiagnosticsBtn').trigger('click');
  assert.deepStrictEqual(Array.from(injectedFiles), manifest.content_scripts[0].js);
  assert.strictEqual(copiedTexts.length, 1);
  const parsedCopied = JSON.parse(copiedTexts[0]);
  assert.strictEqual(parsedCopied.detectedCount, 2);
  assert.strictEqual(parsedCopied.unmatchedInputs.count, 1);
  assert.strictEqual(popupElements.get('statusBox').textContent, 'Copied DOM diagnostics (2 detected, 1 unmatched).');
  console.log('PASS: popup.js multi-file fallback, draft card rendering, reasoning, diagnostics, Insert, and Clear work.');

  // Trigger Course Tools buttons (#completeItemBtn, #toggleAutoAdvanceBtn, #shareableLinkBtn) with 8-file fallback injection
  injectedFiles = null;
  await popupElements.get('completeItemBtn').trigger('click');
  assert.strictEqual(injectedFiles.length, 8);
  assert.deepStrictEqual(Array.from(injectedFiles), expectedContentScriptFiles);
  assert.strictEqual(popupElements.get('statusBox').textContent, 'Marked item as completed.');
  assert.ok(popupElements.get('statusBox').classList.contains('success'));

  injectedFiles = null;
  await popupElements.get('toggleAutoAdvanceBtn').trigger('click');
  assert.strictEqual(injectedFiles.length, 8);
  assert.deepStrictEqual(Array.from(injectedFiles), expectedContentScriptFiles);
  assert.strictEqual(popupElements.get('toggleAutoAdvanceBtn').textContent, 'Auto-Advance: ON');
  assert.strictEqual(popupElements.get('toggleAutoAdvanceBtn').getAttribute('aria-pressed'), 'true');
  assert.strictEqual(popupElements.get('toggleAutoAdvanceBtn').classList.contains('btn-auto-active'), true);
  assert.strictEqual(popupElements.get('statusBox').textContent, 'Auto-Advance started.');

  await popupElements.get('toggleAutoAdvanceBtn').trigger('click');
  assert.strictEqual(popupElements.get('toggleAutoAdvanceBtn').textContent, 'Auto-Advance: OFF');
  assert.strictEqual(popupElements.get('toggleAutoAdvanceBtn').getAttribute('aria-pressed'), 'false');
  assert.strictEqual(popupElements.get('toggleAutoAdvanceBtn').classList.contains('btn-auto-active'), false);
  assert.strictEqual(popupElements.get('statusBox').textContent, 'Auto-Advance stopped.');

  injectedFiles = null;
  copiedTexts = [];
  await popupElements.get('shareableLinkBtn').trigger('click');
  assert.strictEqual(injectedFiles.length, 8);
  assert.deepStrictEqual(Array.from(injectedFiles), expectedContentScriptFiles);
  assert.deepStrictEqual(copiedTexts, ['https://www.coursera.org/learn/ml/peer/abc/proj/review/SUB_999']);
  assert.ok(popupElements.get('statusBox').textContent.includes('Copied Shareable Link'));
  assert.ok(popupElements.get('statusBox').classList.contains('success'));
  console.log('PASS: popup.js Course Tools (Complete Item, Auto-Advance toggle, Shareable Link) work with 8-file fallback.');

  // 3a-2. Verify manual Complete Item -> Solve This Quiz handoff vs Peer Assignment pause
  await popupElements.get('clearDraftsBtn').trigger('click');
  assert.strictEqual(popupElements.get('draftsPanel').classList.contains('show'), false);

  const solveCountBeforeHandoff = solveAttempts;
  nextCompleteResponse = {
    ok: false,
    itemType: 'quiz_or_assignment',
    status: 'paused',
    message: 'Paused: Quiz or Assignment detected. Use Solve This Quiz (Ctrl+Shift+S).'
  };
  await popupElements.get('completeItemBtn').trigger('click');
  assert.strictEqual(solveAttempts, solveCountBeforeHandoff + 1, 'Manual Complete Item on quiz must hand off to SOLVE_CURRENT_QUIZ');
  assert.strictEqual(
    statusDuringSolve,
    'Quiz detected — handing off to AI Quiz Solver...',
    'Handoff must display transition status before SOLVE_CURRENT_QUIZ completes'
  );
  assert.strictEqual(solveBtnDisabledDuringSolve, true, 'solveQuizBtn must be disabled while handoff solve is running');
  assert.strictEqual(popupElements.get('draftsPanel').classList.contains('show'), true, 'Handoff must render draft cards in #draftsPanel');
  assert.strictEqual(popupElements.get('draftsTitle').textContent, 'Drafts & Manual Review (2)');
  assert.strictEqual(popupElements.get('draftsList').children.length, 2);
  assert.ok(popupElements.get('statusBox').textContent.includes('4/6'));
  assert.ok(popupElements.get('statusBox').classList.contains('success'));
  assert.strictEqual(popupElements.get('completeItemBtn').disabled, false, 'completeItemBtn must be re-enabled after handoff');
  assert.strictEqual(popupElements.get('solveQuizBtn').disabled, false, 'solveQuizBtn must be re-enabled after handoff');
  assert.strictEqual(popupElements.get('solveQuizBtn').classList.contains('loading'), false);
  assert.strictEqual(popupElements.get('solveBtnLabel').textContent, 'Solve This Quiz');

  const solveCountBeforePeer = solveAttempts;
  nextCompleteResponse = {
    ok: false,
    itemType: 'peer_assignment',
    status: 'paused',
    message: 'Paused: Peer-Graded Assignment detected. Review and submit manually.'
  };
  await popupElements.get('completeItemBtn').trigger('click');
  assert.strictEqual(solveAttempts, solveCountBeforePeer, 'Complete Item on peer_assignment must NOT invoke SOLVE_CURRENT_QUIZ');
  assert.ok(popupElements.get('statusBox').textContent.includes('Shareable Link'));
  assert.ok(popupElements.get('statusBox').textContent.includes('Solve This Quiz'));
  assert.strictEqual(popupElements.get('completeItemBtn').disabled, false, 'completeItemBtn must be re-enabled after peer_assignment pause');
  assert.strictEqual(popupElements.get('solveQuizBtn').disabled, false);
  nextCompleteResponse = null;
  console.log('PASS: popup.js manual Complete Item hands off quizzes to Solve This Quiz and never auto-solves peer assignments.');

  // 3b. Verify popup.js restores drafts on reopen without injecting scripts
  const reopenElements = new Map();
  for (const id of popupHtmlIds) {
    reopenElements.set(id, createFakeElement(id.includes('Select') ? 'select' : 'div'));
  }
  const reopenSegGemini = createFakeElement('button');
  reopenSegGemini.dataset.provider = 'gemini';
  const reopenSegGroq = createFakeElement('button');
  reopenSegGroq.dataset.provider = 'groq';

  let reopenInjected = false;
  const reopenMessages = [];
  const reopenContext = {
    URL,
    CourseraSolverDefaults: defaults,
    setTimeout,
    clearTimeout,
    navigator: { clipboard: { async writeText() {} } },
    document: {
      body: createFakeElement('body'),
      getElementById(id) {
        return reopenElements.get(id) || null;
      },
      querySelectorAll(sel) {
        if (sel === '.seg-btn[data-provider]') return [reopenSegGemini, reopenSegGroq];
        return [];
      },
      createElement(tag) {
        return createFakeElement(tag);
      }
    },
    chrome: {
      storage: {
        local: {
          async get(keys) {
            const out = {};
            for (const k of keys) {
              if (Object.prototype.hasOwnProperty.call(popupStorage, k)) out[k] = popupStorage[k];
            }
            return out;
          },
          async set(obj) {
            Object.assign(popupStorage, obj);
          }
        }
      },
      tabs: {
        async query() {
          return [{ id: 202, url: 'https://www.coursera.org/learn/ml/exam/xyz' }];
        },
        async sendMessage(tabId, msg) {
          reopenMessages.push({ tabId, msg });
          if (msg.type === 'GET_LAST_DRAFTS') {
            return {
              ok: true,
              draftItems: [
                {
                  questionIndex: 2,
                  type: 'essay',
                  promptPreview: 'Restored essay prompt',
                  note: 'Review draft and click Insert or Copy.',
                  content: 'Restored essay content',
                  canInsert: true
                }
              ]
            };
          }
          if (msg.type === 'GET_AUTO_ADVANCE_STATUS') {
            return { ok: true, enabled: true, currentItemType: 'video' };
          }
          if (msg.type === 'INSERT_DRAFT' || msg.type === 'CLEAR_DRAFTS') {
            return { ok: true };
          }
          return { ok: false };
        }
      },
      scripting: {
        async executeScript() {
          reopenInjected = true;
        }
      },
      runtime: {
        async sendMessage() {
          return { ok: true, message: 'OK' };
        },
        openOptionsPage() {}
      }
    }
  };
  reopenContext.window = reopenContext;
  vm.createContext(reopenContext);
  vm.runInContext(popupJs, reopenContext, { filename: 'popup.js' });
  await new Promise((r) => setTimeout(r, 20));

  assert.strictEqual(reopenInjected, false, 'Passive popup open must NOT inject content scripts');
  assert.ok(
    reopenMessages.some((m) => m.tabId === 202 && m.msg.type === 'GET_AUTO_ADVANCE_STATUS'),
    'Passive popup init must call GET_AUTO_ADVANCE_STATUS on Coursera tabs'
  );
  assert.strictEqual(reopenElements.get('toggleAutoAdvanceBtn').textContent, 'Auto-Advance: ON');
  assert.strictEqual(reopenElements.get('toggleAutoAdvanceBtn').getAttribute('aria-pressed'), 'true');
  assert.strictEqual(reopenElements.get('toggleAutoAdvanceBtn').classList.contains('btn-auto-active'), true);
  assert.strictEqual(reopenElements.get('draftsPanel').classList.contains('show'), true);
  assert.strictEqual(reopenElements.get('draftsTitle').textContent, 'Drafts & Manual Review (1)');
  assert.strictEqual(reopenElements.get('draftsList').children.length, 1);

  const restoredCard = reopenElements.get('draftsList').children[0];
  const restoredActions = restoredCard.children[restoredCard.children.length - 1];
  await restoredActions.children[1].trigger('click');
  assert.ok(
    reopenMessages.some((m) => m.tabId === 202 && m.msg.type === 'INSERT_DRAFT' && m.msg.questionIndex === 2),
    'Insert on restored draft must target restored activeTabId'
  );
  await reopenElements.get('clearDraftsBtn').trigger('click');
  assert.ok(
    reopenMessages.some((m) => m.tabId === 202 && m.msg.type === 'CLEAR_DRAFTS'),
    'Clear on restored draft must send CLEAR_DRAFTS'
  );
  console.log('PASS: popup.js restores drafts on reopen without script injection and clears them cleanly.');

  // 4. Verify options.js numeric validation, save, and two-click inline reset
  const optionsElements = new Map();
  for (const id of optionsHtmlIds) {
    optionsElements.set(id, createFakeElement(id.includes('Model') || id.includes('Provider') ? 'select' : 'input'));
  }
  optionsElements.get('resetBtn').textContent = 'Reset to Defaults';
  let optionsStorage = { ...defaults.DEFAULT_SETTINGS };
  let scheduledTimers = new Map();
  let nextTimerId = 1;

  const optionsContext = {
    CourseraSolverDefaults: defaults,
    setTimeout(fn, delay) {
      const id = nextTimerId++;
      scheduledTimers.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) {
      scheduledTimers.delete(id);
    },
    document: {
      getElementById(id) {
        return optionsElements.get(id) || null;
      },
      querySelectorAll() {
        return [];
      },
      createElement(tag) {
        return createFakeElement(tag);
      }
    },
    chrome: {
      storage: {
        local: {
          async get(keys) {
            const out = {};
            for (const k of keys) {
              if (Object.prototype.hasOwnProperty.call(optionsStorage, k)) out[k] = optionsStorage[k];
            }
            return out;
          },
          async set(obj) {
            Object.assign(optionsStorage, obj);
          }
        }
      }
    }
  };
  optionsContext.window = optionsContext;
  vm.createContext(optionsContext);
  vm.runInContext(optionsJs, optionsContext, { filename: 'options.js' });
  await new Promise((r) => setTimeout(r, 10));

  assert.strictEqual(optionsElements.get('requestTimeoutMs').value, '30000');
  assert.strictEqual(optionsElements.get('maxCharsPerBatch').value, '14000');
  assert.strictEqual(Boolean(optionsElements.get('includeReasoning').checked), false);
  assert.strictEqual(optionsElements.get('autoAdvanceDelayMs').value, '2000');
  assert.strictEqual(Boolean(optionsElements.get('automateVideosAudio').checked), true);
  assert.strictEqual(Boolean(optionsElements.get('automateReadings').checked), true);
  assert.strictEqual(Boolean(optionsElements.get('automateUngradedPlugins').checked), true);
  assert.strictEqual(Boolean(optionsElements.get('pauseOnAssignments').checked), false);

  // Out-of-range timeout rejected
  optionsElements.get('requestTimeoutMs').value = '100';
  await optionsElements.get('saveBtn').trigger('click');
  assert.ok(optionsElements.get('status').classList.contains('error'));
  optionsElements.get('requestTimeoutMs').value = '30000';

  // Out-of-range autoAdvanceDelayMs rejected (500 and 15000)
  for (const badDelay of ['500', '15000']) {
    optionsElements.get('autoAdvanceDelayMs').value = badDelay;
    await optionsElements.get('saveBtn').trigger('click');
    assert.ok(optionsElements.get('status').classList.contains('error'), `Expected delay=${badDelay} to be rejected`);
  }

  // Valid save (including Course Automation settings, preserving existing autoAdvanceEnabled=true)
  optionsStorage.autoAdvanceEnabled = true;
  optionsElements.get('defaultProvider').value = 'groq';
  optionsElements.get('geminiKey').value = 'AIzaTestPrimaryKey123';
  optionsElements.get('geminiBackupKey').value = 'AIzaTestBackupKey456';
  optionsElements.get('geminiModel').value = 'gemini-3.5-flash';
  optionsElements.get('groqKey').value = 'gsk_TestGroqKey789';
  optionsElements.get('groqModel').value = 'openai/gpt-oss-120b';
  optionsElements.get('requestTimeoutMs').value = '45000';
  optionsElements.get('maxCharsPerBatch').value = '16000';
  optionsElements.get('includeReasoning').checked = true;
  optionsElements.get('autoAdvanceDelayMs').value = '3500';
  optionsElements.get('automateVideosAudio').checked = false;
  optionsElements.get('automateReadings').checked = true;
  optionsElements.get('automateUngradedPlugins').checked = false;
  optionsElements.get('pauseOnAssignments').checked = true;
  await optionsElements.get('saveBtn').trigger('click');
  assert.strictEqual(optionsStorage.llmProvider, 'groq');
  assert.strictEqual(optionsStorage.geminiApiKey, 'AIzaTestPrimaryKey123');
  assert.strictEqual(optionsStorage.geminiBackupApiKey, 'AIzaTestBackupKey456');
  assert.strictEqual(optionsStorage.geminiModel, 'gemini-3.5-flash');
  assert.strictEqual(optionsStorage.groqApiKey, 'gsk_TestGroqKey789');
  assert.strictEqual(optionsStorage.groqModel, 'openai/gpt-oss-120b');
  assert.strictEqual(optionsStorage.requestTimeoutMs, 45000);
  assert.strictEqual(optionsStorage.maxCharsPerBatch, 16000);
  assert.strictEqual(optionsStorage.includeReasoning, true);
  assert.strictEqual(optionsStorage.autoAdvanceDelayMs, 3500);
  assert.strictEqual(optionsStorage.automateVideosAudio, false);
  assert.strictEqual(optionsStorage.automateReadings, true);
  assert.strictEqual(optionsStorage.automateUngradedPlugins, false);
  assert.strictEqual(optionsStorage.pauseOnAssignments, true);
  assert.strictEqual(optionsStorage.autoAdvanceEnabled, true, 'Save must not overwrite runtime autoAdvanceEnabled');

  // Two-click inline reset: first click enters confirmation state & expires after 4000ms
  await optionsElements.get('resetBtn').trigger('click');
  assert.strictEqual(optionsStorage.requestTimeoutMs, 45000, 'First click must not reset immediately');
  assert.strictEqual(optionsElements.get('resetBtn').textContent, 'Click again to confirm reset');
  assert.ok(optionsElements.get('status').classList.contains('warning'));
  assert.strictEqual(scheduledTimers.size, 1);
  const [timerEntry] = Array.from(scheduledTimers.values());
  assert.strictEqual(timerEntry.delay, 4000);

  // Simulate 4-second timeout expiry
  timerEntry.fn();
  assert.strictEqual(optionsElements.get('resetBtn').textContent, 'Reset to Defaults');
  assert.strictEqual(optionsStorage.requestTimeoutMs, 45000);

  // First click + second click within 4s confirms reset across all 29 defaults
  await optionsElements.get('resetBtn').trigger('click');
  assert.strictEqual(optionsElements.get('resetBtn').textContent, 'Click again to confirm reset');
  await optionsElements.get('resetBtn').trigger('click');
  assert.strictEqual(Object.keys(defaults.DEFAULT_SETTINGS).length, 29);
  for (const [k, v] of Object.entries(defaults.DEFAULT_SETTINGS)) {
    assert.strictEqual(optionsStorage[k], v, `Reset must restore default for ${k}`);
  }
  assert.strictEqual(optionsElements.get('defaultProvider').value, 'gemini');
  assert.strictEqual(optionsElements.get('geminiKey').value, '');
  assert.strictEqual(optionsElements.get('geminiBackupKey').value, '');
  assert.strictEqual(optionsElements.get('geminiModel').value, 'gemini-3.5-flash-lite');
  assert.strictEqual(optionsElements.get('groqKey').value, '');
  assert.strictEqual(optionsElements.get('groqModel').value, 'openai/gpt-oss-20b');
  assert.strictEqual(optionsElements.get('requestTimeoutMs').value, '30000');
  assert.strictEqual(optionsElements.get('maxCharsPerBatch').value, '14000');
  assert.strictEqual(optionsElements.get('includeReasoning').checked, false);
  assert.strictEqual(optionsElements.get('autoAdvanceDelayMs').value, '2000');
  assert.strictEqual(optionsElements.get('automateVideosAudio').checked, true);
  assert.strictEqual(optionsElements.get('automateReadings').checked, true);
  assert.strictEqual(optionsElements.get('automateUngradedPlugins').checked, true);
  assert.strictEqual(optionsElements.get('pauseOnAssignments').checked, false);
  assert.strictEqual(optionsElements.get('resetBtn').textContent, 'Reset to Defaults');
  assert.ok(optionsElements.get('status').classList.contains('success'));
  assert.strictEqual(optionsElements.get('status').textContent, 'Reset to default settings.');
  console.log('PASS: options.js loads, validates, saves, and performs two-click inline reset.');
}

run().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
