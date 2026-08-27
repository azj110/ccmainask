# Auth Layer 1

Layer 1 separates authentication from authorization:

- Authentication verifies custom login credentials with Node `crypto.scrypt`, random per-password salts, and timing-safe comparison.
- Sessions use versioned HMAC-signed tokens. Repositories store and look up only keyed HMAC token digests, and malformed or tampered tokens are rejected before repository lookup.
- Production auth dependencies are durable DynamoDB repositories for users, password hashes, login-failure lockouts/rate limits, and sessions. The in-memory repositories and fixtures remain test-only support and are not exported from `@aster/auth`.
- Session restore reads the canonical principal record by strongly consistent `USER#ID#<userId>/PRINCIPAL` key and fails closed if that principal is missing or belongs to a different userId than the session.
- Authorization is centralized in `decidePolicy` and fails closed for unknown roles, missing dashboard or feature permission, missing org-cluster-unit tuple scope, patient-detail, report, export, or admin scope.
- API routes never log or return passphrases, session tokens, or patient-level data. Login failures use generic responses: invalid credentials return `invalid_credentials`, and active lockout returns `login_unavailable`.

Production startup fails closed unless `AUTH_SESSION_SECRET` is present and at least 32 bytes. `createApp` also refuses to build a production app without explicit auth dependencies, so `server.ts` cannot silently start an unauthenticated production API.

Production login source buckets are derived server-side. The API ignores body-supplied source fields, configures Express `trust proxy` from the configured trusted proxy hop count, reads `request.ip`, and HMACs it with the auth session secret under the `aster-login-source:v1` domain separator. Raw client IPs are not accepted as caller input.

Login lockout is enforced by canonical username plus trusted source bucket with `maxFailures`, `windowSeconds`, and `lockoutSeconds`. During the transition from username-only lock records, a legacy username-only `lockedUntil` is honored only when it is active and no farther than `now + lockoutSeconds`; corrupt or far-future legacy locks are ignored so they cannot lock every source bucket. Source-bucket lock records retain normal repository semantics.

Cookie requirements are explicit: `HttpOnly`, `SameSite=Lax`, `Path=/`, bounded `Max-Age`, and `Secure` in production.

Production remains NO-GO for the full governed workflow: bootstrap must still create canonical principal records without credential material, durable governance provider/outbox reconciliation is not implemented, provider/email/export workers remain blocked, and no live AWS/DB/CDK origin verification was performed in this pass.
