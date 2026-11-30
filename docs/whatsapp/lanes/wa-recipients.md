# Lane wa-recipients (Wave 2)

**Stories:** W3.1–W3.6. **Depends on:** wa-contracts.

## Build

- `whatsapp/consent.ts`: consent records (opt-in with date, method, note; opt-out; history), the STOP/START interface the webhook calls, "can this user receive WhatsApp" check used by send.
- `whatsapp/delivery-log.ts`: records and status trail, queries by date / status / template / recipient, masked numbers.
- `recipient-routes.ts`: recipients list, record/withdraw consent (admin), my-whatsapp (any signed-in user, own record only), test send (admin, own number only, approved template), delivery log.
- `wa-recipients.js`: Recipients tab, Delivery log tab, test-send dialog; the "My WhatsApp" entry in the user menu (one small block in `runtime.js`).

## Not in this lane

Template building, Meta client internals, triggers.

## Done when

Every W3 story passes against the fake Meta, including a user without a number, an opted-out user, a non-admin trying test send, and a test send to someone else's number being refused.
