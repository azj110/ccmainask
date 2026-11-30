# Phase 2 API contract (triggers, firing log, alerts)

All under `/api/octa/whatsapp`. Admin routes sit behind the phase 1 admin gate (admin + Settings);
`/me/...` routes are for any signed-in user and only ever show their own scope. Mutations need the
platform's CSRF header. Bodies are validated with `apps/api/src/octa/whatsapp/triggers/schema.ts`.
Errors: `400 {error:"invalid", message, fields:{path: plain message}}`, `403`, `404 {error:"not_found"}`,
`409 {error:"version_conflict"}`. Every write is audited in the same transaction.

## Triggers (lane trg-lifecycle)

| Method & path                                                       | Body → answer                                                                                                                                                                                                              |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /triggers?status=`                                             | → `{triggers: TriggerSummary[]}` — id, name, version, status, priority, whenSummary, level, lastFiredAt, fires7d, messages7d, updatedAt, updatedBy                                                                         |
| `POST /triggers`                                                    | `TriggerBody` → `201 {trigger: TriggerView, version}` (draft)                                                                                                                                                              |
| `GET /triggers/:id`                                                 | → `TriggerView` = `{id, current: TriggerVersion, live: TriggerVersion \| null, versions: VersionSummary[], trail: TrailEntry[], can: {edit, submit, decide, activate, pause, resume, retire, newVersion, test, backtest}}` |
| `PUT /triggers/:id`                                                 | `{body: TriggerBody, expectedVersion}` → `TriggerView` (maker, draft or rejected only)                                                                                                                                     |
| `POST /triggers/:id/submit`                                         | `{expectedVersion}` → `TriggerView` (maker only)                                                                                                                                                                           |
| `POST /triggers/:id/approve`                                        | `{expectedVersion, comment?}` → `TriggerView` (a different admin) — status `approved`                                                                                                                                      |
| `POST /triggers/:id/reject`                                         | `{expectedVersion, comment}` → `TriggerView`                                                                                                                                                                               |
| `POST /triggers/:id/activate` \| `/pause` \| `/resume` \| `/retire` | `{expectedVersion}` → `TriggerView`                                                                                                                                                                                        |
| `POST /triggers/:id/versions`                                       | `{expectedVersion}` → new draft version copied from the live one                                                                                                                                                           |
| `POST /triggers/:id/test`                                           | `{}` → `{run: RunResult, sent: {messages, alerts, held}}` — evaluates now, sends **only to the caller**                                                                                                                    |
| `POST /triggers/:id/backtest`                                       | `{days: 7..90}` → `202 {jobId}`; `GET /backtests/:jobId` → `{status: "running"\|"done"\|"failed", progress: 0..1, result?: BacktestResult}`                                                                                |
| `POST /triggers/validate`                                           | `TriggerBody` → `{ok, fields, summary: string[]}` — plain-English sentences of the trigger for the builder                                                                                                                 |

## Builder helpers (lane trg-engine)

| Method & path                       | Answer                                                                                                                                                                                                   |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /trigger-options`              | `{kpis: [{key, label, forms, levels: Level[]}], levels, periods, compares, operators, specialtyGroups, roles, fieldSources}` — the builder offers only KPI × level pairs the engine can compute honestly |
| `GET /trigger-scopes?level=&units=` | `{scopes: [{key, label, unitKey?}]}` — units, clusters, departments (from data), doctors (mapped ones)                                                                                                   |
| `GET /data-refresh`                 | `{lastRefreshAt, stamp}`                                                                                                                                                                                 |

## Settings, firing log (lane trg-actions)

| Method & path                                     | Body → answer                                                                                           |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `GET /trigger-groups` / `PUT /trigger-groups`     | `{value: {groups: [{id, name, users: userId[]}]}, expectedVersion}` — WhatsApp groups of users          |
| `GET /trigger-limits` / `PUT /trigger-limits`     | `{value: {quietFrom, quietTo, dailyCap, digestAt}, expectedVersion}`                                    |
| `GET /trigger-runs?from=&to=&triggerId=&verdict=` | `{runs: [{runId, at, triggerId, name, version, cause, fired, notChecked, messages, held}]}` (≤ 31 days) |
| `GET /trigger-runs/:runId`                        | `{run: RunResult, messages: [{userId, name, channel, status, deliveryId?, heldReason?}]}`               |

## In-app alerts (lane trg-alerts)

| Method & path                     | Body → answer                                                                  |
| --------------------------------- | ------------------------------------------------------------------------------ |
| `GET /me/alerts?status=&unit=`    | `{alerts: AlertRecord[]}` — only units the caller can see; newest first, ≤ 200 |
| `POST /me/alerts/:id/acknowledge` | `{reason}` (1–300 chars, one line) → `AlertRecord`                             |
| `POST /me/alerts/:id/resolve`     | `{note?}` → `AlertRecord`                                                      |
| `GET /me/alerts/count`            | `{open}` — for the badge                                                       |
