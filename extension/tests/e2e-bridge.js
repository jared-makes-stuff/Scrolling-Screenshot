const PT_PER_PX = 72 / 96;

function runtimeSend(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });
}

async function safeSend(label, message) {
  try {
    const response = await runtimeSend(message);
    return response;
  } catch (error) {
    const detail = error?.message || String(error);
    throw new Error(`${label} failed: ${detail}`);
  }
}

async function findOrOpenTab(targetUrl) {
  const matches = await chrome.tabs.query({ url: targetUrl });
  if (matches.length) {
    const tab = matches[0];
    await chrome.tabs.update(tab.id, { active: true });
    return tab;
  }
  const tab = await chrome.tabs.create({ url: targetUrl, active: true });
  await new Promise((resolve) => {
    const listener = (tabId, info) => {
      if (tabId === tab.id && info.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
  return tab;
}

async function runE2ECapture(options) {
  const targetUrl = options?.url;
  if (!targetUrl) {
    throw new Error('Missing target URL.');
  }
  await runtimeSend({ target: 'background', type: 'PING' });
  const tab = await findOrOpenTab(targetUrl);
  const startOptions = {
    mode: options?.mode || 'full',
    capture: {
      overlap: 80,
      waitPreset: 'normal',
      disableAnimations: true,
      hideSticky: false
    },
    pdf: {
      layout: options?.layout || 'paged',
      pageSize: 'A4',
      orientation: 'portrait',
      margins: 'none',
      scaleMode: 'fit',
      scale: 1,
      paginate: (options?.layout || 'paged') === 'paged',
      includeBackground: true,
      lossless: true,
      debug: true
    },
    debug: {
      tabId: tab.id,
      windowId: tab.windowId
    }
  };

  const captureResponse = await safeSend('START_CAPTURE', {
    target: 'background',
    type: 'START_CAPTURE',
    options: startOptions
  });
  if (captureResponse?.error) {
    throw new Error(captureResponse.error);
  }
  if (startOptions.mode === 'fullText') {
    return {
      captureResponse,
      nativePdf: true
    };
  }

  const sessionMetrics = await safeSend('GET_SESSION_METRICS', {
    target: 'offscreen',
    type: 'GET_SESSION_METRICS'
  });
  if (!sessionMetrics || sessionMetrics.sliceCount === 0) {
    throw new Error('Session has no captured slices.');
  }

  const pdfResponse = await safeSend('BUILD_PDF', {
    target: 'offscreen',
    type: 'BUILD_PDF',
    payload: {
      settings: { mode: startOptions.mode, pdf: startOptions.pdf },
      modeOverride: startOptions.mode,
      edits: { cropRect: null, annotations: [] }
    }
  });

  if (pdfResponse?.error) {
    throw new Error(pdfResponse.error);
  }
  const pdfMetrics = pdfResponse.metrics || null;

  let heightCheck = null;
  if (pdfMetrics && sessionMetrics?.baseHeight) {
    const expectedHeightPt =
      (sessionMetrics.baseHeight / (sessionMetrics.dpr || 1)) * PT_PER_PX * (pdfMetrics.scale || 1);
    heightCheck = {
      expectedHeightPt,
      actualHeightPt: pdfMetrics.pageSizes?.[0]?.height || 0,
      pageCount: pdfMetrics.pageCount
    };
  }

  await safeSend('CANCEL_EDITOR', {
    target: 'background',
    type: 'CANCEL_EDITOR'
  });

  return {
    captureResponse,
    sessionMetrics,
    pdfMetrics,
    heightCheck
  };
}

window.runE2ECapture = runE2ECapture;
