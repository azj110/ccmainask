# Pinned Chart.js boundary

Only `apps/web/public/octa/chart.js` is excluded from ESLint and Prettier.
This is third-party minified UMD, not an exemption for `public/`, owned scripts,
or future vendors. Application rule settings are unchanged.

## Provenance

- Vendored and runtime-reported version: **4.4.1**. Chart.js is not installed in
  `node_modules` or declared in `package-lock.json`; this offline asset is the dependency.
- Upstream npm release: `https://registry.npmjs.org/chart.js/4.4.1`.
- Tarball: `https://registry.npmjs.org/chart.js/-/chart.js-4.4.1.tgz`.
- Registry SHA-512 integrity, verified against the downloaded tarball:
  `sha512-C74QN1bxwV1v2PEujhmKjOZ7iUM4w6BWs23Md/6aOZZSlwMzeCIDGuZay++rBgChYru7/+QFeoQW0fQoP534Dg==`.
- `package/dist/chart.umd.js` SHA-256:
  `74401d738dd3e03ee5dfb3b6841210fe2c4ead8a960c4011ca4ba0b78a9fd8f3`.
- Checked-in asset SHA-256 (unchanged):
  `ca8b2dea40c2dadcb94e1734e475be2ee4cb3eb81161b2c7acd169b758724b52`.

The checked-in bytes equal the upstream file plus the existing first-line
`/* Chart.js v4.4.1 inlined for offline/sandboxed use */` comment and one trailing
newline. No executable modifications. The upstream copyright/license header is
retained. `apps/web/public/octa/chart.LICENSE.txt` is the exact upstream
`package/LICENSE.md` (MIT), copied alongside the distributed asset by Vite.
The differing copyright year ranges in the UMD header and LICENSE are upstream,
not edits made here. No package installation or version upgrade was performed.

## Enforcement and updates

`apps/api/test/octa-ui-static.test.ts` retains the immutable whole-asset pin.
`scripts/octa-mock/vendor-boundary.test.ts` additionally checks upstream payload
and license hashes, the evaluated runtime version, and exact lint/format scope.
These tests are included by `npm test`; they run offline without downloading npm.
The secret scanner, build and static-manifest checks still cover this asset.

Do not edit or format the minified internals. Any future update must verify the
release archive integrity, executable-byte provenance and license, review the
version's security implications, update these exact pins intentionally, and run
rule/UI/static tests plus the release gates. This boundary establishes provenance,
not a claim that the historical version has no vulnerabilities.
