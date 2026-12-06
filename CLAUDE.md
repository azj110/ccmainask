# CarePro Command Center (old design) — how we work

This repo (azj110/ccmain, base branch `feature/ayush-own-uat`) is the design CARE uses on live. The new design lives in another repo; never merge the two.

## How we work — the software factory

- One Claude session per **lane**, each in its own worktree (`tools/lane new <lane>`). Stay inside your lane's folder and the files its brief says it owns. Never touch another lane's branch.
- Flow: `/lane-start <lane>` → plan → wait for "approved" → `/build` (tests first) → `/prove` → the owner click-tests → `/ship-check`.
- Keep `.factory/status.md` current (format below). Batch questions; interrupt only for plan approval, an owner-only decision, or a blocker.
- Small decisions: pick the conservative option, write it in `.factory/decisions.md`; owner-level ones also in `docs/whatsapp/open-questions.md`. Keep going.
- "Base" below means the branch `feature/ayush-own-uat` in `C:/Users/DELL/octa-live`.
- Earlier programme: WhatsApp (`docs/whatsapp/PRD.md`, `docs/whatsapp/BUILD_PLAN.md`, lane briefs in `docs/whatsapp/lanes/`).
- **Current programme: Action MCP** (lanes `am-*`). Specs `docs/action-mcp/01-plan.md` and `02-prd-*.md`, lane map `docs/action-mcp/BUILD_PLAN.md`, briefs `docs/action-mcp/lanes/`, shared types `apps/api/src/action/contracts.ts` (integrator-owned; lanes request changes in `.factory/decisions.md`). For `am-*` lanes "Base" means `feature/ask-poc` in `C:/Users/DELL/ccmainask`.
- **Never merge ccmainask into ccmain, or prepare that merge, without the owner's yes in chat.** The demo MCP waits until every phase lane is merged.

## Hard rules (never break)

- Never push, deploy, call AWS, or touch a live database or production system. The owner pushes and deploys. (Enforced by `.claude/hooks/guard.mjs`.)
- Never call the real Meta Graph API from tests, proofs or dev runs. Use the fake Meta in `apps/api/src/octa/whatsapp/fake-meta.ts`.
- Never read, print or commit secrets (.env, keys, tokens, passwords, the WhatsApp access token or app secret, test-login files).
- Never use real patient data. Fixtures and the existing test harnesses only.
- **WhatsApp carries totals and rates only**: never a patient name, UHID, phone of a patient, or free-text remark in a template, a message, a log, the delivery log or an error. Reports that list patients go by email only.
- Never send to a user who has not opted in, or who opted out. Never send a template that is not approved by both an admin (not its maker) and Meta.
- Never change an existing OCTA metric formula, cohort or SQL meaning.
- Never show 0 for unknown. Unavailable = null + reason.
- Never say a test passed unless you ran it and saw it pass. "Not run" is honest.
- Before changing auth, roles, scope, settings storage, or anything that sends messages: explain the change in plain English in the plan.
- Keep existing gates green; compare failures with `docs/whatsapp/baseline.md`.

## Repo facts that bite

- Gates: `npx eslint .`, `npx tsc -b`, `npx vitest run` (Windows: these work from Git Bash; `npm.ps1` may be blocked in PowerShell — use `cmd /c npm ...`). Also `npx prettier --check` on files you touched.
- Files must be LF. Python text mode on Windows writes CRLF: open with `newline=""`.
- Byte pins: `apps/api/test/octa-app-lint-regression.test.ts` pins `octa.css`, `body.html` and a render hash. A lane that must change those updates the pin in the same commit and says so in its report.
- `apps/web/public/octa/octa-app.js` and `runtime.js` are large shared files. WhatsApp UI lives in its own files (`wa-*.js`, `wa.css`); touch the shared files only where the brief says.
- Settings storage: `apps/api/src/octa/platform/store.ts` (DynamoDB single table, `pk`/`sk`, optimistic versions, append-only audit). Copy its patterns.
- Mail pattern to copy for a channel: `platform/smtp.ts` (secret from SSM, cached, reason codes only in logs) and `platform/scheduler.ts` (claim an occurrence once, outcomes sent/failed/uncertain, never resend uncertain).

## Healthcare checklist (every lane)

Admin-only for every WhatsApp setting and log · role/page checks on every screen and API · no patient identifiers in logs, URLs, errors, messages or analytics · every write audit-logged · zod on every body and query · no `innerHTML` with unescaped data.

## .factory/status.md format

```
Lane: <name>
State: planning | waiting-for-approval | building | proving | ready-for-review | blocked | done
Last update: <date time>
Stories: W1.1 ✅ | W1.2 🔨 | W1.3 ⬜
Needs from owner: <nothing | the exact question>
Preview: <url or "not running">
```

## Lessons learned (compound engineering — added via /add-rule, newest last)

- Never commit a `node_modules` link from a lane: check `git status` before every commit. (Carried over from the cockpit factory, 23 Nov 2026.)
- Run the full test suite before calling a lane ready, not only the lane's own tests. (Carried over, 23 Nov 2026.)
