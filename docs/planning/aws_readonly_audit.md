# Aster Command Center — AWS Read-only Posture Audit

Date: 2026-08-26
Account: 417675911859 (`arete-prodigy`)
Region: ap-south-1
Mode: read-only; no AWS resources changed

## Identity

- `aws sts get-caller-identity` returned `arn:aws:iam::417675911859:root`.
- Production deployment and application setup must not run under root. Create a least-privilege deployment role and separate workload identities.

## Redshift `arete1`

Observed:

- Status during inspection: `resuming`
- Node: one `ra3.large`
- Publicly accessible: **true**
- Encrypted: **false**
- Enhanced VPC routing: **false**
- Subnet group: `default`
- Parameter group: `default.redshift-2.0`
- Automated snapshot retention: **1 day**
- Port: 5439
- VPC: `vpc-07b72fa1405d87fce`
- Security group: `sg-03a01a66504cb4dff` (`default`)

Observed inbound security-group rules include:

- TCP 5439 from `0.0.0.0/0`
- TCP 0–65535 from `0.0.0.0/0`
- All protocols from `0.0.0.0/0`

Observed egress also permits broad internet access.

## Other application services

- Cognito user pools: none found in ap-south-1.
- ECS clusters: none found in ap-south-1.
- DynamoDB tables: none found in ap-south-1.
- CloudFront distributions: none found.
- SES v2: sending enabled but production access disabled; quota 200/day, 1/sec.

## Release verdict

**NO-GO for production connectivity or deployment against the current boundary.**

Required before production:

1. Stop using root; establish least-privilege deployment and runtime roles.
2. Build a private application/data network boundary.
3. Move or restore Redshift into an encrypted, non-public target; encryption cannot be treated as an app-level patch.
4. Replace default/world-open security-group rules with SG-to-SG least privilege.
5. Enable enhanced VPC routing where compatible and validate S3 paths/endpoints.
6. Define approved backup retention, logging/audit, monitoring, and restore rehearsal.
7. Create non-production first, then validate application access from private compute only.
8. Obtain the owning administrator’s credential rotation/migration because embedded legacy credentials exist and Shubham lacks rotation authority.

This audit does not modify the existing data jobs or Redshift cluster. Existing operations remain untouched while the application is built locally.
