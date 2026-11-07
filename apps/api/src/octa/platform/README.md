# OCTA platform integration handoff

Separate OCTA profiles; runtime principal schema unchanged. No live credentials, emails, accounts, schedules or AWS resources were created, and no message has been delivered through a real mail server.

## Endpoints

Existing session restoration and Origin + `x-aster-csrf` mutation guard apply throughout.

- `GET /api/octa/me`: profile, navigation, landing, authorized units/clusters.
- `GET /api/octa/recipients?unitKey=...&q=...`: staff picker. Scoped active staff, optional case-insensitive name or role search; null emails identify missing addresses. Doctor-only accounts excluded.
- `GET /api/octa/settings/:key`, `GET .../:key/history?cursor=...`, `PUT .../:key`: admin-only except owner-private `octaConvViews`. Write `{value,expectedVersion}`; 0 creates. History/audit return `nextCursor`. Target writes expose notification outcome separately from persistence.
- Keys: `octaConvViews`, `octaExceptions`, `octaMetricOwners`, `octaStatusBands`, `octaDiagCfg`, `targets`, `clusters`, `capabilities`, `serviceWindows`, `arpd`, `caseMix`, `recipientGroups`, `emailTemplates`, `slmRouting`. `users` is a read-only list alias.
- `GET /api/octa/users`, `POST /api/octa/users`, `PUT /api/octa/users/:userId`: admin-only. Create `{userId,password,user}`; update `{user,expectedVersion}`. List includes versions. Disable through `user.disabled`. Crossing the admin/non-admin runtime role boundary is refused.
- `GET /api/octa/audit?date=YYYY-MM-DD&limit=50&cursor=...`: admin-only, IST date partitions, append-only conditional writes.
- `POST /api/octa/actions/compose`: draft only, never sends or returns rows. See the composer contract below.
- `POST /api/octa/actions/email`: one message or `{messages:[...]}`. Message requires `unitKey`, exactly one of `to` (one address) or `toUserId`, `subject`, plain-text `body`; optional `cc`, `bcc`, `page` (default pipeline), `filename`, `selection:{kind,filters}`. Raw rows/HTML refused. Recipients must be active authorized staff. Any `toUserId` without an address returns 422 `{error:"recipient_missing",missing:[{userId,name,reason}]}` and nothing is sent. All attachments are built before any send. Each result status is `sent`, `failed` (definitely not sent) or `uncertain` (never resend automatically). Hourly budget counts To/CC/BCC entries.
- `POST /api/octa/actions/export`: `{format:"xlsx"|"pdf"|"csv",kind,unitKey|unitKeys,from,to,payor,casemix,base,doctor?,department?,ageSubset?,challenge?,reasonGroup?,procedure?,patientDetail?,customSource?,columns?}`. Kinds: `pipeline`, `olderOpen`, `lost`, `recon`, `neverCalled`, `calls`, `converted`, `opp`, `conversion`, `flash`, `mom`, `opportunity`, `custom`. PDF is custom only (spec H); csv is the three original kinds. `challenge` applies to `pipeline` and `olderOpen`, `reasonGroup` (a lost-reason chart segment label) to `lost`, `procedure` to `opp` (unavailable until its source is validated); elsewhere they return 400 rather than a broader file. xlsx/pdf default to unmasked rows for the role. Rows come only from a server re-query; attempt and release are audited before bytes. A failure returns `{error,reason?}`.
- `POST /api/octa/actions/followup`: email payload plus required `requestId` (8-64 alphanumeric/underscore/hyphen), optional `slmHeadEmails`. Keep the same requestId on retry: a replay returns 409 with the recorded `id` and `deliveryStatus` and never resends. Create a new one only after a definite `failed` and a fresh user press. Durable pending record precedes transport; failed/uncertain sends do not schedule nudges. A build failure records nothing, so the requestId stays usable. Definite transport failure returns 503 `email_transport_unavailable`; uncertain returns 502.
- `GET /api/octa/followups`, `POST /api/octa/actions/followup/:id/close`: owner/admin and current unit scope.
- `GET /api/octa/reports`, `POST /api/octa/reports`, `DELETE /api/octa/reports/:id`: Reports capability, non-doctor. POST optional existing `id` plus `{name,unitKey,shared,definition,schedule?}`. A scheduled definition must be `{dataset,filters?,columns?}` (400 `invalid_report_definition` otherwise); without saved `from`/`to` each run uses month to date. Daily/weekly schedules use IST hour, Sunday=0 weekday, active staff recipients. Delete is an audited conditional tombstone.

## Required release integration

1. Set `ASTER_GOVERNANCE_CONFIG_TABLE_NAME` and `ASTER_AUTH_TABLE_NAME`; no live-table defaults. IAM needs GetItem/Query/PutItem/UpdateItem/TransactWriteItems on approved tables. Existing `pk`/`sk` keys; rate counters use `ttl`. Approve audit retention and reconciliation access.
2. Data lane must enforce `octaProfile` unitKeys, role, doctorName, patientDetail, exportAndEmail and optional pages on **every read/drill/export**. `pages` is additive. Unknown/disabled/corrupt profiles fail closed; established absent-profile runtime admin fallback remains.
3. Mail: see Mail setup below. `deps.sendMail` defaults to the SMTP transport inside Lambda and refuses (503 `email_transport_unavailable`) without SSM or network access anywhere else. Tests inject a fake.
4. `actionData.resolve` defaults to a re-query under sender, recipient, page and unit scope; selection filters only narrow. Attachments are native XLSX. Patient name, payor, estimate and activity columns appear once `drill.ts` returns them; until then the file says partial and omits unmapped fields.
5. `reportRenderer.render` defaults to a re-query of the saved scope under the owner and every recipient. Flash, month-on-month and opportunity fail closed with an explanation until `payload.ts` populates `reports.flashHeaders`/`reports.flash`, `reports.momHeaders`/`reports.momData` and `opp.leakHeaders`/`opp.leak`, as string headers and primitive rows. Run `scheduled-entry.ts` from EventBridge, never HTTP.
6. Scheduler revalidates owner/unit/page/recipients, atomically claims an occurrence and audits outcomes. Failed/uncertain occurrences notify an active owner without data, are never retried automatically and need operator reconciliation. No reconciliation UI yet.
7. Invoke `seedTestUsers(undefined, secureDeliveryCallback)` only after approval. CLI disabled. Credentials only reach the callback, never return values/stdout/logs. Callback failure requires account recovery; no automatic reset. Tests use memory stores only.
8. UI/data must consume these settings contracts. CarePro identity integration, directory sync, config approval workflow and alert evaluation remain outside this lane. OCTA disable does not revoke runtime sessions for non-OCTA routes. Admin-role changes require a separate authorized identity lifecycle.

## Composer contract

`POST /api/octa/actions/compose` with `{action,unitKey,page,selection?:{kind,filters},recipientUserIds?,departments?,metric?}`. Actions: `sendLeads`, `alertDepartment`, `alertCoordinator`, `rowEmail`, `followup`, `workNow`, `lostList`, `reconList`, `hco`, `metricOwner`. Filters: `from,to,payor,casemix,base,doctor,department,ageSubset,challenge,reasonGroup,procedure,ownItems,uhids,columns`; unknown keys are refused, and the narrowing filters are refused on a list they cannot narrow, as on export.

Returns `{action,from,sender,template:{source},blocked,missing:[{name,reason}],messages:[{recipient,rowCount,endpoint,send}],draft,summary,attachment}`. Show `from` as the identity and `missing` by name. While `blocked` is true do not offer send. Let the user edit each `send.subject`/`send.body`, then POST `send` unchanged to `endpoint`, one recipient per request. `requestId` is in `send` for follow-up actions: keep it for the life of the draft. For list actions `messages` is empty: pick To from `/recipients`, add `toUserId` to `draft`, POST to `/api/octa/actions/email`.

Patient-list popups: Email stays hidden on an SLM-narrowed list (earlier decision): rows reach an SLM only through the Settings mapping, so a list filtered by SLM name is never attached to mail. Download is still offered. Ticks narrow Email and Download alike, sent as `uhids` or, after Select All, `exceptUhids`; audit records a count, never a UHID.

## SLM routing

Settings key `slmRouting` (admin, versioned, audited): `{"<unitKey>":{"<department>":"<slm email>"}}`, supplied by Purnika. Department keys must match the raw captured value exactly. Follow-up, Work now, department alerts and nudges use only this mapping; display names and source SLM names are never used to route. An unmapped department, or a mapped address that is not active unit staff, is named in `missing` and blocks the draft. At send, `ownItems` narrows rows to the To recipient's mapped departments, and any unmapped department in the selection returns 422 `recipient_missing` with nothing sent. A follow-up carrying rows must set `ownItems`. A nudge whose department is no longer mapped is not sent, and the audit outcome names it. The mapping is not yet supplied, so these actions stay blocked until it is entered.

## Email templates

**DRAFT, pending owner review:** the follow-up and nudge wording below is not final. Edit it through Settings key `emailTemplates`, entries `followup` and `nudge` (`{subject,body}`). The nudge entry serves both 2-day and 4-day. Tokens hold no patient identifier. A nudge never reuses the request's free-text subject.

- Follow-up subject: `Follow-up requested: {unit} {department}`. Body: `{sender} has asked you to follow up on {count} leads in {unit} {department}. Please review them in the Command Center: {link}`
- Nudge subject: `Reminder ({days} days): follow-up pending for {unit} {department}`. Body: `A follow-up requested on {date} by {sender} is still open for {count} leads. Please review them in the Command Center: {link}`

`{link}` is `ALLOWED_ORIGIN` (`deps.appUrl`), which the scheduled Lambda must also set.

## Mail setup (outside code)

1. Create SSM SecureString `/aster/stage1/nonclinical/rest/smtp` (`SMTP_PARAMETER_NAME` in `smtp.ts`) in ap-south-1: `{"host":"smtp.gmail.com","port":465,"user":"insights@aretehealth.tech","password":"<app password>"}`. Port 465 only.
2. Workspace: the mailbox must exist and be allowed to authenticate over SMTP (an app password needs 2-Step Verification on that account).
3. IAM for each Lambda role that sends: `ssm:GetParameter` on that parameter, `kms:Decrypt` on its key.
4. Outbound TCP 465 from those Lambdas.

Absent or malformed parameter, or a refused login, returns the existing 503. Credentials are cached after success and reloaded after a refused login. Logs carry a reason code only. The interactive REST Lambda has 15 seconds, so send about five messages per request.

## Scheduled work (outside code)

- Lambda: same artifact, handler `apps/api/dist/octa/platform/scheduled-entry.scheduledHandler`, nodejs24.x, 256 MB, 300 s timeout, `ASTER_GOVERNANCE_CONFIG_TABLE_NAME` set. Role: Query/GetItem/PutItem/TransactWriteItems on that table, the SMTP parameter above, and the Redshift parameter `/aster/stage1/nonclinical/rest/redshift`.
- EventBridge rule: `rate(1 hour)`, target that function, input left as the default event, async `MaximumRetryAttempts` 0. Grant invoke to that rule only.
- Reports go out at or after their IST hour; nudges at 2 days and the SLM Head copy at 4. Occurrence claims make a rerun safe. Work that does not fit in one run stays due for the next one.
- Alerts (D-38, `alerts.ts`) compare a closed Monday to Sunday week with the 12 before it (at least 10 usable), in either direction, once that Sunday is final (06:00 IST Monday, per `data/freshness.ts`). Advised to IP is judged 4 weeks later, because a young cohort has not finished admitting. Each week is read once, for all units, and kept under `OCTA#ALERTS` / `WEEK#<sunday>`; the verdict and its plain reason are kept under `EVAL#<sunday>#<unit>#<rule>` and audited as `alert.evaluated`. An Admin tunes the range through the `movement` key of `octaExceptions`: `sensitivity` 3, `minMovePoints` 3, `lookbackWeeks` 12 (floor 12), `minHistoryWeeks` 10 (usable weeks needed, floor 8), `minBase` 30, `minBaseShare` 0.5, `settlingWeeks` 4, `admissionMaturityWeeks` 4. A saved rule's `dir` and `thr` are ignored.

- The server stamps the moment automatic emails come on. Anything due before it is skipped, not sent, and audited as `scheduler.skipped`; see `docs/decisions/2026-11-07-owner-decisions.md`.
- Typed email addresses need an approved domain (setting `typedEmailDomains`), checked at compose and send; see the same decision.
- Settings' alert Test button reads `GET /api/octa/alerts/preview?rule=compliance|ipadvised|advip`: Admin only, sends nothing, stores no verdict. It reads the weeks it holds and, since scheduled reads stop while emails are off, fills those it lacks while time allows, into the same `WEEK#` aggregate rows; the answer says how many of the weeks it holds.
- A saved Conversion view can be shared with its unit (D-41): `/api/octa/shared-conv-views`, column choices only, under `OCTA#CONVVIEWS#<unitKey>`. Its owner or an Admin changes it; the unit's people read it.
- Automatic emails are off until an Admin saves Settings > Automatic emails on (setting `automaticEmails`, audited as `settings.update`). While off a run claims nothing and returns `switchedOff: true`, so reports and reminders stay due, and a target change audits `email.target_change_held` and is never sent later (owner decision: not queued, so Admin saves the launch targets before switch-on with no notice). When switched on, whatever is due goes on the next run. Emails from a button always wait for Send.

## Operating ceilings

Settings/users/report mutations/follow-up close/delete have atomic audit writes. SMTP cannot be atomic with Dynamo: durable attempts expose uncertainty. Direct interactive email retries are not idempotent; clients must not auto-retry `uncertain` results. Partition reads fully paginate with strong consistency; in-memory aggregation suits pilot volumes. Add indexed per-user paging when volume requires it.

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
- Windows/capabilities/ARPD are scope-major: `{group: {ct: 7}, hitech: {ct: 10}}`, `{hitech: {pet: false, oppServiceIds: []}}`, `{hitech: {Cardiology: 100000}}`. Inherit **per field**, not entire objects. False, zero and explicitly empty arrays survive. A missing window reads as the seven-day default in the figures and their lists (saved-inputs.ts): no persisted override or approval is invented, and the figure's source says default.
- Status bands preserve existing `{on,watch}` percent-of-target storage and also allow scope-major overrides. Divide by 100 exactly once into `fraction-of-target`, and reject watch > on. Ownership preserves existing flat `capture/advisory/conversion/pipeline` records and scope-major overrides; only name/role/title/email are projected. Owners are references, not authorized mail recipients; existing recipient checks still apply.
- Page projection: Command Center/Settings include all supported targets and owners. Other pages get only their mapped target/owner fields. Windows/capabilities appear on Command Center/Settings/Conversion/Advised/Doctor. ARPD references appear on Command Center/Settings/Conversion/Pipeline/SLM, never Doctor. Doctor gets neither ownership nor unrelated engine thresholds. Raw users, recipient groups, templates, other-unit entries and arbitrary JSON are never returned.
- Missing entries are null (never zero); absent namespaces have null versions. Unknown ARPD departments have no map entry: consumers must interpret a missing lookup as unavailable, not zero. The version vector covers independent strongly consistent namespace reads, **not an atomic cross-namespace snapshot**. Re-resolve on data refresh and compare the entire vector, including clusters; do not cache forever by unit alone.

### Parent integration step / acceptance boundary

In the A-owned data route, call the exported resolver with the restored actor and each selected authorized unit/page; carry its values, explicit units, source scopes and version vector into payload configuration. Do not select one unit's target for pooled scope or divide engine fractions again. Wire windows/capabilities/ARPD into the data calculations separately; configured PET alone is not evidence of a source feed, and an OPP list alone is not a complete verified catalogue.

Keep existing priority evaluation suppressed while `targetApproved !== true`; never merge missing targets with `OCTARules.DEFAULT_CONFIG` in production. Tests exercise real settings PUT→fresh app GET, optimistic conflict/audit, precedence, fraction/band normalization, denial/revocation and corrupt storage. A synthetic existing-evaluator test demonstrates changed persisted threshold → changed outcome; the actual priority function is also invoked with this contract and refuses evaluation. This is **in-memory persistence and synthetic evaluation**, not live DynamoDB durability, wired payload consumption, approved decisions or a completed G10. G10 stays partial until the actual evaluated consumer, approved-version provenance, top-five/action and recovery/audit path are joined.
