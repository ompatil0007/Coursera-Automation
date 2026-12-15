(function (root) {
  'use strict';

  const CDP_PROTOCOL_VERSION = '1.3';
  const attachedTabs = new Set();

  const KEY_MAP = {
    enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
    return: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
    tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
    escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
    esc: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
    backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
    delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
    space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
    ' ': { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
    arrowup: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
    up: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
    arrowdown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
    down: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
    arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
    left: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
    arrowright: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
    right: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
    home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
    end: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
    pageup: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
    pagedown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
    insert: { key: 'Insert', code: 'Insert', windowsVirtualKeyCode: 45 },
    f1: { key: 'F1', code: 'F1', windowsVirtualKeyCode: 112 },
    f2: { key: 'F2', code: 'F2', windowsVirtualKeyCode: 113 },
    f3: { key: 'F3', code: 'F3', windowsVirtualKeyCode: 114 },
    f4: { key: 'F4', code: 'F4', windowsVirtualKeyCode: 115 },
    f5: { key: 'F5', code: 'F5', windowsVirtualKeyCode: 116 }
  };

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function assertValidTabId(tabId) {
    if (typeof tabId !== 'number' || !Number.isInteger(tabId) || tabId < 0) {
      throw new Error(`Invalid tabId for CDP operation: ${tabId}`);
    }
  }

  function invokeDebuggerApi(methodName, ...args) {
    const dbg = typeof chrome !== 'undefined' ? chrome.debugger : null;
    if (!dbg || typeof dbg[methodName] !== 'function') {
      return Promise.reject(new Error(`chrome.debugger.${methodName} is unavailable.`));
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (err, result) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve(result);
      };

      const callback = (result) => {
        const lastErr = typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError;
        if (lastErr) {
          finish(new Error(lastErr.message || String(lastErr)));
          return;
        }
        finish(null, result);
      };

      try {
        const maybePromise = dbg[methodName](...args, callback);
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(
            (res) => finish(null, res),
            (err) => finish(err instanceof Error ? err : new Error(String(err)))
          );
        }
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  function handleExternalDetach(source) {
    if (source && typeof source.tabId === 'number') {
      attachedTabs.delete(source.tabId);
    }
  }

  function isAttached(tabId) {
    return attachedTabs.has(tabId);
  }

  async function attach(tabId) {
    assertValidTabId(tabId);
    if (attachedTabs.has(tabId)) {
      return { ok: true, tabId, alreadyAttached: true };
    }

    try {
      await invokeDebuggerApi('attach', { tabId }, CDP_PROTOCOL_VERSION);
      attachedTabs.add(tabId);
      return { ok: true, tabId, alreadyAttached: false };
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      if (/already attached/i.test(msg) && !/another debugger/i.test(msg)) {
        attachedTabs.add(tabId);
        return { ok: true, tabId, alreadyAttached: true };
      }
      throw err;
    }
  }

  async function detach(tabId) {
    if (typeof tabId !== 'number' || !Number.isInteger(tabId) || tabId < 0) {
      return { ok: true, detached: false };
    }
    const wasAttached = attachedTabs.has(tabId);
    try {
      if (wasAttached && typeof chrome !== 'undefined' && chrome.debugger && typeof chrome.debugger.detach === 'function') {
        await invokeDebuggerApi('detach', { tabId });
      }
    } catch {
      // Ignore detach errors if tab closed or debugger already detached externally
    } finally {
      attachedTabs.delete(tabId);
    }
    return { ok: true, detached: wasAttached };
  }

  async function detachAll() {
    const ids = Array.from(attachedTabs);
    for (const id of ids) {
      await detach(id);
    }
    return { ok: true, count: ids.length };
  }

  async function sendCommand(tabId, method, params = {}) {
    assertValidTabId(tabId);
    if (!method || typeof method !== 'string') {
      throw new Error('CDP method name is required.');
    }
    return await invokeDebuggerApi('sendCommand', { tabId }, method, params);
  }

  async function getViewportMetrics(tabId) {
    assertValidTabId(tabId);
    if (!attachedTabs.has(tabId)) {
      await attach(tabId);
    }

    let width = 0;
    let height = 0;
    let deviceScaleFactor = 1;

    try {
      const metrics = await sendCommand(tabId, 'Page.getLayoutMetrics');
      const layout = (metrics && (metrics.cssLayoutViewport || metrics.layoutViewport)) || {};
      const visual = (metrics && metrics.cssVisualViewport) || (metrics && metrics.visualViewport) || {};

      width = Number(layout.clientWidth || visual.clientWidth || 0);
      height = Number(layout.clientHeight || visual.clientHeight || 0);
      if (Number.isFinite(visual.scale) && visual.scale > 0) {
        deviceScaleFactor = visual.scale;
      }
    } catch {
      // Fall back to Runtime.evaluate below
    }

    if (!(width > 0 && height > 0)) {
      try {
        const evalRes = await sendCommand(tabId, 'Runtime.evaluate', {
          expression: '({ width: window.innerWidth, height: window.innerHeight, deviceScaleFactor: window.devicePixelRatio || 1 })',
          returnByValue: true
        });
        const val = evalRes && evalRes.result && evalRes.result.value;
        if (val && typeof val === 'object') {
          if (Number(val.width) > 0) width = Number(val.width);
          if (Number(val.height) > 0) height = Number(val.height);
          if (Number(val.deviceScaleFactor) > 0) deviceScaleFactor = Number(val.deviceScaleFactor);
        }
      } catch {
        // Use fallback dimensions below
      }
    }

    return {
      width: width > 0 ? Math.round(width) : 1280,
      height: height > 0 ? Math.round(height) : 720,
      deviceScaleFactor: deviceScaleFactor > 0 ? deviceScaleFactor : 1
    };
  }

  function denormalizeCoords(normX, normY, viewportWidth, viewportHeight) {
    const w = Number.isFinite(viewportWidth) && viewportWidth > 0 ? Math.floor(viewportWidth) : 1280;
    const h = Number.isFinite(viewportHeight) && viewportHeight > 0 ? Math.floor(viewportHeight) : 720;

    const nx = Number.isFinite(normX) ? Math.min(1000, Math.max(0, normX)) : 0;
    const ny = Number.isFinite(normY) ? Math.min(1000, Math.max(0, normY)) : 0;

    const rawX = Math.round((nx / 1000) * w);
    const rawY = Math.round((ny / 1000) * h);

    return {
      x: Math.min(Math.max(0, w - 1), Math.max(0, rawX)),
      y: Math.min(Math.max(0, h - 1), Math.max(0, rawY))
    };
  }

  async function captureScreenshot(tabId) {
    const res = await sendCommand(tabId, 'Page.captureScreenshot', { format: 'png' });
    if (!res || typeof res.data !== 'string' || res.data.length === 0) {
      throw new Error('Page.captureScreenshot returned empty image data.');
    }
    return {
      ok: true,
      data: res.data,
      mimeType: 'image/png'
    };
  }

  function buttonToButtonsMask(button) {
    if (button === 'right') return 2;
    if (button === 'middle') return 4;
    return 1;
  }

  async function clickAt(tabId, x, y, options = {}) {
    const px = Math.max(0, Math.round(Number(x) || 0));
    const py = Math.max(0, Math.round(Number(y) || 0));
    const button = options.button === 'right' || options.button === 'middle' ? options.button : 'left';
    const clickCount = Number.isInteger(options.clickCount) && options.clickCount > 0 ? options.clickCount : 1;
    const modifiers = Number.isInteger(options.modifiers) ? options.modifiers : 0;
    const buttonsMask = buttonToButtonsMask(button);

    await sendCommand(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: px,
      y: py,
      modifiers
    });
    await sendCommand(tabId, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: px,
      y: py,
      button,
      clickCount,
      buttons: buttonsMask,
      modifiers
    });
    await sendCommand(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: px,
      y: py,
      button,
      clickCount,
      buttons: 0,
      modifiers
    });
    return { ok: true, x: px, y: py, button, clickCount };
  }

  function parseKeyCombo(combo) {
    const raw = typeof combo === 'string' ? combo.trim() : '';
    if (!raw) {
      return { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 0, text: '\r' };
    }

    const parts = raw === '+' ? ['+'] : raw.split('+').map((p) => p.trim()).filter(Boolean);
    let modifiers = 0;
    let mainPart = parts[parts.length - 1] || 'Enter';

    for (let i = 0; i < parts.length - 1; i++) {
      const mod = parts[i].toLowerCase();
      if (mod === 'alt' || mod === 'option') modifiers |= 1;
      else if (mod === 'control' || mod === 'ctrl') modifiers |= 2;
      else if (mod === 'meta' || mod === 'cmd' || mod === 'command' || mod === 'super') modifiers |= 4;
      else if (mod === 'shift') modifiers |= 8;
    }

    const lower = mainPart.toLowerCase();
    if (KEY_MAP[lower]) {
      const mapped = KEY_MAP[lower];
      return {
        key: mapped.key,
        code: mapped.code,
        windowsVirtualKeyCode: mapped.windowsVirtualKeyCode,
        modifiers,
        ...(mapped.text ? { text: mapped.text } : {})
      };
    }

    if (mainPart.length === 1) {
      const upper = mainPart.toUpperCase();
      const charCode = upper.charCodeAt(0);
      const isLetter = charCode >= 65 && charCode <= 90;
      const isDigit = charCode >= 48 && charCode <= 57;
      const code = isLetter
        ? `Key${upper}`
        : (isDigit ? `Digit${upper}` : mainPart);
      return {
        key: mainPart,
        code,
        windowsVirtualKeyCode: charCode,
        modifiers,
        ...(modifiers === 0 || modifiers === 8 ? { text: mainPart } : {})
      };
    }

    return {
      key: mainPart,
      code: mainPart,
      windowsVirtualKeyCode: 0,
      modifiers
    };
  }

  async function pressKey(tabId, combo) {
    const spec = parseKeyCombo(combo);
    const basePayload = {
      key: spec.key,
      code: spec.code,
      windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
      nativeVirtualKeyCode: spec.windowsVirtualKeyCode,
      modifiers: spec.modifiers
    };

    await sendCommand(tabId, 'Input.dispatchKeyEvent', {
      ...basePayload,
      type: 'rawKeyDown',
      ...(spec.text ? { text: spec.text, unmodifiedText: spec.text } : {})
    });
    await sendCommand(tabId, 'Input.dispatchKeyEvent', {
      ...basePayload,
      type: 'keyUp'
    });
    return { ok: true, combo: typeof combo === 'string' ? combo : spec.key, modifiers: spec.modifiers };
  }

  async function typeText(tabId, text, options = {}) {
    if (options.clearFirst) {
      await pressKey(tabId, 'Control+A');
      await sleep(30);
      await pressKey(tabId, 'Backspace');
      await sleep(30);
    }
    const str = typeof text === 'string' ? text : String(text ?? '');
    if (str.length > 0) {
      await sendCommand(tabId, 'Input.insertText', { text: str });
    }
    return { ok: true, length: str.length };
  }

  async function scrollAt(tabId, x, y, deltaX = 0, deltaY = 400) {
    const px = Math.max(0, Math.round(Number(x) || 0));
    const py = Math.max(0, Math.round(Number(y) || 0));
    const dx = Math.round(Number(deltaX) || 0);
    const dy = Math.round(Number(deltaY) || 0);
    await sendCommand(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: px,
      y: py,
      deltaX: dx,
      deltaY: dy
    });
    return { ok: true, x: px, y: py, deltaX: dx, deltaY: dy };
  }

  async function dragAndDrop(tabId, fromX, fromY, toX, toY, steps = 12) {
    const sx = Math.max(0, Math.round(Number(fromX) || 0));
    const sy = Math.max(0, Math.round(Number(fromY) || 0));
    const tx = Math.max(0, Math.round(Number(toX) || 0));
    const ty = Math.max(0, Math.round(Number(toY) || 0));
    const numSteps = Number.isInteger(steps) && steps > 0 ? Math.min(60, Math.max(2, steps)) : 12;

    await sendCommand(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: sx,
      y: sy
    });
    await sendCommand(tabId, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: sx,
      y: sy,
      button: 'left',
      clickCount: 1,
      buttons: 1
    });

    for (let i = 1; i <= numSteps; i++) {
      const ix = Math.round(sx + ((tx - sx) * i) / numSteps);
      const iy = Math.round(sy + ((ty - sy) * i) / numSteps);
      await sendCommand(tabId, 'Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: ix,
        y: iy,
        button: 'left',
        buttons: 1
      });
      await sleep(16);
    }

    await sendCommand(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: tx,
      y: ty,
      button: 'left',
      clickCount: 1,
      buttons: 0
    });

    return { ok: true, fromX: sx, fromY: sy, toX: tx, toY: ty, steps: numSteps };
  }

  const exported = {
    CDP_PROTOCOL_VERSION,
    handleExternalDetach,
    isAttached,
    attach,
    detach,
    detachAll,
    sendCommand,
    getViewportMetrics,
    denormalizeCoords,
    captureScreenshot,
    clickAt,
    typeText,
    pressKey,
    scrollAt,
    dragAndDrop
  };

  root.CQS_BG = root.CQS_BG || {};
  root.CQS_BG.cdpController = exported;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
