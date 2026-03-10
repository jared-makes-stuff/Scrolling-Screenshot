# Rendered Capture (Chrome Extension)

Rendered Capture is a Chrome MV3 extension for screenshot capture and export.
It captures rendered pixels, opens an editor, and exports to PNG or PDF.

## Current Capture Modes
- Full Page: scrolls the top-level page and stitches slices.
- Scrollable Box:
  - Auto-detect container
  - Drag a rectangle
  - Click an element

## Editor + Export
- Crop, draw, shape, erase, and text tools.
- Zoom and preview quality controls.
- PNG export:
  - lossless PNG
  - compressed JPEG-style output when lossless is off
- PDF export:
  - paged
  - continuous
  - detected pages (document page boundary detection)

## Load Unpacked Extension
1. Open `chrome://extensions`.
2. Enable Developer mode.
3. Click Load unpacked.
4. Select `c:\Users\jared\Downloads\Github\Screenshot\extension`.

## Project Structure
- `extension/manifest.json` - MV3 manifest.
- `extension/background.js` - capture orchestration and download flow.
- `extension/content.js` - in-page selection, scrolling, HUD, and capture prep.
- `extension/offscreen.html` / `extension/offscreen.js` - offscreen canvas and export runtime.
- `extension/editor.html` / `extension/editor.js` / `extension/editor.css` - editor UI and behavior.
- `extension/popup.html` / `extension/popup.js` / `extension/popup.css` - popup UI and capture settings.
- `extension/form-utils.js` - shared form serialization/population logic.
- `extension/lib/core/*` - image composition, session, detection, PDF/export builders.
- `extension/lib/ui/*` - editor hit-testing and rendering helpers.
- `extension/lib/utils/common.js` - shared constants and settings helpers.
- `extension/lib/jspdf.umd.min.js` - bundled jsPDF.
- `extension/tests/*` - extension-internal test harness pages/scripts.

## Permissions
Defined in `extension/manifest.json`:
- `activeTab`
- `tabs`
- `scripting`
- `storage`
- `downloads`
- `offscreen`
- `webNavigation`
- `debugger`
- `host_permissions: <all_urls>`

## Limitations
- Captures rendered output only, not hidden or server-side content.
- Cross-origin iframes can be less reliable to scroll.
- DRM/protected surfaces cannot be captured.
- Very long pages can hit memory or canvas limits.

## Quick Verification
- Full Page: verify long pages stitch correctly.
- Scrollable Box: verify `auto`, `rect`, and `element` selections.
- PDF layouts: verify paged, continuous, and detected-page outputs.
