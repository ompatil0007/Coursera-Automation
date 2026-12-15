(function (root) {
  'use strict';

  const DEFAULT_MAX_RETRIES = 3;
  const DEFAULT_CELL_TIMEOUT_MS = 15000;
  const MAX_INSTRUCTION_CHARS = 3000;
  const MAX_CONTEXT_CHARS = 3000;
  const MAX_STARTER_CHARS = 4000;
  const MAX_TEST_CHARS = 2000;

  function safeDecodeSegment(seg) {
    try {
      return decodeURIComponent(seg);
    } catch {
      return seg;
    }
  }

  function normalizeNotebookPath(rawPath) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) return '';
    return rawPath
      .split('/')
      .filter((s) => s.length > 0)
      .map(safeDecodeSegment)
      .join('/');
  }

  function encodeNotebookPath(notebookPath) {
    return String(notebookPath || '')
      .split('/')
      .filter((s) => s.length > 0)
      .map((s) => encodeURIComponent(s))
      .join('/');
  }

  function isJupyterLabHost(hostname) {
    const host = String(hostname || '').toLowerCase();
    return (
      host === 'labs.coursera.org' ||
      host.endsWith('.labs.coursera.org') ||
      host === 'coursera-apps.org' ||
      host.endsWith('.coursera-apps.org')
    );
  }

  function parseJupyterLabUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
      return { isJupyter: false, error: 'Missing lab URL.' };
    }

    let parsed;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      return { isJupyter: false, error: 'Invalid lab URL.' };
    }

    if (parsed.protocol !== 'https:') {
      return { isJupyter: false, error: 'JupyterLab URL must use HTTPS.' };
    }

    const pathname = parsed.pathname || '/';
    const hostMatched = isJupyterLabHost(parsed.hostname);
    const pathMatched = /\/(?:notebooks|lab\/tree|lab\/workspaces|tree)\//i.test(pathname) ||
      /\/lab\/workspaces\/[^/]+$/i.test(pathname);

    if (!hostMatched && !pathMatched) {
      return { isJupyter: false, error: 'URL is not a recognized Coursera or JupyterLab endpoint.' };
    }

    let prefix = '';
    let rawNotebookPath = '';

    const wsMatch = pathname.match(/^(.*?)\/lab\/workspaces\/[^/]+(?:\/tree\/(.*))?$/i);
    const treeMatch = pathname.match(/^(.*?)\/(?:lab\/tree|notebooks|tree)\/(.*)$/i);
    const labRootMatch = pathname.match(/^(.*?)\/lab\/?$/i);

    if (wsMatch) {
      prefix = wsMatch[1] || '';
      rawNotebookPath = wsMatch[2] || '';
    } else if (treeMatch) {
      prefix = treeMatch[1] || '';
      rawNotebookPath = treeMatch[2] || '';
    } else if (labRootMatch) {
      prefix = labRootMatch[1] || '';
      rawNotebookPath = '';
    } else if (pathname.toLowerCase().endsWith('.ipynb')) {
      const userPrefixMatch = pathname.match(/^(\/user\/[^/]+)\/(.*)$/i);
      if (userPrefixMatch) {
        prefix = userPrefixMatch[1];
        rawNotebookPath = userPrefixMatch[2];
      } else {
        prefix = '';
        rawNotebookPath = pathname.replace(/^\/+/, '');
      }
    } else {
      const userOnlyMatch = pathname.match(/^(\/user\/[^/]+)\/?$/i);
      prefix = userOnlyMatch ? userOnlyMatch[1] : '';
      rawNotebookPath = '';
    }

    const cleanPrefix = prefix.replace(/\/+$/, '');
    const baseUrl = `${parsed.origin}${cleanPrefix}/`;
    const notebookPath = normalizeNotebookPath(rawNotebookPath);

    return {
      isJupyter: true,
      origin: parsed.origin,
      baseUrl,
      notebookPath
    };
  }

  async function hasLabOriginPermission(origin) {
    const normalizedOrigin = typeof origin === 'string' ? origin.trim().replace(/\/+$/, '') : '';
    if (!normalizedOrigin) {
      return { granted: false, origin: '' };
    }
    if (
      typeof chrome === 'undefined' ||
      !chrome.permissions ||
      typeof chrome.permissions.contains !== 'function'
    ) {
      return { granted: false, origin: normalizedOrigin };
    }
    try {
      const granted = await chrome.permissions.contains({ origins: [`${normalizedOrigin}/*`] });
      return { granted: Boolean(granted), origin: normalizedOrigin };
    } catch {
      return { granted: false, origin: normalizedOrigin };
    }
  }

  function normalizeCellSource(source) {
    if (Array.isArray(source)) {
      return source.join('');
    }
    return typeof source === 'string' ? source : '';
  }

  function formatCellSourceLike(originalSource, newCode) {
    const codeStr = typeof newCode === 'string' ? newCode : String(newCode || '');
    if (Array.isArray(originalSource)) {
      if (!codeStr) return [];
      const lines = codeStr.split('\n');
      return lines.map((line, idx) => (idx < lines.length - 1 ? `${line}\n` : line));
    }
    return codeStr;
  }

  function truncateText(text, maxLen) {
    const str = typeof text === 'string' ? text : '';
    if (str.length <= maxLen) return str;
    return `${str.slice(0, maxLen)}\n... [truncated]`;
  }

  function isExerciseMarkerCode(sourceText) {
    if (!sourceText) return false;
    return (
      /#\s*YOUR CODE HERE/i.test(sourceText) ||
      /###?\s*START CODE HERE/i.test(sourceText) ||
      /\braise\s+NotImplementedError\b/.test(sourceText) ||
      /#\s*GRADED FUNCTION\b/i.test(sourceText) ||
      /#\s*TODO\b/i.test(sourceText) ||
      /\bNone\s+#\s*Replace\b/i.test(sourceText)
    );
  }

  function isTestCellCode(sourceText) {
    if (!sourceText) return false;
    return (
      /\bassert\b/.test(sourceText) ||
      /\bassert(?:Equal|True|False|AlmostEqual|Raises)\b/.test(sourceText) ||
      /\b(?:np\.testing|pytest|unittest)\b/.test(sourceText) ||
      /#\s*(?:UNIT\s*)?TESTS?\b/i.test(sourceText)
    );
  }

  function isExerciseCodeCell(cells, index) {
    const cell = cells[index];
    if (!cell || cell.cell_type !== 'code') return false;
    const src = normalizeCellSource(cell.source);
    if (isExerciseMarkerCode(src)) {
      return true;
    }
    if (src.trim() === '' && index > 0) {
      const prev = cells[index - 1];
      if (prev && prev.cell_type === 'markdown' && normalizeCellSource(prev.source).trim().length > 0) {
        return true;
      }
    }
    return false;
  }

  function extractNotebookExercises(notebookJson) {
    if (!notebookJson || !Array.isArray(notebookJson.cells)) {
      return [];
    }
    const cells = notebookJson.cells;
    const exercises = [];

    for (let i = 0; i < cells.length; i++) {
      if (!isExerciseCodeCell(cells, i)) continue;

      const starterCode = truncateText(normalizeCellSource(cells[i].source), MAX_STARTER_CHARS);

      const markdownChunks = [];
      for (let m = i - 1; m >= 0 && markdownChunks.length < 3; m--) {
        const prev = cells[m];
        if (!prev) break;
        if (prev.cell_type === 'markdown') {
          const text = normalizeCellSource(prev.source).trim();
          if (text) markdownChunks.unshift(text);
        } else if (prev.cell_type === 'code') {
          break;
        }
      }
      const instructions = truncateText(markdownChunks.join('\n\n'), MAX_INSTRUCTION_CHARS);

      const priorCodeChunks = [];
      let contextLength = 0;
      for (let p = i - 1; p >= 0 && priorCodeChunks.length < 8; p--) {
        const prev = cells[p];
        if (!prev || prev.cell_type !== 'code') continue;
        if (isExerciseCodeCell(cells, p)) continue;
        const code = normalizeCellSource(prev.source).trim();
        if (!code) continue;
        if (contextLength + code.length > MAX_CONTEXT_CHARS && priorCodeChunks.length > 0) {
          break;
        }
        priorCodeChunks.unshift(code);
        contextLength += code.length;
      }
      const contextCode = truncateText(priorCodeChunks.join('\n\n'), MAX_CONTEXT_CHARS);

      let testCode = '';
      if (i + 1 < cells.length && cells[i + 1] && cells[i + 1].cell_type === 'code') {
        const nextSrc = normalizeCellSource(cells[i + 1].source);
        if (isTestCellCode(nextSrc)) {
          testCode = truncateText(nextSrc, MAX_TEST_CHARS);
        }
      }

      exercises.push({
        cellIndex: i,
        starterCode,
        instructions,
        contextCode,
        testCode
      });
    }

    return exercises;
  }

  function applyCellSolutions(notebookJson, solutions) {
    if (!notebookJson || !Array.isArray(notebookJson.cells)) {
      return notebookJson;
    }
    const solutionList = Array.isArray(solutions) ? solutions : [];
    const byIndex = new Map();
    for (const sol of solutionList) {
      if (!sol || typeof sol !== 'object') continue;
      if (typeof sol.cellIndex !== 'number' || !Number.isInteger(sol.cellIndex)) continue;
      if (typeof sol.code !== 'string') continue;
      byIndex.set(sol.cellIndex, sol.code);
    }

    const cloned = JSON.parse(JSON.stringify(notebookJson));
    for (const [idx, code] of byIndex.entries()) {
      if (idx < 0 || idx >= cloned.cells.length) continue;
      const cell = cloned.cells[idx];
      if (!cell || cell.cell_type !== 'code') continue;
      cell.source = formatCellSourceLike(notebookJson.cells[idx].source, code);
    }
    return cloned;
  }

  async function runInLabTab(tabId, func, args = []) {
    if (
      typeof chrome === 'undefined' ||
      !chrome.scripting ||
      typeof chrome.scripting.executeScript !== 'function'
    ) {
      throw new Error('chrome.scripting.executeScript is unavailable.');
    }
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func,
      args
    });
    if (!Array.isArray(results) || results.length === 0) {
      return null;
    }
    return results[0].result;
  }

  function createTabJupyterTransport(tabId, baseUrl) {
    const cleanBaseUrl = String(baseUrl || '').replace(/\/+$/, '') + '/';

    async function tabFetchJson(endpoint, method = 'GET', bodyObj = null) {
      const targetUrl = `${cleanBaseUrl}${endpoint.replace(/^\/+/, '')}`;
      const res = await runInLabTab(
        tabId,
        async (url, reqMethod, bodyText) => {
          function readXsrfAndToken() {
            let xsrf = '';
            const cookieMatch = String(document.cookie || '').match(/(?:^|;\s*)_xsrf=([^;]+)/);
            if (cookieMatch && cookieMatch[1]) {
              try {
                xsrf = decodeURIComponent(cookieMatch[1]);
              } catch {
                xsrf = cookieMatch[1];
              }
            }
            let apiToken = '';
            const cfgEl = document.getElementById('jupyter-config-data');
            if (cfgEl && cfgEl.textContent) {
              try {
                const cfg = JSON.parse(cfgEl.textContent);
                if (!xsrf && typeof cfg.xsrfToken === 'string') xsrf = cfg.xsrfToken;
                if (typeof cfg.token === 'string') apiToken = cfg.token;
              } catch {
                // Ignore malformed config JSON
              }
            }
            if (!apiToken && document.body && document.body.dataset && document.body.dataset.jupyterApiToken) {
              apiToken = document.body.dataset.jupyterApiToken;
            }
            return { xsrf, apiToken };
          }

          const { xsrf, apiToken } = readXsrfAndToken();
          const headers = {};
          if (xsrf) {
            headers['X-XSRFToken'] = xsrf;
          }
          if (apiToken) {
            headers['Authorization'] = `token ${apiToken}`;
          }
          if (bodyText !== null && bodyText !== undefined) {
            headers['Content-Type'] = 'application/json';
          }

          try {
            const response = await fetch(url, {
              method: reqMethod,
              credentials: 'same-origin',
              headers,
              body: bodyText !== null && bodyText !== undefined ? bodyText : undefined
            });
            const text = await response.text();
            let json = null;
            try {
              json = text ? JSON.parse(text) : null;
            } catch {
              json = null;
            }
            return {
              ok: response.ok,
              status: response.status,
              json,
              text: response.ok ? '' : text.slice(0, 300)
            };
          } catch (err) {
            return {
              ok: false,
              status: 0,
              json: null,
              error: err && err.message ? err.message : String(err)
            };
          }
        },
        [targetUrl, method, bodyObj !== null && bodyObj !== undefined ? JSON.stringify(bodyObj) : null]
      );

      if (!res || !res.ok) {
        const detail = (res && (res.error || res.text)) || `HTTP ${res ? res.status : 'unknown'}`;
        throw new Error(`Jupyter API ${method} ${endpoint} failed: ${detail}`);
      }
      return res.json;
    }

    async function findActiveNotebookPath() {
      const domCandidate = await runInLabTab(tabId, () => {
        const activeTab = document.querySelector('.lm-TabBar-tab.lm-mod-current .lm-TabBar-tabLabel, .p-TabBar-tab.p-mod-current .p-TabBar-tabLabel');
        if (activeTab && activeTab.textContent && /\.ipynb$/i.test(activeTab.textContent.trim())) {
          return activeTab.textContent.trim();
        }
        const titleMatch = String(document.title || '').match(/([^\s/\\]+\.ipynb)/i);
        return titleMatch ? titleMatch[1] : '';
      });

      const listing = await tabFetchJson('api/contents?content=1', 'GET');
      const items = listing && Array.isArray(listing.content) ? listing.content : [];
      const notebooks = items.filter((item) => item && item.type === 'notebook' && item.path);
      if (domCandidate) {
        const exact = notebooks.find((n) => n.name === domCandidate || n.path.endsWith(`/${domCandidate}`) || n.path === domCandidate);
        if (exact) return exact.path;
      }
      if (notebooks.length > 0) {
        return notebooks[0].path;
      }
      return domCandidate || '';
    }

    async function readNotebook(notebookPath) {
      const encoded = encodeNotebookPath(notebookPath);
      const data = await tabFetchJson(`api/contents/${encoded}?content=1`, 'GET');
      if (data && data.type === 'notebook' && data.content) {
        return data.content;
      }
      if (data && Array.isArray(data.cells)) {
        return data;
      }
      throw new Error(`Path "${notebookPath}" did not return notebook content.`);
    }

    async function writeNotebook(notebookPath, notebookJson) {
      const encoded = encodeNotebookPath(notebookPath);
      return await tabFetchJson(`api/contents/${encoded}`, 'PUT', {
        type: 'notebook',
        content: notebookJson
      });
    }

    async function createCheckpoint(notebookPath) {
      try {
        const encoded = encodeNotebookPath(notebookPath);
        await tabFetchJson(`api/contents/${encoded}/checkpoints`, 'POST', {});
        return { ok: true };
      } catch {
        return { ok: false };
      }
    }

    async function ensureKernel(kernelName) {
      const list = await tabFetchJson('api/kernels', 'GET');
      if (Array.isArray(list) && list.length > 0) {
        const alive = list.find((k) => k && k.id && k.execution_state !== 'dead');
        if (alive) {
          return alive.id;
        }
      }
      const created = await tabFetchJson('api/kernels', 'POST', {
        name: kernelName || 'python3'
      });
      if (!created || !created.id) {
        throw new Error('Failed to start Jupyter kernel.');
      }
      return created.id;
    }

    async function executeCells(kernelId, codeCells, perCellTimeoutMs = DEFAULT_CELL_TIMEOUT_MS) {
      const list = Array.isArray(codeCells) ? codeCells : [];
      if (list.length === 0) {
        return { executed: true, skippedExecution: false, results: [] };
      }

      const wsBase = cleanBaseUrl.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
      const wsEndpoint = `${wsBase}api/kernels/${encodeURIComponent(kernelId)}/channels`;

      const execRes = await runInLabTab(
        tabId,
        async (wsUrl, cells, timeoutMs) => {
          if (typeof WebSocket !== 'function') {
            return { executed: false, skippedExecution: true, results: [] };
          }

          let finalWsUrl = wsUrl;
          const cfgEl = document.getElementById('jupyter-config-data');
          if (cfgEl && cfgEl.textContent) {
            try {
              const cfg = JSON.parse(cfgEl.textContent);
              if (typeof cfg.token === 'string' && cfg.token) {
                const sep = finalWsUrl.includes('?') ? '&' : '?';
                finalWsUrl = `${finalWsUrl}${sep}token=${encodeURIComponent(cfg.token)}`;
              }
            } catch {
              // Ignore config parse failure
            }
          }

          const sessionId = `cqs_session_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

          let ws;
          try {
            ws = new WebSocket(finalWsUrl);
          } catch {
            return { executed: false, skippedExecution: true, results: [] };
          }

          const opened = await new Promise((resolve) => {
            const openTimer = setTimeout(() => resolve(false), 6000);
            ws.onopen = () => {
              clearTimeout(openTimer);
              resolve(true);
            };
            ws.onerror = () => {
              clearTimeout(openTimer);
              resolve(false);
            };
            ws.onclose = () => {
              clearTimeout(openTimer);
              resolve(false);
            };
          });

          if (!opened) {
            try {
              ws.close();
            } catch {
              // Ignore close failure
            }
            return { executed: false, skippedExecution: true, results: [] };
          }

          const results = [];
          try {
            for (const cell of cells) {
              const cellResult = await new Promise((resolve) => {
                const msgId = `cqs_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
                let stdout = '';
                let stderr = '';
                let cellError = null;
                let gotIdle = false;
                let gotReply = false;
                let settled = false;
                let settleGraceTimer = null;

                function finish() {
                  if (settled) return;
                  settled = true;
                  clearTimeout(cellTimer);
                  if (settleGraceTimer) clearTimeout(settleGraceTimer);
                  ws.removeEventListener('message', onMessage);
                  ws.removeEventListener('close', onDisconnect);
                  ws.removeEventListener('error', onDisconnect);
                  resolve({
                    cellIndex: cell.cellIndex,
                    stdout,
                    stderr,
                    error: cellError
                  });
                }

                function onDisconnect() {
                  if (!cellError && !gotIdle) {
                    cellError = {
                      ename: 'WebSocketDisconnected',
                      evalue: 'Jupyter kernel channel disconnected during cell execution.',
                      traceback: []
                    };
                  }
                  finish();
                }

                function onMessage(evt) {
                  let frame;
                  try {
                    frame = JSON.parse(evt.data);
                  } catch {
                    return;
                  }
                  if (!frame || !frame.parent_header || frame.parent_header.msg_id !== msgId) {
                    return;
                  }
                  if (frame.msg_type === 'stream' && frame.content) {
                    const text = String(frame.content.text || '');
                    if (frame.content.name === 'stderr') {
                      stderr += text;
                    } else {
                      stdout += text;
                    }
                  } else if (frame.msg_type === 'error' && frame.content) {
                    cellError = {
                      ename: frame.content.ename || 'Error',
                      evalue: frame.content.evalue || '',
                      traceback: Array.isArray(frame.content.traceback) ? frame.content.traceback : []
                    };
                  } else if (frame.msg_type === 'execute_reply' && frame.content) {
                    gotReply = true;
                    if (frame.content.status === 'error' && !cellError) {
                      cellError = {
                        ename: frame.content.ename || 'Error',
                        evalue: frame.content.evalue || '',
                        traceback: Array.isArray(frame.content.traceback) ? frame.content.traceback : []
                      };
                    }
                  } else if (frame.msg_type === 'status' && frame.content && frame.content.execution_state === 'idle') {
                    gotIdle = true;
                  }

                  if (gotIdle && gotReply) {
                    finish();
                  } else if (gotIdle && !settleGraceTimer) {
                    settleGraceTimer = setTimeout(finish, 250);
                  }
                }

                const cellTimer = setTimeout(() => {
                  if (!cellError) {
                    cellError = {
                      ename: 'ExecutionTimeout',
                      evalue: `Cell execution timed out after ${timeoutMs}ms.`,
                      traceback: []
                    };
                  }
                  finish();
                }, timeoutMs);

                ws.addEventListener('message', onMessage);
                ws.addEventListener('close', onDisconnect);
                ws.addEventListener('error', onDisconnect);

                ws.send(JSON.stringify({
                  header: {
                    msg_id: msgId,
                    username: 'cqs',
                    session: sessionId,
                    msg_type: 'execute_request',
                    version: '5.3'
                  },
                  parent_header: {},
                  metadata: {},
                  content: {
                    code: String(cell.code || ''),
                    silent: false,
                    store_history: true,
                    user_expressions: {},
                    allow_stdin: false,
                    stop_on_error: true
                  },
                  channel: 'shell'
                }));
              });

              results.push(cellResult);
            }
          } finally {
            try {
              ws.close();
            } catch {
              // Ignore close error
            }
          }

          return { executed: true, skippedExecution: false, results };
        },
        [wsEndpoint, list, perCellTimeoutMs]
      );

      if (!execRes || execRes.skippedExecution) {
        return { executed: false, skippedExecution: true, results: [] };
      }
      return execRes;
    }

    async function clickSubmitButton() {
      const clickRes = await runInLabTab(tabId, async () => {
        function isVisible(el) {
          if (!el || typeof el.getBoundingClientRect !== 'function') return false;
          const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
          if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) {
            return false;
          }
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        }

        function normalize(str) {
          return String(str || '').replace(/\s+/g, ' ').trim();
        }

        const submitRe = /^submit(?:\s+(?:assignment|lab|notebook))?$/i;
        const candidates = Array.from(document.querySelectorAll('button, [role="button"], a'));
        const target = candidates.find((el) => {
          if (el.disabled === true || el.getAttribute('aria-disabled') === 'true') return false;
          if (!isVisible(el)) return false;
          const txt = normalize(el.textContent);
          const aria = normalize(el.getAttribute('aria-label'));
          return submitRe.test(txt) || submitRe.test(aria);
        });

        if (!target) {
          return { clicked: false };
        }

        const buttonText = normalize(target.textContent);
        target.click();
        await new Promise((r) => setTimeout(r, 500));

        const confirmRe = /^(?:submit|confirm(?:\s+submit)?|yes)$/i;
        const confirmBtn = Array.from(document.querySelectorAll('[role="dialog"] button, .jp-Dialog button'))
          .find((b) => {
            if (b.disabled === true || !isVisible(b)) return false;
            return confirmRe.test(normalize(b.textContent));
          });
        if (confirmBtn) {
          confirmBtn.click();
        }

        return { clicked: true, buttonText };
      });

      return clickRes || { clicked: false };
    }

    return {
      findActiveNotebookPath,
      readNotebook,
      writeNotebook,
      createCheckpoint,
      ensureKernel,
      executeCells,
      clickSubmitButton
    };
  }

  function parseCellsResponse(res) {
    let payload = res && res.parsed ? res.parsed : null;
    if (!payload && res && typeof res.text === 'string' && res.text.trim()) {
      try {
        payload = JSON.parse(res.text.trim());
      } catch {
        const match = res.text.match(/\{[\s\S]*\}/);
        if (match) {
          try {
            payload = JSON.parse(match[0]);
          } catch {
            payload = null;
          }
        }
      }
    }
    if (!payload) return [];
    const list = Array.isArray(payload) ? payload : (Array.isArray(payload.cells) ? payload.cells : []);
    return list
      .filter((c) => c && typeof c.cellIndex === 'number' && Number.isInteger(c.cellIndex) && typeof c.code === 'string')
      .map((c) => ({ cellIndex: c.cellIndex, code: c.code }));
  }

  function formatTraceback(errObj) {
    if (!errObj) return '';
    const header = `${errObj.ename || 'Error'}: ${errObj.evalue || ''}`.trim();
    const rawTb = Array.isArray(errObj.traceback) ? errObj.traceback.join('\n') : String(errObj.traceback || '');
    // Strip ANSI escape sequences for clean LLM consumption
    const cleanTb = rawTb.replace(/\u001b\[[0-9;]*m/g, '');
    return truncateText([header, cleanTb].filter(Boolean).join('\n'), 2000);
  }

  function buildInitialSolvePrompt(exercises, notebookPath) {
    const blocks = exercises.map((ex) => {
      return [
        `--- Exercise Cell Index: ${ex.cellIndex} ---`,
        ex.instructions ? `Instructions:\n${ex.instructions}` : '',
        ex.contextCode ? `Prior Context Code:\n${ex.contextCode}` : '',
        `Starter Code:\n${ex.starterCode || '# (empty cell)'}`,
        ex.testCode ? `Following Test Cell:\n${ex.testCode}` : ''
      ].filter(Boolean).join('\n\n');
    }).join('\n\n');

    return [
      `Solve the Jupyter notebook exercises${notebookPath ? ` in "${notebookPath}"` : ''}.`,
      'Return strictly valid JSON: {"cells":[{"cellIndex":<number>,"code":"<complete replacement code for that exercise cell>"}]}.',
      'Preserve function signatures and existing helper structure from Starter Code.',
      blocks
    ].join('\n\n');
  }

  function buildDebugPrompt(exercises, currentNotebook, errorResults) {
    const exerciseSummary = exercises.map((ex) => {
      const currentCell = currentNotebook.cells[ex.cellIndex];
      const currentCode = currentCell ? normalizeCellSource(currentCell.source) : ex.starterCode;
      return [
        `--- Exercise Cell Index: ${ex.cellIndex} ---`,
        ex.instructions ? `Instructions:\n${ex.instructions}` : '',
        `Current Code:\n${truncateText(currentCode, MAX_STARTER_CHARS)}`,
        ex.testCode ? `Following Test Cell:\n${ex.testCode}` : ''
      ].filter(Boolean).join('\n\n');
    }).join('\n\n');

    const errorSummary = errorResults.map((r) => {
      return [
        `Failing Cell Index: ${r.cellIndex}`,
        r.stderr ? `stderr:\n${truncateText(r.stderr, 800)}` : '',
        r.error ? `Error / Traceback:\n${formatTraceback(r.error)}` : ''
      ].filter(Boolean).join('\n');
    }).join('\n\n');

    return [
      'One or more notebook cells failed during execution. Fix the broken exercise cells and return strictly valid JSON: {"cells":[{"cellIndex":<number>,"code":"<fixed complete code for that cell>"}]}.',
      'Only output exercise cellIndex values listed below (do not modify test cells).',
      `Execution Errors:\n${errorSummary}`,
      `Exercise Cells:\n${exerciseSummary}`
    ].join('\n\n');
  }

  async function solveNotebook(options = {}) {
    const parsedUrl = parseJupyterLabUrl(options.labUrl);
    if (!parsedUrl.isJupyter) {
      return {
        ok: false,
        status: 'failed',
        passed: false,
        solvedCells: 0,
        attemptsUsed: 0,
        error: parsedUrl.error || 'Invalid JupyterLab URL.'
      };
    }

    if (!options.transport) {
      const perm = await hasLabOriginPermission(parsedUrl.origin);
      if (!perm.granted) {
        return {
          ok: false,
          permissionRequired: true,
          origin: parsedUrl.origin,
          status: 'permission_required',
          passed: false,
          solvedCells: 0,
          attemptsUsed: 0,
          error: 'Optional host permission required for lab origin.'
        };
      }
    }

    const transport = options.transport || createTabJupyterTransport(options.tabId, parsedUrl.baseUrl);
    let targetPath = normalizeNotebookPath(options.notebookPath || parsedUrl.notebookPath);
    if (!targetPath && typeof transport.findActiveNotebookPath === 'function') {
      targetPath = normalizeNotebookPath(await transport.findActiveNotebookPath());
    }
    if (!targetPath) {
      return {
        ok: false,
        status: 'failed',
        passed: false,
        solvedCells: 0,
        attemptsUsed: 0,
        error: 'Could not determine target Jupyter notebook path.'
      };
    }

    const rawNotebook = await transport.readNotebook(targetPath);
    const notebookJson = rawNotebook && Array.isArray(rawNotebook.cells)
      ? rawNotebook
      : (rawNotebook && rawNotebook.content && Array.isArray(rawNotebook.content.cells) ? rawNotebook.content : null);

    if (!notebookJson) {
      return {
        ok: false,
        status: 'failed',
        passed: false,
        solvedCells: 0,
        attemptsUsed: 0,
        error: 'Notebook JSON does not contain a cells array.'
      };
    }

    const exercises = extractNotebookExercises(notebookJson);
    if (exercises.length === 0) {
      return {
        ok: true,
        status: 'no_exercises',
        passed: true,
        solvedCells: 0,
        attemptsUsed: 0
      };
    }

    if (typeof options.llmGenerate !== 'function') {
      return {
        ok: false,
        status: 'failed',
        passed: false,
        solvedCells: 0,
        attemptsUsed: 0,
        error: 'Missing llmGenerate callback for Jupyter solver.'
      };
    }

    const exerciseIndexSet = new Set(exercises.map((e) => e.cellIndex));
    const systemPrompt = 'You are an expert Python & data science tutor. Output strictly valid JSON: {"cells":[{"cellIndex":0,"code":"..."}]}.';

    const initRes = await options.llmGenerate({
      systemPrompt,
      userPrompt: buildInitialSolvePrompt(exercises, targetPath),
      expectJson: true
    });

    if (!initRes || !initRes.ok) {
      return {
        ok: false,
        status: 'failed',
        passed: false,
        solvedCells: 0,
        attemptsUsed: 0,
        error: (initRes && initRes.error) || 'LLM failed to generate initial notebook solutions.'
      };
    }

    const initialSolutions = parseCellsResponse(initRes).filter((s) => exerciseIndexSet.has(s.cellIndex));
    if (initialSolutions.length === 0) {
      return {
        ok: false,
        status: 'failed',
        passed: false,
        solvedCells: 0,
        attemptsUsed: 0,
        error: 'LLM returned no matching exercise cell solutions.'
      };
    }

    let currentNotebook = applyCellSolutions(notebookJson, initialSolutions);
    await transport.writeNotebook(targetPath, currentNotebook);

    const solvedCellSet = new Set(initialSolutions.map((s) => s.cellIndex));
    const maxRetriesRaw = typeof options.maxRetries === 'number' && Number.isFinite(options.maxRetries)
      ? Math.round(options.maxRetries)
      : DEFAULT_MAX_RETRIES;
    const maxRetries = Math.min(3, Math.max(1, maxRetriesRaw));

    const kernelName = (notebookJson.metadata && notebookJson.metadata.kernelspec && notebookJson.metadata.kernelspec.name) || 'python3';
    let passed = false;
    let attemptsUsed = 0;
    let skippedExecution = false;
    let lastErrors = [];

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      let kernelId;
      try {
        kernelId = await transport.ensureKernel(kernelName);
      } catch (err) {
        skippedExecution = true;
        lastErrors = [{ cellIndex: -1, error: { ename: 'KernelUnavailable', evalue: err && err.message ? err.message : String(err), traceback: [] } }];
        break;
      }

      const cellsToRun = [];
      for (let i = 0; i < currentNotebook.cells.length; i++) {
        const cell = currentNotebook.cells[i];
        if (!cell || cell.cell_type !== 'code') continue;
        const code = normalizeCellSource(cell.source);
        if (!code.trim()) continue;
        cellsToRun.push({ cellIndex: i, code });
      }

      const execRes = await transport.executeCells(kernelId, cellsToRun);
      if (!execRes || execRes.skippedExecution === true) {
        skippedExecution = true;
        break;
      }

      attemptsUsed = attempt;
      const results = Array.isArray(execRes.results) ? execRes.results : [];
      const errorResults = results.filter((r) => r && r.error);

      if (errorResults.length === 0) {
        try {
          await transport.createCheckpoint(targetPath);
        } catch {
          // Non-fatal checkpoint error
        }
        passed = true;
        lastErrors = [];
        break;
      }

      lastErrors = errorResults;

      if (attempt < maxRetries) {
        const debugRes = await options.llmGenerate({
          systemPrompt,
          userPrompt: buildDebugPrompt(exercises, currentNotebook, errorResults),
          expectJson: true
        });
        if (!debugRes || !debugRes.ok) {
          break;
        }
        const patched = parseCellsResponse(debugRes).filter((s) => exerciseIndexSet.has(s.cellIndex));
        if (patched.length === 0) {
          break;
        }
        for (const p of patched) {
          solvedCellSet.add(p.cellIndex);
        }
        currentNotebook = applyCellSolutions(currentNotebook, patched);
        await transport.writeNotebook(targetPath, currentNotebook);
      }
    }

    const solvedCells = solvedCellSet.size;
    if (skippedExecution) {
      return {
        ok: true,
        status: 'drafted_unexecuted',
        passed: false,
        solvedCells,
        attemptsUsed,
        errors: lastErrors
      };
    }

    const settings = options.settings || {};
    const canSubmit =
      settings.autopilotMode === 'full_autopilot' &&
      settings.automateLabsAndLti === true &&
      settings.autoSubmitQuizzes === true &&
      passed === true;

    if (canSubmit && typeof transport.clickSubmitButton === 'function') {
      const clickRes = await transport.clickSubmitButton();
      const wasClicked = !clickRes || clickRes.clicked !== false;
      return {
        ok: true,
        status: wasClicked ? 'submitted' : 'solved_unsubmitted',
        passed: true,
        solvedCells,
        attemptsUsed,
        errors: []
      };
    }

    return {
      ok: true,
      status: passed ? 'solved_unsubmitted' : 'drafted',
      passed,
      solvedCells,
      attemptsUsed,
      errors: lastErrors
    };
  }

  const exported = {
    parseJupyterLabUrl,
    hasLabOriginPermission,
    extractNotebookExercises,
    createTabJupyterTransport,
    applyCellSolutions,
    solveNotebook
  };

  root.CQS_BG = root.CQS_BG || {};
  root.CQS_BG.jupyterSolver = exported;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
