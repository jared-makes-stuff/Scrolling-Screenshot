import { DEFAULT_SETTINGS, mergeSettings, deepMerge } from './lib/utils/common.js';
import { populateCaptureForm, readCaptureForm, bindRangeOutput, syncRangeValue } from './form-utils.js';

const form = document.getElementById('capture-form');

const statusEl = document.getElementById('status');
const startButton = form.querySelector('button[type="submit"]');
const boxSection = document.getElementById('box-options');

init();

async function init() {
  const stored = await chrome.storage.local.get('settings');
  const settings = mergeSettings(stored.settings);
  const storedVersion = stored.settings?.defaultsVersion || 0;
  if (storedVersion !== settings.defaultsVersion) {
    settings.capture.hideSticky = DEFAULT_SETTINGS.capture.hideSticky;
    settings.pdf.includeBackground = DEFAULT_SETTINGS.pdf.includeBackground;
    settings.defaultsVersion = settings.defaultsVersion || DEFAULT_SETTINGS.defaultsVersion;
    await chrome.storage.local.set({ settings });
  }
  populateCaptureForm(form, settings);
  if (!form.querySelector('input[name="mode"]:checked')) {
    const fallback = form.querySelector('input[name="mode"][value="full"]');
    if (fallback) {
      fallback.checked = true;
    }
  }
  updateModeSections();
  bindRangeOutput(form, 'captureOverlap', 'captureOverlapValue');

  form.addEventListener('change', (event) => {
    if (event.target.name === 'mode') {
      updateModeSections();
    }
    if (event.target.id === 'captureOverlap') {
      syncRangeValue(form, 'captureOverlap', 'captureOverlapValue');
    }
  });

  form.addEventListener('submit', onSubmit);

  chrome.runtime.onMessage.addListener((message) => {
    if (!message || typeof message !== 'object' || message.target !== 'popup') {
      return;
    }
    if (message.type === 'CAPTURE_PROGRESS') {
      setStatus(message.message, false);
    }
    if (message.type === 'CAPTURE_DONE') {
      setStatus(message.message || 'Capture complete.', false);
      setBusy(false);
    }
    if (message.type === 'CAPTURE_CANCELLED') {
      setStatus(message.message || 'Capture cancelled.', false);
      setBusy(false);
    }
    if (message.type === 'CAPTURE_ERROR') {
      setStatus(message.message || 'Capture failed.', true);
      setBusy(false);
    }
  });
}

async function onSubmit(event) {
  event.preventDefault();
  const formSettings = readCaptureForm(form);
  const stored = await chrome.storage.local.get('settings');
  const settings = mergeSettings(stored.settings);
  deepMerge(settings, formSettings);
  await chrome.storage.local.set({ settings });
  setBusy(true);
  setStatus('Starting capture...', false);
  try {
    const response = await chrome.runtime.sendMessage({
      target: 'background',
      type: 'START_CAPTURE',
      options: settings
    });
    if (response && response.error) {
      setStatus(response.error, true);
      setBusy(false);
    } else if (response && response.cancelled) {
      setStatus('Capture cancelled.', false);
      setBusy(false);
    }
  } catch (error) {
    setStatus(error.message || 'Unable to start capture.', true);
    setBusy(false);
  }
}

function updateModeSections() {
  const mode = form.querySelector('input[name="mode"]:checked')?.value;
  if (boxSection) {
    boxSection.classList.toggle('hidden', mode !== 'box');
  }
}

function setStatus(message, isError) {
  statusEl.textContent = message;
  statusEl.style.color = isError ? 'var(--danger)' : 'var(--muted)';
}

function setBusy(isBusy) {
  startButton.disabled = isBusy;
}
