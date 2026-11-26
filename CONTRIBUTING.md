# Contributing to Genesis Agent OS

Thank you for contributing! To preserve deterministic behavior and portability across Windows, macOS, and Linux:

## Core Invariants

1. **Zero runtime dependencies:** Only use built-in Node.js `>= 20.0.0` modules (`node:fs`, `node:path`, `node:crypto`, `node:test`, `node:assert/strict`, etc.).
2. **POSIX-normalized paths inside outputs:** Normalize paths cleanly across Windows backslashes and POSIX forward slashes.
3. **No personal data, secrets, or machine paths:** Never commit tokens, emails, user home directories, or proprietary strings anywhere in code, tests, SVGs, or docs.
4. **Pure XML SVGs:** Any diagram under `assets/*.svg` must remain self-contained SVG without `<script>`, `<foreignObject>`, or external network assets.

## Verification Before Opening a PR

Run the full test and adversarial verification suite locally:

```bash
npm test
npm run demo
npm run verify
```

Every pull request must keep all tests green (`0` failures), pass `12/12` red-team checks, and preserve non-destructive defaults (`--force` required to overwrite user config/rules).
