---
name: octa-old-design-map
description: Where things live in the old-design Command Center (API, settings storage, mail, scheduler, UI files, tests). Read before planning or building any lane.
---

# Map

## API (apps/api/src)

- `nonclinical-app.ts` builds the Express app; `mountOctaData` and `mountOctaPlatform` add every `/api/octa/*` route. The same app serves Lambda (REST) and local dev, so one mount covers both.
- `octa/platform-routes.ts`: `mountOctaPlatform`, settings keys (`SETTINGS_KEYS`, zod schemas per key), `/me`, users, reports, my-views, audit. Admin checks and the Origin + `x-aster-csrf` mutation guard apply to writes.
- `octa/platform/store.ts`: DynamoDB single table (`pk`/`sk`), versioned settings writes, append-only audit (`audit()`), `deps` for injectable clock/mail/etc. Tests use memory stores.
- `octa/platform/users.ts`: OCTA users (role, units, email, **phone**, normalised); `authorizedRecipients`.
- `octa/platform/smtp.ts`: secret from SSM SecureString, cached, reason codes only in logs. Copy for the WhatsApp token.
- `octa/platform/scheduler.ts` + `scheduled-entry.ts`: hourly EventBridge job; claims occurrences, outcomes sent/failed/uncertain, never resends uncertain, "automatic emails on" switch.
- `octa/platform/alerts.ts`: weekly unusual-movement engine (phase 2 reuses it).
- `octa/platform/report-render.ts`, `pdf.ts`, `xlsx.ts`, `datasets.ts`: the report builder's render path (phase 2 attaches these).
- WhatsApp (new): `octa/whatsapp/` — owned per lane, see `docs/whatsapp/BUILD_PLAN.md`.

## UI (apps/web/public)

- `assets/v21.html` and `octa/body.html`: the page shell (byte-pinned).
- `octa/runtime.js`: session, `/me`, loads `octa-app.js`, nav, hooks (`permitted()`, `SECTION_VIEWS`).
- `octa/octa-app.js`: every page including Settings. WhatsApp screens go in their own `octa/wa-*.js` files loaded after it, plus `octa/wa.css`.
- `octa/octa.css`: byte-pinned stylesheet.

## Tests (apps/api/test)

- `octa-interactions-harness.ts`: boots the UI in jsdom (`bootApp`) — use for screen tests.
- `octa-platform*.test.ts`: supertest against the Express app with memory stores — copy for API tests.
- `octa-app-lint-regression.test.ts`: byte pins for octa.css, body.html and a render hash.
