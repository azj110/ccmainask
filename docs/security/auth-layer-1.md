# Auth Layer 1

Layer 1 separates authentication from authorization:

- Authentication verifies custom login credentials with Node `crypto.scrypt`, random per-password salts, and timing-safe comparison.
- Sessions use versioned HMAC-signed tokens. Repositories store and look up only keyed HMAC token digests, and malformed or tampered tokens are rejected before repository lookup.
- Authorization is centralized in `decidePolicy` and fails closed for unknown roles, missing dashboard or feature permission, missing org-cluster-unit tuple scope, patient-detail, report, export, or admin scope.
- API routes never log or return passphrases, session tokens, or patient-level data.

Production startup fails closed unless `AUTH_SESSION_SECRET` is present and at least 32 bytes. `createApp` also refuses to build a production app without explicit auth dependencies, so `server.ts` cannot silently start an unauthenticated production API.

The included in-memory repositories and fixtures are test-only API test support and are not exported from `@aster/auth`. Production must provide durable user, password hash, username-failure lockout/rate-limit, and session repositories before this layer is enabled behind horizontally scaled API instances. Durable production repository wiring remains intentionally blocked/fail-closed.

Login lockout is currently enforced at the canonical username level with `maxFailures`, `windowSeconds`, and `lockoutSeconds`. No client IP or device dimension is enforced yet; the upgrade path is to add a second repository-backed key dimension while preserving the username ceiling and generic failure response.

Cookie requirements are explicit: `HttpOnly`, `SameSite=Lax`, `Path=/`, bounded `Max-Age`, and `Secure` in production.
