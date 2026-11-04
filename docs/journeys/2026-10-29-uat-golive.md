# UAT Go-Live Journey - 29 Oct 2026

## Symptom

Deployed `/uat` link returned `{"error":"unauthorized"}` in the browser; after auth was
solved, the app showed only 2 tabs and "Summary unavailable" despite ~10 days of built features.

## Root causes (in discovery order)

1. **CloudFormation ROLLBACK_COMPLETE**: `AWS::WAFv2::WebACL` had no explicit `Name`; AWS
   generated `RegionalAcl-*`, scoped IAM only allowed `aster-rest-runtime-RegionalAcl*` ->
   `wafv2:CreateWebACL` denied -> full stack rollback. A rolled-back stack can only be deleted.
2. **Basic-auth prompt never appeared**: API Gateway REST APIs remap `WWW-Authenticate` to
   `x-amzn-Remapped-www-authenticate`; Chrome never shows the credential dialog, and Chrome
   also strips `user:pass@` URLs.
3. **Surfaces hidden**: first-user principal was hard-coded with empty report/export/action
   scopes; `shell/access.ts` restricted nonclinical to overview+settings only.
4. **Summary hard-503**: the operational-summary endpoint literally returned
   `source_unavailable`; additionally the frontend `buildOperationalSummaryRequest` returned
   null for nonclinical authority, so no request was even made.
5. **Stale CDN bundle**: CloudFront CachingOptimized kept serving the old JS after deploys.

## Resolution

- Explicit `name: "aster-rest-runtime-RegionalAcl"` in `rest-url-stack.ts` + regression test.
- Deleted dead stack; recreated `aster-rest-runtime` (CREATE_COMPLETE) from fixed template.
- CloudFront distribution `E3HDY4KTE5VJRV` (d16b1pj1tip7m9.cloudfront.net) with a
  viewer-request function injecting the admission Authorization header; admission secret
  rotated to SSM v2.
- First-user activation executed (token planted in Dynamo, `/auth/activate`, login verified).
- `access.ts`: all v20 surfaces accessible for the sandbox slice.
- Summary endpoint returns schema-valid synthetic metrics (`metricVersion: sandbox-1`);
  frontend nonclinical gate removed.
- CloudFront invalidation after each deploy (lazy; consider versioned asset paths later).

## Verification

- 355/355 vitest + tsc clean per deploy; 3 stack updates UPDATE_COMPLETE.
- Browser end-to-end: login -> overview shows U1/U2/U3 "Source live" -> Conversion tab renders.

## Current state / next

- Branch `feature/uat-live-20261029` (f09192b) = deployed code.
- Synthetic data only; no real hospital source. Targets/masters unconfigured.
- v2.1 trace/history/settings branch unmerged (CI validate failed on 800f5eb).
- Credentials: admission + app login in local verification dir - move to password manager.
