# Lane am-journey-ui (Wave 4, Phase 3)

**Scope:** the workspace screens for journeys, as set out in `02-prd-phase-3.md`: the journey builder (flow view), approval, the conversation log and results. It also covers the US-3.25 monitoring prompts. **Depends on:** am-journey-engine (merged) and am-workspace (merged).

The engine is done. This lane puts it in front of a marketing approver, a Unit Head and a journey owner in the same workspace as actions: same shell, same look, same design bar. You own `apps/web/public/octa/ws-journey*.js` and the journey styles in your own marked block of `ws.css`.

## Real interfaces to build on (read them first)

- **The design bar.** The 11 principles in `lanes/am-workspace.md` apply in full, including the following:
  - honest states (unknown is "not available", never 0);
  - phone-width pages (375 px);
  - keyboard use;
  - WCAG 2.2 AA;
  - "Saved" / "Changed by X, reload".
- **The shell** (`ws-app.js`). Pages register with `OCTA_WS.register(name, page)`. Routes are hashes. Add `#ws/journeys`, `#ws/journey/<id>`, `#ws/journey/<id>/results` and `#ws/conversation/<patientRef>`, and a sub-nav entry for the roles that may see journeys.
  - `runtime.js` loads the ws files from a list in the `// --- am-workspace ---` block (about line 4760). Add your files there in a `// --- am-journey-ui ---` line inside that block.
- **The API.** Add methods to `ws-api.js` in a marked block, calling the engine's routes under `/api/octa/ws` through `window.OCTA.request`:
  - GET `/journeys?unit=`
  - GET `/journeys/:id`
  - GET `/journeys/:id/results`
  - GET `/journeys/conversation/:ref`
  - POST `/journeys {spec}`
  - POST `/journeys/:id/validate`
  - POST `/journeys/:id/preview {op, spec?, consent?}`
  - the existing POST `/confirm` with the preview's `token`
  - Read the handlers in `action/journeys/engine/routes.ts` and `tools.ts` for the exact shapes. Pin them in `apps/api/test/ws-api.test.ts` against the real routes, the way ledger-tools did.
- **Shapes** (from the engine):
  - **Status:** `journey`, `flow` `{start, nodes:[{id, kind, label, template?, buttons?, hours?, outcome?}], edges:[{from, to, kind: next|no_reply|button|intent, label?}]}`, counts per step, patients by ref, hand-offs and versions.
  - **Approve preview:** `proposed` with audienceSize, messaged, consentConfirmed, samples, schedule `[{step, hours}]` and cost `{templatesPerPatientAtMost, rupeesAtMost}`.
  - **Results:** the messaged and holdout groups, each with patients, messaged, replied, booked and admitted, plus `admittedPctDifference`.
  - **Conversation:** `messages[{direction, kind, step, number, status, choice?, optOut?, at}]`. There is no phone anywhere: `number` is the step's sending order, not a phone.

## Build

1. **Journeys list.** Journeys by status (draft, approved, live, paused, stopped), each with its owner, unit, audience, live patients, opt-out rate and failure rate against their thresholds, and the stuck count (US-3.19). Each row has one primary button that fits its state.
2. **Journey page: the flow.** Draw the flow as an accessible tree or column diagram, not a canvas. It needs:
   - nodes per kind (message, wait, choice, hand-off, closure), with live counts per step;
   - branches labelled by their button or by "no reply";
   - validation failures shown on the step they name (US-3.4–3.6);
   - the template marker on each message.
     Below the flow sit the versions with what changed, and the hand-offs with their worklist status.
3. **Approval page** (US-3.8, 3.9). This is the marketing approver's screen. It shows:
   - audience size and the excluded counts;
   - sample messages per language;
   - the schedule;
   - the cost at most;
   - a consent checkbox that must be ticked.
     Preview first, then confirm. Launch stays disabled until there is a current approval, and the page says why.
4. **Controls** (US-3.21, 3.22). Pause, resume, edit (a new version) and stop each preview their effect ("stops 132 patients") before the confirm. An auto-paused journey shows a banner with the rate that tripped it.
5. **Results** (US-3.23). Messaged and holdout side by side: replies, bookings and admissions, with the difference. Small groups show "too few to compare" rather than a percentage.
6. **Conversation log** (US-3.24). One thread per patient ref, both directions, with step, status, choice and opt-out. It uses the same timeline look as the action thread. It never shows a phone number or name.
7. **Monitoring prompts** (US-3.25). On the journey page, offer buttons for journey health, non-responders, choice analysis, conversion, overdue hand-offs and the weekly review. Each shows its dashboard from the engine's reads, plus its proposed actions. Each action can be raised into the ledger through the existing `previewRaise` and `confirm`, with the journey linked. Where a read the prompt needs does not exist, say "not available yet", and list it as a contract request.
8. **Gallery.** Add the journey states to `ws-gallery.js` (marked block) so screenshots cover empty, loading, error, paused and auto-paused.

## Never

- Push, deploy, run aws or cdk, or apply Redshift DDL.
- Send real WhatsApp or email.
- Read `.env`.
- Put a patient name, phone or UHID on a page, fixture or screenshot. Patient refs only.
- Add npm dependencies.

## Done when

- Every screen works against the real routes, on synthetic data, with tests in `ws-api.test.ts`.
- `WS_SCREENS_DIR=<.factory/screens> node scripts/octa-mock/ws-check.cjs` passes with axe at 0 on every new page, at desktop and 375 px.
- `npm run test:action-mcp` is green.
- `node scripts/deployment/ask-gates.mjs --base <lane base>` passes 11/11.
