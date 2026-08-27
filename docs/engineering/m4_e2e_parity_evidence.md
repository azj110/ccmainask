# M4 E2E Parity Evidence

Date: 2026-08-27

Status: isolated automated E2E evidence only. This is not live Redshift, UAT, or production proof.

## Evidence Scope

- Browser: headless Chromium through Playwright.
- Server: `tests/e2e/full-stack-server.mjs` bound to `127.0.0.1:4183`.
- App route: built `apps/web/dist` served by the test-only Node server.
- API route: compiled production `createApp` from `apps/api/dist/app.js`.
- Auth/policy: production auth primitives from `@aster/auth`.
- Data dependency: test-only in-memory operational summary repository.

## Traced Route

1. Unauthenticated browser load reaches login only; shell and summary are hidden.
2. Direct protected browser fetch to `/api/units/HITECH/operational-summary?orgId=aster-india&clusterId=south&period=MTD&from=2026-07-01&to=2026-07-04&caseMix=All` returns `401`.
3. Browser submits synthetic test identity to `POST /auth/login`; response is `200`.
4. Browser reload restores session through real `GET /auth/session`; response is `200`.
5. Browser requests real protected route `GET /api/units/HITECH/operational-summary?...`; response is `200`.
6. Production policy admits only `dashboard.read` for exact tuple `aster-india/south/HITECH`.
7. Test-only repository returns contract-validated aggregate-only `U1`, `U2`, `U3`, and `U15`.
8. Switching the UI to `KOCHI` shows a safe forbidden state and sends no protected KOCHI summary request.
9. Logout clears rendered summary values; subsequent direct protected fetch returns `401`.

## Synthetic Fixture Values

These values are synthetic test evidence only:

- `U1`: `0.25`
- `U2`: `42`
- `U3`: `280`
- `U15`: unavailable because PET target/source configuration is not configured in the fixture
- Target display: `Not configured`

The fixture contains no patient identifiers and no PHI. It must not be cited as Redshift, UAT, production, finance, operations, or clinical truth.

## Remaining Gaps

- No live Redshift execution or SQL deployment was performed.
- No UAT or production credentials, databases, AWS resources, or manual browsers were used.
- Visual parity is limited to automated DOM/a11y/mobile-overflow checks, not stakeholder visual sign-off.
- Data parity is limited to contract and route behavior over synthetic aggregate-only fixtures.
