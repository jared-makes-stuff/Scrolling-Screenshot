export function resolvePdfLayoutValue(settings) {
  const layout = settings?.pdf?.layout;
  const paginate = settings?.pdf?.paginate;
  if (layout && !(layout === 'paged' && paginate === false)) {
    return layout;
  }
  if (paginate === false) {
    return 'continuous';
  }
  return 'paged';
}

export function populateForm(form, settings) {
  setRadioValue(form, 'mode', settings.mode);
  setValue(form, 'pdfLayout', resolvePdfLayoutValue(settings));
  setValue(form, 'pdfPageSize', settings.pdf.pageSize);
  setValue(form, 'pdfOrientation', settings.pdf.orientation);
  setValue(form, 'pdfMargins', settings.pdf.margins);
  setValue(form, 'pdfScaleMode', settings.pdf.scaleMode);
  setNumber(form, 'pdfScaleCustom', settings.pdf.scale);
  setChecked(form, 'pdfIncludeBackground', settings.pdf.includeBackground);
  setChecked(form, 'pdfLossless', settings.pdf.lossless);
  setValue(form, 'exportFormat', settings.export.format);
  setChecked(form, 'exportPngLossless', settings.export.pngLossless);
  setNumber(form, 'exportPngQuality', settings.export.pngQuality);
  setValue(form, 'filenamePattern', settings.filename.pattern);

  setChecked(form, 'captureDisableAnimations', settings.capture.disableAnimations);
  setChecked(form, 'captureHideSticky', settings.capture.hideSticky);
  setChecked(form, 'captureIncludeBackground', settings.pdf.includeBackground);
  setNumber(form, 'captureOverlap', settings.capture.overlap);
  setValue(form, 'captureWaitPreset', settings.capture.waitPreset);

  setValue(form, 'boxSelectionMode', settings.scrollBox.selectionMode);
  setChecked(form, 'boxLockScroll', settings.scrollBox.lockWindowScroll);
  setValue(form, 'boxWaitPreset', settings.scrollBox.waitPreset);

  setValue(form, 'docDetectionProfile', settings.document.detectionProfile);
  setNumber(form, 'docPaddingInset', settings.document.paddingInset);
  setChecked(form, 'docDedupePages', settings.document.dedupePages);
  setNumber(form, 'docMaxPages', settings.document.maxPages);
  setValue(form, 'docFallback', settings.document.fallback);
  setValue(form, 'docWaitPreset', settings.document.waitPreset);

  syncRangeValue(form, 'captureOverlap', 'captureOverlapValue');
  syncRangeValue(form, 'exportPngQuality', 'exportPngQualityValue');
}

export function readForm(form) {
  const layout = getValue(form, 'pdfLayout') || 'paged';
  return {
    mode: getRadioValue(form, 'mode'),
    pdf: {
      pageSize: getValue(form, 'pdfPageSize'),
      orientation: getValue(form, 'pdfOrientation'),
      margins: getValue(form, 'pdfMargins'),
      scaleMode: getValue(form, 'pdfScaleMode'),
      scale: clampNumber(getNumber(form, 'pdfScaleCustom'), 0.1, 3, 1),
      layout,
      paginate: layout === 'paged',
      includeBackground: getChecked(form, 'pdfIncludeBackground'),
      lossless: getChecked(form, 'pdfLossless')
    },
    capture: {
      disableAnimations: getChecked(form, 'captureDisableAnimations'),
      hideSticky: getChecked(form, 'captureHideSticky'),
      overlap: clampNumber(getNumber(form, 'captureOverlap'), 20, 200, 80),
      waitPreset: getValue(form, 'captureWaitPreset')
    },
    scrollBox: {
      selectionMode: getValue(form, 'boxSelectionMode'),
      lockWindowScroll: getChecked(form, 'boxLockScroll'),
      waitPreset: getValue(form, 'boxWaitPreset')
    },
    document: {
      detectionProfile: getValue(form, 'docDetectionProfile'),
      paddingInset: clampNumber(getNumber(form, 'docPaddingInset'), 0, 24, 8),
      dedupePages: getChecked(form, 'docDedupePages'),
      maxPages: clampNumber(getNumber(form, 'docMaxPages'), 1, 500, 200),
      fallback: getValue(form, 'docFallback'),
      waitPreset: getValue(form, 'docWaitPreset')
    },
    export: {
      format: getValue(form, 'exportFormat') || 'pdf',
      pngLossless: getChecked(form, 'exportPngLossless'),
      pngQuality: clampNumber(getNumber(form, 'exportPngQuality'), 0.4, 1, 0.92)
    },
    filename: {
      pattern: getValue(form, 'filenamePattern')
    }
  };
}

export function populateCaptureForm(form, settings) {
  setRadioValue(form, 'mode', settings.mode);
  setChecked(form, 'captureDisableAnimations', settings.capture.disableAnimations);
  setChecked(form, 'captureHideSticky', settings.capture.hideSticky);
  setChecked(form, 'captureIncludeBackground', settings.pdf.includeBackground);
  setNumber(form, 'captureOverlap', settings.capture.overlap);
  setValue(form, 'captureWaitPreset', settings.capture.waitPreset);

  setValue(form, 'boxSelectionMode', settings.scrollBox.selectionMode);
  setChecked(form, 'boxLockScroll', settings.scrollBox.lockWindowScroll);
  setValue(form, 'boxWaitPreset', settings.scrollBox.waitPreset);

  syncRangeValue(form, 'captureOverlap', 'captureOverlapValue');
}

export function readCaptureForm(form) {
  return {
    mode: getRadioValue(form, 'mode'),
    pdf: {
      includeBackground: getChecked(form, 'captureIncludeBackground')
    },
    capture: {
      disableAnimations: getChecked(form, 'captureDisableAnimations'),
      hideSticky: getChecked(form, 'captureHideSticky'),
      overlap: clampNumber(getNumber(form, 'captureOverlap'), 20, 200, 80),
      waitPreset: getValue(form, 'captureWaitPreset')
    },
    scrollBox: {
      selectionMode: getValue(form, 'boxSelectionMode'),
      lockWindowScroll: getChecked(form, 'boxLockScroll'),
      waitPreset: getValue(form, 'boxWaitPreset')
    }
  };
}

export function populateExportForm(form, settings) {
  setValue(form, 'exportFormat', settings.export.format);
  setChecked(form, 'exportPngLossless', settings.export.pngLossless);
  setNumber(form, 'exportPngQuality', settings.export.pngQuality);

  setValue(form, 'pdfLayout', resolvePdfLayoutValue(settings));
  setValue(form, 'pdfPageSize', settings.pdf.pageSize);
  setValue(form, 'pdfOrientation', settings.pdf.orientation);
  setValue(form, 'pdfMargins', settings.pdf.margins);
  setValue(form, 'pdfScaleMode', settings.pdf.scaleMode);
  setNumber(form, 'pdfScaleCustom', settings.pdf.scale);
  setChecked(form, 'pdfIncludeBackground', settings.pdf.includeBackground);
  setChecked(form, 'pdfLossless', settings.pdf.lossless);
  setValue(form, 'filenamePattern', settings.filename.pattern);

  setValue(form, 'docDetectionProfile', settings.document.detectionProfile);
  setNumber(form, 'docPaddingInset', settings.document.paddingInset);
  setChecked(form, 'docDedupePages', settings.document.dedupePages);
  setNumber(form, 'docMaxPages', settings.document.maxPages);

  syncRangeValue(form, 'exportPngQuality', 'exportPngQualityValue');
}

export function readExportForm(form) {
  const layout = getValue(form, 'pdfLayout') || 'paged';
  return {
    export: {
      format: getValue(form, 'exportFormat') || 'pdf',
      pngLossless: getChecked(form, 'exportPngLossless'),
      pngQuality: clampNumber(getNumber(form, 'exportPngQuality'), 0.4, 1, 0.92)
    },
    pdf: {
      pageSize: getValue(form, 'pdfPageSize'),
      orientation: getValue(form, 'pdfOrientation'),
      margins: getValue(form, 'pdfMargins'),
      scaleMode: getValue(form, 'pdfScaleMode'),
      scale: clampNumber(getNumber(form, 'pdfScaleCustom'), 0.1, 3, 1),
      layout,
      paginate: layout === 'paged',
      includeBackground: getChecked(form, 'pdfIncludeBackground'),
      lossless: getChecked(form, 'pdfLossless')
    },
    document: {
      detectionProfile: getValue(form, 'docDetectionProfile'),
      paddingInset: clampNumber(getNumber(form, 'docPaddingInset'), 0, 24, 8),
      dedupePages: getChecked(form, 'docDedupePages'),
      maxPages: clampNumber(getNumber(form, 'docMaxPages'), 1, 500, 200)
    },
    filename: {
      pattern: getValue(form, 'filenamePattern')
    }
  };
}

export function bindRangeOutput(form, rangeId, outputId) {
  const range = form.querySelector(`#${rangeId}`);
  const output = form.querySelector(`#${outputId}`);
  if (!range || !output) {
    return;
  }
  range.addEventListener('input', () => {
    output.textContent = String(range.value);
  });
}

export function syncRangeValue(form, rangeId, outputId) {
  const range = form.querySelector(`#${rangeId}`);
  const output = form.querySelector(`#${outputId}`);
  if (range && output) {
    output.textContent = String(range.value);
  }
}

function setValue(form, id, value) {
  const el = form.querySelector(`#${id}`);
  if (el) {
    el.value = value;
  }
}

function setNumber(form, id, value) {
  const el = form.querySelector(`#${id}`);
  if (el) {
    el.value = Number(value);
  }
}

function setChecked(form, id, checked) {
  const el = form.querySelector(`#${id}`);
  if (el) {
    el.checked = Boolean(checked);
  }
}

function setRadioValue(form, name, value) {
  const el = form.querySelector(`input[name="${name}"][value="${value}"]`);
  if (el) {
    el.checked = true;
  }
}

function getValue(form, id) {
  const el = form.querySelector(`#${id}`);
  return el ? el.value : '';
}

function getNumber(form, id) {
  const el = form.querySelector(`#${id}`);
  if (!el) {
    return 0;
  }
  return Number(el.value);
}

function getChecked(form, id) {
  const el = form.querySelector(`#${id}`);
  return el ? el.checked : false;
}

function getRadioValue(form, name) {
  const el = form.querySelector(`input[name="${name}"]:checked`);
  return el ? el.value : '';
}

function clampNumber(value, min, max, fallback) {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, value));
}
