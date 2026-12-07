# Action MCP build plan: lanes and waves

The build runs as a software factory. Each lane is one Claude Code session in its own worktree with its own branch (`lane/<name>`). Lanes start from `feature/ask-poc` and are merged back into it by the integrator once the owner OKs them. A wave starts when the lanes it depends on are merged.

Specs: [02-prd-overview.md](02-prd-overview.md) and the five phase PRDs. Shared types: `apps/api/src/action/contracts.ts`, which belongs to the integrator. A lane that needs a change to it writes the request in `.factory/decisions.md` and doesn't edit the file.

## Rules for every lane

- Follow the factory flow in `CLAUDE.md`: `/lane-start` → plan → owner says "approved" → `/build` (tests first) → `/prove` → `/ship-check`.
- **Never merge anything into ccmain.** The single ccmainask → ccmain merge happens at the end of Phase 4 and only after the owner says yes in chat. Pulling ccmain into ccmainask is the integrator's job and is allowed.
- Never push, deploy, call AWS, apply Redshift DDL, or send a real WhatsApp message. SQL ships as files with an undo script. Applying it needs a snapshot and the owner's go-ahead.
- Every send and every write is dry-run by default and goes through preview → confirm (`Preview`, `ConfirmRequest`, `WriteResult` in the contracts).
- Every tool applies scope before it reads or writes. No patient name or phone in any tool result, log, message to staff, URL or error.
- Unknown is `null` plus a reason, never 0. A day that isn't actionable produces nothing.
- Stay inside the files your brief owns. `apps/api/src/talk/tools.ts` and `apps/web/public/octa/runtime.js` are shared: change them only in one marked block (`// --- am-<lane> ---`). The integrator resolves the small conflicts this causes.
- The demo MCP is not built in any lane until every phase lane below is merged (owner decision 2026-12-07).

## Waves

| Wave  | Lane                                        | Phase | Stories                                                                               | Depends on                        | Owns (main files)                                                                           |
| ----- | ------------------------------------------- | ----- | ------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------- |
| 0     | integrator (this session)                   | all   | contracts, plan, briefs                                                               | none                              | `action/contracts.ts`, `docs/action-mcp/*`, `CLAUDE.md`                                     |
| 1     | [am-scope](lanes/am-scope.md)               | 0     | US-0.1–0.3, 0.9, 0.10                                                                 | contracts                         | `action/scope.ts`, `action/tool-record.ts`, `octa/platform/users.ts`, `talk/*` scope wiring |
| 1     | [am-feedgate](lanes/am-feedgate.md)         | 0     | US-0.4–0.6, 0.11                                                                      | contracts                         | `action/feed-gate.ts`, `data/cc_ai/feed_status*.sql`, alarm job                             |
| 1     | [am-pipeline](lanes/am-pipeline.md)         | 0     | US-0.7, 0.8, 0.12                                                                     | none                              | `infra/ci.yml`, `infra/cdk/**` (prod stack), `scripts/deployment/**`                        |
| 1     | [am-ledger](lanes/am-ledger.md)             | 1     | US-1.1–1.4, 1.8, 1.10, 1.11, 1.14, 1.15, 1.17–1.19 (core logic)                       | contracts                         | `action/ledger/**`, `action/settings/**`                                                    |
| 1     | [am-workspace](lanes/am-workspace.md)       | 1–3   | US-1.22, Flow 1.1–1.6 screens, design system                                          | contracts                         | `apps/web/public/octa/ws-*.js`, `ws.css`, one block in `runtime.js`                         |
| 1     | [am-factory](lanes/am-factory.md)           | 0     | US-0.13                                                                               | contracts                         | `tests/action-mcp/**`, `scripts/action-mcp/**`, `.claude/skills/am-*`                       |
| 2     | [am-ledger-tools](lanes/am-ledger-tools.md) | 1     | MCP tools and REST routes for the ledger; preview/confirm tokens; US-1.21 payor split | scope, ledger                     | `action/tools/**`, `action/routes.ts`                                                       |
| 2     | [am-detection](lanes/am-detection.md)       | 1     | US-1.5–1.7, 1.9, 1.12, 1.13, 1.16                                                     | feedgate, ledger                  | `action/detection/**`, `action/jobs/**`                                                     |
| 2     | [am-review](lanes/am-review.md)             | 1     | US-1.20, 1.23, email digest; the email `Notify`                                       | ledger                            | `action/review/**`, `action/notify/email.ts`                                                |
| 3     | am-worklist                                 | 2     | US-2.4–2.6, 2.9–2.13, 2.19                                                            | detection, feedgate               | `action/worklist/**`                                                                        |
| 3     | am-staff-wa                                 | 2     | US-2.1–2.3, 2.7, 2.8, 2.14–2.18, 2.20                                                 | ledger-tools, the WhatsApp module | `action/notify/whatsapp.ts`, `whatsapp/` reply parsing                                      |
| 4     | am-optout-audience                          | 3     | US-3.1, 3.2, 3.11, 3.17, 3.26                                                         | scope                             | `action/journeys/audience*`, `optout*`                                                      |
| 4     | am-journey-engine                           | 3     | US-3.3–3.10, 3.12–3.16, 3.18–3.24                                                     | optout-audience, worklist         | `action/journeys/engine/**`                                                                 |
| 4     | am-journey-ui                               | 3     | journey builder, approval, conversations, results; US-3.25 prompts                    | engine contracts                  | `ws-journey*.js`                                                                            |
| 5     | am-crm-adapter                              | 4     | US-4.1–4.12, 4.18                                                                     | ledger-tools                      | `action/crm/**` (API back end + fake OCTA)                                                  |
| 5     | am-rpa                                      | 4     | US-4.6, 4.16, 4.17                                                                    | crm-adapter interface             | `action/crm/rpa/**` (Playwright, fake OCTA screens only)                                    |
| 5     | am-audit-rules                              | 4     | US-4.13–4.15, 4.19–4.21                                                               | ledger-tools, detection           | `action/audit/**`, `action/rules/**`                                                        |
| end   | merge into ccmain                           | 4     | US-4.22, 4.23                                                                         | everything                        | **only after the owner says yes**                                                           |
| after | demo MCP                                    | —     | `05-demo-mcp.md`                                                                      | everything above                  | —                                                                                           |

Each Wave 2+ brief is written by the integrator once its wave's dependencies have merged, so it can cite the real interfaces rather than guesses.

## Needed from outside the code (owner and CARE)

| Item                                                                       | Blocks                                                             | Who                      |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------ |
| Claude Team plan with a Prodigy admin seat                                 | Pilot sign-in, US-0.13 evaluator on real Claude                    | CARE pays; Ayush sets up |
| CARE Meta app, staff and patient numbers, 12 templates submitted by 18 Dec | Phase 2 and 3 going live (lanes build against the fake Meta)       | CARE + Ayush             |
| Meta Tech Provider registration                                            | Linked number per SLM (out of scope until done)                    | Prodigy                  |
| OCTA API details for the five functions, and a test record                 | am-crm-adapter talking to real OCTA; am-rpa smoke test             | OCTA team                |
| Outside code reviewer                                                      | Production for sign-in/scope, opt-out, sender                      | Ayush to name            |
| Completeness threshold, alarm recipients                                   | Phase 0 gate values (lanes ship the proposed defaults as settings) | Ayush                    |
| Retention period for the locked record; merge date and window              | Phase 4                                                            | Ayush                    |
