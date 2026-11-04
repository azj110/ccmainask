# D7 pooled conversion — bounded implementation

Owner direction for this increment (2026-11-02): pool peer converted counts / peer advised counts, not an average of doctor rates. U13 Problem Doctors remains unresolved pending Purnika; no ranking, ties or minimum-volume rule added.

## Authoritative boundary

- PRD v1.1 Doctor page, D-21/D-22: same specialty across the whole group; group average only, no colleague names or position.
- `Command-Center-Final-Business-Interaction-Specification-v2.md`, section E / How You Compare and `metric_spec.csv` D7: hide when fewer than two doctors exist in that specialty group-wide. This counts unique specialty doctors, not unit rows or positive-volume peers.
- `metric_spec.md` D7 identifies only unit-local `doc.department_bi`; a canonical cross-unit specialty master remains unresolved. No authoritative canonical global doctor membership map or complete service-eligible peer roster was found. The checked-in PRD/spec do not explicitly settle own inclusion; this helper excludes the subject as expressly directed in this task. With self plus one colleague the documented >=2 specialty rule permits that colleague's anonymous rate; it does not require >=2 remaining peers.

## Shipped increment and deliberate limits

`pooledDoctorPeerConversion` in `engine.ts` accepts an explicit complete source-resolved cohort, canonical global doctor/specialty IDs, service and independently authorized unit keys. It excludes self across units, rejects unauthorized relevant units instead of narrowing a group average, excludes ineligible/wrong-specialty/wrong-service rows, suppresses fewer than two distinct specialty doctors, and fails closed on duplicate/missing/invalid peer counts. It pools before rounding and returns only rate/status/reason, never identities, ranks or peer counts. Zero conversion is 0; zero denominator is null/no-data; missing source remains null/unavailable.

The helper is intentionally NOT wired to production source SQL, doctor HTTP or the browser: local department labels cannot prove global membership, and doctor unit scope is not permission to read other units. Runtime D7 remains unavailable with the narrower cohort-mapping reason; comparison remains null. No own-patient query scope, history SQL or eight-query bound changed. No OP-base semantics, global access grant or new peer source is inferred from the pooling decision.

## Evidence

- New test RED: five failures for the missing helper, one existing runtime-boundary pass.
- GREEN: 40 tests across D7, data engine, HTTP routes, historical periods and independent synthetic SQL equivalence; typecheck, scoped ESLint and diff check passed.
- Full portable suite: 74 files passed, 1059 tests passed, two restricted-source tests skipped (not strict parity). Production build passed with existing Zod annotation warnings. Secret scan: zero findings; scoped formatting passed. Full-repository lint remains blocked by 744 existing errors in unchanged `apps/web/public/octa/{chart.js,octa-app.js,octa-rules.js,runtime.js}`; scoped changed-code lint passed.
- Independent native-model read-only review found no blocking defects in this bounded explicit-cohort implementation; highlighted the one-remaining-peer policy implication above.

Synthetic tests do not prove a complete source cohort, live Redshift acceptance/parity, billing-feed completeness, production authorization or deployed UX. No live source, credentials, AWS mutation, push, deployment or mail was used.
