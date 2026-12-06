# Releasing ccmainask (Action MCP)

The runbook for US-0.7 (pipeline release), US-0.8 (rollback) and US-0.12 (production hosting). Written 7 Dec 2026 by lane am-pipeline.

## TL;DR

1. Every change runs the release gates on GitHub Actions. Each gate writes one plain-language line on the run page.
2. A merge into `feature/ask-poc` deploys to UAT (`aster-own-uat-ask`) and runs a smoke test.
3. A tag `ask-vX.Y.Z` on `feature/ask-poc` waits for Ayush's approval, then deploys to production (`aster-ask-prod`) and runs a smoke test.
4. A rollback is one manual workflow: it redeploys the previous tag and lists the undo scripts to run, newest first.
5. No CDK bootstrap is needed. Deploys are `cdk synth` followed by `aws cloudformation deploy`.
6. Nothing here ever touches `aster-own-uat-ayush`. The deploy script refuses it by name.

## How a change ships

| Event                                                               | What runs                                                                    | Where it lands               |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------- |
| A pull request to `feature/ask-poc`, or a push to a `lane/*` branch | Release gates                                                                | Nowhere: gates only          |
| A merge (push) to `feature/ask-poc`                                 | Gates → build the ZIP → deploy → smoke test                                  | UAT, `aster-own-uat-ask`     |
| A tag `ask-vX.Y.Z` pushed on a `feature/ask-poc` commit             | Gates → build the ZIP twice and compare → **approval** → deploy → smoke test | Production, `aster-ask-prod` |
| The `ask-rollback` workflow, started by hand                        | Rollback plan → rebuild the older tag → **approval** → deploy → smoke test   | Production                   |

Workflows: `.github/workflows/ask-release.yml` and `.github/workflows/ask-rollback.yml`. The older `ci.yml` and `build-artifact.yml` are unchanged.

### Cutting a production release

1. Check the change in UAT.
2. Tag the commit that UAT runs: `git tag ask-v1.0.0 <commit>` and push the tag. Use the next version number. The tag must be on `feature/ask-poc`, or the release stops at "Release tag: failed".
3. Open the run in GitHub Actions. The production job waits on the `ask-prod` environment. Read the gate lines, then approve.
4. The run ends with "Smoke test: passed" or names what failed.

## The gates

`node scripts/deployment/ask-gates.mjs` runs them all (or `npm run gate:ask`). On a laptop it runs the same checks with no AWS. `--only lint,format` runs a subset, and `--list` names them.

| Gate                               | Passes when                                                          | Line on failure says                      |
| ---------------------------------- | -------------------------------------------------------------------- | ----------------------------------------- |
| Lint                               | ESLint finds nothing new                                             | which file and line                       |
| Type check                         | `tsc -b` is clean                                                    | which file and line                       |
| Unit and contract tests            | `vitest run` has no failure beyond the known list                    | which test                                |
| Tool definitions size              | the connector's tools fit the size budget (`talk-connector.test.ts`) | the tools grew past the budget            |
| Scope tests                        | `npm run test:action-mcp` passes (lane am-factory adds it)           | someone may see a unit they should not    |
| Infrastructure tests               | the CDK stack tests pass                                             | the stacks may not deploy as intended     |
| UAT template / Production template | `cdk synth` builds each stack                                        | it cannot be deployed                     |
| Migration undo scripts             | every new SQL migration has an undo script                           | the migration with no undo                |
| Formatting                         | prettier is happy with every changed file                            | run `prettier --write` on the named files |
| Line endings                       | changed text files use LF                                            | the files with CRLF                       |

**Known pre-existing failures.** `feature/ask-poc` already had 12 lint errors and some failing tests before this pipeline existed (see `docs/whatsapp/baseline.md`). They are listed in `scripts/deployment/known-failures.json`. The Lint and Unit gates fail only on something not on that list, and each line says how many known ones remain. When one is fixed, remove it from the list. Never add an entry to get a change through.

A gate whose suite doesn't exist yet says "not built yet". It is never counted as passed, and it doesn't block the run. Any failed gate fails the run, and nothing deploys.

Lines from the deploy itself: "Deploy target", "Release tag", "Deploy uat/prod", "Smoke test", "Rollback plan".

## One-time setup (the owner, by hand)

Nothing below can be done from the repo. Lane am-pipeline did none of it.

1. **CDK bootstrap is not needed.** Both stacks use `BootstraplessSynthesizer`. If you ever want `cdk deploy`, run `cdk bootstrap aws://<account>/ap-south-1` once. That creates the CDKToolkit stack, its S3 bucket, ECR repo and five roles. It isn't needed for this pipeline.
2. **GitHub OIDC provider.** Check that the account has `token.actions.githubusercontent.com` as an IAM OIDC provider. Create it if it doesn't.
3. **Two deploy roles**, each trusted only by this repo through OIDC:
   - UAT role: `sub` = `repo:<owner>/<repo>:environment:ask-uat`.
   - Production role: `sub` = `repo:<owner>/<repo>:environment:ask-prod`.
   - Each needs: `s3:PutObject` on its artifact bucket; `cloudformation:CreateChangeSet`, `DescribeChangeSet`, `ExecuteChangeSet`, `DescribeStacks` and `GetTemplateSummary` on its own stack only (`aster-own-uat-ask` or `aster-ask-prod`); and `iam:PassRole` on a CloudFormation service role.
   - Neither role has any right on `aster-own-uat-ayush`.
4. **CloudFormation service roles** (recommended): one per stage, with the rights to create what the template holds: Lambda, DynamoDB, API Gateway, CloudFront, EventBridge, SNS, CloudWatch, Logs, IAM roles and, for production, AWS Backup. Put their ARNs in `ASK_UAT_CFN_ROLE_ARN` and `ASK_PROD_CFN_ROLE_ARN`. Without them, the deploy roles need those rights themselves.
5. **GitHub environments:**
   - `ask-uat`, limited to the branch `feature/ask-poc`.
   - `ask-prod`, with **required reviewer: Ayush** (this is the manual approval) and limited to tags `ask-v*`.
   - Add a tag protection rule for `ask-v*` so only admins can create release tags.
6. **GitHub repository variables.** None of these is secret: there are no keys, and passwords never go in the repo.

   | Variable                                                  | Example                                                                                              |
   | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
   | `ASK_DEPLOY_ENABLED`                                      | `true` turns deploys on. Unset: gates and the release build still run, nothing deploys. Set it last. |
   | `ASK_AWS_ACCOUNT`                                         | the 12-digit account                                                                                 |
   | `ASK_REDSHIFT_CLUSTER`, `ASK_REDSHIFT_DATABASE`           | the cluster and database the connector reads                                                         |
   | `ASK_ALERT_EMAIL`                                         | who gets production alarms (they confirm the SNS email once)                                         |
   | `ASK_UAT_DEPLOY_ROLE_ARN`, `ASK_PROD_DEPLOY_ROLE_ARN`     | the roles from step 3                                                                                |
   | `ASK_UAT_CFN_ROLE_ARN`, `ASK_PROD_CFN_ROLE_ARN`           | the roles from step 4 (optional)                                                                     |
   | `ASK_UAT_ARTIFACT_BUCKET`                                 | the bucket the `ask` UAT already uses                                                                |
   | `ASK_PROD_ARTIFACT_BUCKET`                                | a new, private, versioned bucket for production ZIPs                                                 |
   | `ASK_UAT_ADMISSION_VERSION`, `ASK_PROD_ADMISSION_VERSION` | the SSM parameter version of each copy's site password digests                                       |

7. **Production's own secrets**, put the same way as for UAT, never in the repo:
   - The SecureStrings under `/aster/stage1/nonclinical/rest-askprod/auth/` (site password digests, session secret, connector secrets).
   - The admission header in the `AdmissionStore` KeyValueStore, after the first deploy.
8. **Production's Redshift users.** Take a snapshot. Then, as the cluster admin, run `infra/redshift/ask-prod/001-prod-users.sql`. It creates `cc_ai_reader_prod`, `cc_ai_reader_prod_m` and `cc_ai_refresher_prod`, with no password. The Lambdas sign in as them through IAM. The undo script is `001-prod-users.undo.sql`.
9. **First production run.** Tag `ask-v1.0.0` and approve it. Then confirm the alarm email.

## Production hosting (US-0.12)

The stack is `infra/cdk/src/stacks/ask-prod-stack.ts`, built from the app `infra/cdk/src/ask-prod-app.ts`. It runs the same runtime as UAT in connector mode. The differences are below.

| Need                          | How                                                                                                                                                                                                                   |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Own names                     | Suffix `askprod`: own tables, functions, parameters and API. Nothing is shared with UAT except read-only Redshift and SMTP.                                                                                           |
| Own database credentials      | Redshift users `cc_ai_reader_prod`, `cc_ai_reader_prod_m` and `cc_ai_refresher_prod`, reached through IAM (`redshift:GetClusterCredentials` for those users only). No password in the template, config or repo.       |
| Backups of users and settings | AWS Backup of the auth (users), config (settings) and governance (audit) tables: daily, kept 35 days, and monthly, kept 1 year. The vault is retained. Point-in-time recovery stays on, with deletion protection.     |
| Monitoring                    | Alarms to the SNS topic `ConnectorAlerts`: API errors (5 or more in 5 min), API throttles, site 5xx (5 or more in 5 min), slow answers (p95 over 8 s for 15 min), scheduled-job errors and the existing parity alarm. |
| Safety                        | Termination protection on. Tables and logs are retained if the stack goes. Logs are kept 90 days.                                                                                                                     |

### Restoring a table

In AWS Backup, pick the recovery point for the table and restore it to a new table name. Check it, then move the data. Point-in-time recovery does the same for any second in the last 35 days. Never restore over the live table.

## Rollback (US-0.8)

1. In GitHub Actions, run **ask-rollback** and give a reason.
   - Leave the tag empty to go back to the release before the newest tag.
   - Or name a tag (`ask-vX.Y.Z`).
2. The **Rollback plan** job lists every migration that came in after that tag, with its undo script, newest first. It refuses if one has no undo script. In that case, write the undo, or roll forward with a fix.
3. Approve the `ask-prod` step. The older tag's own code and stack definition are rebuilt and redeployed, then smoke-tested.
4. **Undo SQL is never run by the pipeline.** Take a Redshift snapshot, then run the listed undo scripts in the order shown. If the plan says "Check by hand", a migration was changed rather than added: read its undo before running it.

The same plan, locally: `node scripts/deployment/ask-rollback-plan.mjs --to ask-vX.Y.Z [--from <ref>]`.

A rollback can only go back to a tag that contains `scripts/deployment/ask-deploy.mjs`, which means any tag cut after this lane merged.

## Migrations

- Every SQL migration under `data/` or `infra/redshift/ask-prod/` ships with its undo script. Use one of:
  - `<name>.undo.sql` beside it; or
  - an undo file in the same folder whose comment line names it, for example `-- undoes: 04-feed-status.sql`.
- The gate `scripts/deployment/migration-undo-gate.mjs` refuses anything else.
- Files that existed before the rule are grandfathered in `scripts/deployment/migration-undo-baseline.json`, pinned by sha256. These are `data/cc_ai/03-daily.sql` and the four `data/ttd/` files. If one of them changes, it needs an undo. Never add a new file to that list.
- `data/cc_ai/clinical/` holds fragments built into `03-daily.sql`. It is listed as "not migrations".
- Applying SQL is always manual: snapshot first, and the owner's go-ahead.

## Never

- `cdk deploy`, `cdk bootstrap` or `cdk destroy` from the pipeline.
- AWS keys in the repo or in GitHub secrets: access is OIDC only.
- A deploy from a laptop: `ask-deploy.mjs --execute` refuses outside GitHub Actions. Without `--execute` it prints the exact commands, for reading.
- Any change to `aster-own-uat-ayush`.

## Known gaps

- The dashboard pages still read the shared Redshift login from SSM (`/aster/stage1/nonclinical/rest/redshift`), because the app hardcodes that name in `apps/api/src/redshift.ts`. Production's connector uses its own IAM users, but its dashboard pages share that login until an app lane makes the name follow the suffix.
- The app requires API Gateway stage `uat`, so production's address also ends in `/uat/`. The name is internal; production is still a separate stack.
- Production and the `ask` UAT both run the D-1 refresh (`CALL cc_ai.refresh_daily()`) at 04:15 UTC on the same cluster. Once production is live, decide which copy refreshes. That's an owner decision, and turning UAT's off is a change to the UAT stack.
- Alarm thresholds are the proposed defaults (`ASK_PROD_ALARMS` in the stack). Change them there.
- The smoke test checks `/health`, `/version` (the release id) and the connector's OAuth discovery. It doesn't sign in.
- None of this has run against AWS or GitHub yet. The owner runs the first real pipeline.
