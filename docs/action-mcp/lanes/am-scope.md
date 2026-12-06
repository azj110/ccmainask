# Lane am-scope (Wave 1, Phase 0)

**Stories:** US-0.1, US-0.2, US-0.3, US-0.9, US-0.10 in `02-prd-phase-0.md`. **Depends on:** `apps/api/src/action/contracts.ts` (on base).

## Build

- `action/scope.ts`: implement `ScopeCheck` and a `resolvePrincipal(user)` that maps the existing OCTA user record to `Principal`. A cluster head or CEO gets their cluster's or all units; everyone else gets their `unitKeys`. No units means no data (fails closed). COPC stays inside Banjara the way `octa/units.ts` already does it.
- `octa/platform/users.ts`: add the new roles (`review-owner`, `marketing`, `medical-director`, `clinical-lead`), plus `reportsTo` (userId) and `channel` (whatsapp/email/both). Keep every existing role and record valid, and include a migration note. This is an auth and roles change, so explain it in plain English in the plan.
- `talk/*`: apply scope on every fixed connector tool before it runs. A tool given no unit gets the caller's units. A tool given another unit is refused with the list of units allowed.
- `query_data` (open SQL): enforce scope in the server, not in the prompt. The plan must choose and justify the mechanism (for example a per-request scoped view, or a row filter wrapped around the user's SELECT that can't be bypassed by CTEs, subqueries or `UNION`). Hostile SQL tests are required: other units by name, `UNION`, CTE, comment tricks, schema-qualified tables.
- `action/tool-record.ts`: one append-only `ToolCallRecord` per call (completed or refused), with no patient content. Copy the audit pattern in `octa/platform/store.ts`.

## Not in this lane

Feed gate, ledger, website pages, deployment.

## Done when

Every listed story passes as a test against every role. The hostile SQL set returns no out-of-scope row. The existing connector tests and the tool-definition size test stay green.
