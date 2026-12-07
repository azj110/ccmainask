# Lane am-optout-audience (Wave 4, Phase 3)

**Stories:** US-3.1, 3.2, 3.11, 3.17, 3.26 in `02-prd-phase-3.md` (read it all: patient journeys come next, built on this lane). **Depends on:** am-scope, am-worklist, am-staff-wa (merged on `feature/ask-poc`).

Patient journeys must never reach the wrong person. This lane builds the audience counts with every exclusion, the opt-out register, the rule that no phone number is ever seen, and the patient share of the messaging limit.

## Real interfaces to build on (read them first)

- **Scope:** `action/scope.ts`, `talk/scope-guard.ts`. Audiences are limited to the caller's units.
- **Data:** cc_ai views (`data/cc_ai/01-views.sql`), through the runner pattern in `action/detection/measures.ts` and `action/worklist/source.ts`.
  - Converted and lost leads follow Command Center's own rules (`talk/definitions.ts`, `octa/data/cohort.js`).
  - "SLM contacted in 48 hours" comes from `octa_call` / `lead_notes`, the same reads am-worklist uses.
  - Do-not-disturb dispositions come from the CRM disposition.
  - A tool answer is counts only, by unit, specialty and segment, with each exclusion counted (US-3.2).
- **WhatsApp:**
  - Opt-out handling already exists for staff (`octa/whatsapp/consent.ts` `onKeyword`, STOP).
  - The patient side is OCTA's WhatsApp integration, which takes a **patient ID and content**, never a number (US-3.11). Build it as an interface with a fake. No real endpoint exists yet: the OCTA API details are outstanding (BUILD_PLAN, outside dependencies).
  - **The limit:** am-staff-wa reserved the staff share by wrapping `waHooks.send` (`action/notify/whatsapp.ts` `guardOtherSends`). The patient share is its sibling. Messages queued past it wait for the next day, in priority order (US-3.26).
- **Settings:** in your own definitions file joined into `settings/definitions.ts`:
  - opt-out keywords;
  - exclusion windows (48 hours);
  - the patient share;
  - the live-journey exclusion switch.
- **Storage:** the opt-out register lives in the config table (DynamoDB), keyed by patient ID (UHID is allowed inside the server; never in a tool answer, log line, page or test name). It is append-only: an opt-out is never removed by a journey.

## Build

- `action/journeys/audience*.ts`: cohort or trigger definition → counts plus exclusion counts. Expose it as an Action tool through the ledger-tools pattern (`action/tools/defs.ts` block, role budget test).
- `action/journeys/optout*.ts`: the register; keyword and button handling (removed from every journey, one confirmation, never messaged again); and `isOptedOut(patientId)` for the engine.
- The patient send interface (patient ID plus content) with the patient-share queue.
- A PII test (`tests/action-mcp/pii.ts`) on every tool answer and log line.

## Not in this lane

The journey engine and its UI (am-journey-engine, am-journey-ui).

## Done when

- Every story passes GIVEN/WHEN/THEN on synthetic data.
- No phone number appears in any answer, log or page.
- `npm run test:action-mcp` is green.
- `ask-gates --base <lane base>` passes 11/11.
