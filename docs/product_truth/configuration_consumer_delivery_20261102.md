# Governed configuration consumer increment — 2026-11-02

Base: `5240868dc6b60476ed2faa77d2dccc571b509921`. Isolated branch `lane/config-consumers-20261102`, worktree `/home/ubuntu/aster_lane_config_consumers_20261102`. Code-only; **G10 is not complete**.

## Delivered contract

- Payload HTTP reads invoke exported `resolveEffectiveConfiguration({actor: session.principal, unitKey, page})` for each selected authorized unit and allowed page, before any metric source read. The resolver re-restores the current profile, so a revocation between initial authorization and resolution denies without reading settings/source. Corrupt configuration returns 503 without querying source; scope denial returns 403.
- `config.effective[unitKey][page]` carries the resolver's exact typed values, units, inherited scope, versions, unset nulls, zero/false and `approval: not_recorded`. No fraction rescaling. Unknown setting fields and denied page/unit records are absent. Raw settings, users, templates, recipients and history are not forwarded.
- All payloads now use the existing page projection, including role-default profiles with no explicit page ticks and doctors. Command Center-only cards/matrices and canonical metric blobs no longer leak through that prior bypass. Existing tests expecting those blobs were moved to explicit authorized aggregate fields; matrix fixture now uses a Command Center-eligible role.
- Unit, cluster and group scorecard renderers show a collapsed **Configured reference (not approved)** panel. It lists each eligible displayed unit separately with exact values/units/version/scope/approval. It does not invent an aggregate group/cluster target. Current payload replacement updates the panel, without a browser settings cache.
- Existing operational slots remain deliberately unavailable: `config.targetApproved=false`, empty engine/budgets, null status bands and card targets, no capability-derived `services` eligibility. A stored PET/LINAC flag or service window is exposed as reference, not activated as source/eligibility/priority authority. Status and priorities stay neutral/unavailable, and rules are never invoked for unapproved settings.

## Verification

- Added PUT -> real platform resolver/storage -> payload HTTP -> actual renderer tests, using in-memory injected storage and an injected metric loader (no live source). Checks unit override zero, false capabilities, null unset values, unknown-key omission, exact fraction/day units, version 1 -> 2 refresh through `OCTA_RENDER`, and unit/cluster/group reference displays. Evaluators are spies that throw if unapproved rules run.
- Added payload tests for narrow-page omission, absent/foreign-unit access, revocation between initial profile and resolver (zero setting/source reads), malformed narrow fraction, and corrupt version metadata (zero source reads).
- `node node_modules/vitest/vitest.mjs run apps/api/test/octa`: **221 passed / 20 files**.
- `npm run typecheck`: passed. `npm run build`: passed root forced TypeScript build, Vite web build and API build. Vite reports existing dependency annotation warnings.
- Changed API/test ESLint and `git diff --check`: passed. Classic renderer ESLint remains at **132 baseline / 132 current findings, zero added rule/message findings**, checked using the same original filename/overrides. Independent read-only diff review found no actionable blockers. Renderer execution uses the existing VM/text DOM harness, not visual/browser layout acceptance.

## Explicit remaining integration gaps

1. The persisted schema has no business approval provenance. Admin persistence must not be treated as approval. Obtain approved business target inputs and implement provenance/version/scope authority before wiring operational targets, bands, priorities, source windows or service eligibility.
2. No invented admission/service targets or weighted cluster/group targets. Existing effective contract includes only its documented target keys; required business mapping remains outstanding.
3. ponytail: resolver runs once per selected unit/page and repeats namespace reads; it favors the existing authorization boundary over a new cache/batch abstraction. Measure latency/read volume before production; any batching must preserve current-principal authorization and version behavior. Multi-setting snapshots are not atomic; per-field versions are retained.
4. UI reference panels currently cover Command Center scorecards. Other permitted pages receive their typed page-specific reference contract, but no operational engine/query behavior changes. Approval and source validation are still required.
5. No engine or period-helper edits; no live SQL, credentials, AWS, email transport, push or deployment. No all-unit numerical reconciliation or G10 completion claim.
