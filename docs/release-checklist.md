# Release Checklist

Use this checklist before publishing the repository, creating a GitHub release,
or preparing a Chrome Web Store package.

## Repository Publication

- Confirm the intended repository URL:
  `https://github.com/jared-makes-stuff/Scrolling-Screenshot`
- Choose and add a project license before accepting outside contributions.
- Confirm `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, and
  `docs/codebase-documentation.md` describe the current extension behavior.
- Confirm third-party notices and license files are present for vendored runtime
  assets.
- Confirm no local-only files are tracked:
  - `.env` or `.env.*`
  - `node_modules/`
  - Playwright profiles, reports, traces, and test results
  - packaged extension archives such as `.zip` or `.crx`
  - private keys or certificates such as `.pem`

## Preflight Checks

Run:

```powershell
npm ci
npm run test:syntax
npm audit --omit=optional
npm run test:browser
git diff --check
```

Expected result:

- Syntax check passes.
- npm audit reports zero vulnerabilities for non-optional dependencies.
- Playwright extension harness passes.
- `git diff --check` reports no whitespace errors. Line-ending warnings from
  local Git configuration should be resolved with `.gitattributes` before the
  first public commit.

## Manifest Review

Review `extension/manifest.json`:

- Name: `Page Capture`
- Description matches current functionality and stays within Chrome limits.
- Version is updated for the release.
- Icons exist and display correctly.
- Permissions are still justified:
  - `activeTab`
  - `debugger`
  - `scripting`
  - `storage`
  - `downloads`
  - `offscreen`
- No broad host permissions such as `<all_urls>` are present.
- `debugger` is not listed under `optional_permissions`; Chrome omits it there.

## Manual Extension Checks

Load `extension/` from `chrome://extensions` and verify:

- Popup opens and displays Page Capture branding.
- GitHub icon opens the repository.
- Website icon opens `https://jared-makes-stuff.com`.
- Full-page raster capture opens the editor.
- Scrollable box capture works for auto, rectangle, and element selection.
- PNG export downloads successfully.
- Image PDF export downloads successfully.
- Native selectable-text PDF downloads successfully on a normal web page.
- Restricted Chrome pages show a safe error.
- Redaction options do not leak obvious password/token fields in raster capture.

## Chrome Web Store Package Notes

This repository does not currently include an automated packaging script.

For a store package:

- Package only the extension runtime files needed by Chrome.
- Exclude source-control metadata, local test output, private keys, and packaged
  archives.
- Decide whether `extension/tests/` should be excluded from the store package.
- Keep vendored runtime assets and their license files.
- Keep `extension/THIRD_PARTY.md` if third-party notices should ship with the
  package.

Do not commit the generated package archive or signing keys.
