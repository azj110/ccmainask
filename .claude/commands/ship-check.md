---
description: Final check before merging a lane into the base branch; merges locally, never pushes or deploys
---

1. Confirm `.factory/report.md` says READY and the owner has said they tested it. If not, stop.
2. Update the lane branch with the latest base branch (`feature/ayush-own-uat`); resolve conflicts; re-run the gates and the lane's own tests.
3. Re-run `phi-security-reviewer`. Any FAIL/CRITICAL/HIGH → stop and say so.
4. Write plain-English release notes to `.factory/release-notes.md` and append them to `docs/whatsapp/PROGRESS.md`.
5. Ask: "Merge <lane> into feature/ayush-own-uat?" On yes: merge locally with a merge commit and run the gates on the base branch.
6. Never push or deploy. Say it is merged locally and which lanes the merge unblocks.
