# OCTA UI rules hash verification — 2026-11-02

## Candidate and scope

- Base: `7cf203da31b6540b5df7dec4d73d37a0dcffccdf`.
- Isolated worktree: `/home/ubuntu/aster_verify_ui_hash_20261102`.
- Reviewed intentional rules change: `af94b298084e88ca932304a29a6b1886544bfbc8` against its first parent. Candidate rules bytes equal that commit exactly (`git diff af94b29 HEAD -- apps/web/public/octa/octa-rules.js` empty).
- Only code edit: `apps/api/test/octa-ui-static.test.ts` expected rules SHA256, test title and provenance comment. Chart/CSS/body checks remain strict and unchanged. No implementation, fixtures, source-status semantics, other-worker scopes or attachment checks changed.
- This document is the only other tracked change. No installs, source queries, AWS calls, deployment, push or email.

## Independent review

The exact rules diff changes only stale/over-30 input consumption, null-safe stale aggregates, inclusive stale pocket threshold, related explanatory copy, dashboard adapter fields and a synthetic CLI scenario. Threshold configuration, all 17 non-stale family definitions (including function source), all 6 combination rules and group rule definitions compare equal before/after. With legacy counts aligned to explicit inputs and no boundary pockets, all 32 computed metrics compare equal.

Executed independent Node VM assertions additionally establish:

- Pockets at ages 13/14/15 select 15 and 14, not 13.
- Stale and over-30 null/undefined/NaN/Infinity/negative/string inputs remain unavailable; observed zero remains zero.
- Missing/nonfinite/nonpositive denominators produce unavailable stale ratios.
- Empty groups and groups with one unavailable stale count do not manufacture zero freshness.
- Missing dashboard stale aggregate adapts to null, not an age-bucket reconstruction.
- Coverage enumeration: 18 families, 6 combinations, 400 cells, zero gaps.

Existing executed scoped tests cover payload-to-rule input mapping, calendar-age `>=14`, explicit counts independent of bucket labels, source Lost/expiration precedence, null-preserving UI details, restricted-role actual renderer execution and static manifest/REST boundaries. Source-status probes execute extracted predicates in synthetic SQLite; they are not full Redshift execution or live numeric reconciliation.

## Independent SHA256 results

Computed with `sha256sum` against candidate files:

| Asset           | SHA256                                                             |
| --------------- | ------------------------------------------------------------------ |
| `octa-rules.js` | `9dc14b59ff1e3998c7fe43595ae6b1984d441397874fa69c71d91586a31439ab` |
| `chart.js`      | `ca8b2dea40c2dadcb94e1734e475be2ee4cb3eb81161b2c7acd169b758724b52` |
| `octa.css`      | `cddde322d2783809174edadbfd0b4680eb8e70d58587fff5c85491dd9d0bf9c7` |
| `body.html`     | `141fba57a780e7a541ff14e12419ab49543470420f54508b3e3552ff6e6a5d55` |

Prior rules pin was `206028bd683e119c980d660ce033c75e929725718883e2490c4c673b29a199c7`.

## Execution evidence

Node path: `/home/ubuntu/opt/node-v24.22.0-linux-x64/bin`. Existing shared dependencies; no install.

Evidence directory: `/home/ubuntu/octa_ui_hash_evidence_20261102`.

| Check                                                          | Result                                                     | Evidence                                |
| -------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------- |
| `npm test -- --reporter=json --outputFile=.../full-tests.json` | 867 tests: **865 pass, 2 fail**; 59 files: 58 pass, 1 fail | `full-tests.json`, `full-tests.log`     |
| Seven-file scoped Vitest run                                   | **60/60 pass**, 7/7 files                                  | `scoped-tests.json`, `scoped-tests.log` |
| Independent VM before/after and edge assertions                | PASS                                                       | `independent-probe.json`                |
| `npm run typecheck`                                            | exit 0                                                     | `typecheck.log`                         |
| `npm run build`                                                | exit 0                                                     | `build.log`                             |
| `npx eslint apps/api/test/octa-ui-static.test.ts`              | exit 0                                                     | `scoped-lint.log`                       |
| `git diff --check`                                             | exit 0                                                     | terminal output                         |

Scoped files: `octa-ui-static`, `octa-ui-age`, `octa-ui-contract`, `octa-merged-security`, `octa-data-pipeline-age`, `octa-data-pipeline-buckets`, `octa-data-source-status-review`, each under `apps/api/test/` with `.test.ts` suffix.

The JSON reporter's suite counters are 133 total / 131 passed / 2 failed (nested describe suites), **not file counts**. Actual file counts above were calculated from `testResults`.

Both full-suite failures are in `scripts/product-truth/interaction-ledger.test.ts`:

1. `derives deterministic rows from the exact attached v20 source`
2. `uses stable evidence-derived ids instead of positional numbering`

Both fail with ENOENT for the absent Windows attachment `C:\Users\shubh\AppData\Local\hermes\attachments\OCTA-Command-Center-Dashboard__v20.html`. No checks were removed, skipped or relaxed. Full suite is not green. Build emits nonfatal Rollup warnings about PURE annotations in shared Zod files; build completes.

## Remaining semantic limitation / handoff

At this exact base, source-open age 90 and older remain omitted from both pipeline snapshot and drill by `cons_date::date > current_date-90`; they are not automatically Lost. The source-status characterization test passes because it explicitly records that known omission, not because the population is accepted. The separate approved 90+ open-bucket worker owns its correction; this commit neither implements nor verifies that subsequent candidate. Re-run integration verification after merging that work.

No new unrelated rule regression was found in the reviewed change. Database CURRENT_DATE vs route IST date alignment, live source numeric reconciliation and real browser/transport acceptance are not established by these synthetic checks.

## Reviewed render pin update — 2026-11-06 (`build/v21-truth`)

`apps/api/test/octa-app-lint-regression.test.ts` render pin moved from `3e9711be60853f845b357285a4150c1d9d78ff9a01f60a8b87589ac8af2d1835` to `8167576373bb628118742b0b27c2cea09c7f6042c44ef7d0a32b5f93bffa18df`. The chart, rules, CSS and body pins are unchanged.

The eight pinned outputs were compared against `eac297e` on the same fixture. The two command outputs are identical. The only differences are the league column label gaining `(as on today)` in the group and cluster outputs, and the Pipeline view gaining the `Pipeline as on 2 Nov 2026 · since inception` line (D-47, D-49). Synthetic fixture and a local Chrome run only; no live source evidence.

## Reviewed pin update — 2026-11-06 (`build/interactions`)

All four owned pins moved in `apps/api/test/octa-ui-static.test.ts` and `octa-app-lint-regression.test.ts`. Chart is unchanged.

| Asset / output  | Prior pin                                                          | New pin                                                            |
| --------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `octa-rules.js` | `33829d8cc60f905eb1cfcf29f12782b44d38b86133ebc4e8ca1bdeb0a0715416` | `c01359c6775d65bcdfec3030f259080cfe890cbc9e989d7f3314ccc1fff09176` |
| `octa.css`      | `3ae65e3001b8d2c0a0239e079ec2e12ac951f1ae06f975727a4e1908bd2d6c4b` | `e68abc44be18c4d4905ca965aeed98bceb5218d2809be1d94e26c47079fa91e5` |
| `body.html`     | `2895e1b32e3307221e008ff26a7b5d0f78f6e679161c2faa8aa8c3ac1014add1` | `ae84a07d0f94f77c1d2acfa7c987cbdf9a23d900d5bd75e6b6b9a47707b6766e` |
| Render output   | `8167576373bb628118742b0b27c2cea09c7f6042c44ef7d0a32b5f93bffa18df` | `08655874f4f03ebb851decb741caf8dd420773012ffb0edb1b19449878c48ab1` |

Why each moved:

- **Rules:** approved-only evaluation now covers all rule families and the group rules G-01 and G-04. A family reads only Admin-approved thresholds, stays `NEUTRAL` while any is missing, and raises data quality on a null input. The non-approved code path keeps its family definitions; its one change is that a missing `TREND_EPS` means no trend. `fromDashboardDB` no longer carries the fixed `1–4 Jul 2026` window. `octa-rule-lint-regression.test.ts` family pins did not change.
- **CSS:** added `.kgrid-4`, phone stacking and the A4 landscape print block. No colour changed.
- **Body and `v21.html`:** the fixed July labels and date input values are now `Loading…` and blank, so a failed boot no longer shows sample dates.
- **Render output:** Command Center gained its PRD sections, routes, illustrative targets and U13; Pipeline's Work now button calls `octaWorkNow`. Status colour without an approved target stays neutral.

Evidence: synthetic fixture, VM renderer tests and a local Chrome run against fixture HTTP only. No live source, deployment or mail.

`scripts/octa-mock/core-safety-check.cjs`, `browser-check.cjs` and `quoted-name-check.cjs` also fail on the `build/screens` tip, so they were stale before this branch and were not used as evidence here. Their expectations (unformatted source strings, payload request counts) need refreshing by their owner.
