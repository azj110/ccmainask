# M4 Operational Summary Security

The route `GET /api/units/:unitId/operational-summary` requires an existing signed `aster_sid` session cookie and a `dashboard.read` policy decision for the exact requested org, cluster, and unit tuple.

Malformed contract input returns `400`, unauthenticated requests return `401`, denied policy decisions return `403`, unsupported payor or case-mix mappings return `422`, and repository failures return `503`. Error bodies are generic and do not include SQL text or row-level source details.

Production app construction fails closed unless both auth dependencies and an operational summary repository are injected. This worktree does not create a demo production repository or configure live Redshift credentials.
