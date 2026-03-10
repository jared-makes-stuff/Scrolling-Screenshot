const state = {
  overlay: null,
  selectionBox: null,
  highlightBox: null,
  hud: null,
  selection: null,
  styles: {
    animationStyle: null,
    backgroundStyle: null,
    hiddenElements: [],
    originalOverflow: null
  },
  scrollLock: {
    active: false,
    handler: null,
    scrollbarWidth: 0
  },
  keepAlive: {
    port: null,
    timer: null
  }
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) {
    return;
  }

  switch (message.type) {
    case 'PING':
      sendResponse({ ok: true });
      break;
    case 'GET_METRICS':
      sendResponse(getMetrics());
      break;
    case 'PREPARE_CAPTURE':
      prepareCapture(message.options);
      sendResponse({ ok: true });
      break;
    case 'RESTORE_CAPTURE':
      restoreCapture();
      sendResponse({ ok: true });
      break;
    case 'SCROLL_TO':
      handleScrollTo(message).then(sendResponse).catch((error) => {
        sendResponse({ error: error.message });
      });
      return true;
    case 'SCROLL_CONTAINER':
      handleScrollContainer(message).then(sendResponse).catch((error) => {
        sendResponse({ error: error.message });
      });
      return true;
    case 'BEGIN_SELECTION':
      beginSelection(message).then(sendResponse).catch((error) => {
        sendResponse({ error: error.message });
      });
      return true;
    case 'AUTO_DETECT_SCROLL_CONTAINER':
      autoDetectScrollContainer().then(sendResponse).catch((error) => {
        sendResponse({ error: error.message });
      });
      return true;
    case 'WAIT_FOR_MANUAL_CAPTURE_KEY':
      waitForManualCaptureKey().then(sendResponse).catch((error) => {
        sendResponse({ error: error.message });
      });
      return true;
    case 'HUD_SHOW':
      showHud(message.message || 'Working...');
      sendResponse({ ok: true });
      break;
    case 'HUD_UPDATE':
      updateHud(message.message || 'Working...');
      sendResponse({ ok: true });
      break;
    case 'HUD_ERROR':
      showHudError(message.message || 'Capture failed.');
      sendResponse({ ok: true });
      break;
    case 'HUD_HIDE':
      hideHud();
      sendResponse({ ok: true });
      break;
    case 'FOCUS_IFRAME':
      focusIframe();
      sendResponse({ ok: true });
      break;
    case 'GET_IFRAME_COORDS':
      sendResponse(getIframeCoords());
      break;
    default:
      break;
  }
});

// Get the iframe's screen coordinates for debugger click
function getIframeCoords() {
  const iframe = state.selection?._domRefs?.iframeElement;
  if (!iframe) {
    return { error: 'No iframe found' };
  }
  const rect = iframe.getBoundingClientRect();
  return {
    x: rect.left,
    y: rect.top,
    width: rect.width,
    height: rect.height
  };
}

// Focus the iframe element so keyboard events go to it
function focusIframe() {
  const iframe = state.selection?._domRefs?.iframeElement;
  if (iframe) {
    iframe.focus();
    // Also click inside the iframe area to ensure it gets focus
    const rect = iframe.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;

    // Dispatch a click at the iframe center
    const clickEvent = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      view: window
    });
    iframe.dispatchEvent(clickEvent);
  }
}

function getMetrics() {
  const doc = document.documentElement;
  const body = document.body;
  const scrollingElement = document.scrollingElement || doc;
  const totalHeight = Math.max(
    doc.scrollHeight,
    body.scrollHeight,
    doc.offsetHeight,
    body.offsetHeight,
    doc.clientHeight,
    body.clientHeight
  );
  const totalWidth = Math.max(
    doc.scrollWidth,
    body.scrollWidth,
    doc.offsetWidth,
    body.offsetWidth,
    doc.clientWidth,
    body.clientWidth
  );
  const overflowY = getComputedStyle(scrollingElement).overflowY;
  const windowScrollable =
    scrollingElement.scrollHeight > scrollingElement.clientHeight + 2 &&
    overflowY !== 'hidden' &&
    overflowY !== 'clip';
  return {
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    totalHeight,
    totalWidth,
    scrollY: window.scrollY,
    scrollX: window.scrollX,
    dpr: window.devicePixelRatio || 1,
    windowScrollable
  };
}

const onCaptureKeyDown = (event) => {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    chrome.runtime.sendMessage({ target: 'background', type: 'CANCEL_CAPTURE' }).catch(() => { });
  }
};

function prepareCapture(options) {
  if (!options) {
    return;
  }
  startKeepAlive();
  window.addEventListener('keydown', onCaptureKeyDown, true);
  if (options.capture?.disableAnimations) {
    applyAnimationFreeze();
  }
  if (!options.pdf?.includeBackground) {
    applyBackgroundSuppress();
  }
  if (options.capture?.hideSticky) {
    state.styles.hiddenElements = hideStickyElements(document);
  }
}

function restoreCapture() {
  clearSelection();
  window.removeEventListener('keydown', onCaptureKeyDown, true);
  removeAnimationFreeze();
  restoreBackground();
  restoreHiddenElements();
  releaseScrollLock();
  stopKeepAlive();
}

async function handleScrollTo({ y, waitMs }) {
  window.scrollTo(0, y);
  await waitForStability(waitMs, null);
  const metrics = getMetrics();
  return {
    scrollY: metrics.scrollY,
    dpr: metrics.dpr,
    totalHeight: metrics.totalHeight,
    viewportHeight: metrics.viewportHeight
  };
}

async function handleScrollContainer({ top, waitMs, lockWindowScroll }) {
  const selection = state.selection;


  if (!selection) {
    return {
      scrollTop: 0,
      dpr: window.devicePixelRatio || 1
    };
  }

  if (lockWindowScroll) {
    applyScrollLock();
  }

  // Get DOM references from stored state
  const domRefs = selection._domRefs || {};

  // Handle iframe scrolling
  if (selection.isIframe && selection.iframeScrollInfo) {
    return await handleIframeScroll(selection, domRefs, top, waitMs);
  }

  // Handle regular element scrolling
  let element = domRefs.element;
  if (element === document.documentElement || element === document.body) {
    element = document.scrollingElement || document.documentElement;
  }
  if (!element) {
    return {
      scrollTop: 0,
      dpr: window.devicePixelRatio || 1
    };
  }

  element.scrollTop = top;
  await waitForStability(waitMs, selection.rect);
  return {
    scrollTop: element.scrollTop,
    dpr: window.devicePixelRatio || 1,
    scrollHeight: element.scrollHeight,
    clientHeight: selection.clientHeight
  };
}

async function handleIframeScroll(selection, domRefs, targetTop, waitMs) {
  const iframeInfo = selection.iframeScrollInfo;
  const iframe = domRefs.iframeElement;
  const iframeScrollElement = domRefs.iframeScrollElement;

  if (iframeInfo.isSameOrigin && iframeScrollElement) {
    // Same-origin iframe - direct scroll access
    iframeScrollElement.scrollTop = targetTop;
    await waitForStability(waitMs, selection.rect);

    const currentScrollTop = iframeScrollElement.scrollTop;
    const scrollHeight = Math.max(
      iframeScrollElement.scrollHeight,
      iframeScrollElement.ownerDocument?.documentElement?.scrollHeight || 0
    );

    return {
      scrollTop: currentScrollTop,
      dpr: window.devicePixelRatio || 1,
      scrollHeight: scrollHeight,
      clientHeight: selection.clientHeight
    };
  }

  // Cross-origin iframe - use wheel/keyboard simulation
  return await handleCrossOriginIframeScroll(selection, domRefs, targetTop, waitMs);
}

async function handleCrossOriginIframeScroll(selection, domRefs, targetTop, waitMs) {
  const iframe = domRefs.iframeElement;
  if (!iframe) {
    return {
      scrollTop: 0,
      dpr: window.devicePixelRatio || 1,
      scrollHeight: selection.scrollHeight,
      clientHeight: selection.clientHeight
    };
  }

  let scrollSucceeded = targetTop <= 0;

  // Only scroll if targetTop > 0 (skip first capture)
  if (targetTop > 0) {
    const scrollAmount = Math.floor(selection.clientHeight * 0.85);

    // Track if we've already focused the iframe (skip click on subsequent scrolls)
    const isFirstScroll = !selection._iframeFocused;
    if (isFirstScroll) {
      selection._iframeFocused = true;
    }

    // Send scroll request to background script which injects into iframe
    try {
      const response = await chrome.runtime.sendMessage({
        target: 'background',
        type: 'SCROLL_IFRAME',
        iframeSrc: iframe.src,
        scrollAmount: scrollAmount,
        skipFocusClick: !isFirstScroll  // Only click to focus on first scroll
      });
      scrollSucceeded = Boolean(response?.ok);
    } catch (e) {
      scrollSucceeded = false;
    }
  }

  await waitForStability(waitMs, selection.rect);

  if (scrollSucceeded) {
    selection._crossOriginScrollTop = targetTop;
  }

  return {
    scrollTop: scrollSucceeded ? targetTop : (selection._crossOriginScrollTop || 0),
    dpr: window.devicePixelRatio || 1,
    scrollHeight: selection.scrollHeight,
    clientHeight: selection.clientHeight
  };
}

async function beginSelection({ selectionMode, message }) {
  showHud(message || 'Select an area.');
  let result;
  if (selectionMode === 'element') {
    result = await selectElement();
  } else {
    result = await selectRect();
  }
  hideHud();
  return result;
}

/**
 * Auto-detects the best scrollable element on the page.
 * @returns {Promise<Object>} - The selection object for the detected element.
 */
async function autoDetectScrollContainer() {
  const candidate = findBestScrollableElement();
  if (!candidate) {
    throw new Error('No scrollable element detected.');
  }
  const rect = candidate.getBoundingClientRect();
  const selection = buildSelection(candidate, rect);
  state.selection = selection;
  return selection;
}

/**
 * Wait for user to press a key for manual capture mode.
 * Space = capture current view
 * Enter = done capturing
 * Escape = cancel
 */
function waitForManualCaptureKey() {
  return new Promise((resolve) => {
    const onKeyDown = (event) => {
      if (event.key === ' ' || event.key === 'Space' || event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        window.removeEventListener('keydown', onKeyDown, true);
        resolve({ key: event.key, cancelled: event.key === 'Escape' });
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
  });
}

/**
 * Builds a serializable selection object from a DOM element and its rect.
 * @param {Element} element - The selected DOM element.
 * @param {DOMRect} rect - The client rect of the element.
 * @returns {Object} - The serializable selection object.
 */
function buildSelection(element, rect) {
  const clamped = clampRectToViewport(rect);

  const isIframe = element instanceof HTMLIFrameElement;
  let iframeScrollInfo = null;

  // For iframes, try to access internal scrolling information
  if (isIframe) {
    iframeScrollInfo = getIframeScrollInfo(element);
  }

  const isScrollable = isIframe
    ? (iframeScrollInfo && iframeScrollInfo.isScrollable)
    : isScrollableElement(element);


  let scrollHeight, scrollElement;

  if (isIframe && iframeScrollInfo) {
    scrollHeight = iframeScrollInfo.scrollHeight;
    scrollElement = iframeScrollInfo.scrollElement || element;
  } else if (isScrollable) {
    scrollHeight = element.scrollHeight;
    scrollElement = element;
  } else {
    scrollHeight = clamped.height;
    scrollElement = null;
  }

  const clientHeight = clamped.height;

  // Create serializable selection object (no DOM elements - they can't be sent via messaging)
  const selection = {
    type: isScrollable ? 'element' : 'rect',
    rect: clamped,
    isScrollable,
    isIframe,
    // Only include serializable parts of iframeScrollInfo
    iframeScrollInfo: iframeScrollInfo ? {
      isScrollable: iframeScrollInfo.isScrollable,
      scrollHeight: iframeScrollInfo.scrollHeight,
      clientHeight: iframeScrollInfo.clientHeight,
      isSameOrigin: iframeScrollInfo.isSameOrigin,
      useKeyboardScroll: iframeScrollInfo.useKeyboardScroll
      // scrollElement is NOT included - stored separately
    } : null,
    scrollHeight,
    clientHeight,
    dpr: window.devicePixelRatio || 1
    // element, iframeElement NOT included - stored in state.selection separately
  };

  // Store DOM elements separately in state (not sent via messaging)
  selection._domRefs = {
    element: scrollElement,
    iframeElement: isIframe ? element : null,
    iframeScrollElement: iframeScrollInfo?.scrollElement || null
  };

  return selection;
}

function getIframeScrollInfo(iframe) {
  try {
    // Try to access same-origin iframe content
    const iframeDoc = iframe.contentDocument || iframe.contentWindow?.document;
    if (iframeDoc) {
      const iframeBody = iframeDoc.body;
      const iframeScrolling = iframeDoc.scrollingElement || iframeDoc.documentElement;

      // Check if iframe content is scrollable
      const scrollHeight = Math.max(
        iframeDoc.documentElement?.scrollHeight || 0,
        iframeBody?.scrollHeight || 0
      );
      const clientHeight = iframe.clientHeight;
      const isScrollable = scrollHeight > clientHeight + 2;

      return {
        isScrollable,
        scrollHeight,
        clientHeight,
        scrollElement: iframeScrolling,
        isSameOrigin: true
      };
    }
  } catch (e) {
    // Cross-origin iframe - cannot access content directly
    // Fall back to keyboard-based scrolling
  }

  // For cross-origin iframes, assume they might be scrollable
  // and use keyboard simulation for scrolling
  return {
    isScrollable: true, // Assume scrollable - user selected it for a reason
    scrollHeight: iframe.clientHeight * 10, // Estimate - will capture until no change
    clientHeight: iframe.clientHeight,
    scrollElement: null,
    isSameOrigin: false,
    useKeyboardScroll: true
  };
}

function isScrollableElement(element) {
  if (!element) {
    return false;
  }

  // Check if element has scrollable content
  const hasScrollableContent = element.scrollHeight > element.clientHeight + 2;
  if (!hasScrollableContent) {
    return false;
  }

  const style = getComputedStyle(element);
  const overflowY = style.overflowY;

  // Check for explicit scroll/auto/overlay
  if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
    return true;
  }

  // For body/html elements, also check if they can scroll even with 'visible' overflow
  if (element === document.body || element === document.documentElement) {
    return true;
  }

  // Check if element is actually scrollable (can be scrolled)
  // Some elements might have overflow:hidden but still be scrollable via JS
  if (overflowY !== 'hidden' && overflowY !== 'clip') {
    return true;
  }

  return false;
}

function findScrollableAncestor(element) {
  let current = element;
  while (current) {
    if (isScrollableElement(current)) {
      return current;
    }
    // Stop if we've reached the top of the DOM
    if (current === document.documentElement) {
      break;
    }
    current = current.parentElement;
  }
  return null;
}

function findBestScrollableElement() {
  const elements = Array.from(document.querySelectorAll('*'));
  let best = null;
  let bestArea = 0;
  for (const element of elements) {
    let isScrollable = false;
    let scrollHeight = 0;

    // Check if it's an iframe
    if (element instanceof HTMLIFrameElement) {
      const iframeInfo = getIframeScrollInfo(element);
      if (iframeInfo && iframeInfo.isScrollable) {
        isScrollable = true;
        scrollHeight = iframeInfo.scrollHeight;
      }
    } else {
      isScrollable = isScrollableElement(element);
      if (isScrollable) {
        scrollHeight = element.scrollHeight;
        // Verify it actually has content to scroll
        if (scrollHeight <= element.clientHeight + 5) {
          isScrollable = false;
        }
      }
    }

    if (!isScrollable) {
      continue;
    }

    const rect = element.getBoundingClientRect();
    if (rect.width < 50 || rect.height < 50) {
      continue;
    }
    // Element must be visible within the viewport (at least partially)
    if (rect.bottom < 0 || rect.right < 0) {
      continue;
    }
    if (rect.top > window.innerHeight || rect.left > window.innerWidth) {
      continue;
    }

    const area = rect.width * rect.height;

    if (area > bestArea) {
      best = element;
      bestArea = area;
    }
  }
  return best;
}

function clampRectToViewport(rect) {
  const left = Math.max(0, Math.round(rect.left));
  const top = Math.max(0, Math.round(rect.top));
  const right = Math.min(window.innerWidth, Math.round(rect.right));
  const bottom = Math.min(window.innerHeight, Math.round(rect.bottom));
  return {
    x: left,
    y: top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top)
  };
}

function selectRect() {
  return new Promise((resolve, reject) => {
    clearSelection();
    const overlay = createOverlay('crosshair');
    const box = document.createElement('div');
    box.style.position = 'fixed';
    box.style.border = '2px solid #1f6feb';
    box.style.background = 'rgba(31, 111, 235, 0.1)';
    box.style.zIndex = '2147483647';
    box.style.pointerEvents = 'none';
    overlay.appendChild(box);
    state.selectionBox = box;

    let start = null;

    const onMouseDown = (event) => {
      event.preventDefault();
      start = { x: event.clientX, y: event.clientY };
      updateBox(start.x, start.y, start.x, start.y);
    };

    const onMouseMove = (event) => {
      if (!start) {
        return;
      }
      updateBox(start.x, start.y, event.clientX, event.clientY);
    };

    const onMouseUp = (event) => {
      if (!start) {
        return;
      }
      updateBox(start.x, start.y, event.clientX, event.clientY);
      const rect = box.getBoundingClientRect();
      cleanup();
      if (rect.width < 10 || rect.height < 10) {
        reject(new Error('Selection too small.'));
        return;
      }
      const selection = buildSelection(document.documentElement, rect);
      selection.type = 'rect';
      selection.element = null;
      selection.isScrollable = false;
      selection.scrollHeight = selection.clientHeight;
      state.selection = selection;
      resolve(selection);
    };

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        cleanup();
        resolve({ cancelled: true });
      }
    };

    function updateBox(x1, y1, x2, y2) {
      const left = Math.min(x1, x2);
      const top = Math.min(y1, y2);
      const width = Math.abs(x1 - x2);
      const height = Math.abs(y1 - y2);
      box.style.left = `${left}px`;
      box.style.top = `${top}px`;
      box.style.width = `${width}px`;
      box.style.height = `${height}px`;
    }

    function cleanup() {
      overlay.removeEventListener('mousedown', onMouseDown, true);
      overlay.removeEventListener('mousemove', onMouseMove, true);
      overlay.removeEventListener('mouseup', onMouseUp, true);
      window.removeEventListener('keydown', onKeyDown, true);
      removeOverlay();
    }

    overlay.addEventListener('mousedown', onMouseDown, true);
    overlay.addEventListener('mousemove', onMouseMove, true);
    overlay.addEventListener('mouseup', onMouseUp, true);
    window.addEventListener('keydown', onKeyDown, true);
  });
}

function selectElement() {
  return new Promise((resolve, reject) => {
    clearSelection();
    const overlay = createOverlay('crosshair');
    // Make overlay block all pointer events to prevent clicking links/iframes
    overlay.style.pointerEvents = 'auto';

    const highlight = document.createElement('div');
    highlight.style.position = 'fixed';
    highlight.style.border = '2px solid #48c0ff';
    highlight.style.background = 'rgba(72, 192, 255, 0.15)';
    highlight.style.boxShadow = '0 0 12px rgba(72, 192, 255, 0.85)';
    highlight.style.outline = '1px solid rgba(72, 192, 255, 0.6)';
    highlight.style.transition = 'all 60ms ease-out';
    highlight.style.zIndex = '2147483647';
    highlight.style.pointerEvents = 'none';
    highlight.style.cursor = 'pointer';
    document.body.appendChild(highlight);
    state.highlightBox = highlight;

    let currentScrollTarget = null;

    function detectScrollTargetAtPoint(clientX, clientY) {
      overlay.style.pointerEvents = 'none';
      const target = document.elementFromPoint(clientX, clientY);
      overlay.style.pointerEvents = 'auto';

      if (!target || target === document.documentElement || target === document.body || target === highlight) {
        return null;
      }

      if (target instanceof HTMLIFrameElement) {
        return target;
      }

      const iframeParent = target.closest ? target.closest('iframe') : null;
      if (iframeParent) {
        return iframeParent;
      }

      return findScrollableAncestor(target) || target;
    }

    const onMouseMove = (event) => {
      const scrollTarget = detectScrollTargetAtPoint(event.clientX, event.clientY);
      if (!scrollTarget) {
        highlight.style.width = '0px';
        highlight.style.height = '0px';
        currentScrollTarget = null;
        return;
      }
      currentScrollTarget = scrollTarget;

      const rect = scrollTarget.getBoundingClientRect();
      highlight.style.left = `${rect.left}px`;
      highlight.style.top = `${rect.top}px`;
      highlight.style.width = `${rect.width}px`;
      highlight.style.height = `${rect.height}px`;
    };

    const onClick = (event) => {
      event.preventDefault();
      event.stopPropagation();

      // Prefer the currently highlighted target, then resolve by click coordinates.
      let scrollTarget = currentScrollTarget || detectScrollTargetAtPoint(event.clientX, event.clientY);
      cleanup();

      if (!scrollTarget || scrollTarget === highlight) {
        reject(new Error('No element selected.'));
        return;
      }

      try {
        // Handle iframe selection specially
        if (scrollTarget instanceof HTMLIFrameElement) {
          const rect = scrollTarget.getBoundingClientRect();
          const selection = buildSelection(scrollTarget, rect);
          state.selection = selection;
          resolve(selection);
          return;
        }

        // If the stored target is not scrollable, check document
        if (!isScrollableElement(scrollTarget)) {
          const docElement = document.scrollingElement || document.documentElement;
          // Check if document is scrollable
          if (isScrollableElement(docElement)) {
            scrollTarget = docElement;
          }
          // Otherwise keep scrollTarget as is for non-scrolling capture
        }

        const rect = scrollTarget.getBoundingClientRect();
        const selection = buildSelection(scrollTarget, rect);
        state.selection = selection;
        resolve(selection);
      } catch (error) {
        reject(error);
      }
    };

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        cleanup();
        resolve({ cancelled: true });
      }
    };

    function cleanup() {
      overlay.removeEventListener('mousemove', onMouseMove);
      overlay.removeEventListener('click', onClick);
      window.removeEventListener('keydown', onKeyDown, true);
      removeOverlay();
      removeHighlight();
    }

    overlay.addEventListener('mousemove', onMouseMove);
    overlay.addEventListener('click', onClick);
    window.addEventListener('keydown', onKeyDown, true);
  });
}

function createOverlay(cursor) {
  removeOverlay();
  const overlay = document.createElement('div');
  overlay.style.position = 'fixed';
  overlay.style.left = '0';
  overlay.style.top = '0';
  overlay.style.width = '100%';
  overlay.style.height = '100%';
  overlay.style.zIndex = '2147483646';
  overlay.style.cursor = cursor || 'crosshair';
  overlay.style.background = 'rgba(0, 0, 0, 0.05)';
  overlay.style.pointerEvents = 'auto';
  document.body.appendChild(overlay);
  state.overlay = overlay;
  return overlay;
}

function removeOverlay() {
  if (state.overlay) {
    state.overlay.remove();
    state.overlay = null;
  }
  if (state.selectionBox) {
    state.selectionBox.remove();
    state.selectionBox = null;
  }
}

function removeHighlight() {
  if (state.highlightBox) {
    state.highlightBox.remove();
    state.highlightBox = null;
  }
}

function clearSelection() {
  removeOverlay();
  removeHighlight();
  state.selection = null;
}

function hideStickyElements(root) {
  const hidden = [];
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const elements = Array.from(root.querySelectorAll('*'));
  for (const element of elements) {
    const style = getComputedStyle(element);
    if (style.position !== 'fixed' && style.position !== 'sticky') {
      continue;
    }
    const rect = element.getBoundingClientRect();
    const nearEdge = rect.top < 80 || rect.bottom > window.innerHeight - 80;
    if (!nearEdge) {
      continue;
    }
    if (rect.width >= viewportWidth * 0.9 && rect.height >= viewportHeight * 0.6) {
      continue;
    }
    hidden.push({
      element,
      visibility: element.style.visibility,
      opacity: element.style.opacity,
      display: element.style.display
    });
    element.style.visibility = 'hidden';
    element.style.opacity = '0';
  }
  return hidden;
}

function restoreHiddenElements() {
  for (const entry of state.styles.hiddenElements) {
    entry.element.style.visibility = entry.visibility;
    entry.element.style.opacity = entry.opacity;
    entry.element.style.display = entry.display;
  }
  state.styles.hiddenElements = [];
}

function applyAnimationFreeze() {
  if (state.styles.animationStyle) {
    return;
  }
  const style = document.createElement('style');
  style.textContent = `
    *, *::before, *::after {
      animation: none !important;
      transition: none !important;
      scroll-behavior: auto !important;
    }
  `;
  document.head.appendChild(style);
  state.styles.animationStyle = style;
}

function removeAnimationFreeze() {
  if (state.styles.animationStyle) {
    state.styles.animationStyle.remove();
    state.styles.animationStyle = null;
  }
}

function applyBackgroundSuppress() {
  if (state.styles.backgroundStyle) {
    return;
  }
  const style = document.createElement('style');
  style.textContent = `
    * {
      background-image: none !important;
    }
    html, body {
      background: #ffffff !important;
    }
  `;
  document.head.appendChild(style);
  state.styles.backgroundStyle = style;
}

function restoreBackground() {
  if (state.styles.backgroundStyle) {
    state.styles.backgroundStyle.remove();
    state.styles.backgroundStyle = null;
  }
}

function applyScrollLock() {
  if (state.scrollLock.active) {
    return;
  }
  state.scrollLock.active = true;
  state.scrollLock.scrollbarWidth =
    window.innerWidth - document.documentElement.clientWidth;
  state.styles.originalOverflow = {
    html: document.documentElement.style.overflow,
    body: document.body.style.overflow,
    bodyPaddingRight: document.body.style.paddingRight
  };
  document.documentElement.style.overflow = 'hidden';
  document.body.style.overflow = 'hidden';
  if (state.scrollLock.scrollbarWidth > 0) {
    const computedPadding = window.getComputedStyle(document.body).paddingRight;
    const basePadding = Number.parseFloat(computedPadding) || 0;
    document.body.style.paddingRight = `${basePadding + state.scrollLock.scrollbarWidth}px`;
  }
  const handler = (event) => {
    event.preventDefault();
  };
  state.scrollLock.handler = handler;
  window.addEventListener('wheel', handler, { passive: false });
  window.addEventListener('touchmove', handler, { passive: false });
}

function releaseScrollLock() {
  if (!state.scrollLock.active) {
    return;
  }
  state.scrollLock.active = false;
  if (state.styles.originalOverflow) {
    document.documentElement.style.overflow = state.styles.originalOverflow.html;
    document.body.style.overflow = state.styles.originalOverflow.body;
    document.body.style.paddingRight = state.styles.originalOverflow.bodyPaddingRight || '';
  }
  if (state.scrollLock.handler) {
    window.removeEventListener('wheel', state.scrollLock.handler);
    window.removeEventListener('touchmove', state.scrollLock.handler);
  }
  state.scrollLock.handler = null;
  state.scrollLock.scrollbarWidth = 0;
}

function showHud(message) {
  if (!state.hud) {
    const hud = document.createElement('div');
    hud.style.position = 'fixed';
    hud.style.top = '12px';
    hud.style.right = '12px';
    hud.style.zIndex = '2147483647';
    hud.style.padding = '8px 10px';
    hud.style.background = 'rgba(0, 0, 0, 0.75)';
    hud.style.color = '#ffffff';
    hud.style.borderRadius = '6px';
    hud.style.fontSize = '12px';
    hud.style.maxWidth = '240px';
    hud.style.lineHeight = '1.3';
    document.body.appendChild(hud);
    state.hud = hud;
  }
  state.hud.textContent = message;
  state.hud.style.background = 'rgba(0, 0, 0, 0.75)';
}

function updateHud(message) {
  if (!state.hud) {
    showHud(message);
    return;
  }
  state.hud.textContent = message;
}

function showHudError(message) {
  showHud(message);
  if (state.hud) {
    state.hud.style.background = '#c0372b';
  }
}

function hideHud() {
  if (state.hud) {
    state.hud.remove();
    state.hud = null;
  }
}

async function waitForStability(waitMs, viewportRect) {
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
  if (waitMs) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  const bounds = normalizeBounds(viewportRect);
  const pendingImages = findPendingImages(bounds);
  if (pendingImages.length) {
    const maxWait = Math.min(1500, Math.max(0, waitMs || 0) + 800);
    await waitForImages(pendingImages, maxWait);
  }
  await waitForIdle(Math.min(300, Math.max(0, waitMs || 0)));
}

function normalizeBounds(rect) {
  if (!rect) {
    return {
      left: 0,
      top: 0,
      right: window.innerWidth,
      bottom: window.innerHeight
    };
  }
  if (typeof rect.left === 'number') {
    return rect;
  }
  return {
    left: rect.x,
    top: rect.y,
    right: rect.x + rect.width,
    bottom: rect.y + rect.height
  };
}

function findPendingImages(bounds) {
  const images = Array.from(document.images || []);
  return images.filter((img) => {
    if (img.complete && img.naturalWidth > 0) {
      return false;
    }
    const rect = img.getBoundingClientRect();
    return intersects(bounds, rect);
  });
}

function intersects(a, b) {
  return a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;
}

function waitForImages(images, timeoutMs) {
  if (!images.length || !timeoutMs) {
    return Promise.resolve();
  }
  const waits = images.map((img) => {
    if (typeof img.decode === 'function') {
      return img.decode().catch(() => { });
    }
    return new Promise((resolve) => {
      const done = () => resolve();
      img.addEventListener('load', done, { once: true });
      img.addEventListener('error', done, { once: true });
    });
  });
  return Promise.race([Promise.all(waits), delay(timeoutMs)]);
}

function waitForIdle(timeoutMs) {
  if (!timeoutMs) {
    return Promise.resolve();
  }
  if (typeof requestIdleCallback === 'function') {
    return new Promise((resolve) => requestIdleCallback(resolve, { timeout: timeoutMs }));
  }
  return delay(Math.min(120, timeoutMs));
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function startKeepAlive() {
  if (state.keepAlive.port) {
    return;
  }
  const port = chrome.runtime.connect({ name: 'content-keepalive' });
  state.keepAlive.port = port;
  state.keepAlive.timer = setInterval(() => {
    try {
      port.postMessage({ type: 'ping' });
    } catch (error) {
      clearInterval(state.keepAlive.timer);
    }
  }, 20000);
}

function stopKeepAlive() {
  if (state.keepAlive.timer) {
    clearInterval(state.keepAlive.timer);
  }
  if (state.keepAlive.port) {
    state.keepAlive.port.disconnect();
  }
  state.keepAlive.port = null;
  state.keepAlive.timer = null;
}
