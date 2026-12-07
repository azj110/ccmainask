# Lane am-journey-engine (Wave 4, Phase 3)

**Stories:** US-3.3–3.10, 3.12–3.16 and 3.18–3.24 in `02-prd-phase-3.md`. **Depends on:** am-optout-audience, am-worklist, am-staff-wa, am-audit-rules and am-crm-adapter (all merged on `feature/ask-poc`).

The engine drafts, checks, tests, approves and runs patient journeys. It owns `action/journeys/engine/**`. The screens are a later lane (am-journey-ui), so return shapes that a page can draw: a flow (steps and edges), a status per patient, and results per group.

## Real interfaces to build on (read them first)

- **Sending:** `journeys/journey-send.ts` `patientSender(d)` gives you `send`, `drain`, `confirmation`, `today` and `reservePatientShare`.
  - Every patient message goes through `send`, with its own claimed key. Caps, quiet hours and the patient share are already there. US-3.18 is "the step waits": schedule it, and do not drop it.
  - Use `fakePatientChannel` in tests. In production the channel stays the guarded WhatsApp path, which is off until DEPLOY.md is done. Never send real WhatsApp.
- **Opt-out and inbound:** `journeys/optout.ts` has `OptOutRegister`, `classifyInbound` and `onPatientInbound`.
  - `onPatientInbound` handles opt-out and opt-in and returns `handled: false` for everything else. That is where your reply handling starts (US-3.12–3.15).
  - Nothing calls it yet. Wire the patient inbound into the WhatsApp webhook in `action/wiring.ts`, in a marked block, next to the staff inbound. Staff replies must keep going to the worklist sink.
- **Audience:** `journeys/audience-tool.ts` `audienceFor(...)` and the `LiveJourneys` type.
  - Implement `LiveJourneys` from your enrolment store and pass it in, so that audiences leave out patients already in a live journey.
- **Settings:** `journeys/settings-defs.ts` (`JOURNEY_KEYS`, `journeySetting`, `journeyNumber`).
  - Every threshold, window and limit is a versioned setting with a best-practice default. The owner wants everything configurable. Examples: the reply window (24 hours), auto-pause rates, the holdout share, the test numbers list, emergency words and the fixed holding line.
  - Add yours in the same file, in a marked block.
- **Hand-off (US-3.16):**
  - Create a worklist item for the lead's SLM (read `action/worklist/store.ts` and `jobs.ts` for how items are stored), with the conversation so far as text and no phone number.
  - Then call `automaticWrites(...).handOff(h)` (`audit/auto-writes.ts`, `JourneyHandOff`) through `wiring.ts` `automatic()`. It creates the CRM call task within the automatic-write limits. The CRM route defaults to manual, so in production it makes a ticket and does not change OCTA.
- **Approval (US-3.8 and 3.9):** `wiring.ts` builds `automaticWrites` with `journeys: { isApproved: async () => false }`. Replace that, in a marked block, with your store's real `isApproved(journeyId)`.
- **Locked record:** write approvals, launches, pauses, stops and auto-pauses to `LockedRecord` (`d.lockedRecord`, from `audit/locked-record.ts`).
- **Tools:**
  - Add `draft_journey`, `validate_journey`, `test_journey`, `approve_journey` (preview, then `confirm_write`), `launch_journey`, `pause_journey`, `edit_journey`, `stop_journey`, `journey_results` and `conversation_history` to `action/tools/defs.ts` in a marked block.
  - Use the existing tokens and `confirm_write` for every write. Listings stay per role, within `ACTION_TOOL_BUDGET_BYTES`, with budget tests. `listing()` already strips schemas through `lean()`.
  - Add workspace routes in `action/routes.ts` (marked block) with the same handlers.
- **Data:** results (US-3.23) and conversions (US-3.20) come from Command Center's own complete-day data, through the reads am-worklist and am-optout-audience already use. Do not write a new conversion rule.

## Build

1. **Model.** A journey has versions. Each version has steps (message, wait, choice, hand-off, closure), timings, wording per language and closures. Enrolment is per patient and pinned to a version. An edit (US-3.21) makes a new version only for patients who have not reached the step.
2. **Validation** (US-3.4–3.6). Every path ends in a closure. Templates are required for the first message and after any wait longer than the reply window. Wording names no diagnosis or procedure and gives no medical advice. The word lists are settings, and a failure quotes the phrase.
3. **Step runner.** A scheduled job runs due steps, the no-reply rule (US-3.13) and the daily stuck check (US-3.19), then calls `drain()`. Wire the job in `scheduled-entry.ts` and add its CDK rule in `infra` in marked blocks, with an infra test. Do not deploy.
4. **Replies.**
   - A button choice moves the patient to that choice's next step (US-3.12).
   - Free text is sorted into five kinds (US-3.14): wants a call, cost question, already treated, stop, or other. Use rules on settings word lists, not a model call.
   - Emergency words (US-3.15) send the hospital's number at once and raise an urgent hand-off.
5. **Auto-pause** (US-3.22). Pause when the opt-out rate or the failure rate passes its threshold. Tell the owner and the approver through `productionNotify()`, which still obeys `notify.email_enabled`.
6. **Holdout** (US-3.23). Hold a share out at launch, then report replies, bookings and admissions for both groups.
7. **Patient share.** Install `reservePatientShare` around the platform's other WhatsApp sends in `wiring.ts` (marked block). Test that staff and patient sends still pass.

## Never

- Push, deploy, run aws or cdk, or apply Redshift DDL.
- Send real WhatsApp or email.
- Read `.env`.
- Put a patient name or phone anywhere. UHID only inside the server or SQL joins; tool results and logs carry the hashed id from `patientHash`.
- Add npm dependencies.

## Done when

- Every story passes GIVEN/WHEN/THEN tests on synthetic data, through the tool host and the routes.
- A step never sends twice. An opted-out patient is never messaged. A paused journey sends nothing.
- Per-role tool budgets are tested.
- `npm run test:action-mcp` is green, with the evaluator not below baseline.
- `node scripts/deployment/ask-gates.mjs --base <lane base>` passes 11/11.
