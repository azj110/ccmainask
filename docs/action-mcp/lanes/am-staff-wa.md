# Lane am-staff-wa (Wave 3, Phase 2)

**Stories:** US-2.1–2.3, 2.7, 2.8, 2.14–2.18, 2.20 in `02-prd-phase-2.md`. **Depends on:** am-ledger, am-review (email Notify), am-ledger-tools (all merged), and the existing WhatsApp module `apps/api/src/octa/whatsapp/`.

WhatsApp becomes a staff channel on the same ledger: templates first, then free text inside the 24-hour window. Taps and replies update actions and worklist items.

## Real interfaces to build on (read them first)

- **Shared types** (`action/contracts.ts`, the `Wave 3` block):
  - You implement `StaffMessenger` (`action/notify/whatsapp.ts`).
  - You also implement a WhatsApp `Notify` for ledger notices; combine it with email through `combineNotify` (`notify/email.ts`), following the person's channel preference (`channelPreferenceSchema`).
  - You call `WorklistReplySink` and `OpenWorklistItems`. am-worklist implements them in parallel, so take them as injected deps, use fakes in tests, and let the integrator wire them.
- **WhatsApp module:**
  - Sending: `send.ts` `sendWhatsApp`, `switch.ts` `whatsappSendingOn`, `templates.ts`, `delivery-log.ts`.
  - Receiving: `webhook.ts` (signature check) and `hooks.ts`.
  - Consent and numbers: `consent.ts`.
  - Testing: `fake-meta.ts`.

  Reuse them. Don't build a second sender. Read how `routes.ts` mounts the webhook; your reply handling plugs in there in a `// --- am-staff-wa ---` block.

- **Ledger:** apply taps and replies through the same handlers as the website: `action/tools/writes.ts` (accept, reject, comment, claimDone, confirmDone, rejectDone). The message lands in the action's one thread, with author and channel `whatsapp` (US-2.20).
- **Settings:** quiet hours and the staff share of the daily limit, in your own definitions file joined into `settings/definitions.ts`. Preferences already have a `QuietHours` type.
- **Email fallback** (US-2.16): when WhatsApp cannot deliver, send through `productionEmailNotify()`. It still obeys the master switch `notify.email_enabled`.

## Build

1. **Channel preference** (US-2.1): from `getOctaUser().channel` and preferences. `both` sends on both channels.
2. **The messenger:**
   - templates only outside the window, free text inside it (track the last inbound per person);
   - quiet hours: queue the message and send it when quiet hours end, from an hourly job;
   - fallback to email;
   - the reserved staff share of the limit, which other sends never use.
3. **Replies:**
   - button taps (Accept and Discuss, Confirm and Reject);
   - free-text updates on actions;
   - worklist replies of a lead number plus a code. Reply words come from settings `worklist.reply_words.*`, which am-worklist defines; read them by key, with defaults.
   - When a reply is unclear, ask once and store the original text either way (US-2.8).
   - When a reply could belong to two actions, ask which.
4. **No patient name or phone** in any staff message. Test every template and free-text builder with `tests/action-mcp/pii.ts`.

## Never

Send real WhatsApp. Use `fake-meta.ts` in tests. The production sender must keep obeying `whatsappSendingOn()`, which is off until DEPLOY.md is done.

## Shared files (marked blocks only, listed in proof.md)

`octa/whatsapp/routes.ts` or `webhook.ts` (reply hook), `notify/email.ts` (only to export what you need), `octa/platform/scheduled-entry.ts` and `own-uat-stack.ts` (hourly quiet-hours flush, with test), `settings/definitions.ts`.

## Done when

- Every story passes GIVEN/WHEN/THEN on synthetic data with the fake Meta.
- A message is never sent twice.
- Quiet hours hold messages.
- `npm run test:action-mcp` is green.
- `ask-gates --base <lane base>` passes 11/11.
