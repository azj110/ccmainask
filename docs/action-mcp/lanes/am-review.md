# Lane am-review (Wave 2, Phase 1)

**Stories:** US-1.20 (the review pack), US-1.23 (email notices), and the weekly digest in `02-prd-phase-1.md` (Flows and Permissions). **Depends on:** am-ledger, am-scope (merged on `feature/ask-poc`).

Two things: the **email `Notify`** that every ledger notice goes through, and the **Monday review pack** for the Tuesday review.

## Real interfaces to build on (merged code, read them first)

- **`Notify` and `Notice`** in `action/contracts.ts`:
  - Notice kinds now include `action_update` and `setting_changed`.
  - The ledger emits notices through its injected `notify` (see `LedgerResult.notices` in `ledger/types.ts` and the `notice(...)` calls in `ledger/service.ts`).
  - Your `Notify` returns `{ delivered, failed }` per channel.
- **Mail:** `octa/platform/smtp.ts` (`Mail`, `buildMessage`, `defaultSendMail`, `MailUnavailableError`, `MailDeliveryUncertainError`). Copy the claim-per-day pattern from `action/feed-alarm.ts` and `octa/platform/scheduler.ts`: claim before sending; release only on a certain failure; never resend an uncertain one.
- **People:**
  - `octa/platform/users.ts` has `getOctaUser`; the `channel` preference is optional, and absent means email.
  - `action/scope.ts` has `resolvePrincipal` and `escalationTarget`.
  - Respect the preference: `whatsapp` alone means this lane sends no email for that person, and returns that channel as `failed` with reason `not_built` until am-staff-wa lands.
- **Ledger reads:** `Ledger.get`, `Ledger.tree`, and the unit and owner index keys in `ledger/keys.ts`, for last week's actions per unit.
- **Analysis for the pack:**
  - Reuse Command Center's own reads, not new rules.
  - The connector's analysis functions (`talk/connector-data.ts`, `talk/connector-analyst.ts`: specialty compare, doctor impact, OP→IP) give the bottleneck and the cause by specialty and doctor.
  - Open proposals come from the ledger (status `proposed`, `raisedBy` `system:detection`).
  - Gate each unit's figures on the feed gate (`isActionable`). When the week has an incomplete day, the pack says so in one line and shows the rest.
- **Tests:** am-factory's synthetic data and GIVEN/WHEN/THEN helper; a fake mailer (as `feed-alarm` tests do).

## Build

1. **`action/notify/email.ts`:** `createEmailNotify(deps): Notify`. It sends:
   - a plain subject;
   - a short body with the action title, the due and check dates, and what is asked;
   - a link to `/octa/actions/<id>`, built from `resolveAppUrl` / `emailLink` in `store.ts`.

   **No patient name, phone or UHID in any email**: a test asserts it with am-factory's `tests/action-mcp/pii.ts` checker. Also add a `combineNotify(...)` helper, so later channels (WhatsApp) plug in beside email.

2. **Digest:** one email per person per working day, listing what waits for them (proposals, due, claims to confirm), instead of one email per minor `action_update`. New actions, escalations and verify requests are sent at once. The digest time is a setting (`SettingsService`, default 08:30 IST).
3. **Review pack** (`action/review/pack.ts`, job `review-pack`): Monday 18:00 IST, per unit, for the review owner, the unit head and the cluster head in scope. The pack has, in order:
   - last week's actions and their status;
   - the bottleneck;
   - the cause by specialty and doctor;
   - the open proposals.

   Store it as JSON (DynamoDB, the ledger table pattern: `pk REVIEW#<unit>#<week>`) for the workspace's Review pack page, and email a link. Add a builder function that am-ledger-tools will expose as a route.

## Shared files (marked blocks only, listed in proof.md)

- `octa/platform/scheduled-entry.ts`: `review-pack` and `digest`, in `// --- am-review ---`.
- `infra/cdk/src/stacks/own-uat-stack.ts`: two EventBridge rules in `// --- am-review ---`, with tests.

## Not in this lane

- WhatsApp (am-staff-wa).
- REST routes and MCP tools (am-ledger-tools).
- Detection rules (am-detection).

## Done when

- US-1.20 and US-1.23 pass GIVEN/WHEN/THEN tests on synthetic data.
- The no-patient-detail test passes on every email template.
- Re-running a job on the same day sends nothing twice.
- `npm run test:action-mcp` stays green.
- `node scripts/deployment/ask-gates.mjs --base <lane base>` passes 11/11.
