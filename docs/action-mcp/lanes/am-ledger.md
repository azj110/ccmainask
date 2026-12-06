# Lane am-ledger (Wave 1, Phase 1 core)

**Stories (core logic, no tools or UI):** US-1.1, 1.2, 1.3, 1.4, 1.8, 1.10, 1.11, 1.14, 1.15, 1.17, 1.18 (the simulation hook), 1.19 in `02-prd-phase-1.md`. **Depends on:** contracts (on base).

## Build

- `action/ledger/store.ts`: actions and their append-only events in DynamoDB, using the patterns in `octa/platform/store.ts` (single table, `pk`/`sk`, optimistic `version`, audit). Design the keys for: an action with its thread, a raiser's tree, an owner's open actions, a unit's open actions by type (for the cap), and actions due for a check on a given day.
- `action/ledger/service.ts`: raise, add a child, accept, edit (keeps `before`), reject (reason required), update, add evidence, claim done (a parent waits for its children; an action the data can't verify needs evidence), raiser confirm or reject, slip, reopen once, escalate along `reportsTo` (falling back to the Group CEO), close. Every transition is checked against `ACTION_TRANSITIONS`. Every change emits `Notice`s through an injected `Notify`, and returns an `ActionEvent`.
- Owner-in-scope check: the owner must be inside the raiser's units or reporting line (US-1.2). Take `ScopeCheck` and `Principal` as injected dependencies.
- Near-duplicate detection for Flow 1.1 (same unit, target and measure, still open), returned as a warning.
- `action/settings/`: definitions (`SettingDefinition`) with the best-practice starting set (cap = 3 open performance actions, proposal answer = 1 working day, raiser confirm = 2 working days, overdue ladder of 0/2/5 days, and so on). Versions (`SettingVersion`), apply with a start date, one-step rollback, and notify the other process admin. Expose a `simulate(change, replay)` hook that am-detection plugs into later; until then, test it with a fake replay.
- Working-day calendar helper (IST, Sunday off; holidays come from a setting).

## Not in this lane

MCP tools, REST routes, detection rules, verification on data (am-detection), messages.

## Done when

Every listed story passes in unit tests against an in-memory store, plus a contract test for the DynamoDB key design. No transition is possible outside the table.
