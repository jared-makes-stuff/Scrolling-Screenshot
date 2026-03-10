
import { SessionManager } from './lib/core/session.js';
import {
  dataUrlToBitmap,
  buildPreviewFromSlices,
  blobToDataUrl
} from './lib/core/image-ops.js';
import { detectPages } from './lib/core/page-detect.js';
import { buildPdf, buildExportBlob } from './lib/core/pdf-builder.js';
import { formatDateStamp } from './lib/utils/common.js';

const sessionManager = new SessionManager();
const keepAlivePort = chrome.runtime.connect({ name: 'offscreen-keepalive' });

setInterval(() => {
  try {
    keepAlivePort.postMessage({ type: 'ping' });
  } catch (error) {
    // Ignore disconnects
  }
}, 20000);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target !== 'offscreen') {
    return;
  }

  const handleAsync = (promise) => {
    promise
      .then((payload) => sendResponse(payload || { ok: true }))
      .catch((error) => sendResponse({ error: error.message }));
    return true;
  };

  switch (message.type) {
    case 'RESET_SESSION':
      sessionManager.reset(message.payload?.mode);
      sendResponse({ ok: true });
      break;

    case 'ADD_SLICE':
      return handleAsync(performAddSlice(message.payload));

    case 'DETECT_PAGES':
      return handleAsync(
        detectPages(sessionManager.slices, message.payload).then((result) => {
          sessionManager.detectedCandidates = result.candidates;
          sessionManager.detectedPages = result.ordered;
          return result;
        })
      );

    case 'SET_MANUAL_PAGE_RECT':
      sessionManager.manualRect = message.payload;
      sendResponse({ ok: true });
      break;

    case 'SET_CROP_RECT':
      sessionManager.cropRect = normalizeCropRect(message.payload);
      sendResponse({ ok: true });
      break;

    case 'BUILD_PREVIEW':
      return handleAsync(
        performBuildPreview(message.payload, sessionManager)
      );

    case 'BUILD_EXPORT':
      return handleAsync(
        buildExportBlob(sessionManager.slices, message.payload, sessionManager)
          .then(({ blob, mime }) => blobToDataUrl(blob).then((dataUrl) => ({ dataUrl, mime })))
      );

    case 'BUILD_AND_DOWNLOAD_EXPORT':
      return handleAsync(
        performBuildAndDownloadExport(message.payload)
      );

    case 'BUILD_PDF':
      return handleAsync(
        buildPdf(sessionManager.slices, message.payload, sessionManager)
          .then((result) => ({
            buffer: result.buffer,
            metrics: result.metrics || null
          }))
      );

    case 'GET_SESSION_METRICS':
      sendResponse(sessionManager.getMetrics());
      break;

    case 'BUILD_AND_DOWNLOAD_PDF':
      return handleAsync(
        performBuildAndDownloadPdf(message.payload)
      );

    default:
      sendResponse({ error: 'Unknown message type.' });
  }
});

async function performAddSlice(payload) {
  const bitmap = await dataUrlToBitmap(payload.dataUrl);
  sessionManager.addSlice({
    bitmap,
    width: bitmap.width,
    height: bitmap.height,
    meta: payload.meta
  });
}

function normalizeCropRect(payload) {
  if (!payload || !payload.rect) {
    return null;
  }
  const rect = payload.rect;
  return {
    rect: {
      x: Math.max(0, Math.round(rect.x)),
      y: Math.max(0, Math.round(rect.y)),
      width: Math.max(1, Math.round(rect.width)),
      height: Math.max(1, Math.round(rect.height))
    },
    mode: payload.mode || 'full'
  };
}

async function performBuildPreview(payload, session) {
  const mode = payload?.mode || session.mode || 'full';
  if (!session.slices.length) {
    throw new Error('No captured content to preview.');
  }
  return buildPreviewFromSlices(session.slices, mode);
}

async function performBuildAndDownloadExport(payload) {
  const { blob, mime } = await buildExportBlob(sessionManager.slices, payload, sessionManager);
  const filename = payload?.filename || `capture-${formatDateStamp(new Date())}`;
  const url = URL.createObjectURL(blob);
  setTimeout(() => URL.revokeObjectURL(url), 60000); // Cleanup after 1 min
  return { url, filename, mime };
}

async function performBuildAndDownloadPdf(payload) {
  const result = await buildPdf(sessionManager.slices, payload, sessionManager);
  if (!result || !result.buffer) {
    throw new Error('Failed to build PDF.');
  }
  const blob = new Blob([result.buffer], { type: 'application/pdf' });
  const filename = payload.filename || `capture-${formatDateStamp(new Date())}.pdf`;
  const url = URL.createObjectURL(blob);
  setTimeout(() => URL.revokeObjectURL(url), 60000); // Cleanup after 1 min
  return { url, filename };
}
