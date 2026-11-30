---
description: Dashboard of all WhatsApp lanes — what's done, what needs the owner, which wave is next
---

Run `git worktree list`. For each worktree read `.factory/status.md` if present. Read `docs/whatsapp/BUILD_PLAN.md` for the wave order and check which `lane/wa-*` branches are merged into `feature/ayush-own-uat`.

Show one table: Wave | Lane | State | Stories done/total | Needs from owner | Preview.
Sort: lanes needing the owner first, then ready-for-review, then building, then not started.
Below it: "Your next action: <the single most useful thing to do now>".
Read only; change nothing.
