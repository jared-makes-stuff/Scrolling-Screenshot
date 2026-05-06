const logEl = document.getElementById('log');
const runButton = document.getElementById('runTests');

function logLine(text, status) {
  const line = document.createElement('div');
  line.textContent = text;
  if (status === 'pass') {
    line.classList.add('pass');
  } else if (status === 'fail') {
    line.classList.add('fail');
  }
  logEl.appendChild(line);
}

function clearLog() {
  logEl.textContent = '';
}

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

async function ensureOffscreen() {
  if (!chrome.offscreen) {
    throw new Error('Offscreen API unavailable in this context.');
  }
  if (chrome.offscreen.hasDocument) {
    const has = await chrome.offscreen.hasDocument();
    if (has) {
      return;
    }
  }
  try {
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: [chrome.offscreen.Reason?.BLOBS || 'BLOBS'],
      justification: 'Automated export tests.'
    });
  } catch (error) {
    const message = error?.message || String(error);
    if (!message.includes('Only a single offscreen document may be created')) {
      throw error;
    }
  }
}

async function sendOffscreen(type, payload) {
  const response = await runtimeSend({
    target: 'offscreen',
    type,
    payload
  });
  if (response && response.error) {
    throw new Error(response.error);
  }
  return response;
}

function createMasterCanvas(width, height, dpr) {
  const canvas = document.createElement('canvas');
  const scale = dpr || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  if (scale !== 1) {
    ctx.scale(scale, scale);
  }
  ctx.fillStyle = '#f6f7fb';
  ctx.fillRect(0, 0, width, height);
  for (let y = 0; y < height; y += 200) {
    ctx.fillStyle = y % 400 === 0 ? '#e8ecf8' : '#dfe5f5';
    ctx.fillRect(0, y, width, 120);
    ctx.fillStyle = '#2b2f3a';
    ctx.font = '200 36px "Poppins", "Segoe UI", Arial, sans-serif';
    ctx.fillText(`MARK ${Math.floor(y / 200) + 1}`, 40, y + 70);
  }
  ctx.strokeStyle = '#1e2233';
  ctx.lineWidth = 4;
  ctx.strokeRect(12, 12, width - 24, height - 24);
  return canvas;
}

function buildSlices({
  width,
  viewportHeight,
  totalHeight,
  overlap,
  dpr = 1
}) {
  const master = createMasterCanvas(width, totalHeight, dpr);
  const slices = [];
  const step = Math.max(1, viewportHeight - overlap);
  let previousScrollY = null;

  for (let index = 0; index < 1000; index += 1) {
    const scrollY = Math.min(index * step, totalHeight - viewportHeight);
    const visibleHeight = Math.min(viewportHeight, totalHeight - scrollY);
    const delta =
      previousScrollY === null ? viewportHeight : Math.max(0, scrollY - previousScrollY);
    const cropTop = previousScrollY === null ? 0 : Math.max(0, viewportHeight - delta);
    const cropBottom = viewportHeight - visibleHeight;

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(viewportHeight * dpr);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(
      master,
      0,
      Math.round(scrollY * dpr),
      Math.round(width * dpr),
      Math.round(viewportHeight * dpr),
      0,
      0,
      Math.round(width * dpr),
      Math.round(viewportHeight * dpr)
    );
    ctx.fillStyle = '#0b0d15';
    ctx.font = `200 ${Math.round(18 * dpr)}px "Poppins", "Segoe UI", Arial, sans-serif`;
    ctx.fillText(`SLICE ${index + 1}`, Math.round((width - 160) * dpr), Math.round(32 * dpr));

    slices.push({
      dataUrl: canvas.toDataURL('image/png'),
      meta: {
        cropRect: { x: 0, y: 0, width, height: viewportHeight },
        cropTop,
        cropBottom,
        scrollY,
        dpr
      }
    });

    previousScrollY = scrollY;
    if (scrollY >= totalHeight - viewportHeight) {
      break;
    }
  }

  return slices;
}

const PT_PER_PX = 72 / 96;

async function decodeImageSize(dataUrl) {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  return { width: img.width, height: img.height };
}

function expect(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function testManifestPermissions() {
  const manifest = chrome.runtime.getManifest();
  const permissions = manifest.permissions || [];
  const optionalPermissions = manifest.optional_permissions || [];
  const hostPermissions = [
    ...(manifest.host_permissions || []),
    ...(manifest.optional_host_permissions || []),
    ...permissions
  ];

  expect(permissions.includes('debugger'), 'Native PDF mode requires the required debugger permission.');
  expect(!optionalPermissions.includes('debugger'), 'Debugger cannot be listed as optional.');
  expect(!hostPermissions.includes('<all_urls>'), 'Manifest should not request <all_urls>.');

  return { name: 'manifest-permissions' };
}

async function testSettingsNormalization() {
  const { DEFAULT_SETTINGS, mergeSettings } = await import('../lib/utils/common.js');
  const hostile = JSON.parse(`{
    "__proto__": { "polluted": true },
    "mode": "admin",
    "capture": {
      "overlap": 999,
      "redactSelectors": ".secret"
    },
    "scrollBox": {
      "deprecatedDebuggerSetting": "yes"
    },
    "safety": {
      "maxExportPixels": 999999999999
    }
  }`);

  const settings = mergeSettings(hostile);
  const textPdfSettings = mergeSettings({ mode: 'fullText' });
  expect(settings.mode === DEFAULT_SETTINGS.mode, 'Invalid mode was not normalized.');
  expect(textPdfSettings.mode === 'fullText', 'Full text PDF mode was not preserved.');
  expect(settings.capture.overlap === 200, `Overlap was not clamped: ${settings.capture.overlap}`);
  expect(settings.capture.redactSelectors === '.secret', 'Redaction selector was not preserved.');
  expect(
    !Object.prototype.hasOwnProperty.call(settings.scrollBox, 'deprecatedDebuggerSetting'),
    'Unknown scrollBox keys were preserved.'
  );
  expect(settings.safety.maxExportPixels === 500000000, 'Export pixel cap was not clamped.');
  expect(!({}).polluted, 'Prototype pollution guard failed.');

  return { name: 'settings-normalization' };
}

async function testOffscreenRejectsInvalidSlice() {
  await sendOffscreen('RESET_SESSION', { mode: 'full' });
  const response = await runtimeSend({
    target: 'offscreen',
    type: 'ADD_SLICE',
    payload: {
      dataUrl: 'javascript:alert(1)',
      meta: {
        cropRect: { x: 0, y: 0, width: 100, height: 100 },
        dpr: 1
      }
    }
  });

  expect(response?.error?.includes('Invalid slice image data'), 'Invalid slice payload was accepted.');
  return { name: 'offscreen-invalid-slice-validation' };
}

async function testUnknownMessagesReturnErrors() {
  const backgroundResponse = await runtimeSend({
    target: 'background',
    type: 'UNKNOWN_TEST_MESSAGE'
  });
  expect(
    backgroundResponse?.error === 'Unknown background message type.',
    'Unknown background message did not return an explicit error.'
  );

  const offscreenResponse = await runtimeSend({
    target: 'offscreen',
    type: 'UNKNOWN_TEST_MESSAGE'
  });
  expect(
    offscreenResponse?.error === 'Unknown message type.',
    'Unknown offscreen message did not return an explicit error.'
  );

  return { name: 'unknown-message-errors' };
}

async function testContinuousPdfSinglePage() {
  const width = 1200;
  const viewportHeight = 800;
  const overlap = 100;
  const totalHeight = 4300;

  await sendOffscreen('RESET_SESSION', { mode: 'full' });
  const slices = buildSlices({ width, viewportHeight, totalHeight, overlap });
  for (const slice of slices) {
    await sendOffscreen('ADD_SLICE', slice);
  }

  const result = await sendOffscreen('BUILD_PDF', {
    settings: {
      mode: 'full',
      pdf: {
        pageSize: 'a4',
        orientation: 'portrait',
        margins: 'none',
        scaleMode: 'fit',
        scale: 1,
        paginate: false,
        includeBackground: true,
        lossless: true,
        debug: true
      }
    },
    modeOverride: 'full',
    edits: { cropRect: null, annotations: [] }
  });

  expect(result && result.buffer, 'No PDF buffer returned.');
  const metrics = result.metrics;
  expect(metrics, 'Missing debug metrics from PDF build.');
  expect(metrics.pageCount === 1, `Expected single page, got ${metrics.pageCount}.`);
  expect(metrics.pageSizes.length === 1, 'Expected a single page size entry.');
  const widthPt = metrics.pageSizes[0].width;
  const height = metrics.pageSizes[0].height;
  const maxHeightPt = 14400;
  const expectedScale = Math.min(1, maxHeightPt / (totalHeight * PT_PER_PX));
  const expectedWidthPt = width * PT_PER_PX * expectedScale;
  expect(
    Math.abs(widthPt - expectedWidthPt) < 8,
    `Unexpected PDF width: ${widthPt}`
  );
  const expectedHeight = totalHeight * PT_PER_PX * expectedScale;
  expect(
    Math.abs(height - expectedHeight) < 15,
    `Continuous height mismatch: got ${height.toFixed(2)} vs ${expectedHeight.toFixed(2)}`
  );

  return { name: 'continuous-pdf-single-page', height, width: widthPt };
}

async function testContinuousPngExport() {
  const width = 900;
  const viewportHeight = 700;
  const overlap = 80;
  const totalHeight = 2800;

  await sendOffscreen('RESET_SESSION', { mode: 'full' });
  const slices = buildSlices({ width, viewportHeight, totalHeight, overlap });
  for (const slice of slices) {
    await sendOffscreen('ADD_SLICE', slice);
  }

  const result = await sendOffscreen('BUILD_EXPORT', {
    settings: {
      mode: 'full',
      export: { format: 'png', pngLossless: true, pngQuality: 0.92 },
      pdf: {}
    },
    edits: { cropRect: null, annotations: [] }
  });

  expect(result && result.dataUrl, 'No PNG data URL returned.');
  const size = await decodeImageSize(result.dataUrl);
  expect(size.height >= totalHeight - 2, `PNG height mismatch: ${size.height}`);

  return { name: 'continuous-png-export', height: size.height, width: size.width };
}

async function testDetectedPdfManualCrop() {
  const width = 700;
  const viewportHeight = 600;
  const totalHeight = 600;
  const cropRect = { x: 20, y: 30, width: 360, height: 300 };

  await sendOffscreen('RESET_SESSION', { mode: 'full' });
  const slices = buildSlices({ width, viewportHeight, totalHeight, overlap: 80 });
  for (const slice of slices) {
    await sendOffscreen('ADD_SLICE', slice);
  }
  await sendOffscreen('SET_MANUAL_PAGE_RECT', {
    rect: { x: 0, y: 0, width: 520, height: 480 },
    dpr: 1
  });

  const result = await sendOffscreen('BUILD_PDF', {
    settings: {
      mode: 'full',
      pdf: {
        layout: 'detected',
        includeBackground: true,
        lossless: true,
        debug: true
      },
      document: {
        maxPages: 1,
        paddingInset: 0
      }
    },
    modeOverride: 'full',
    edits: { cropRect, annotations: [] }
  });

  expect(result && result.buffer, 'No detected PDF buffer returned.');
  const metrics = result.metrics;
  expect(metrics, 'Missing debug metrics for detected crop PDF.');
  expect(metrics.pageCount === 1, `Expected one detected page, got ${metrics.pageCount}.`);
  const page = metrics.pageSizes[0];
  expect(Math.abs(page.width - cropRect.width * PT_PER_PX) < 8, `Detected crop width mismatch: ${page.width}`);
  expect(Math.abs(page.height - cropRect.height * PT_PER_PX) < 8, `Detected crop height mismatch: ${page.height}`);

  return { name: 'detected-pdf-manual-crop', pages: metrics.pageCount };
}

async function testContinuousPdfHighDpr() {
  const width = 1100;
  const viewportHeight = 800;
  const overlap = 90;
  const totalHeight = 4200;
  const dpr = 2;

  await sendOffscreen('RESET_SESSION', { mode: 'full' });
  const slices = buildSlices({ width, viewportHeight, totalHeight, overlap, dpr });
  for (const slice of slices) {
    await sendOffscreen('ADD_SLICE', slice);
  }

  const result = await sendOffscreen('BUILD_PDF', {
    settings: {
      mode: 'full',
      pdf: {
        pageSize: 'a4',
        orientation: 'portrait',
        margins: 'none',
        scaleMode: 'fit',
        scale: 1,
        paginate: false,
        includeBackground: true,
        lossless: true,
        debug: true
      }
    },
    modeOverride: 'full',
    edits: { cropRect: null, annotations: [] }
  });

  expect(result && result.buffer, 'No PDF buffer returned.');
  const metrics = result.metrics;
  expect(metrics, 'Missing debug metrics for dpr2 PDF.');
  expect(metrics.pageCount === 1, `Expected single page, got ${metrics.pageCount}.`);
  const widthPt = metrics.pageSizes[0].width;
  const height = metrics.pageSizes[0].height;
  const maxHeightPt = 14400;
  const expectedScale = Math.min(1, maxHeightPt / (totalHeight * PT_PER_PX));
  const expectedWidthPt = width * PT_PER_PX * expectedScale;
  expect(
    Math.abs(widthPt - expectedWidthPt) < 8,
    `Unexpected PDF width: ${widthPt}`
  );
  const expectedHeight = totalHeight * PT_PER_PX * expectedScale;
  expect(
    Math.abs(height - expectedHeight) < 15,
    `DPR2 height mismatch: got ${height.toFixed(2)} vs ${expectedHeight.toFixed(2)}`
  );

  return { name: 'continuous-pdf-dpr2', height, width: widthPt };
}

async function testContinuousPdfTallSinglePage() {
  const width = 1200;
  const viewportHeight = 900;
  const overlap = 100;
  const totalHeight = 32000;

  await sendOffscreen('RESET_SESSION', { mode: 'full' });
  const slices = buildSlices({ width, viewportHeight, totalHeight, overlap });
  for (const slice of slices) {
    await sendOffscreen('ADD_SLICE', slice);
  }

  const result = await sendOffscreen('BUILD_PDF', {
    settings: {
      mode: 'full',
      pdf: {
        pageSize: 'a4',
        orientation: 'portrait',
        margins: 'none',
        scaleMode: 'fit',
        scale: 1,
        paginate: false,
        includeBackground: true,
        lossless: true,
        debug: true
      }
    },
    modeOverride: 'full',
    edits: { cropRect: null, annotations: [] }
  });

  expect(result && result.buffer, 'No PDF buffer returned.');
  const metrics = result.metrics;
  expect(metrics, 'Missing debug metrics for multi-page PDF.');
  expect(metrics.pageCount === 1, `Expected a single page, got ${metrics.pageCount}.`);
  const widthPt = metrics.pageSizes[0].width;
  const height = metrics.pageSizes[0].height;
  const maxHeightPt = 14400;
  const expectedScale = Math.min(1, maxHeightPt / (totalHeight * PT_PER_PX));
  const expectedWidthPt = width * PT_PER_PX * expectedScale;
  expect(
    Math.abs(widthPt - expectedWidthPt) < 8,
    `Unexpected PDF width: ${widthPt}`
  );
  const expectedHeight = totalHeight * PT_PER_PX * expectedScale;
  expect(
    Math.abs(height - expectedHeight) < 25,
    `Tall continuous height mismatch: got ${height.toFixed(2)} vs ${expectedHeight.toFixed(2)}`
  );

  return { name: 'continuous-pdf-tall-single-page', pages: metrics.pageCount };
}

async function runTests() {
  clearLog();
  await ensureOffscreen();

  const results = [];
  const tests = [
    testManifestPermissions,
    testSettingsNormalization,
    testOffscreenRejectsInvalidSlice,
    testUnknownMessagesReturnErrors,
    testContinuousPdfSinglePage,
    testContinuousPngExport,
    testDetectedPdfManualCrop,
    testContinuousPdfHighDpr,
    testContinuousPdfTallSinglePage
  ];

  for (const test of tests) {
    try {
      const detail = await test();
      results.push({ name: detail.name, ok: true, detail });
      logLine(`PASS ${detail.name}`, 'pass');
    } catch (error) {
      results.push({ name: test.name, ok: false, error: error.message });
      logLine(`FAIL ${test.name}: ${error.message}`, 'fail');
    }
  }

  return results;
}

runButton?.addEventListener('click', () => {
  runTests().catch((error) => {
    logLine(`Runner error: ${error.message}`, 'fail');
  });
});

window.runTests = runTests;
