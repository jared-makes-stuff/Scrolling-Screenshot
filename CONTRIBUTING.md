# Contributing

This project is a Chrome Manifest V3 extension with no build step for runtime
source. Keep changes small, reviewable, and compatible with loading the
`extension/` folder directly in Chrome.

## Setup

```powershell
npm ci
```

Load the extension locally from `extension/` through `chrome://extensions`.

## Checks

Run before opening a pull request:

```powershell
npm run test:syntax
npm run test:browser
npm audit --omit=optional
```

`npm run test:ci` runs the same checks used by GitHub Actions.

## Change Guidelines

- Preserve existing capture behavior unless the change intentionally fixes a
  documented bug.
- Keep Chrome permissions narrow. Any permission change needs a clear reason in
  the pull request.
- Do not add remote runtime dependencies. Runtime assets should be local and
  documented in `extension/THIRD_PARTY.md`.
- Do not commit packaged archives, private keys, generated reports, local
  environment files, or browser profiles.
- Add or update tests when changing capture, export, settings normalization, or
  message handling.
- Update `docs/codebase-documentation.md` when module responsibilities,
  permissions, operational limits, or release procedures change.

## Third-Party Assets

Vendored assets must include version/source notes and license files. Update
`extension/THIRD_PARTY.md` when changing jsPDF, fonts, or other runtime assets.
