---
description: Build the approved plan test-first, autonomously, then run /prove
---

Only proceed if `.factory/plan.md` exists and the owner approved it. Otherwise say so and stop.

1. Set status State: building.
2. For each story in the plan (P0 first): write the test(s) from its GIVEN/WHEN/THEN first, run them and see them fail, then build until they pass. Commit after each story on the lane branch with a clear message ending with the Co-Authored-By line the session gives you.
3. Follow `CLAUDE.md`, the `octa-old-design-map` skill for where things live, and the lane brief's file ownership.
4. Run `npx eslint .`, `npx tsc -b`, `npx vitest run`, and `npx prettier --check` on touched files. Fix failures you caused; compare others with `docs/whatsapp/baseline.md`.
5. Keep `.factory/status.md` current after every story (✅ / 🔨 / ⬜).
6. Do not stop for small questions: choose the conservative option, write it in `.factory/decisions.md` (owner-level ones also in `docs/whatsapp/open-questions.md`), continue. Stop only for hard rules in CLAUDE.md.
7. When all in-scope stories pass, run /prove.
