import { CanvasRenderer } from './lib/ui/canvas-renderer.js';
import { EditorToolLogic, rectFromPoints, clamp } from './lib/ui/editor-tools.js';
import { mergeSettings } from './lib/utils/common.js';
import {
  populateExportForm,
  readExportForm,
  bindRangeOutput,
  syncRangeValue
} from './form-utils.js';

const canvas = document.getElementById('editor-canvas');
const stageScroll = document.getElementById('stage-scroll');
const exportForm = document.getElementById('export-form');
const renderer = new CanvasRenderer(canvas);
const toolLogic = new EditorToolLogic(() => renderer.previewScale);

const textInput = document.getElementById('text-input');
const strokeColorInput = document.getElementById('strokeColor');
const strokeWidthInput = document.getElementById('strokeWidth');
const fillColorInput = document.getElementById('fillColor');
const fillEnabledInput = document.getElementById('fillEnabled');
const fontSizeInput = document.getElementById('fontSize');
const fontFamilyInput = document.getElementById('fontFamily');
const textBoldInput = document.getElementById('textBold');
const textItalicInput = document.getElementById('textItalic');
const textUnderlineInput = document.getElementById('textUnderline');
const textBaselineInput = document.getElementById('textBaseline');
const previewScaleInput = document.getElementById('previewScale');
const zoomInButton = document.getElementById('zoomIn');
const zoomOutButton = document.getElementById('zoomOut');
const zoomValueEl = document.getElementById('zoomValue');
const statusEl = document.getElementById('status');

let currentTool = 'select';
let annotations = [];
let cropRect = null;
let activeAction = null;
let exportBusy = false;
let sessionSettings = {};
let previewBaseWidth = 0;
let previewBaseHeight = 0;
let editingTextIndex = null;
let selectedAnnotationIndex = null;
let viewZoom = 1;

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.1;
const CROP_HANDLE_SIZE = 16;
const MIN_CROP_SIZE = 8;
const TEXT_BLUR_GUARD_MS = 180;
let textInputOpenedAt = 0;

async function init() {
  const stored = await chrome.storage.local.get('settings');
  sessionSettings = mergeSettings(stored.settings);

  populateExportForm(exportForm, sessionSettings);
  bindRangeOutput(document, 'strokeWidth', 'strokeWidthValue');
  bindRangeOutput(document, 'fontSize', 'fontSizeValue');
  bindRangeOutput(exportForm, 'exportPngQuality', 'exportPngQualityValue');
  syncRangeValue(document, 'strokeWidth', 'strokeWidthValue');
  syncRangeValue(document, 'fontSize', 'fontSizeValue');
  syncRangeValue(exportForm, 'exportPngQuality', 'exportPngQualityValue');

  await loadPreview();
  attachHandlers();
  syncExportUiState();
  setViewZoom(1);
  setTool('select');
}

async function loadPreview() {
  const response = await chrome.runtime.sendMessage({
    target: 'background',
    type: 'GET_EDITOR_DATA'
  });
  if (!response || !response.dataUrl) {
    return;
  }

  previewBaseWidth = response.baseWidth;
  previewBaseHeight = response.baseHeight;

  const img = new Image();
  img.onload = () => {
    renderer.setBgImage(img);
    const box = stageScroll.getBoundingClientRect();
    const scale = Math.min(1, box.width / previewBaseWidth);
    updatePreviewScale(scale);
    if (previewScaleInput) {
      previewScaleInput.value = String(scale);
    }
  };
  img.src = response.dataUrl;
}

function updatePreviewScale(factor) {
  if (!renderer.bgImage || !Number.isFinite(factor) || factor <= 0) {
    return;
  }

  const previousScale = renderer.previewScale || 1;
  const previousCropBase = cropRect
    ? {
      x: cropRect.x / previousScale,
      y: cropRect.y / previousScale,
      width: cropRect.width / previousScale,
      height: cropRect.height / previousScale
    }
    : null;

  const width = Math.round(previewBaseWidth * factor);
  const height = Math.round(previewBaseHeight * factor);
  renderer.init(width, height);
  renderer.previewScale = factor;

  if (previousCropBase) {
    cropRect = {
      x: previousCropBase.x * factor,
      y: previousCropBase.y * factor,
      width: previousCropBase.width * factor,
      height: previousCropBase.height * factor
    };
  }

  if (!textInput.classList.contains('hidden')) {
    commitTextInput();
  }

  renderer.updateZoom(viewZoom);
  renderer.setCropRect(currentTool === 'crop' ? cropRect : null);
  renderer.setAnnotations(annotations);
}

function attachHandlers() {
  canvas.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);

  document.getElementById('primaryAction').addEventListener('click', onExport);
  document.getElementById('cancel').addEventListener('click', () => window.close());
  document.getElementById('undo').addEventListener('click', onUndo);
  document.getElementById('clear').addEventListener('click', onClear);

  document.querySelectorAll('.tool-button').forEach((button) => {
    button.addEventListener('click', () => setTool(button.dataset.tool));
  });

  document.querySelectorAll('.shape-button').forEach((button) => {
    button.addEventListener('click', () => {
      document
        .querySelectorAll('.shape-button')
        .forEach((item) => item.classList.remove('active'));
      button.classList.add('active');
    });
  });

  strokeColorInput.addEventListener('input', updateSelectedStyle);
  strokeWidthInput.addEventListener('input', updateSelectedStyle);
  fillColorInput.addEventListener('input', updateSelectedStyle);
  fillEnabledInput.addEventListener('change', updateSelectedStyle);
  fontSizeInput.addEventListener('input', updateSelectedStyle);
  fontFamilyInput.addEventListener('change', updateSelectedStyle);
  textBoldInput?.addEventListener('change', updateSelectedStyle);
  textItalicInput?.addEventListener('change', updateSelectedStyle);
  textUnderlineInput?.addEventListener('change', updateSelectedStyle);
  textBaselineInput?.addEventListener('change', updateSelectedStyle);

  textInput.addEventListener('blur', commitTextInput);
  textInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      commitTextInput();
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      hideTextInput();
    }
  });

  previewScaleInput?.addEventListener('change', (event) => {
    updatePreviewScale(Number(event.target.value));
  });

  zoomInButton?.addEventListener('click', () => setViewZoom(viewZoom + ZOOM_STEP));
  zoomOutButton?.addEventListener('click', () => setViewZoom(viewZoom - ZOOM_STEP));
  stageScroll?.addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey) {
        return;
      }
      event.preventDefault();
      setViewZoom(viewZoom + (event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP));
    },
    { passive: false }
  );

  exportForm?.addEventListener('change', syncExportUiState);
  exportForm?.addEventListener('input', (event) => {
    if (
      event.target?.id === 'exportPngQuality' ||
      event.target?.id === 'pdfScaleCustom'
    ) {
      syncExportUiState();
    }
  });

  const applyCropButton = document.getElementById('applyCropBtn');
  const resetCropButton = document.getElementById('resetCropBtn');
  if (applyCropButton && resetCropButton) {
    applyCropButton.addEventListener('click', applyCrop);
    resetCropButton.addEventListener('click', resetCrop);
  }
}

function setViewZoom(nextZoom) {
  viewZoom = clamp(Number(nextZoom), MIN_ZOOM, MAX_ZOOM);
  renderer.updateZoom(viewZoom);
  if (zoomValueEl) {
    zoomValueEl.textContent = `${Math.round(viewZoom * 100)}%`;
  }
}

function syncExportUiState() {
  const exportFormat = exportForm?.querySelector('#exportFormat')?.value || 'pdf';
  const pdfLayout = exportForm?.querySelector('#pdfLayout')?.value || 'paged';
  const pdfScaleMode = exportForm?.querySelector('#pdfScaleMode')?.value || 'fit';

  document.body.dataset.exportFormat = exportFormat;
  document.body.dataset.pdfLayout = pdfLayout;
  document.body.dataset.pdfScaleMode = pdfScaleMode;
}

function setTool(tool) {
  if (!tool) {
    return;
  }
  if (!textInput.classList.contains('hidden') && tool !== 'text') {
    commitTextInput();
  }

  currentTool = tool;
  document.body.dataset.tool = tool;

  document.querySelectorAll('.tool-button').forEach((button) => {
    button.classList.toggle('active', button.dataset.tool === tool);
  });

  if (tool !== 'select') {
    setSelection(null);
  }

  if (tool === 'crop') {
    if (!cropRect) {
      cropRect = { x: 0, y: 0, width: canvas.width, height: canvas.height };
    }
    renderer.setCropRect(cropRect);
  } else {
    renderer.setCropRect(null);
  }
}

function setSelection(index) {
  selectedAnnotationIndex = index;
  renderer.setSelection(index);
  if (index === null || !annotations[index]) {
    delete document.body.dataset.selectionTool;
    return;
  }
  document.body.dataset.selectionTool = annotationToolType(annotations[index]);
}

function annotationToolType(annotation) {
  if (!annotation || !annotation.type) {
    return '';
  }
  if (annotation.type === 'path') {
    return 'draw';
  }
  return annotation.type;
}

function onPointerDown(event) {
  if (exportBusy) {
    return;
  }
  const point = toolLogic.getCanvasPoint(event, canvas);
  if (!point) {
    return;
  }

  if (currentTool === 'draw') {
    activeAction = {
      type: 'draw',
      points: [point],
      color: getColor(),
      strokeWidth: getStrokeWidth()
    };
    renderer.setActiveAction(activeAction);
    return;
  }

  if (currentTool === 'shape') {
    activeAction = {
      type: 'shape',
      shape: getShapeType(),
      start: point,
      current: point,
      color: getColor(),
      strokeWidth: getStrokeWidth(),
      fillColor: getFillColor()
    };
    renderer.setActiveAction(activeAction);
    return;
  }

  if (currentTool === 'select') {
    const index = toolLogic.findAnnotationIndex(point, annotations);
    if (index !== null) {
      setSelection(index);
      populatePropertiesFromSelection(annotations[index]);
      const handle = toolLogic.getSelectionHandle(point, annotations[index]);
      if (!handle) {
        if (annotations[index].type === 'path') {
          activeAction = {
            type: 'move-path',
            index,
            start: point,
            initialPoints: (annotations[index].points || []).map((pathPoint) => ({
              x: pathPoint.x,
              y: pathPoint.y
            }))
          };
        } else {
          activeAction = {
            type: 'move',
            index,
            start: point,
            initialPos: {
              x: annotations[index].x,
              y: annotations[index].y
            }
          };
        }
      }
    } else {
      setSelection(null);
    }
    return;
  }

  if (currentTool === 'text') {
    const index = toolLogic.findAnnotationIndex(point, annotations);
    if (index !== null && annotations[index].type === 'text') {
      editText(index);
    } else {
      startText(point);
    }
    return;
  }

  if (currentTool === 'crop') {
    if (!cropRect) {
      cropRect = { x: 0, y: 0, width: canvas.width, height: canvas.height };
      renderer.setCropRect(cropRect);
    }
    const handle = getCropHandle(point, cropRect);
    if (handle) {
      activeAction = {
        type: 'crop-resize',
        handle,
        start: point,
        startRect: { ...cropRect }
      };
      return;
    }

    if (isPointInRect(point, cropRect)) {
      activeAction = {
        type: 'crop-move',
        start: point,
        startRect: { ...cropRect }
      };
      return;
    }

    cropRect = { x: point.x, y: point.y, width: 1, height: 1 };
    activeAction = {
      type: 'crop-new',
      start: point,
      current: point
    };
    renderer.setCropRect(cropRect);
    return;
  }

  if (currentTool === 'erase') {
    activeAction = { type: 'erase' };
    eraseAt(point);
  }
}

function eraseAt(point) {
  const index = toolLogic.findAnnotationIndex(point, annotations);
  if (index === null) {
    return;
  }
  annotations.splice(index, 1);
  if (selectedAnnotationIndex === index) {
    setSelection(null);
  } else if (selectedAnnotationIndex !== null && index < selectedAnnotationIndex) {
    setSelection(selectedAnnotationIndex - 1);
  }
  renderer.setAnnotations(annotations);
}

function onPointerMove(event) {
  if (!activeAction) {
    return;
  }
  const point = toolLogic.getCanvasPoint(event, canvas);
  if (!point) {
    return;
  }

  if (activeAction.type === 'draw') {
    activeAction.points.push(point);
    renderer.render();
    return;
  }

  if (activeAction.type === 'shape') {
    activeAction.current = point;
    renderer.render();
    return;
  }

  if (activeAction.type === 'move') {
    const deltaX = (point.x - activeAction.start.x) / renderer.previewScale;
    const deltaY = (point.y - activeAction.start.y) / renderer.previewScale;
    const annotation = annotations[activeAction.index];
    if (!annotation) {
      return;
    }
    annotation.x = activeAction.initialPos.x + deltaX;
    annotation.y = activeAction.initialPos.y + deltaY;
    renderer.setAnnotations(annotations);
    return;
  }

  if (activeAction.type === 'move-path') {
    const deltaX = (point.x - activeAction.start.x) / renderer.previewScale;
    const deltaY = (point.y - activeAction.start.y) / renderer.previewScale;
    const annotation = annotations[activeAction.index];
    if (!annotation || annotation.type !== 'path') {
      return;
    }
    annotation.points = activeAction.initialPoints.map((pathPoint) => ({
      x: pathPoint.x + deltaX,
      y: pathPoint.y + deltaY
    }));
    renderer.setAnnotations(annotations);
    return;
  }

  if (activeAction.type === 'crop-move') {
    const deltaX = point.x - activeAction.start.x;
    const deltaY = point.y - activeAction.start.y;
    const nextX = activeAction.startRect.x + deltaX;
    const nextY = activeAction.startRect.y + deltaY;
    cropRect.x = clamp(nextX, 0, Math.max(0, canvas.width - cropRect.width));
    cropRect.y = clamp(nextY, 0, Math.max(0, canvas.height - cropRect.height));
    renderer.setCropRect(cropRect);
    return;
  }

  if (activeAction.type === 'crop-new') {
    activeAction.current = point;
    const rect = rectFromPoints(
      activeAction.start,
      activeAction.current,
      canvas.width,
      canvas.height
    );
    cropRect = normalizeCropRect(rect);
    renderer.setCropRect(cropRect);
    return;
  }

  if (activeAction.type === 'crop-resize') {
    cropRect = resizeCropRect(activeAction.startRect, activeAction.handle, point);
    renderer.setCropRect(cropRect);
    return;
  }

  if (activeAction.type === 'erase') {
    eraseAt(point);
  }
}

function onPointerUp() {
  if (!activeAction) {
    return;
  }

  if (activeAction.type === 'draw') {
    annotations.push({
      type: 'path',
      points: activeAction.points.map((point) => toBase(point)),
      color: activeAction.color,
      strokeWidth: activeAction.strokeWidth
    });
  } else if (activeAction.type === 'shape') {
    const rect = rectFromPoints(
      activeAction.start,
      activeAction.current,
      canvas.width,
      canvas.height
    );
    annotations.push({
      type: activeAction.shape,
      x: rect.x / renderer.previewScale,
      y: rect.y / renderer.previewScale,
      width: rect.width / renderer.previewScale,
      height: rect.height / renderer.previewScale,
      color: activeAction.color,
      strokeWidth: activeAction.strokeWidth,
      fillColor: activeAction.fillColor
    });
  }

  activeAction = null;
  renderer.setActiveAction(null);
  renderer.setAnnotations(annotations);
}

function startText(point) {
  editingTextIndex = null;
  setSelection(null);
  showTextInputAt(toBase(point), '');
}

function editText(index) {
  if (!annotations[index] || annotations[index].type !== 'text') {
    return;
  }
  const annotation = annotations[index];
  editingTextIndex = index;
  setSelection(index);
  populatePropertiesFromSelection(annotation);
  showTextInputAt(
    { x: annotation.x, y: annotation.y },
    annotation.text || '',
    { boxWidth: annotation.boxWidth, boxHeight: annotation.boxHeight }
  );
}

function showTextInputAt(basePoint, value, options = {}) {
  const canvasPoint = toCanvas(basePoint);
  const left = (Number.isFinite(canvasPoint.x) ? canvasPoint.x : 0) + canvas.offsetLeft;
  const top = (Number.isFinite(canvasPoint.y) ? canvasPoint.y : 0) + canvas.offsetTop;
  textInput.classList.remove('hidden');
  textInput.style.left = `${left}px`;
  textInput.style.top = `${top}px`;
  textInput.style.color = getColor();
  textInput.style.fontSize = `${getFontSize() * renderer.previewScale}px`;
  textInput.style.fontFamily = fontFamilyInput.value;
  textInput.style.fontWeight = textBoldInput?.checked ? 'bold' : '200';
  textInput.style.fontStyle = textItalicInput?.checked ? 'italic' : 'normal';
  textInput.style.textDecoration = textUnderlineInput?.checked ? 'underline' : 'none';

  if (Number.isFinite(options.boxWidth) && options.boxWidth > 0) {
    textInput.style.width = `${Math.max(40, options.boxWidth * renderer.previewScale)}px`;
  } else {
    textInput.style.width = '180px';
  }
  if (Number.isFinite(options.boxHeight) && options.boxHeight > 0) {
    textInput.style.height = `${Math.max(24, options.boxHeight * renderer.previewScale)}px`;
  } else {
    textInput.style.height = 'auto';
  }

  textInput.value = value || '';
  textInputOpenedAt = Date.now();
  setTimeout(() => {
    textInput.focus();
    textInput.setSelectionRange(textInput.value.length, textInput.value.length);
  }, 0);
}

function commitTextInput() {
  if (textInput.classList.contains('hidden')) {
    return;
  }

  const text = textInput.value.replace(/\r\n/g, '\n');
  const hasContent = text.trim().length > 0;
  const openedRecently = Date.now() - textInputOpenedAt < TEXT_BLUR_GUARD_MS;
  if (openedRecently && !hasContent && editingTextIndex === null) {
    setTimeout(() => textInput.focus(), 0);
    return;
  }
  if (!hasContent && editingTextIndex === null) {
    hideTextInput();
    return;
  }

  const left = (Number.parseFloat(textInput.style.left) || 0) - canvas.offsetLeft;
  const top = (Number.parseFloat(textInput.style.top) || 0) - canvas.offsetTop;
  const basePoint = toBase({ x: left, y: top });
  const boxWidth = Math.max(
    1,
    Math.round(textInput.getBoundingClientRect().width / renderer.previewScale)
  );
  const boxHeight = Math.max(
    1,
    Math.round(textInput.getBoundingClientRect().height / renderer.previewScale)
  );

  if (editingTextIndex !== null && annotations[editingTextIndex]) {
    const annotation = annotations[editingTextIndex];
    if (!hasContent) {
      annotations.splice(editingTextIndex, 1);
      setSelection(null);
    } else {
      annotation.x = basePoint.x;
      annotation.y = basePoint.y;
      annotation.text = text;
      annotation.color = getColor();
      annotation.fontSize = getFontSize();
      annotation.fontFamily = fontFamilyInput.value;
      annotation.bold = Boolean(textBoldInput?.checked);
      annotation.italic = Boolean(textItalicInput?.checked);
      annotation.underline = Boolean(textUnderlineInput?.checked);
      annotation.baseline = getTextBaseline();
      annotation.boxWidth = boxWidth;
      annotation.boxHeight = boxHeight;
    }
  } else if (hasContent) {
    annotations.push({
      type: 'text',
      x: basePoint.x,
      y: basePoint.y,
      text,
      color: getColor(),
      fontSize: getFontSize(),
      fontFamily: fontFamilyInput.value,
      bold: Boolean(textBoldInput?.checked),
      italic: Boolean(textItalicInput?.checked),
      underline: Boolean(textUnderlineInput?.checked),
      baseline: getTextBaseline(),
      boxWidth,
      boxHeight
    });
  }

  hideTextInput();
  renderer.setAnnotations(annotations);
}

function hideTextInput() {
  textInput.classList.add('hidden');
  textInput.value = '';
  editingTextIndex = null;
}

function onUndo() {
  if (!annotations.length) {
    return;
  }
  annotations.pop();
  if (selectedAnnotationIndex !== null && selectedAnnotationIndex >= annotations.length) {
    setSelection(null);
  }
  renderer.setAnnotations(annotations);
}

function onClear() {
  annotations = [];
  cropRect = null;
  setSelection(null);
  hideTextInput();
  renderer.setCropRect(null);
  renderer.setAnnotations(annotations);
}

async function onExport() {
  if (exportBusy) {
    return;
  }
  exportBusy = true;

  const exportButton = document.getElementById('primaryAction');
  const originalText = exportButton.textContent;
  exportButton.textContent = 'Exporting...';
  setEditorStatus('Building export...');

  try {
    const settings = readExportForm(exportForm);
    const payload = {
      settings: { ...sessionSettings, ...settings },
      edits: {
        cropRect: cropRect
          ? {
            x: cropRect.x / renderer.previewScale,
            y: cropRect.y / renderer.previewScale,
            width: cropRect.width / renderer.previewScale,
            height: cropRect.height / renderer.previewScale
          }
          : null,
        annotations
      }
    };

    const response = await chrome.runtime.sendMessage({
      target: 'background',
      type: 'EXPORT_CAPTURE',
      payload
    });
    if (response && response.error) {
      throw new Error(response.error);
    }
    window.close();
  } catch (error) {
    setEditorStatus(`Export failed: ${error.message}`, true);
    exportBusy = false;
    exportButton.textContent = originalText;
  }
}

function setEditorStatus(message, isError = false) {
  if (!statusEl) {
    return;
  }
  statusEl.textContent = message || '';
  statusEl.style.color = isError ? 'var(--danger)' : 'var(--muted)';
}

function applyCrop() {
  if (!cropRect) {
    return;
  }
  setTool('select');
}

function resetCrop() {
  cropRect = null;
  renderer.setCropRect(null);
}

function toBase(point) {
  return {
    x: point.x / renderer.previewScale,
    y: point.y / renderer.previewScale
  };
}

function toCanvas(basePoint) {
  return {
    x: basePoint.x * renderer.previewScale,
    y: basePoint.y * renderer.previewScale
  };
}

function isPointInRect(point, rect) {
  if (!rect) {
    return false;
  }
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

function getCropHandle(point, rect) {
  if (!rect) {
    return null;
  }

  const corners = [
    { id: 'nw', x: rect.x, y: rect.y },
    { id: 'ne', x: rect.x + rect.width, y: rect.y },
    { id: 'sw', x: rect.x, y: rect.y + rect.height },
    { id: 'se', x: rect.x + rect.width, y: rect.y + rect.height }
  ];

  const hit = corners.find((corner) => {
    return (
      Math.abs(point.x - corner.x) <= CROP_HANDLE_SIZE &&
      Math.abs(point.y - corner.y) <= CROP_HANDLE_SIZE
    );
  });

  return hit?.id || null;
}

function normalizeCropRect(rect) {
  const width = Math.max(MIN_CROP_SIZE, rect.width);
  const height = Math.max(MIN_CROP_SIZE, rect.height);
  return {
    x: clamp(rect.x, 0, Math.max(0, canvas.width - width)),
    y: clamp(rect.y, 0, Math.max(0, canvas.height - height)),
    width: clamp(width, MIN_CROP_SIZE, canvas.width),
    height: clamp(height, MIN_CROP_SIZE, canvas.height)
  };
}

function resizeCropRect(startRect, handle, point) {
  let left = startRect.x;
  let top = startRect.y;
  let right = startRect.x + startRect.width;
  let bottom = startRect.y + startRect.height;

  if (handle.includes('w')) {
    left = clamp(point.x, 0, right - MIN_CROP_SIZE);
  }
  if (handle.includes('e')) {
    right = clamp(point.x, left + MIN_CROP_SIZE, canvas.width);
  }
  if (handle.includes('n')) {
    top = clamp(point.y, 0, bottom - MIN_CROP_SIZE);
  }
  if (handle.includes('s')) {
    bottom = clamp(point.y, top + MIN_CROP_SIZE, canvas.height);
  }

  return {
    x: left,
    y: top,
    width: right - left,
    height: bottom - top
  };
}

function getColor() {
  return strokeColorInput.value;
}

function getStrokeWidth() {
  return Number(strokeWidthInput.value);
}

function getShapeType() {
  return document.querySelector('.shape-button.active')?.dataset.shape || 'rect';
}

function getFillColor() {
  return fillEnabledInput.checked ? fillColorInput.value : null;
}

function getFontSize() {
  return Number(fontSizeInput.value);
}

function getTextBaseline() {
  const value = textBaselineInput?.value;
  if (value === 'superscript' || value === 'subscript') {
    return value;
  }
  return 'normal';
}

function populatePropertiesFromSelection(annotation) {
  if (!annotation) {
    return;
  }

  strokeColorInput.value = annotation.color || '#000000';
  strokeWidthInput.value = annotation.strokeWidth || 2;
  fillColorInput.value = annotation.fillColor || '#ffffff';
  fillEnabledInput.checked = Boolean(annotation.fillColor);
  syncRangeValue(document, 'strokeWidth', 'strokeWidthValue');

  if (annotation.type === 'text') {
    fontSizeInput.value = annotation.fontSize || 16;
    fontFamilyInput.value = annotation.fontFamily || '"Poppins", "Segoe UI", Arial, sans-serif';
    textBoldInput && (textBoldInput.checked = Boolean(annotation.bold));
    textItalicInput && (textItalicInput.checked = Boolean(annotation.italic));
    textUnderlineInput && (textUnderlineInput.checked = Boolean(annotation.underline));
    if (textBaselineInput) {
      textBaselineInput.value = annotation.baseline || 'normal';
    }
    syncRangeValue(document, 'fontSize', 'fontSizeValue');
  }
}

function updateSelectedStyle() {
  if (!textInput.classList.contains('hidden')) {
    textInput.style.color = getColor();
    textInput.style.fontSize = `${getFontSize() * renderer.previewScale}px`;
    textInput.style.fontFamily = fontFamilyInput.value;
    textInput.style.fontWeight = textBoldInput?.checked ? 'bold' : '200';
    textInput.style.fontStyle = textItalicInput?.checked ? 'italic' : 'normal';
    textInput.style.textDecoration = textUnderlineInput?.checked ? 'underline' : 'none';
  }

  if (selectedAnnotationIndex === null) {
    return;
  }

  const annotation = annotations[selectedAnnotationIndex];
  if (!annotation) {
    return;
  }

  annotation.color = getColor();
  annotation.strokeWidth = getStrokeWidth();

  if (
    annotation.type === 'rect' ||
    annotation.type === 'ellipse' ||
    annotation.type === 'triangle' ||
    annotation.type === 'arrow'
  ) {
    annotation.fillColor = getFillColor();
  }

  if (annotation.type === 'text') {
    annotation.fontSize = getFontSize();
    annotation.fontFamily = fontFamilyInput.value;
    annotation.bold = Boolean(textBoldInput?.checked);
    annotation.italic = Boolean(textItalicInput?.checked);
    annotation.underline = Boolean(textUnderlineInput?.checked);
    annotation.baseline = getTextBaseline();
  }

  renderer.setAnnotations(annotations);
}

init();
