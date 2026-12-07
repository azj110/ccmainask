# Lane am-crm-adapter (Wave 5, Phase 4)

**Stories:** US-4.1–4.12 and 4.18 in `02-prd-phase-4.md`. **Depends on:** am-ledger-tools, am-worklist (merged).

Claude changes the CRM, but only after a preview and a confirmation. It goes through OCTA's API, or through the robot when the API fails (the robot itself is am-rpa, later), reads every change back, and raises a ticket when both routes fail.

## Real interfaces to build on (read them first)

- **Contract** (`action/contracts.ts`, the `Waves 4-5` block): `CrmChangeType`, `CrmRoute`, `CrmRequester`, `CrmChangeRequest`, `CrmChangePreview`, `CrmChangeResult`, `CrmAdapter`, `LockedRecord`. You implement `CrmAdapter`.
  - Write each change's request, route and outcome to a `LockedRecord`. am-audit-rules builds the real one in parallel, so take it as a dep and use a fake in tests.
- **Preview / confirm:** reuse am-ledger-tools' tokens (`action/tools/tokens.ts`: single-use, user-bound, expiry setting) and its `confirm_write` flow (`tools/writes.ts`). Don't build a second token system.
  - US-4.3: no token, no change.
  - US-4.4: the same retry key never makes the change twice.
- **Scope:** `checkScope`; leads and SLMs must be in the caller's units (US-4.8). Closed leads (converted or lost, by Command Center's rules) are refused with their status (US-4.9).
- **Leads:** read through the worklist's lead source (`action/worklist/source.ts`). Digest reassign (US-4.18) starts from am-worklist's 48-hour items, and the lead appears on the new SLM's next list.
- **OCTA:** no API details yet (outside dependency). Build `action/crm/octa-api.ts` as an interface plus a **fake OCTA** (`action/crm/fake-octa.ts`) that holds lead records, can fail, can time out and can return a wrong value on read back. The route per change type is a setting (`crm.route.<type>`, default `manual`, so production changes nothing until the owner picks a route).
- **Tickets:** when the read back mismatches (US-4.5) or both routes fail (US-4.7), store a ticket and email Prodigy CRM support through `productionNotify()` (`action/wiring.ts`). Email still obeys `notify.email_enabled`. The support address is a setting (kind `emails`, empty by default). The user is told the change is not made.
- **Bulk transfer** (US-4.10–4.12): preview counts by doctor and department; batches (batch size and allowed hours are settings); progress; pause on failure with the moved and unmoved lists; resume tries only the unmoved leads. The run state lives in the config table.
- **Tools:**
  - Add `crm_change` (preview) to `action/tools/defs.ts` in a marked block, and let `confirm_write` apply it.
  - Add `crm_transfer` with a progress read.
  - Leaders only, with role budget tests.
  - Add workspace routes in `action/routes.ts` (marked block).

## Not in this lane

The robot (am-rpa); automatic writes from journeys and SLM replies (am-audit-rules, through your `apply`).

## Done when

- Every story passes GIVEN/WHEN/THEN against the fake OCTA.
- A retry never repeats a change.
- A read-back mismatch raises a ticket and stops the run.
- `npm run test:action-mcp` is green.
- `ask-gates --base <lane base>` passes 11/11.
