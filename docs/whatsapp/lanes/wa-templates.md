# Lane wa-templates (Wave 2)

**Stories:** W2.1–W2.7. **Depends on:** wa-contracts.

## Build

- `whatsapp/catalogue.ts`: the variable catalogue with sample values; no patient fields (a test proves it).
- `whatsapp/templates.ts`: drafts, validation to Meta's limits, versions, maker-checker approval (server checks the approver's user ID differs from the maker's), submit to Meta through the connector interface, status updates from the webhook interface, retire.
- `template-routes.ts`: list, get, create, update draft, submit, approve, reject, refresh status, new version, retire. Versioned writes and audit.
- `wa-templates.js`: list with filters, builder form with catalogue picker, phone-style live preview, approval panel (approve / reject with comment), status and quality.

## Not in this lane

Sending (test send is in wa-recipients), triggers, the real Meta client.

## Done when

Every W2 story passes against the fake Meta, including the maker trying to approve, over-length fields, a Meta rejection with reason, and editing an approved template.
