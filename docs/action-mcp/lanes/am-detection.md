# Lane am-detection (Wave 2, Phase 1)

**Stories:** US-1.5, 1.6, 1.7, 1.9, 1.12, 1.13, 1.16 in `02-prd-phase-1.md`. Rules and their numbers come from `04-playbook.md` and the plan's detection section. **Depends on:** am-ledger, am-feedgate, am-scope, am-factory (all merged on `feature/ask-poc`).

The server notices problems in the data and proposes actions. It also checks whether done actions landed, and chases actions nobody answers. Claude is not involved: these are scheduled jobs.

## Real interfaces to build on (merged code, read them first)

- **Ledger** (`action/ledger/service.ts`, class `Ledger`, deps in `ledger/types.ts`):
  - `propose(job, input, source)` creates a proposal with evidence and `{ rule, settingsVersion }`.
  - `recordVerification(job, actionId, { status, measured, reason })` writes landed, slipped or awaiting_data. `measured` is null plus a reason when unknown, never 0.
  - `escalate`, `escalationTarget`, `reportsUpTo` and `nearDuplicates` are also there.
  - The DynamoDB index keys (`ledger/keys.ts`) already give actions due on a day (`ACTION#DUE#<day>`), checks on a day (`ACTION#CHECK#<day>`) and a unit's open actions by type.
  - `memoryDb()` is for tests.
- **Settings** (`action/settings/service.ts` `SettingsService`, `settings/definitions.ts`):
  - Versioned settings, including `unit.open_performance_cap` and the working-day calendar (`settings/calendar.ts`).
  - Read the current value and its version, and stamp it on every proposal.
- **Feed gate** (`action/feed-gate.ts` `createFeedGate(...).isActionable`): call it per unit and day before acting. When the day is not actionable, do nothing and log a skip with the reason.
- **Contracts:** `IsActionable` now has a `kind` (incomplete, unchecked or unreadable), and `Action.escalatedTo` and notice kind `action_update` exist.
- **Data:** read cc_ai through the same runner pattern the feed gate uses (`Runner`, `readFeedSnapshot`). Read aggregates only: no UHID, name or phone in any proposal, evidence, log or test.
- **Tests:** use am-factory's synthetic data (`scripts/action-mcp/synthetic.ts`, `PLANTED`) and the GIVEN/WHEN/THEN helper (`tests/action-mcp/gwt.ts`):
  - The planted leaking specialty (Ortho at North) must produce a proposal.
  - The planted missing feed day (South, 12 Nov) must produce nothing for that unit and day.
  - The lagging SLM and the untouched leads go to later lanes; do not build those rules here.

## Build

1. **Measure catalogue** (`action/detection/measures.ts`): the list of measures the metric picker and verification use (e.g. `op_to_ip_pct`, `advice_conversion_pct`, `lead_contact_rate`). Each measure has its SQL over cc_ai aggregates, a direction, and its maturity window (the 90-day conversion window for US-1.13). Reuse Command Center's own rules (`octa/data/*`, `talk/connector-data.ts` queries); never invent a rule. Measures with no rule yet are left out, not guessed.
2. **Detection rules** (`action/detection/rules/*.ts`): one file per rule, pure, with fixtures. Each takes the unit-day's aggregates and the settings, and returns proposals:
   - the target;
   - the evidence (baseline, current, peer value, the window);
   - the suggested owner, from users.ts by role and unit;
   - the target value and check date.
3. **Jobs** (`action/jobs/*.ts`), each idempotent per IST day, with a claim item like the alarm job's:
   - `detect`: daily, after the feed check. US-1.5, 1.6, 1.7, with the cap and a ranked backlog released when a slot opens.
   - `escalate`: daily, on working days. US-1.9 for unanswered proposals, US-1.16 for overdue reminders. Owner on the due date, raiser on +2 working days, raiser's manager on +5.
   - `verify`: daily. US-1.12 and US-1.13. When the window is not mature, report awaiting data with the leading indicators.
4. **Feed gate settings:** move them onto `SettingsService` so there is one versioned settings system. `FEED_GATE_SETTING_DEFINITIONS` already exists. Replace `readFeedGateSettings` behind the same function signature, so `talk/index.ts` is unchanged.

## Shared files (marked blocks only, listed in proof.md)

- `octa/platform/scheduled-entry.ts`: the three jobs, in `// --- am-detection ---`.
- `infra/cdk/src/stacks/own-uat-stack.ts`: three EventBridge rules in `// --- am-detection ---`, connector mode only. Schedule them in IST after the 10:00 feed check; prove them with a test in `infra/cdk/test/own-uat-stack.test.ts`.

## Not in this lane

- MCP tools and REST routes (am-ledger-tools).
- Email and the review pack (am-review).
- WhatsApp.
- Worklist rules for leads and SLMs (am-worklist).

## Done when

- Every story above passes GIVEN/WHEN/THEN tests on synthetic data.
- Re-running a job on the same day writes nothing new.
- A not-actionable day writes nothing and logs a skip.
- `npm run test:action-mcp` stays green, with the evaluator not below baseline.
- `node scripts/deployment/ask-gates.mjs --base <lane base>` passes 11/11.
