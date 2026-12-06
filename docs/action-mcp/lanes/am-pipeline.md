# Lane am-pipeline (Wave 1, Phase 0)

**Stories:** US-0.7, US-0.8, US-0.12 in `02-prd-phase-0.md`. **Depends on:** nothing.

## Build

- CI on every change: lint, type check, unit and contract tests, the scope tests (once present), the tool-size test, prettier on changed files.
- A merge deploys to UAT. Production deploys only from a tagged release after a manual approval, then runs a smoke test. Write a plain-language result line for each gate.
- Rollback: redeploy the previous tag and run each migration's undo script. Add a gate that refuses a migration with no undo script (extend `scripts/deployment/*gate*`).
- Production stack for the ccmainask deployment in `infra/cdk`: its own database credentials (IAM, no passwords in config), backups of the user and settings tables, alarms on errors and response time. The current deploy path is `cdk synth` followed by `aws cloudformation deploy`, because the CDK bootstrap roles are missing. Design for that, or say what bootstrap would need.
- Write the release runbook in `docs/action-mcp/RELEASE.md`.

**Never deploy, never run AWS, never push** (the guard blocks these). Prove it with `cdk synth` and the gate scripts locally. The owner runs the first real pipeline.

## Not in this lane

App code.

## Done when

Synth passes for UAT and prod. Each gate fails on a planted bad change and passes on a clean one. The runbook is written.
