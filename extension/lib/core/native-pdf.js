const MAX_NATIVE_PDF_DIMENSION_IN = 200;
const CSS_PX_PER_IN = 96;
const DEFAULT_NATIVE_PDF_WIDTH_PX = 816;
const DEFAULT_NATIVE_PDF_HEIGHT_PX = 1056;
const MIN_NATIVE_PDF_SCALE = 0.1;
const MAX_NATIVE_PDF_SCALE = 2;
const NATIVE_PDF_GUARD_BAND_PX = 32;

export async function printPageToPdf(tabId, settings) {
  const target = { tabId };
  try {
    await chrome.debugger.attach(target, '1.3');
  } catch (error) {
    throw new Error(formatNativePdfError(error));
  }

  let mediaEmulated = false;
  try {
    await chrome.debugger.sendCommand(target, 'Page.enable');
    await chrome.debugger.sendCommand(target, 'Runtime.enable');
    await chrome.debugger.sendCommand(target, 'Emulation.setEmulatedMedia', { media: 'screen' });
    mediaEmulated = true;
    const metrics = await chrome.debugger.sendCommand(target, 'Page.getLayoutMetrics');
    const domSize = await getNativePdfDomSize(target);
    const { width: cssWidth, height: cssHeight } = resolveNativePdfSize(metrics, domSize);
    const widthIn = (cssWidth + NATIVE_PDF_GUARD_BAND_PX) / CSS_PX_PER_IN;
    const heightIn = (cssHeight + NATIVE_PDF_GUARD_BAND_PX) / CSS_PX_PER_IN;
    const pageWidthIn = Math.min(MAX_NATIVE_PDF_DIMENSION_IN, widthIn);
    const pageHeightIn = Math.min(MAX_NATIVE_PDF_DIMENSION_IN, heightIn);
    const isDimensionCapped =
      pageWidthIn < widthIn || pageHeightIn < heightIn;
    const dimensionScale = Math.min(
      1,
      pageWidthIn / widthIn,
      pageHeightIn / heightIn
    );
    const userScale = settings.pdf?.scaleMode === 'custom'
      ? Number(settings.pdf.scale) || 1
      : 1;
    const scale = Math.min(MAX_NATIVE_PDF_SCALE, Math.max(MIN_NATIVE_PDF_SCALE, userScale * dimensionScale));
    const printOptions = {
      printBackground: settings.pdf?.includeBackground !== false,
      landscape: settings.pdf?.orientation === 'landscape',
      displayHeaderFooter: false,
      marginTop: 0,
      marginBottom: 0,
      marginLeft: 0,
      marginRight: 0,
      paperWidth: pageWidthIn,
      paperHeight: pageHeightIn,
      preferCSSPageSize: false,
      scale
    };
    if (!isDimensionCapped) {
      printOptions.pageRanges = '1';
    }
    const result = await chrome.debugger.sendCommand(target, 'Page.printToPDF', printOptions);
    if (!result?.data) {
      throw new Error('Chrome did not return PDF data.');
    }
    return result.data;
  } catch (error) {
    throw new Error(formatNativePdfError(error));
  } finally {
    if (mediaEmulated) {
      try {
        await chrome.debugger.sendCommand(target, 'Emulation.setEmulatedMedia', { media: '' });
      } catch (error) {
        // Ignore media reset errors; detach below clears the session.
      }
    }
    try {
      await chrome.debugger.detach(target);
    } catch (error) {
      // Ignore detach errors; Chrome may already have detached the session.
    }
  }
}

async function getNativePdfDomSize(target) {
  const expression = `(() => {
    const root = document.documentElement;
    const body = document.body;
    const values = [
      root?.scrollWidth, root?.offsetWidth, root?.clientWidth,
      body?.scrollWidth, body?.offsetWidth, body?.clientWidth,
      window.innerWidth,
      root?.scrollHeight, root?.offsetHeight, root?.clientHeight,
      body?.scrollHeight, body?.offsetHeight, body?.clientHeight,
      window.innerHeight
    ].map((value) => Number(value) || 0);
    return {
      width: Math.max(...values.slice(0, 7)),
      height: Math.max(...values.slice(7))
    };
  })()`;
  let result;
  try {
    result = await chrome.debugger.sendCommand(target, 'Runtime.evaluate', {
      expression,
      returnByValue: true
    });
  } catch (error) {
    return null;
  }
  if (result?.exceptionDetails) {
    return null;
  }
  return normalizeNativePdfSize(result.result?.value);
}

function resolveNativePdfSize(metrics, domSize) {
  const metricSize = normalizeNativePdfSize(metrics?.cssContentSize || metrics?.contentSize);
  return {
    width: Math.max(DEFAULT_NATIVE_PDF_WIDTH_PX, metricSize?.width || 0, domSize?.width || 0),
    height: Math.max(DEFAULT_NATIVE_PDF_HEIGHT_PX, metricSize?.height || 0, domSize?.height || 0)
  };
}

function normalizeNativePdfSize(size) {
  if (!size || typeof size !== 'object') {
    return null;
  }
  const width = Number(size.width);
  const height = Number(size.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  return { width, height };
}

function formatNativePdfError(error) {
  const message = error?.message || '';
  if (/Another debugger is already attached/i.test(message)) {
    return 'Native PDF export cannot start because another debugger is attached to this tab.';
  }
  if (/Cannot access|cannot be scripted|No tab with id|not found|restricted/i.test(message)) {
    return 'Native PDF export cannot access this page. Try a normal web page tab.';
  }
  return message || 'Native PDF export failed.';
}
