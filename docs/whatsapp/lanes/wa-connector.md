# Lane wa-connector (Wave 2)

**Stories:** W1.1–W1.6. **Depends on:** wa-contracts.

## Build

- `whatsapp/meta-client.ts`: real `MetaConnector` over the Graph API (fetch; version from settings; token from SSM `/aster/stage1/nonclinical/rest/whatsapp` JSON `{accessToken, appSecret, verifyToken}`, cached like `smtp.ts`, reloaded after a 401). Error mapping to plain reason codes. Never logs bodies or tokens.
- `whatsapp/webhook.ts`: GET verify; POST with raw-body HMAC-SHA256 check (constant time); statuses → delivery log; template status/quality → templates (through an interface the templates lane implements); STOP/START → consent (through an interface the recipients lane implements); other inbound counted only.
- `whatsapp/send.ts`: W1.6 rules, request key, outcome recording, hourly budget, master switch.
- `whatsapp/health.ts` and `connector-routes.ts`: connection settings, Test connection, health panel data.
- `wa-connection.js`: Connection tab (settings form, token present/missing, Test, master switch, health panel).

## Not in this lane

Template building, consent screens, triggers, any real Meta call in tests.

## Done when

Every W1 story passes against the fake Meta, including bad signature, wrong verify token, Meta errors, uncertain outcome and switch off.
