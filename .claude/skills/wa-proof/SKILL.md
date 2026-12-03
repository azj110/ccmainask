---
name: wa-proof
description: How to produce the factory proof package for a WhatsApp lane in this repo — tests with the fake Meta and in-memory stores, screen captures from the UI harness, reviewer agents, gates, and .factory/report.md. Use in /prove and whenever showing the owner evidence.
---

# Proof package for this repo

1. **No live systems.** No AWS, no Redshift, no real Meta. The API runs with in-memory stores (as the existing platform tests do) and `whatsapp/fake-meta.ts`, which records every Graph call and can be told to fail, to approve or reject a template, and to post signed webhooks.
2. **Stories:** run the `story-verifier` agent with the lane's story IDs.
3. **Screens:** Settings → WhatsApp is admin-only. Capture each screen the lane adds at 1440×900 (and one at 390×844 to check it does not break on a phone) into `.factory/proof/`.
4. **Security:** run `phi-security-reviewer` on `git diff feature/ayush-own-uat...HEAD`.
5. **Gates:** paste real output of `npx eslint .`, `npx tsc -b`, `npx vitest run`, and `npx prettier --check` on touched files. Compare with `docs/whatsapp/baseline.md`.
6. **Report** `.factory/report.md`: verdict line (READY FOR YOUR TEST / NOT READY + why) · story table (ID | PASS/FAIL/NOT TESTED | evidence) · how the owner looks at it (which screenshots, or the exact command that opens the preview) · decisions made (from `.factory/decisions.md`) · gaps · security verdict · gate results.
7. Update `.factory/status.md` (State: ready-for-review) and append a plain-English entry to `docs/whatsapp/PROGRESS.md`.
