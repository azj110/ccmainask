---
description: Run the repo's quality gates and report real results
argument-hint: [quick | full]
---

Mode: $ARGUMENTS (default quick)

quick: `npx eslint .`, `npx tsc -b`, `npx vitest run`.
full: quick + `npx prettier . --check`, `npm run test:integration`, `npm run scan:secrets`, `npm run diff:check`.
(Windows PowerShell: prefix npm with `cmd /c`.)

Report a table: Gate | PASS/FAIL | counts | first error line. Compare against `docs/whatsapp/baseline.md` and mark failures that already existed as PRE-EXISTING. Fix nothing unless asked.
