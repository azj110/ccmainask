# Owner decisions — 2026-11-02

- Authenticated Admin save approves that exact saved target version. Record actor/time and approval in the existing atomic current/history/audit transaction. No separate approver or approval framework. Legacy values lacking provenance remain unapproved until an explicit new Admin save. Revoked, mismatched or corrupt approval cannot activate rules.
- D7 peer conversion is pooled converted counts divided by pooled advised counts, not the average of displayed percentages.
- U13 scoring is undecided. Purnika must answer; no score, weighting, threshold or ranking rule is invented. Target approval does not enable the legacy group health score.
- No actual target values were supplied. Tests use synthetic values only; no migration, mass approval or operational value seeding.

Implementation boundary: the existing compliance target has a defined scorecard mapping. Only its explicit approved target comparison activates; other rule families remain inactive rather than inheriting illustrative defaults. Missing status bands keep colours neutral. Aggregate cards require the same approved target in every selected unit; heterogeneous targets stay neutral.

## Independent recovery review

Recovered `27739fa6509699cc0f65f20ec237a355b7c736a8` in a separate worktree; original worktree preserved. Corrected approved-only group default/score activation, invalid compliance-count judgments, unapproved sibling target inheritance, stale displayed-target approval after a newer cache read, and insight status using monthly/home values instead of the selected card's current value/bands.

Regression evidence uses synthetic storage/source only: real Express Admin PUT/read/payload, real browser-store code and renderer/evaluator in VM, concurrent-write winner, atomic failure, version/audit/history equality, legacy/revoked/corrupt approvals, scope precedence, missing/zero targets, denied-page projection, and same-version multi-unit payloads. Rules pin was changed only after reviewing the full executable delta and exercising throwing default getters.

D7 remains source-unavailable pending validated specialty mapping/peer denominator; its decided formula is pooled converted/advised, not a guessed live result. U13 remains undecided and inactive. No live source, AWS, deployment, push, or real mail was exercised.
