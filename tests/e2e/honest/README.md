# Honest browser run

Real headless Chrome with a throwaway profile, on loopback, against the tree's own routes and SQL.

```
npm run test:honest -- --tree "D:\path\to\built\worktree"
```

`--tree` defaults to this repo. The tree needs `npm ci` and `npx tsc -b packages/runtime apps/api`. Options: `--out <dir>` (default a new temp folder), `--only numbers,doctor` (flow names in `flows.mjs`), `--chrome <path>`. A run takes about five minutes. Exit code 1 when any check fails. `report.md` in the out folder lists failures with owners and every Interaction Spec row as driven, not reachable, or without a check; screenshots and the print PDF sit beside it.

**What is real.** Payload, section, drill, doctor and export routes; the app's emitted SQL; the xlsx writer, read back by `xlsx-read.mjs`; mail attachments; the browser's clicks, including real presses on drawn chart points.

**What stands in.** Redshift is a synthetic SQLite care schema (`apps/api/test/fixtures/metric-sqlite.ts`), through a module hook on `redshift-source.js`, so no connection or credential is read. The session is a cookie naming a user. The store is in memory. Mail is captured. Nothing here proves a number on Redshift.

**Expected values** are counted from `ledger.mjs` in plain JS, not read from the app. A mismatch is a harness mistake, fixed with evidence, or a defect, reported with its owner. Never edit a check to match the screen.
