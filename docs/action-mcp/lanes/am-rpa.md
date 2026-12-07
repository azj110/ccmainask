# Lane am-rpa (Wave 5, Phase 4)

**Stories:** US-4.6, 4.16 and 4.17 in `02-prd-phase-4.md`. **Depends on:** am-crm-adapter (merged).

The robot makes a CRM change through OCTA's screens when the API fails. It implements the same `OctaCrm` interface as the API, so the adapter's tools do not change. You own `action/crm/rpa/**`, and test fixtures under `tests/` or `apps/api/test/action/`.

## Real interfaces to build on (read them first)

- **`OctaCrm`** (`action/crm/octa-api.ts`):
  - `route: "robot"`;
  - `write(w: OctaWrite, { timeoutMs })`;
  - `read(crmLeadId): OctaLeadRecord | null`;
  - errors are `OctaError` with kind `failed`, `timeout`, `not_configured` or `not_found`.
  - `OctaWrite.ref` is the adapter's change id. The robot must find it on the lead before writing, so a repeat is a no-op.
- **The slot:** `CrmDeps.robot: OctaCrm | null` (`action/crm/adapter.ts`). The chain is around line 727: the robot is tried after the API only when `crm.robot_fallback.<type>` is on, or first when the type's route is `robot`. Production builds it in `crm/runtime.ts` (`productionCrm`). Keep production `null` (or `notConfiguredOcta("robot")`) until OCTA's screen details and a service login exist. Build the robot behind a factory that the production code does not yet call.
- **Tickets:** the adapter already raises a ticket when every route fails. For US-4.16, an unfamiliar screen throws `OctaError("failed", ...)` with a reason. Store the screenshot as evidence through the adapter's store or the `LockedRecord` (`audit/locked-record.ts`), as a reference only.
- **Settings:** `crm/settings-defs.ts`. Add robot settings there in a marked block, each a versioned setting with a default:
  - the robot's on/off master switch (default off);
  - the smoke-test time;
  - the test lead id (empty by default);
  - the per-action timeout;
  - the screen checks.
- **Notify:** alarm the data lead through `productionNotify()` (`action/wiring.ts`). It still obeys `notify.email_enabled`. The data lead's address is a setting.

## Build

1. **Screens as data.** Describe each OCTA screen as a fingerprint (expected headings, field labels and URL pattern) in a settings-backed catalogue. Before every action the robot checks the page against it, and stops if it does not match (US-4.16). It never guesses.
2. **Fake OCTA screens.** Write static HTML pages under the test fixtures for sign-in, lead search, lead detail, reassign, follow-up, note and call task. Add a variant with a changed layout for the unfamiliar-screen test, and serve them locally in tests.
   - Use only `@playwright/test` (already a dev dependency at 1.62.1) and Chromium already installed. Do not add npm deps or run `playwright install`.
   - The service login is a placeholder read from a setting name. Never read a secret or `.env`.
3. **One change at a time.** Sign in, open the lead, check the ref is not already there, make the change, read the record back and keep a screenshot. Every step has a timeout.
4. **Nightly smoke test** (US-4.17). A job runs one harmless change on the test lead. If it fails:
   - switch `crm.robot_fallback.*` off through `SettingsService.apply`, recorded as the system;
   - alarm the data lead;
   - after that, changes use the API only.
     With no test lead set, the job reports "not configured" and changes nothing. Wire the job in `scheduled-entry.ts` and its CDK rule in marked blocks, with an infra test. Do not deploy.
5. **Proof** (US-4.6). A test where the fake API fails and the robot, on the fake screens, makes the change. The record shows route `robot`.

## Never

- Point the robot at a real OCTA address.
- Push, deploy, run aws or cdk, or apply Redshift DDL.
- Send real email or WhatsApp.
- Read `.env`.
- Put a patient name, phone or UHID in a screen fixture, log or screenshot. Synthetic lead ids only.
- Add npm dependencies.

## Done when

- US-4.6, 4.16 and 4.17 pass GIVEN/WHEN/THEN tests against the fake screens.
- A repeated change is a no-op. An unfamiliar screen stops the run with a screenshot.
- A failed smoke test turns the fallback off.
- `npm run test:action-mcp` is green.
- `node scripts/deployment/ask-gates.mjs --base <lane base>` passes 11/11.
