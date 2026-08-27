# M8 AWS CDK Foundation

Command Center foundation templates for AWS account `417675911859` in `ap-south-1`.

This worktree does not make any deployability claim. Do not run AWS CLI/API calls, bootstrap, login, `cdk diff` against a live account, or deployment commands from this branch.

## Runtime Status

Production runtime wiring exists behind `NODE_ENV=production` in `apps/api/src/server.ts` and `packages/runtime`, but production runtime remains blocked in this worktree until an external release-evidence verifier exists. False mode still makes no runnable API claim. Nonprod runtime template smoke remains fail-closed unless all required image, DNS, certificate, endpoint, Redshift, queue/table, and secret inputs are provided from one validated release evidence manifest.

## Context Gates

All synth commands must pass:

```bash
-c account=417675911859
-c region=ap-south-1
```

`apiRuntimeReady` defaults to `false`.

False mode:

```bash
-c apiRuntimeReady=false
```

- Creates the static web foundation and the bounded immutable ECR repository only.
- Creates no ECS task definition, ECS service, ALB, ALB listener, WAF association, alarm wiring, or secret injection.
- Makes no runnable API claim.

Runtime mode for nonprod template smoke:

```bash
-c apiRuntimeReady=true
-c releaseEvidenceManifestPath=<absolute-release-evidence-manifest-json>
-c unsignedLocalTemplateSmoke=true
-c authSessionSecretArn=arn:aws:secretsmanager:ap-south-1:417675911859:secret:<name>
-c albCertificateArn=arn:aws:acm:ap-south-1:417675911859:certificate/<id>
-c albOriginHostname=api-origin.command.example.com
-c albOriginHostedZoneId=<route53-hosted-zone-id>
-c albOriginHostedZoneName=command.example.com
-c s3PrefixListId=<AWS-managed-S3-prefix-list-id-for-ap-south-1>
-c dynamodbPrefixListId=<AWS-managed-DynamoDB-prefix-list-id-for-ap-south-1>
-c redshiftMode=serverless
-c redshiftDatabase=<database>
-c redshiftWorkgroupName=<workgroup>
-c redshiftSecretArn=arn:aws:secretsmanager:ap-south-1:417675911859:secret:<name>
-c governanceRateLimitMax=30
-c governanceRateLimitWindowSeconds=60
```

The release evidence manifest is the authoritative runtime evidence input. CDK requires exact `aster-cdk-release-evidence-manifest/v1` schema, rejects raw evidence fallback, and derives `apiImageDigest`, `releaseEvidenceDigest`, `webAssetManifestDigest`, and `migrationManifestDigest` from that one manifest after recomputing the release evidence, migration manifest, and migration tree digests. `releaseEvidenceManifestPath` must be an absolute bounded regular `.json` file outside the Git worktree. Independent digest context strings, when supplied, are comparison-only and mismatches fail closed.

Provisioned Redshift mode replaces the workgroup with:

```bash
-c redshiftMode=provisioned
-c redshiftClusterIdentifier=<cluster-id>
-c redshiftSecretArn=arn:aws:secretsmanager:ap-south-1:417675911859:secret:<name>
```

Provisioned mode currently requires a complete Secrets Manager ARN in account `417675911859` and region `ap-south-1`; Data API credential-generation grants are not added.

Additional prod context that remains insufficient without external attestation:

```bash
-c alarmTopicArn=arn:aws:sns:ap-south-1:417675911859:<topic>
-c prodApprovalReference=<change/advisory approval id>
-c rollbackReferenceDigest=<64 lowercase hex chars from the rollback reference>
```

Prod runtime mode always fails closed in this worktree because signer/attestation verification is unavailable. The template must not be treated as deploy-ready from unsigned local evidence.

Web-domain inputs are optional in nonprod and mandatory in prod so the production distribution never falls back to CloudFront's legacy default-certificate TLS policy:

```bash
-c webDomainNames=command.example.com
-c cloudFrontCertificateArn=arn:aws:acm:us-east-1:417675911859:certificate/<id>
-c wafRateLimit=2000
```

## Foundation Shape

- Static web: private S3 bucket, CloudFront, OAC, security headers, access logging, and SPA path rewriting that excludes API/auth/health paths.
- ECR: immutable tags, scan on push, and bounded lifecycle retention.
- Runtime mode only: internet-facing ALB with HTTP redirect to HTTPS, isolated-subnet ECS/Fargate service, Secrets Manager injection by ARN, CloudFront same-origin non-cached routing for bare and nested `api`, `auth`, and `m2` paths plus `health`, `ready`, and `version`.
- Runtime mode only: Route53 creates A and AAAA alias records from `albOriginHostname` to the ALB in `albOriginHostedZoneId` / `albOriginHostedZoneName`. CloudFront uses `albOriginHostname` as the custom origin domain so ALB TLS validation can match the user ACM certificate instead of the AWS ALB DNS name.
- Runtime mode only: CloudFront forwards cookies, query strings, and the required request headers (`Origin`, `Content-Type`, `X-Aster-CSRF`, `X-CSRF-Token`, `X-Governed-Mutation`, plus auth-safe request headers) to the ALB origin.
- Runtime mode only: regional WAF with AWS managed common, known-bad-inputs, Amazon IP reputation, and rate-limit rules.
- Runtime mode only: encrypted DynamoDB auth/governance/config tables with TTL and PITR, encrypted FIFO export/action queues with DLQs, ECS task env injection for non-secret identifiers including `AWS_ACCOUNT_ID` and bounded governance rate-limit settings, and ECS secret injection for `AUTH_SESSION_SECRET`.
- Runtime mode only: ECS task env carries non-secret release evidence digests for the API image, release evidence, web asset manifest, and Redshift migration manifest derived from the single release evidence manifest. Prod runtime remains fail-closed until verifier support exists; approval and rollback strings alone cannot make it ready.
- Runtime mode only: task egress is limited to required VPC interface endpoints, S3 and DynamoDB gateway endpoint prefix lists, and the VPC DNS resolver. There is no `0.0.0.0/0` task egress rule.

Runtime origin DNS validation fails closed unless `albOriginHostname` is a concrete DNS name beneath `albOriginHostedZoneName`, with no wildcard, protocol, or path, and `albOriginHostedZoneId` is nonempty. `albCertificateArn` must remain an ACM certificate ARN in account `417675911859` and region `ap-south-1`.

Runtime mode also requires the current AWS-managed S3 and DynamoDB prefix-list IDs for `ap-south-1`; these are used only for TCP 443 task egress to gateway endpoints. The template does not guess or live-query those account/region values.

The browser contract is the final CloudFront hostname or the configured custom web hostname. `ALLOWED_ORIGIN` is set to that web origin. Direct ALB access is not the browser contract.

## Honest Smoke Commands

These are template smoke commands only:

```bash
npm run test:infra
npm run synth:infra:nonprod -- -c account=417675911859 -c region=ap-south-1 -c apiRuntimeReady=false
npm run synth:infra:prod -- -c account=417675911859 -c region=ap-south-1 -c webDomainNames=command.example.com -c cloudFrontCertificateArn=arn:aws:acm:us-east-1:417675911859:certificate/<id> -c apiRuntimeReady=false
```

Runtime-true nonprod synth with placeholder ARNs/domain/zone and `unsignedLocalTemplateSmoke=true` is unsigned local template smoke only. It does not prove live DNS, ACM issuance, certificate SAN coverage, hosted-zone ownership, ALB reachability, external registry digest, signing, or deploy readiness. No AWS validation was performed from this branch.

## Deferred Items

- No GitHub OIDC provider, deploy role, or pipeline resource is created. Pipeline context validation can validate exact identity strings only; it always reports `enabled:false` and `ready:false` until real role/workflow/resource verification exists.
- No AWS bootstrap, diff, deploy, live DNS/certificate validation, user bootstrap, or config-row bootstrap was run.
- SQS export/action worker implementations and downstream providers remain intentionally blocked. The API only enqueues accepted jobs.
- The static web artifact remains a CloudFront/S3 deployment artifact. The API container does not serve or package the web artifact.
