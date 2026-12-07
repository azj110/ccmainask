# Lane am-worklist (Wave 3, Phase 2)

**Stories:** US-2.4, 2.5, 2.6, 2.9–2.13, 2.19 in `02-prd-phase-2.md` (read its Flows, Settings and Scheduled jobs sections too). **Depends on:** am-detection, am-feedgate, am-ledger, am-review, am-ledger-tools (all merged on `feature/ask-poc`).

Each SLM gets a ranked, capped daily list of leads to call, replies with a code, and the server checks the CRM data next morning. Leads untouched for 48 hours go to the Unit Head.

## Real interfaces to build on (read them first)

- **Shared types** (`action/contracts.ts`, the `Wave 3` block): `WorklistItem`, `WorklistReplyCode`, `StaffMessage`, `StaffMessenger`, `WorklistReply`, `WorklistReplySink`, `OpenWorklistItems`. You implement `WorklistReplySink` and `OpenWorklistItems`. You send through an injected `StaffMessenger`; am-staff-wa builds the real one in parallel. Use a fake in tests and a logging stand-in in `run`, which the integrator swaps.
- **Lead data:** cc_ai views in `data/cc_ai/01-views.sql`: `v_advice` (advised leads, `follow_up_date`), `octa_call`, `octa_activity` (notes), `octa_staff_day`. Use Command Center's own lead rules: open, lost, aged out and `LEAD_LIFE_DAYS` (`octa/data/cohort.js`, `talk/definitions.ts`). Read through the runner pattern in `action/detection/measures.ts`. Read aggregates and lead ids only, never patient name or phone.
- **Feed gate:** `createFeedGate(...).isActionable` per unit and day. US-2.13: on an incomplete day, no new ranking; yesterday's unfinished items are sent again with a notice.
- **Ledger:** US-2.12 backlog review raises one action through `Ledger.propose` (raisedBy `system:worklist`), never two while one is open (`nearDuplicates`, or your own open check).
- **Digest:** am-review's `review/digest.ts` (`digestContent`). US-2.19 adds yesterday's completion by SLM and the 48-hour untouched leads. Add them in a `// --- am-worklist ---` block, or through a section provider that the digest calls.
- **Settings:** every worklist number and time from PRD §Settings, with best-practice defaults, in your own definitions file joined into `settings/definitions.ts`:
  - worklist time (09:30);
  - daily cap;
  - ranking weights;
  - backlog threshold;
  - reply words per code;
  - escalation hours (48).

  Jobs run hourly and act when the setting's time has come, as review does, so times are settings and not cron.

- **Storage:** DynamoDB single table `deps.tables.config`, with keys in your own `worklist/keys.ts`. Make jobs idempotent per IST day with a claim item.
- **Tests:** am-factory's synthetic data (`PLANTED`: untouched leads, lagging SLM) and the GIVEN/WHEN/THEN helper.

## Build

`action/worklist/**`:

- the ranking (pure, with fixtures);
- build, send, verify and escalate jobs;
- the reply sink;
- open items;
- digest sections;
- a read for the workspace (the SLM's list and the Unit Head's view): a handler plus a route in a `// --- am-worklist ---` block of `action/routes.ts`, following the ledger-tools pattern.

US-2.6 needs a test that no staff message contains a patient name or phone, using `tests/action-mcp/pii.ts`.

## Shared files (marked blocks only, listed in proof.md)

`octa/platform/scheduled-entry.ts`, `infra/cdk/src/stacks/own-uat-stack.ts` (hourly rule plus test), `review/digest.ts`, `action/routes.ts`, `settings/definitions.ts`.

## Not in this lane

WhatsApp sending and reply parsing (am-staff-wa); the evaluator.

## Done when

- Every story passes GIVEN/WHEN/THEN on synthetic data.
- Re-running a job on the same day changes nothing.
- An incomplete day makes no new ranking.
- `npm run test:action-mcp` is green.
- `ask-gates --base <lane base>` passes 11/11.
