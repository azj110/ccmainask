# Talk to your data: Redshift layer, Ask modes and DPDP

Ask lives inside Command Center (the **Ask** button). Everyone signs in to Command Center as usual.

| Mode               | Answers from                                                       | Rules                                                                                                                                                                                     | Who                                                       |
| ------------------ | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| **Command Center** | the dashboard's own routes (same engine, cache, unit scope, audit) | Command Center's rules, shown read-only under **Rules**                                                                                                                                   | every signed-in user                                      |
| **Analyst**        | read-only SQL on `ttd_raw` (rows) and `ttd_rules` (views)          | **the analyst's own rules**: Ask asks for them before the first answer, suggests a starting set, and the analyst can edit them (in the Rules editor or by telling Ask) or delete them all | admins, and users an admin ticks under **Analyst access** |

Each analyst's rules are their own (owner decision 27 Nov 2026); changing them changes nobody else's answers.

No row cap and no small-number masking on analyst queries (owner decision 27 Nov 2026). The only limit is what the model can read at once (about 120,000 characters): a bigger result reaches it as its first rows plus the full row count, so it aggregates or filters.

## Claude connection

Pluggable, decided later by the owner: an Aster organisation key or each user's own key. Today the server reads a key from `ANTHROPIC_API_KEY` or the SSM SecureString named in `ASK_KEY_PARAMETER`; model from `ASK_MODEL` (default `claude-sonnet-5-5`). The key never reaches the browser. No AWS account is needed by any user.

## Two ways in, same data, same rules

|            | Ask panel inside Command Center                       | Claude app with the Command Center connector                                                                    |
| ---------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Paid by    | Aster's Anthropic API key (pay per use)               | each person's own Claude plan (Pro, Max, Team or Enterprise)                                                    |
| Users need | a Command Center login                                | a Command Center login and a paid Claude plan                                                                   |
| Modes      | Command Center; Analyst (if ticked)                   | the same: Command Center tools, `get_rules`, and for ticked analysts `query_data`, `save_rules`, `delete_rules` |
| Rules      | Rules button; the analyst's own rules asked for first | `get_rules`; Claude asks for the analyst's rules before the first query                                         |

Analyst permission and each analyst's rules are shared by both: rules set in Claude show in the Ask panel and the other way round.

### Using a Claude Pro account (connector)

1. In Claude (web or desktop): Settings → Connectors → Add custom connector.
2. Name: Command Center. URL: `https://<command-center-host>/mcp`.
3. Connect, then sign in on the Command Center page with your Command Center user ID and password.
4. Ask in any chat, for example "Using Command Center, how is Hitech's OP to IP this month?" For Analyst mode: "Use Command Center analyst mode: show my rules."

Needs the connector's addresses (`/mcp`, `/oauth/*`, `/.well-known/*`) reachable without the UAT site password (owner decision pending).

### Powering the Ask panel (API key)

1. In console.anthropic.com (Aster's organisation): create an API key; set a monthly spend limit.
2. Store it as an SSM SecureString, e.g. `/aster/ask/anthropic-key`, and set `ASK_KEY_PARAMETER` to that name on the app (and allow the app role `ssm:GetParameter` on it). `ASK_MODEL` optional.
3. Until a key is set, the panel says "Ask is not connected to Claude yet".

## Schemas (all new; nothing existing is changed)

| Schema      | Holds                                                                                                                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ttd_raw`   | from `care.*`: OPD visits, prescriptions, admissions; from `octa.*`: leads, every activity event, calls, note authors, lost reasons, call-backs, staff by day. UHID and ticket id included. |
| `ttd_rules` | views with the suggested starting rules: `funnel_unit_month`, `advice_outcome`, `lead_work`, `staff_activity_day`, `staff_login`, `data_status`, `catalog`                                  |

Reader `ttd_reader` (IAM, no password, 120-second statement limit) reads both schemas and nothing else. Analyst SQL is SELECT-only, one statement, and cannot name `care`, `octa`, `public` or system tables.

## Run order (each step needs the owner's go-ahead)

1. Manual snapshot: `aws redshift create-cluster-snapshot --cluster-identifier arete1 --snapshot-identifier pre-ttd-schema-YYYY-MM-DD`.
2. `01-create.sql`, `02-refresh.sql` (first full build), `03-rules.sql`, `04-access.sql`.
3. Check `SELECT DISTINCT unit FROM ttd_raw.lead WHERE unit LIKE 'Unmapped%'`; add OCTA unit spellings to `dim_unit`; re-run `02-refresh.sql`.
4. Schedule `02-refresh.sql` daily after the OCTA D-1 load (05:30 IST).
5. App settings: `TTD_CLUSTER_ID=arete1`, `TTD_DATABASE=<db>`, and the app role allowed `redshift-data:*Statement*` and `redshift:GetClusterCredentials` for `ttd_reader` only.

Undo: `99-undo.sql` drops both schemas and the reader. The snapshot from step 1 restores anything else.

## DPDP (policy for now, owner decision 27 Nov 2026)

**Hidden:** patient name, phone, age and address. They are never copied into `ttd_raw`, so neither mode can show them.

Also left out because they routinely contain names and phone numbers: OCTA notes text, call-back titles and descriptions, activity free text, call recordings. Lost and call-back reasons seen fewer than 20 times become "Other" for the same reason.

**Shown:** UHID, ticket id, dates, unit, department, doctor and staff names, payor class, amounts.

Supporting controls:

- Only signed-in Command Center users.
- Analyst mode only by permission.
- Read-only database user.
- Audit log of every Ask: user, role, mode, tools and SQL; not the question text.
- Nightly rebuild from source, so corrections and erasures at source arrive within a day.

For CARE's DPO to confirm before wider rollout:

- the lawful basis or notice for analytics use;
- a processing agreement with the AI provider;
- the breach runbook (72-hour intimation);
- the retention period.
