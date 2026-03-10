import { buildFilename, mergeSettings, WAIT_PRESETS, deepMerge, formatDateStamp } from './lib/utils/common.js';

const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html';
let captureInProgress = false;
let editorInProgress = false;
const keepAlivePorts = new Set();
const CAPTURE_THROTTLE = {
  minMs: 200,
  maxMs: 1200,
  backoff: 1.5,
  recover: 0.92
};
let captureThrottleMs = CAPTURE_THROTTLE.minMs;
let lastCaptureAt = 0;
let pendingCapture = null;
let editorTabId = null;

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'content-keepalive' && port.name !== 'offscreen-keepalive') {
    return;
  }
  keepAlivePorts.add(port);
  port.onDisconnect.addListener(() => keepAlivePorts.delete(port));
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (editorInProgress && editorTabId && tabId === editorTabId) {
    finalizeEditor().catch(() => { });
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target !== 'background') {
    return;
  }
  switch (message.type) {
    case 'PING':
      sendResponse({ ok: true });
      break;
    case 'START_CAPTURE':
      startCapture(message.options)
        .then((result) => sendResponse(result))
        .catch((error) => {
          sendResponse({ error: error.message || 'Capture failed.' });
        });
      return true;
    case 'GET_EDITOR_DATA':
      handleGetEditorData()
        .then((result) => sendResponse(result))
        .catch((error) => sendResponse({ error: error.message }));
      return true;
    case 'EXPORT_CAPTURE':
      handleExportCapture(message.payload)
        .then((result) => sendResponse(result))
        .catch((error) => sendResponse({ error: error.message }));
      return true;
    case 'CANCEL_EDITOR':
      handleCancelEditor()
        .then((result) => sendResponse(result))
        .catch((error) => sendResponse({ error: error.message }));
      return true;
    case 'SCROLL_IFRAME':
      scrollIframeContent(sender.tab?.id, message.iframeSrc, message.scrollAmount, message.skipFocusClick)
        .then((result) => sendResponse(result))
        .catch((error) => sendResponse({ error: error.message }));
      return true;
    case 'CANCEL_CAPTURE':
      captureInProgress = false;
      sendResponse({ ok: true });
      return true;
    default:
      break;
  }
});

/**
 * Initiates the capture process based on the provided options.
 * @param {Object} options - Configuration options for the capture.
 * @returns {Promise<Object>} - Result of the capture initiation.
 */
async function startCapture(options) {
  if (captureInProgress || editorInProgress) {
    return { error: 'A capture or editor is already running.' };
  }
  captureInProgress = true;
  captureThrottleMs = CAPTURE_THROTTLE.minMs;
  lastCaptureAt = 0;
  const settings = mergeSettings(options);
  if (settings.mode !== 'full' && settings.mode !== 'box') {
    settings.mode = 'full';
  }
  let tabId;
  let windowId;
  let tabTitle;

  try {
    if (options?.debug?.tabId) {
      const tab = await chrome.tabs.get(options.debug.tabId);
      tabId = tab.id;
      windowId = options.debug.windowId ?? tab.windowId;
      tabTitle = tab.title;
    } else {
      const tab = await getActiveTab();
      tabId = tab.id;
      windowId = tab.windowId;
      tabTitle = tab.title;
    }

    await ensureOffscreenDocument();
    await ensureContentScript(tabId);

    await sendToTab(tabId, { type: 'HUD_SHOW', message: 'Preparing capture...' });
    await sendToTab(tabId, { type: 'PREPARE_CAPTURE', options: settings });

    const metrics = await sendToTab(tabId, { type: 'GET_METRICS' });
    await sendToOffscreen({
      type: 'RESET_SESSION',
      payload: { mode: settings.mode }
    });

    let editorMode = settings.mode;
    if (settings.mode === 'full') {
      const result = await captureFullPage(tabId, windowId, settings, metrics);
      editorMode = result.modeOverride;
    } else if (settings.mode === 'box') {
      const result = await captureScrollableBox(tabId, windowId, settings);
      editorMode = result.modeOverride;
    } else {
      throw new Error('Unknown capture mode.');
    }

    await sendToTab(tabId, { type: 'HUD_UPDATE', message: 'Preparing editor...' });
    await sendToTab(tabId, { type: 'RESTORE_CAPTURE' });
    await sendToTab(tabId, { type: 'HUD_HIDE' });
    await openEditor({
      settings,
      mode: editorMode,
      tabId,
      tabTitle
    });
    notifyPopup('CAPTURE_DONE', 'Capture complete. Continue in the editor.');
    return { ok: true, editor: true };
  } catch (error) {
    const message = error.message || 'Capture failed.';
    const cancelled = Boolean(error.cancelled) || message === 'Selection cancelled.';
    if (tabId) {
      if (!cancelled) {
        await sendToTab(tabId, { type: 'HUD_ERROR', message });
      }
      await sendToTab(tabId, { type: 'RESTORE_CAPTURE' });
      await sendToTab(tabId, { type: 'HUD_HIDE' });
    }
    await closeOffscreenDocument();
    if (cancelled) {
      notifyPopup('CAPTURE_CANCELLED', 'Capture cancelled.');
      return { cancelled: true };
    }
    notifyPopup('CAPTURE_ERROR', message);
    return { error: message };
  } finally {
    captureInProgress = false;
  }
}

function createCancelError() {
  const error = new Error('Selection cancelled.');
  error.cancelled = true;
  return error;
}

/**
 * Captures the full page by scrolling the window.
 * @param {number} tabId - The ID of the tab to capture.
 * @param {number} windowId - The ID of the window containing the tab.
 * @param {Object} settings - Capture settings.
 * @param {Object} metrics - Page metrics (dimensions, scroll position).
 * @returns {Promise<Object>} - Result indicating the capture mode used.
 */
async function captureFullPage(tabId, windowId, settings, metrics) {
  const overlap = settings.capture.overlap;
  const waitMs = WAIT_PRESETS[settings.capture.waitPreset] || 150;
  const viewportHeight = metrics.viewportHeight;
  const viewportWidth = metrics.viewportWidth;
  let totalHeight = metrics.totalHeight;
  const dpr = metrics.dpr;
  const windowScrollable = metrics.windowScrollable !== false;

  if (!windowScrollable || totalHeight <= viewportHeight + 2) {
    try {
      const selection = await requestSelection(tabId, {
        type: 'AUTO_DETECT_SCROLL_CONTAINER'
      });
      if (
        selection?.isScrollable &&
        !selection.isIframe &&
        selection.scrollHeight > selection.clientHeight + 2
      ) {
        await sendToTab(tabId, {
          type: 'HUD_UPDATE',
          message: 'Capturing scroll container...'
        });
        return captureScrollableSelection(tabId, windowId, settings, selection, {
          waitMs,
          modeOverride: 'full',
          lockWindowScroll: true
        });
      }
    } catch (error) {
      // Fall back to window scrolling if no scroll container is detected.
    }
  }

  const step = Math.max(1, viewportHeight - overlap);
  let totalSlices = Math.ceil((totalHeight - viewportHeight) / step) + 1;
  enforceSliceLimits(totalSlices, totalHeight, settings.safety);

  let previousScrollY = null;
  let attemptedFallback = false;
  for (let index = 0; index < totalSlices; index += 1) {
    if (!captureInProgress) {
      throw createCancelError();
    }

    const targetScrollY = Math.min(index * step, totalHeight - viewportHeight);
    const scrollResult = await sendToTab(tabId, {
      type: 'SCROLL_TO',
      y: targetScrollY,
      waitMs
    });
    assertDprStable(dpr, scrollResult.dpr);
    const actualScrollY =
      typeof scrollResult.scrollY === 'number' ? scrollResult.scrollY : targetScrollY;
    if (Number.isFinite(scrollResult.totalHeight) && scrollResult.totalHeight > totalHeight) {
      totalHeight = scrollResult.totalHeight;
      totalSlices = Math.ceil((totalHeight - viewportHeight) / step) + 1;
      enforceSliceLimits(totalSlices, totalHeight, settings.safety);
    }
    const delta =
      previousScrollY === null ? viewportHeight : Math.max(0, actualScrollY - previousScrollY);
    if (previousScrollY !== null && delta < 1) {
      const atBottom = actualScrollY >= totalHeight - viewportHeight - 1;
      if (!attemptedFallback && !atBottom) {
        attemptedFallback = true;
        await sendToTab(tabId, {
          type: 'HUD_UPDATE',
          message: 'Window scroll stalled. Trying scroll container...'
        });
        await sendToOffscreen({ type: 'RESET_SESSION', payload: { mode: settings.mode } });
        try {
          const selection = await requestSelection(tabId, {
            type: 'AUTO_DETECT_SCROLL_CONTAINER'
          });
          if (
            selection?.isScrollable &&
            !selection.isIframe &&
            selection.scrollHeight > selection.clientHeight + 2
          ) {
            return captureScrollableSelection(tabId, windowId, settings, selection, {
              waitMs,
              modeOverride: 'full',
              lockWindowScroll: true
            });
          }
        } catch (error) {
          // Fall through to end capture if no scroll container found.
        }
      }
      break;
    }
    const actualOverlap = previousScrollY === null ? 0 : Math.max(0, viewportHeight - delta);
    const visibleHeight = Math.min(viewportHeight, totalHeight - actualScrollY);

    if (!captureInProgress) {
      throw createCancelError();
    }

    const dataUrl = await captureVisibleClean(
      tabId,
      windowId,
      `Capturing slice ${index + 1} of ${totalSlices}...`
    );

    if (!captureInProgress) {
      throw createCancelError();
    }

    await sendToOffscreen({
      type: 'ADD_SLICE',
      payload: {
        dataUrl,
        meta: {
          cropRect: { x: 0, y: 0, width: viewportWidth, height: viewportHeight },
          cropTop: actualOverlap,
          cropBottom: viewportHeight - visibleHeight,
          scrollY: actualScrollY,
          dpr
        }
      }
    });
    previousScrollY = actualScrollY;
  }

  return { modeOverride: 'full' };
}

/**
 * Captures a specific scrollable box or element.
 * @param {number} tabId - The ID of the tab to capture.
 * @param {number} windowId - The ID of the window containing the tab.
 * @param {Object} settings - Capture settings.
 * @returns {Promise<Object>} - Result indicating the capture mode used.
 */
async function captureScrollableBox(tabId, windowId, settings) {
  const waitMs = WAIT_PRESETS[settings.scrollBox.waitPreset] || 150;
  const selectionMode = settings.scrollBox.selectionMode;
  let selection;

  if (selectionMode === 'auto') {
    selection = await requestSelection(tabId, {
      type: 'AUTO_DETECT_SCROLL_CONTAINER'
    });
  } else {
    selection = await requestSelection(tabId, {
      type: 'BEGIN_SELECTION',
      selectionMode,
      message: selectionMode === 'element'
        ? 'Click to select an element. Press Esc to cancel.'
        : 'Drag to select an area. Press Esc to cancel.'
    });
  }


  if (!selection || !selection.rect) {
    throw new Error('No scrollable area selected.');
  }

  return captureScrollableSelection(tabId, windowId, settings, selection, {
    waitMs,
    modeOverride: 'box',
    lockWindowScroll: settings.scrollBox.lockWindowScroll
  });
}

async function captureScrollableSelection(tabId, windowId, settings, selection, options = {}) {

  if (!selection || !selection.rect) {
    throw new Error('No scrollable area selected.');
  }

  if (!selection.isScrollable && !selection.isIframe) {
    await sendToTab(tabId, {
      type: 'HUD_UPDATE',
      message: 'Selected area is not scrollable. Capturing visible region only.'
    });
  }
  if (selection.isIframe && selection.iframeScrollInfo) {
    const iframeMsg = selection.iframeScrollInfo.isSameOrigin
      ? 'Iframe detected - attempting to capture scrollable content.'
      : 'Cross-origin iframe detected - using keyboard simulation for scrolling.';
    await sendToTab(tabId, {
      type: 'HUD_UPDATE',
      message: iframeMsg
    });
  }

  const rect = selection.rect;
  const dpr = selection.dpr;
  let scrollHeight = selection.scrollHeight;
  let clientHeight = selection.clientHeight;
  const overlap = settings.capture.overlap;
  const waitMs = options.waitMs ?? (WAIT_PRESETS[settings.scrollBox.waitPreset] || 150);
  const lockWindowScroll = options.lockWindowScroll ?? settings.scrollBox.lockWindowScroll;

  // For cross-origin iframes, we need different handling
  const isCrossOriginIframe = selection.isIframe &&
    selection.iframeScrollInfo &&
    !selection.iframeScrollInfo.isSameOrigin;

  // For iframes, we should always try scrolling regardless of isScrollable flag
  let totalHeight = (selection.isScrollable || selection.isIframe) ? scrollHeight : clientHeight;

  const step = Math.max(1, clientHeight - overlap);
  let totalSlices = Math.ceil((totalHeight - clientHeight) / step) + 1;

  // For cross-origin iframes, we CAN'T trust the scrollHeight - it's often wrong
  // So use a high limit and rely on unchanged image detection to stop
  if (isCrossOriginIframe) {
    totalSlices = settings.safety?.maxSlices || 200;
  }

  enforceSliceLimits(totalSlices, totalHeight, settings.safety);

  let previousScrollTop = null;
  let previousDataUrl = null;
  let unchangedCount = 0;
  const MAX_UNCHANGED = 2; // Stop after 2 consecutive unchanged captures

  // Simple hash function for faster comparison
  const hashDataUrl = (url) => {
    // Just use first 1000 and last 1000 chars as a quick fingerprint
    if (url.length < 2000) return url;
    return url.substring(0, 1000) + url.substring(url.length - 1000);
  };

  // For cross-origin iframes, attach debugger once for the whole session
  if (isCrossOriginIframe) {
    try {
      await chrome.debugger.attach({ tabId }, '1.3');
    } catch (e) {
      // Ignore debugger attach errors
    }
  }

  try {
    for (let index = 0; index < totalSlices; index += 1) {
      if (!captureInProgress) throw createCancelError();

      const targetScrollTop = Math.min(index * step, totalHeight - clientHeight);

      const scrollResult = await sendToTab(tabId, {
        type: 'SCROLL_CONTAINER',
        top: targetScrollTop,
        waitMs,
        lockWindowScroll
      });

      assertDprStable(dpr, scrollResult.dpr);
      const actualScrollTop =
        typeof scrollResult.scrollTop === 'number' ? scrollResult.scrollTop : targetScrollTop;
      if (Number.isFinite(scrollResult.scrollHeight)) {
        scrollHeight = Math.max(scrollHeight, scrollResult.scrollHeight);
      }

      // For non-iframe captures, update totalHeight normally
      if (!isCrossOriginIframe) {
        totalHeight = selection.isScrollable ? scrollHeight : clientHeight;
        totalSlices = Math.ceil((totalHeight - clientHeight) / step) + 1;
        enforceSliceLimits(totalSlices, totalHeight, settings.safety);
      }

      const delta =
        previousScrollTop === null ? clientHeight : Math.max(0, actualScrollTop - previousScrollTop);

      // For normal scrolling, stop if no progress
      if (!isCrossOriginIframe && previousScrollTop !== null && delta < 1) {
        break;
      }

      // Calculate overlap based on scroll type
      // For cross-origin iframes: use fixed 12.5% since PageDown typically scrolls ~87.5% of viewport
      // For regular elements: use actual delta to calculate precise overlap
      let actualOverlap = 0;
      if (previousScrollTop !== null) {
        if (isCrossOriginIframe) {
          // Fixed overlap for PageDown scrolling - browser scrolls ~87.5% of viewport
          actualOverlap = Math.floor(clientHeight * 0.125);
        } else {
          // Dynamic overlap based on actual scroll delta
          actualOverlap = Math.max(0, clientHeight - delta);
        }
      }
      // For cross-origin iframes, always capture full viewport (cropBottom = 0)
      // For regular elements, calculate based on remaining content
      const visibleHeight = isCrossOriginIframe ? clientHeight : Math.min(clientHeight, totalHeight - actualScrollTop);
      const cropBottom = clientHeight - visibleHeight;

      // Build capture message with page info for PDFs
      let captureMessage = `Capturing slice ${index + 1}`;
      if (isCrossOriginIframe && scrollResult.iframeScrollResult?.totalPages) {
        const { currentPage, totalPages } = scrollResult.iframeScrollResult;
        captureMessage = `Capturing page ${currentPage || index + 1} of ${totalPages}...`;
      } else if (!isCrossOriginIframe) {
        captureMessage += ` of ${totalSlices}...`;
      } else {
        captureMessage += '...';
      }

      if (!captureInProgress) throw createCancelError();

      const dataUrl = await captureVisibleClean(
        tabId,
        windowId,
        captureMessage
      );

      // For cross-origin iframes, detect when content stops changing
      // Check BEFORE adding to slices to avoid duplicate end frames
      if (isCrossOriginIframe) {
        // Check if we've reached the last page of a PDF
        if (scrollResult.iframeScrollResult?.isLastPage) {
          await sendToOffscreen({
            type: 'ADD_SLICE',
            payload: {
              dataUrl,
              meta: {
                cropRect: rect,
                cropTop: actualOverlap,
                cropBottom: clientHeight - visibleHeight,
                scrollY: actualScrollTop,
                dpr
              }
            }
          });
          break;
        }

        const currentHash = hashDataUrl(dataUrl);
        const prevHash = previousDataUrl ? hashDataUrl(previousDataUrl) : null;

        if (prevHash && currentHash === prevHash) {
          unchangedCount++;
          if (unchangedCount >= MAX_UNCHANGED) {
            break;
          }
          // Skip ALL unchanged frames - don't add duplicates
          previousScrollTop = actualScrollTop;
          continue;
        } else {
          unchangedCount = 0;
        }
        previousDataUrl = dataUrl;
      } else {
        previousDataUrl = dataUrl;
      }

      await sendToOffscreen({
        type: 'ADD_SLICE',
        payload: {
          dataUrl,
          meta: {
            cropRect: rect,
            cropTop: actualOverlap,
            cropBottom: cropBottom,
            scrollY: actualScrollTop,
            dpr
          }
        }
      });
      previousScrollTop = actualScrollTop;
    }
  } finally {
    // Detach debugger if we attached it
    if (isCrossOriginIframe) {
      try {
        await chrome.debugger.detach({ tabId });
      } catch (e) { }
    }
  }

  return { modeOverride: options.modeOverride || 'box' };
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tabs.length) {
    throw new Error('No active tab found.');
  }
  return tabs[0];
}

async function ensureContentScript(tabId) {
  try {
    await sendToTab(tabId, { type: 'PING' });
  } catch (error) {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js']
    });
  }
}

/**
 * Scroll inside an iframe by clicking to focus then sending PageDown via Debugger API.
 */
async function scrollIframeContent(tabId, iframeSrc, scrollAmount, skipFocusClick = false) {
  if (!tabId) return { ok: false, error: 'Missing tabId' };

  try {
    // Get iframe coordinates from content script
    const iframeInfo = await chrome.tabs.sendMessage(tabId, { type: 'GET_IFRAME_COORDS' });
    if (
      !iframeInfo ||
      !Number.isFinite(iframeInfo.x) ||
      !Number.isFinite(iframeInfo.y) ||
      !Number.isFinite(iframeInfo.width) ||
      !Number.isFinite(iframeInfo.height) ||
      iframeInfo.width <= 0 ||
      iframeInfo.height <= 0
    ) {
      return { ok: false, error: 'Could not get iframe coordinates' };
    }

    // Only click to focus if not skipping (first time only)
    if (!skipFocusClick) {
      // Click near the right edge of the iframe (less likely to have hyperlinks)
      const x = iframeInfo.x + iframeInfo.width - 30;
      const y = iframeInfo.y + iframeInfo.height / 2;

      // Click inside iframe to focus it
      await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: x,
        y: y,
        button: 'left',
        clickCount: 1
      });
      await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: x,
        y: y,
        button: 'left',
        clickCount: 1
      });

      await new Promise(r => setTimeout(r, 50));
    }

    // Send PageDown
    await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
      type: 'keyDown',
      windowsVirtualKeyCode: 34,
      key: 'PageDown',
      code: 'PageDown'
    });
    await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
      type: 'keyUp',
      windowsVirtualKeyCode: 34,
      key: 'PageDown',
      code: 'PageDown'
    });

    // Wait longer for scroll to complete and render
    await new Promise(r => setTimeout(r, 300));

    return { ok: true, method: 'debugger-pagedown' };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

async function captureVisible(windowId) {
  let attempts = 0;
  while (attempts < 5) {
    await waitForCaptureSlot();
    try {
      const dataUrl = await chrome.tabs.captureVisibleTab(windowId, {
        format: 'png'
      });
      lastCaptureAt = Date.now();
      captureThrottleMs = Math.max(
        CAPTURE_THROTTLE.minMs,
        Math.floor(captureThrottleMs * CAPTURE_THROTTLE.recover)
      );
      return dataUrl;
    } catch (error) {
      attempts += 1;
      if (isCaptureQuotaError(error) && attempts < 5) {
        captureThrottleMs = Math.min(
          CAPTURE_THROTTLE.maxMs,
          Math.floor(captureThrottleMs * CAPTURE_THROTTLE.backoff)
        );
        await delay(captureThrottleMs);
        continue;
      }
      throw error;
    }
  }
  throw new Error('Failed to capture visible tab.');
}

async function captureVisibleClean(tabId, windowId, message) {
  await sendToTab(tabId, { type: 'HUD_UPDATE', message });
  await sendToTab(tabId, { type: 'HUD_HIDE' });
  const dataUrl = await captureVisible(windowId);
  await sendToTab(tabId, { type: 'HUD_SHOW', message });
  return dataUrl;
}

function enforceSliceLimits(totalSlices, totalHeight, safety) {
  if (totalSlices > safety.maxSlices) {
    throw new Error('Capture too long. Reduce page length or increase overlap.');
  }
  if (totalHeight > safety.maxHeight) {
    throw new Error('Capture exceeds maximum height.');
  }
}

function assertDprStable(initial, current) {
  if (initial !== current) {
    throw new Error('Device pixel ratio changed during capture.');
  }
}

async function sendToTab(tabId, message) {
  return chrome.tabs.sendMessage(tabId, message);
}

async function requestSelection(tabId, message) {
  const selection = await sendToTab(tabId, message);
  if (selection?.cancelled) {
    throw createCancelError();
  }
  return selection;
}

async function sendToOffscreen(message) {
  await ensureOffscreenDocument();
  return chrome.runtime.sendMessage({
    target: 'offscreen',
    ...message
  });
}

function notifyPopup(type, message) {
  safeRuntimeMessage({
    target: 'popup',
    type,
    message
  });
}

function notifyEditor(type, message) {
  safeRuntimeMessage({
    target: 'editor',
    type,
    message
  });
}

function safeRuntimeMessage(payload) {
  try {
    const result = chrome.runtime.sendMessage(payload);
    if (result && typeof result.catch === 'function') {
      result.catch(() => { });
    }
  } catch (error) {
    // Ignore if there is no listening receiver (popup/editor not open).
  }
}

async function openEditor(payload) {
  pendingCapture = {
    settings: payload.settings,
    mode: payload.mode,
    tabId: payload.tabId,
    tabTitle: payload.tabTitle
  };
  await chrome.storage.session.set({ pendingCapture });
  const editorUrl = chrome.runtime.getURL('editor.html');
  try {
    const tab = await chrome.tabs.create({ url: editorUrl, active: true });
    editorTabId = tab.id;
    editorInProgress = true;
  } catch (error) {
    pendingCapture = null;
    editorInProgress = false;
    await chrome.storage.session.remove('pendingCapture');
    throw error;
  }
}

async function handleGetEditorData() {
  const pending = await getPendingCapture();
  if (!pending) {
    throw new Error('No capture available.');
  }
  const preview = await sendToOffscreen({
    type: 'BUILD_PREVIEW',
    payload: { mode: pending.mode }
  });
  if (!preview || preview.error) {
    throw new Error(preview?.error || 'Unable to build preview.');
  }
  return {
    ...preview,
    mode: pending.mode,
    title: pending.tabTitle
  };
}

async function handleExportCapture(payload) {
  const pending = await getPendingCapture();
  if (!pending) {
    throw new Error('No capture available.');
  }
  notifyEditor('EDITOR_STATUS', 'Building export...');
  const settings = mergeSettings(pending.settings);
  if (payload?.settings) {
    deepMerge(settings, payload.settings);
  }
  const exportOptions = settings.export || {};
  const format = exportOptions.format || 'pdf';
  const filenameBase = buildFilename(settings.filename.pattern, {
    title: pending.tabTitle,
    date: formatDateStamp(new Date())
  });
  const extension =
    format === 'pdf'
      ? '.pdf'
      : exportOptions.pngLossless !== false
        ? '.png'
        : '.jpg';

  const response = await sendToOffscreen({
    type: 'BUILD_AND_DOWNLOAD_EXPORT',
    payload: {
      settings,
      modeOverride: pending.mode,
      edits: payload?.edits || {},
      filename: `${filenameBase}${extension}`
    }
  });

  if (!response || response.error) {
    throw new Error(response?.error || 'Failed to build export.');
  }

  let downloadId = response.downloadId;
  const downloadUrl = response.url || response.dataUrl;
  if (!downloadId && downloadUrl) {
    downloadId = await chrome.downloads.download({
      url: downloadUrl,
      filename: response.filename || `${filenameBase}${extension}`,
      saveAs: false
    });
  }
  if (!downloadId) {
    throw new Error('Failed to start export download.');
  }

  notifyEditor('EDITOR_STATUS', 'Saving file...');
  const downloadState = await waitForDownloadCompletion(downloadId);
  if (downloadState === 'interrupted') {
    throw new Error('Download was interrupted.');
  }
  notifyEditor('EDITOR_DONE', 'Export saved.');
  notifyPopup('CAPTURE_DONE', 'Export saved.');
  return { ok: true };
}

async function handleCancelEditor() {
  await finalizeEditor();
  notifyPopup('CAPTURE_ERROR', 'Editor cancelled.');
  return { ok: true };
}

async function finalizeEditor(options = {}) {
  editorInProgress = false;
  pendingCapture = null;
  await chrome.storage.session.remove('pendingCapture');
  await closeOffscreenDocument();
  if (editorTabId && options.closeTab !== false) {
    try {
      await chrome.tabs.remove(editorTabId);
    } catch (error) {
      // Ignore if the tab is already closed.
    }
  }
  editorTabId = null;
}

async function getPendingCapture() {
  if (pendingCapture) {
    return pendingCapture;
  }
  const stored = await chrome.storage.session.get('pendingCapture');
  pendingCapture = stored.pendingCapture || null;
  return pendingCapture;
}

async function waitForDownloadCompletion(downloadId) {
  if (!downloadId) {
    return 'complete';
  }
  return new Promise((resolve) => {
    let resolved = false;
    const timeout = setTimeout(() => finalize('timeout'), 120000);
    const listener = (delta) => {
      if (delta.id !== downloadId || !delta.state) {
        return;
      }
      finalize(delta.state.current);
    };

    function finalize(state) {
      if (resolved) {
        return;
      }
      resolved = true;
      clearTimeout(timeout);
      chrome.downloads.onChanged.removeListener(listener);
      resolve(state || 'complete');
    }

    chrome.downloads.onChanged.addListener(listener);
  });
}

async function waitForCaptureSlot() {
  const elapsed = Date.now() - lastCaptureAt;
  const waitMs = Math.max(0, captureThrottleMs - elapsed);
  if (waitMs > 0) {
    await delay(waitMs);
  }
}

function isCaptureQuotaError(error) {
  const message = (error && error.message) || String(error);
  return message.includes('MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND');
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function ensureOffscreenDocument() {
  if (await hasOffscreenDocument()) {
    return;
  }
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_DOCUMENT_PATH,
    reasons: [chrome.offscreen.Reason.BLOBS],
    justification: 'Render canvases and build export files.'
  });
}

async function closeOffscreenDocument() {
  if (!(await hasOffscreenDocument())) {
    return;
  }
  await chrome.offscreen.closeDocument();
}

async function hasOffscreenDocument() {
  const matchedClients = await clients.matchAll();
  for (const client of matchedClients) {
    if (client.url.endsWith(OFFSCREEN_DOCUMENT_PATH)) {
      return true;
    }
  }
  return false;
}
