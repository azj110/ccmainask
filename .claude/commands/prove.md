---
description: Produce the proof package for this lane — story checks, screens, security review, gates, plain-English report
---

Follow the `wa-proof` skill exactly.

1. Set status State: proving.
2. Run `story-verifier` with this lane's story IDs.
3. Run `phi-security-reviewer` on this lane's changes.
4. Any FAIL, CRITICAL or HIGH: fix and re-run (max 3 rounds), then continue.
5. Run the gates and keep the real output.
6. Write `.factory/report.md` as the skill describes; append a plain-English note to `docs/whatsapp/PROGRESS.md`.
7. Set State: ready-for-review with how to look at it.
8. Show the report summary in under 15 lines. Never claim PASS without evidence.
