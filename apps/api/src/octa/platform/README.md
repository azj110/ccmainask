# OCTA platform integration handoff

Separate OCTA profiles; runtime principal schema unchanged. No live credentials, emails, accounts, schedules or AWS resources were created.

## Endpoints

Existing session restoration and Origin + `x-aster-csrf` mutation guard apply throughout.

- `GET /api/octa/me`: profile, navigation, landing, authorized units/clusters.
- `GET /api/octa/recipients?unitKey=...`: scoped active staff; null emails identify missing addresses. Doctor-only accounts excluded.
- `GET /api/octa/settings/:key`, `GET .../:key/history?cursor=...`, `PUT .../:key`: admin-only except owner-private `octaConvViews`. Write `{value,expectedVersion}`; 0 creates. History/audit return `nextCursor`. Target writes expose notification outcome separately from persistence.
- Keys: `octaConvViews`, `octaExceptions`, `octaMetricOwners`, `octaStatusBands`, `octaDiagCfg`, `targets`, `clusters`, `capabilities`, `serviceWindows`, `arpd`, `caseMix`, `recipientGroups`, `emailTemplates`. `users` is a read-only list alias.
- `GET /api/octa/users`, `POST /api/octa/users`, `PUT /api/octa/users/:userId`: admin-only. Create `{userId,password,user}`; update `{user,expectedVersion}`. List includes versions. Disable through `user.disabled`. Crossing the admin/non-admin runtime role boundary is refused.
- `GET /api/octa/audit?date=YYYY-MM-DD&limit=50&cursor=...`: admin-only, IST date partitions, append-only conditional writes.
- `POST /api/octa/actions/email`: one message or `{messages:[...]}`. Message requires `unitKey`, one `to`, `subject`, plain-text `body`; optional `cc`, `bcc`, `page` (default pipeline), `filename`, `selection:{kind,filters}`. Raw rows/HTML refused. Recipients must be active authorized staff. Hourly budget counts To/CC/BCC entries.
- `POST /api/octa/actions/export-audit`: `{kind,filename,page,unitKey,filters,rowCount}`. Logs metadata; does not produce/authenticate an artifact. The actual data export route must call `audit` before releasing scoped data.
- `POST /api/octa/actions/followup`: email payload plus required `requestId` (8–64 alphanumeric/underscore/hyphen), optional `slmHeadEmails`. Reuse requestId on retry; duplicate returns 409. Durable pending record precedes transport; failed/uncertain sends do not schedule nudges.
- `GET /api/octa/followups`, `POST /api/octa/actions/followup/:id/close`: owner/admin and current unit scope.
- `GET /api/octa/reports`, `POST /api/octa/reports`, `DELETE /api/octa/reports/:id`: Reports capability, non-doctor. POST optional existing `id` plus `{name,unitKey,shared,definition,schedule?}`. Definition is stored, not executed here. Daily/weekly schedules use IST hour, Sunday=0 weekday, active staff recipients. Delete is an audited conditional tombstone.

## Required release integration

1. Set `ASTER_GOVERNANCE_CONFIG_TABLE_NAME` and `ASTER_AUTH_TABLE_NAME`; no live-table defaults. IAM needs GetItem/Query/PutItem/UpdateItem/TransactWriteItems on approved tables. Existing `pk`/`sk` keys; rate counters use `ttl`. Approve audit retention and reconciliation access.
2. Data lane must enforce `octaProfile` unitKeys, role, doctorName, patientDetail, exportAndEmail and optional pages on **every read/drill/export**. `pages` is additive. Unknown/disabled/corrupt profiles fail closed; established absent-profile runtime admin fallback remains.
3. Inject approved `deps.sendMail`. Default raises `MailUnavailableError`; direct email returns 503 `email_transport_unavailable`. `smtp.ts` contains types/error only: no protocol/credential access. No approved provider wiring exists.
4. Inject `actionData.resolve` to re-query under actor/page/unit/recipient scopes; selection filters are not authority. Default fails closed. Current attachment writer is formula-escaped CSV with internal headers, **not native XLSX**. Native XLSX/PDF generation remains a release gap.
5. Inject `reportRenderer.render` from approved current report data and recipient scope in the report. Default fails closed; no invented metrics/ready links. Wire `handleScheduledEvent` from a trusted scheduled-event Lambda entry, never HTTP input; provision EventBridge after approval. Entrypoints were deliberately not edited.
6. Scheduler revalidates owner/unit/page/recipients, atomically claims an occurrence and audits outcomes. Failed/uncertain occurrences require operator reconciliation, not automatic retries. No reconciliation UI yet.
7. Invoke `seedTestUsers(undefined, secureDeliveryCallback)` only after approval. CLI disabled. Credentials only reach the callback, never return values/stdout/logs. Callback failure requires account recovery; no automatic reset. Tests use memory stores only.
8. UI/data must consume these settings contracts. CarePro identity integration, directory sync, config approval workflow and alert evaluation remain outside this lane. OCTA disable does not revoke runtime sessions for non-OCTA routes. Admin-role changes require a separate authorized identity lifecycle.

## Operating ceilings

Settings/users/report mutations/follow-up close/delete have atomic audit writes. SMTP cannot be atomic with Dynamo: durable attempts expose uncertainty. Direct interactive email retries are not idempotent; clients must not auto-retry ambiguous sends. Partition reads fully paginate with strong consistency; in-memory aggregation suits pilot volumes. Add indexed per-user paging when volume requires it.

## Effective configuration (Slice B, code-only)

`resolveEffectiveConfiguration({actor: OctaPrincipal, unitKey: string, page: string}): Promise<EffectiveConfiguration>` is exported from `platform-routes.ts`. Pass the **restored server principal**, never a client profile. The same resolver backs `GET /api/octa/configuration?unitKey=hitech&page=compliance`. It restores the current OCTA profile and checks role navigation, page ticks and exact unit before reading settings. Denial throws `ConfigurationForbiddenError` (HTTP 403); corrupt persisted envelopes/values fail closed (guarded HTTP 503). Raw settings/history and all writes retain their existing Admin/version/audit boundary.

`EffectiveConfiguration` and `EffectiveValue<T>` are exported from `platform/configuration.ts`. Response:

```ts
{
  unitKey, clusterKey, page,
  targetApproved: false,
  versions: { [settingKey]: number | null },
  targets, statusBands, serviceWindows, capabilities, arpd, owners
}
// Each field in the maps (capabilities too):
{ value: T | null, state: "configured" | "unset",
  approval: "not_recorded", version: number | null, scope: string | null,
  /* numeric quantities also carry the explicit unit */ }
```

- Existing persisted settings have **no business-approval field or approval authority contract**. This adapter does not equate a successful Admin mutation with business sign-off: all entries report `approval: "not_recorded"`, and `targetApproved` remains false. It exposes configured values for integration/review, not permission to evaluate illustrative defaults. A future approved input must reference the exact setting version, not merely enable every target because one field exists. No approval workflow, defaults, business values or new persistence framework were added.
- Targets keep the existing engine fraction convention (0.85 stays 0.85; 85 is invalid, not guessed). Current Settings editor keys are supported: `COMPLIANCE_TARGET`, `ADVISED_NORM_LOW/HIGH`, `T_STALE`, `ESTIMATE_SLA_H`, `TAGGING_SLA_H`, `AVG_REALISATION_L`, `WONPCT_COACH_GAP`; plus the associated `COMPLIANCE_RED/EXCELLENT` boundaries. Unknown keys are not exposed. Additional rule-family targets need explicit unit/page mappings here before consumer enablement.
- Targets are metric-major: `{COMPLIANCE_TARGET: 0.85}` is group-wide; `{COMPLIANCE_TARGET: {group: 0.8, hyderabad: 0.85, hitech: 0.9}}` resolves unit > assigned cluster > group. The numbers here illustrate **shape only**, never runtime defaults. Cluster assignment uses the persisted `clusters` value, otherwise the existing unit directory. Its version is in the vector.
- Windows/capabilities/ARPD are scope-major: `{group: {ct: 7}, hitech: {ct: 10}}`, `{hitech: {pet: false, oppServiceIds: []}}`, `{hitech: {Cardiology: 100000}}`. Inherit **per field**, not entire objects. False, zero and explicitly empty arrays survive. Missing windows stay null, even though seven days is a known business default: no persisted override or approval is invented.
- Status bands preserve existing `{on,watch}` percent-of-target storage and also allow scope-major overrides. Divide by 100 exactly once into `fraction-of-target`, and reject watch > on. Ownership preserves existing flat `capture/advisory/conversion/pipeline` records and scope-major overrides; only name/role/title/email are projected. Owners are references, not authorized mail recipients; existing recipient checks still apply.
- Page projection: Command Center/Settings include all supported targets and owners. Other pages get only their mapped target/owner fields. Windows/capabilities appear on Command Center/Settings/Conversion/Advised/Doctor. ARPD references appear on Command Center/Settings/Conversion/Pipeline/SLM, never Doctor. Doctor gets neither ownership nor unrelated engine thresholds. Raw users, recipient groups, templates, other-unit entries and arbitrary JSON are never returned.
- Missing entries are null (never zero); absent namespaces have null versions. Unknown ARPD departments have no map entry: consumers must interpret a missing lookup as unavailable, not zero. The version vector covers independent strongly consistent namespace reads, **not an atomic cross-namespace snapshot**. Re-resolve on data refresh and compare the entire vector, including clusters; do not cache forever by unit alone.

### Parent integration step / acceptance boundary

In the A-owned data route, call the exported resolver with the restored actor and each selected authorized unit/page; carry its values, explicit units, source scopes and version vector into payload configuration. Do not select one unit's target for pooled scope or divide engine fractions again. Wire windows/capabilities/ARPD into the data calculations separately; configured PET alone is not evidence of a source feed, and an OPP list alone is not a complete verified catalogue.

Keep existing priority evaluation suppressed while `targetApproved !== true`; never merge missing targets with `OCTARules.DEFAULT_CONFIG` in production. Tests exercise real settings PUT→fresh app GET, optimistic conflict/audit, precedence, fraction/band normalization, denial/revocation and corrupt storage. A synthetic existing-evaluator test demonstrates changed persisted threshold → changed outcome; the actual priority function is also invoked with this contract and refuses evaluation. This is **in-memory persistence and synthetic evaluation**, not live DynamoDB durability, wired payload consumption, approved decisions or a completed G10. G10 stays partial until the actual evaluated consumer, approved-version provenance, top-five/action and recovery/audit path are joined.
