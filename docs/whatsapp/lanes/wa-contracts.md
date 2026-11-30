# Lane wa-contracts (Wave 1)

**Stories:** W0.1, W0.2, W0.3 in `docs/whatsapp/PRD.md`.
**Depends on:** nothing.

## Goal

Lay the shared ground so three lanes can build in parallel without touching each other's files.

## Build

- `apps/api/src/octa/whatsapp/types.ts`: Connection settings, Template (versions, statuses ours + Meta's, components, variables), Consent, DeliveryRecord (status trail), SendRequest / SendOutcome (`sent | failed | uncertain | switched_off | refused` + reason code).
- `whatsapp/connector.ts`: the `MetaConnector` interface (sendTemplate, uploadMedia, createTemplate, getTemplateStatus, getPhoneHealth) and an injectable `deps.whatsapp` that defaults to "not configured".
- `whatsapp/fake-meta.ts`: in-memory implementation for tests and proofs: records calls, can fail on demand, approve/reject templates, and produce correctly signed webhook bodies.
- `whatsapp/keys.ts`: storage keys (`OCTA#WA#CONNECTION`, `OCTA#WA#TEMPLATE`, `OCTA#WA#CONSENT`, `OCTA#WA#DELIVERY#<date>`, `OCTA#WA#SWITCH`) on the existing table and store helpers.
- `whatsapp/routes.ts`: `mountWhatsApp(app, ctx)` called from `mountOctaPlatform`; admin guard for everything under `/api/octa/whatsapp/*` except `/webhook`; mounts three empty routers that the Wave 2 lanes fill (`connector-routes.ts`, `template-routes.ts`, `recipient-routes.ts`).
- Master switch (W0.2): `GET/PUT /api/octa/whatsapp/switch`, default off, versioned, audited.
- UI: `wa-admin.js` adds Settings → WhatsApp with the four tabs and a `registerWaTab(name, render)` hook; empty `wa-connection.js`, `wa-templates.js`, `wa-recipients.js`; `wa.css`. Loaded after `octa-app.js`; update the body/v21 pins in the same commit.

## Not in this lane

Any real Meta call, template logic, consent logic, sending.

## Done when

Non-admin gets 403 on every WhatsApp route but the webhook; admin sees the four empty tabs; the switch saves and audits; the fake Meta passes its own tests; all gates as in baseline.
