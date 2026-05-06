import {
  buildFilename,
  mergeSettings,
  WAIT_PRESETS,
  deepMerge,
  formatDateStamp,
  normalizeSettings
} from './lib/utils/common.js';
import { printPageToPdf } from './lib/core/native-pdf.js';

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
const MAX_EXPORT_ANNOTATIONS = 500;
const MAX_PATH_POINTS = 10000;
const MAX_TEXT_LENGTH = 20000;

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
  if (!message || typeof message !== 'object' || message.target !== 'background') {
    return;
  }
  switch (message.type) {
    case 'PING':
      sendResponse({ ok: true });
      break;
    case 'START_CAPTURE':
      startCapture(message.options, sender)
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
    case 'CANCEL_CAPTURE':
      captureInProgress = false;
      sendResponse({ ok: true });
      return true;
    default:
      sendResponse({ error: 'Unknown background message type.' });
      break;
  }
});

/**
 * Initiates the capture process based on the provided options.
 * @param {Object} options - Configuration options for the capture.
 * @returns {Promise<Object>} - Result of the capture initiation.
 */
async function startCapture(options = {}, sender = null) {
  if (captureInProgress || editorInProgress) {
    return { error: 'A capture or editor is already running.' };
  }
  captureInProgress = true;
  captureThrottleMs = CAPTURE_THROTTLE.minMs;
  lastCaptureAt = 0;
  const settings = mergeSettings(options);
  if (settings.mode !== 'full' && settings.mode !== 'box' && settings.mode !== 'fullText') {
    settings.mode = 'full';
  }
  const directTextPdf = settings.mode === 'fullText';
  const captureMode = directTextPdf ? 'full' : settings.mode;
  let tabId;
  let windowId;
  let tabTitle;
  let captureRestored = false;

  try {
    const debugOptions = getTrustedDebugOptions(options, sender);
    if (debugOptions?.tabId) {
      const tab = await chrome.tabs.get(debugOptions.tabId);
      tabId = tab.id;
      windowId = debugOptions.windowId ?? tab.windowId;
      tabTitle = tab.title;
    } else {
      const tab = await getActiveTab();
      tabId = tab.id;
      windowId = tab.windowId;
      tabTitle = tab.title;
    }

    await ensureContentScript(tabId);

    if (directTextPdf) {
      await sendToTab(tabId, { type: 'PREPARE_CAPTURE', options: settings });
      const downloadId = await downloadNativePagePdf(tabId, settings, tabTitle);
      await sendToTab(tabId, { type: 'RESTORE_CAPTURE' });
      captureRestored = true;
      const downloadState = await waitForDownloadCompletion(downloadId);
      if (downloadState === 'interrupted') {
        throw new Error('Download was interrupted.');
      }
      notifyPopup('CAPTURE_DONE', 'Native full-page PDF saved.');
      return { ok: true, downloaded: true };
    }

    await ensureOffscreenDocument();
    await sendToTab(tabId, { type: 'HUD_SHOW', message: 'Preparing capture...' });
    await sendToTab(tabId, { type: 'PREPARE_CAPTURE', options: settings });

    const metrics = await sendToTab(tabId, { type: 'GET_METRICS' });
    await sendToOffscreen({
      type: 'RESET_SESSION',
      payload: { mode: captureMode }
    });

    let editorMode = captureMode;
    if (captureMode === 'full') {
      const result = await captureFullPage(tabId, windowId, settings, metrics);
      editorMode = result.modeOverride;
    } else if (captureMode === 'box') {
      const result = await captureScrollableBox(tabId, windowId, settings);
      editorMode = result.modeOverride;
    } else {
      throw new Error('Unknown capture mode.');
    }

    await sendToTab(tabId, { type: 'HUD_UPDATE', message: 'Preparing editor...' });
    await sendToTab(tabId, { type: 'RESTORE_CAPTURE' });
    captureRestored = true;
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
      if (!captureRestored) {
        await sendToTab(tabId, { type: 'RESTORE_CAPTURE' });
      }
      if (!directTextPdf) {
        await sendToTab(tabId, { type: 'HUD_HIDE' });
      }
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

function getTrustedDebugOptions(options, sender) {
  if (!options?.debug?.tabId || !isExtensionPageSender(sender)) {
    return null;
  }
  const tabId = Number(options.debug.tabId);
  const windowId = Number(options.debug.windowId);
  if (!Number.isInteger(tabId) || tabId < 0) {
    return null;
  }
  return {
    tabId,
    windowId: Number.isInteger(windowId) ? windowId : undefined
  };
}

function isExtensionPageSender(sender) {
  const extensionOrigin = chrome.runtime.getURL('');
  return typeof sender?.url === 'string' && sender.url.startsWith(extensionOrigin);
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
  const rect = selection.rect;
  const dpr = selection.dpr;
  let scrollHeight = selection.scrollHeight;
  let clientHeight = selection.clientHeight;
  const overlap = settings.capture.overlap;
  const waitMs = options.waitMs ?? (WAIT_PRESETS[settings.scrollBox.waitPreset] || 150);
  const lockWindowScroll = options.lockWindowScroll ?? settings.scrollBox.lockWindowScroll;
  const isCrossOriginIframe = selection.isIframe &&
    selection.iframeScrollInfo &&
    !selection.iframeScrollInfo.isSameOrigin;

  if (selection.isIframe && selection.iframeScrollInfo) {
    let iframeMsg = 'Iframe detected - attempting to capture scrollable content.';
    if (isCrossOriginIframe) {
      iframeMsg = 'Cross-origin iframe detected - capturing visible iframe area only.';
    }
    await sendToTab(tabId, {
      type: 'HUD_UPDATE',
      message: iframeMsg
    });
  }

  let totalHeight = isCrossOriginIframe
    ? clientHeight
    : (selection.isScrollable || selection.isIframe ? scrollHeight : clientHeight);

  const step = Math.max(1, clientHeight - overlap);
  let totalSlices = Math.ceil((totalHeight - clientHeight) / step) + 1;

  let previousScrollTop = null;
  enforceSliceLimits(totalSlices, totalHeight, settings.safety);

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

    totalHeight = isCrossOriginIframe
      ? clientHeight
      : (selection.isScrollable || selection.isIframe ? scrollHeight : clientHeight);
    totalSlices = Math.ceil((totalHeight - clientHeight) / step) + 1;
    enforceSliceLimits(totalSlices, totalHeight, settings.safety);

    const delta =
      previousScrollTop === null ? clientHeight : Math.max(0, actualScrollTop - previousScrollTop);

    if (previousScrollTop !== null && delta < 1) {
      break;
    }

    const actualOverlap =
      previousScrollTop === null ? 0 : Math.max(0, clientHeight - delta);
    const visibleHeight = Math.min(clientHeight, totalHeight - actualScrollTop);
    const cropBottom = clientHeight - visibleHeight;

    if (!captureInProgress) throw createCancelError();

    const dataUrl = await captureVisibleClean(
      tabId,
      windowId,
      `Capturing slice ${index + 1} of ${totalSlices}...`
    );

    await sendToOffscreen({
      type: 'ADD_SLICE',
      payload: {
        dataUrl,
        meta: {
          cropRect: rect,
          cropTop: actualOverlap,
          cropBottom,
          scrollY: actualScrollTop,
          dpr
        }
      }
    });
    previousScrollTop = actualScrollTop;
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
  const response = await chrome.tabs.sendMessage(tabId, message);
  if (response?.error) {
    throw new Error(response.error);
  }
  return response;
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
  const response = await chrome.runtime.sendMessage({
    target: 'offscreen',
    ...message
  });
  if (response?.error) {
    throw new Error(response.error);
  }
  return response;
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
  const exportPayload = normalizeExportPayload(payload);
  const pending = await getPendingCapture();
  if (!pending) {
    throw new Error('No capture available.');
  }
  notifyEditor('EDITOR_STATUS', 'Building export...');
  let settings = mergeSettings(pending.settings);
  if (exportPayload.settings) {
    deepMerge(settings, exportPayload.settings);
    settings = normalizeSettings(settings);
  }
  const downloadId = await downloadCaptureExport({
    settings,
    mode: pending.mode,
    tabTitle: pending.tabTitle,
    edits: exportPayload.edits
  });
  notifyEditor('EDITOR_STATUS', 'Saving file...');
  const downloadState = await waitForDownloadCompletion(downloadId);
  if (downloadState === 'interrupted') {
    throw new Error('Download was interrupted.');
  }
  notifyEditor('EDITOR_DONE', 'Export saved.');
  notifyPopup('CAPTURE_DONE', 'Export saved.');
  return { ok: true };
}

async function downloadCaptureExport({ settings, mode, tabTitle, edits }) {
  const exportOptions = settings.export || {};
  const format = exportOptions.format || 'pdf';
  const filenameBase = buildFilename(settings.filename.pattern, {
    title: tabTitle,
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
      modeOverride: mode,
      edits,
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
  return downloadId;
}

async function downloadNativePagePdf(tabId, settings, tabTitle) {
  const pdfData = await printPageToPdf(tabId, settings);
  const filenameBase = buildFilename(settings.filename.pattern, {
    title: tabTitle,
    date: formatDateStamp(new Date())
  });
  return chrome.downloads.download({
    url: `data:application/pdf;base64,${pdfData}`,
    filename: `${filenameBase}.pdf`,
    saveAs: false
  });
}

function normalizeExportPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    return { settings: null, edits: {} };
  }
  return {
    settings: payload.settings && typeof payload.settings === 'object' ? payload.settings : null,
    edits: normalizeExportEdits(payload.edits)
  };
}

function normalizeExportEdits(edits) {
  if (!edits || typeof edits !== 'object') {
    return {};
  }
  const normalized = {
    cropRect: normalizePlainRect(edits.cropRect),
    annotations: []
  };
  if (!Array.isArray(edits.annotations)) {
    return normalized;
  }
  normalized.annotations = edits.annotations
    .slice(0, MAX_EXPORT_ANNOTATIONS)
    .map(normalizeAnnotation)
    .filter(Boolean);
  return normalized;
}

function normalizePlainRect(rect) {
  if (!rect || typeof rect !== 'object') {
    return null;
  }
  const x = Number(rect.x);
  const y = Number(rect.y);
  const width = Number(rect.width);
  const height = Number(rect.height);
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
    return null;
  }
  return { x, y, width, height };
}

function normalizeAnnotation(annotation) {
  if (!annotation || typeof annotation !== 'object') {
    return null;
  }
  if (annotation.type === 'path') {
    const points = Array.isArray(annotation.points)
      ? annotation.points.slice(0, MAX_PATH_POINTS).map(normalizePoint).filter(Boolean)
      : [];
    if (points.length < 2) {
      return null;
    }
    return {
      type: 'path',
      points,
      color: normalizeColor(annotation.color),
      strokeWidth: normalizeNumber(annotation.strokeWidth)
    };
  }
  if (
    annotation.type === 'rect' ||
    annotation.type === 'ellipse' ||
    annotation.type === 'triangle' ||
    annotation.type === 'arrow'
  ) {
    const rect = normalizePlainRect(annotation);
    if (!rect) {
      return null;
    }
    return {
      type: annotation.type,
      ...rect,
      color: normalizeColor(annotation.color),
      strokeWidth: normalizeNumber(annotation.strokeWidth),
      fillColor: normalizeColor(annotation.fillColor)
    };
  }
  if (annotation.type === 'text') {
    return {
      type: 'text',
      x: normalizeNumber(annotation.x),
      y: normalizeNumber(annotation.y),
      text: String(annotation.text || '').slice(0, MAX_TEXT_LENGTH),
      color: normalizeColor(annotation.color),
      fontSize: normalizeNumber(annotation.fontSize),
      fontFamily: typeof annotation.fontFamily === 'string' ? annotation.fontFamily.slice(0, 200) : '',
      bold: Boolean(annotation.bold),
      italic: Boolean(annotation.italic),
      underline: Boolean(annotation.underline),
      baseline: annotation.baseline === 'superscript' || annotation.baseline === 'subscript'
        ? annotation.baseline
        : 'normal',
      boxWidth: normalizeNumber(annotation.boxWidth),
      boxHeight: normalizeNumber(annotation.boxHeight)
    };
  }
  return null;
}

function normalizePoint(point) {
  if (!point || typeof point !== 'object') {
    return null;
  }
  const x = Number(point.x);
  const y = Number(point.y);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

function normalizeNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function normalizeColor(value) {
  if (typeof value !== 'string') {
    return '';
  }
  return value.slice(0, 64);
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
  const initialState = await getDownloadState(downloadId);
  if (isTerminalDownloadState(initialState)) {
    return initialState;
  }
  return new Promise((resolve) => {
    let resolved = false;
    const poll = setInterval(() => {
      getDownloadState(downloadId)
        .then((state) => {
          if (isTerminalDownloadState(state)) {
            finalize(state);
          }
        })
        .catch(() => { });
    }, 250);
    const timeout = setTimeout(() => {
      getDownloadState(downloadId)
        .then((state) => finalize(state || 'timeout'))
        .catch(() => finalize('timeout'));
    }, 120000);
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
      clearInterval(poll);
      chrome.downloads.onChanged.removeListener(listener);
      resolve(state || 'complete');
    }

    chrome.downloads.onChanged.addListener(listener);
  });
}

async function getDownloadState(downloadId) {
  const items = await chrome.downloads.search({ id: downloadId });
  return items?.[0]?.state || null;
}

function isTerminalDownloadState(state) {
  return state === 'complete' || state === 'interrupted';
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
