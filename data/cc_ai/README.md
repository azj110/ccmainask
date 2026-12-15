# cc_ai: the Claude connector's view of the data

Read-only views over `care.*` and `octa.*`, with Command Center's own rules applied. The views are generated from ccmain's `units.ts` and `cohort.ts`, so they follow every update ccmainask takes from ccmain. Nothing existing in Redshift is created, altered or refreshed. ccmain is read-only for this work (owner, 3 Dec 2026).

| View                                                          | From                         | Notes                                                                                                                                |
| ------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `unit_map`                                                    | ccmain `units.ts`            | 11 units, how each source spells them; COPC rolls into Banjara for conversion (`conversion_unit_key`)                                |
| `company_type` (materialised, auto refresh)                   | `care.master`                | company name → billing type, as ccmain's `COMPANY_TYPE`                                                                              |
| `opd_visit`                                                   | `care.opvisit`               | consults with specialty, doctor, consult type, scheme-aware `payor_type`, `payor_group` CTI / Non-CTI                                |
| `admission`                                                   | `care.admission_report`      | `is_er` (has an ER number), `has_er_number`, `is_dialysis`, `is_opp`, payor from the company's billing type                          |
| `advice`                                                      | `care.opd_captured_ultimate` | advice, SLM, outcome (Converted / Lost / Not counted / Open; no lead ages out), lost reason, estimate, service flags; `is_duplicate` |
| `billing`                                                     | `care.master`                | bill lines with payor, amounts, doctors; patient details left out                                                                    |
| `emr_advice`                                                  | `care.emr`                   | advice flags only, no clinical free text                                                                                             |
| `octa_ticket`, `octa_activity`, `octa_call`, `octa_staff_day` | `octa.*`                     | ticket stage/status, events, calls, staff by day; free-text notes and event detail left out                                          |
| `data_status`                                                 | all                          | latest date in each source                                                                                                           |

**CARE Hospitals only:** every view is limited to CARE's 11 units (the `unit_map` from ccmain). OCTA tickets are kept when their unit is a CARE unit, or the unit is blank (Hitech) and the patient is in CARE's advice data. Activity and calls follow those tickets, and staff rows follow CARE locations. The reader cannot read any other schema (`med`, `medanta`, `paras`, `sharda`, `star`, `aster`, `public`) and has no SELECT on any `care` or `octa` table. Checked 3 Dec 2026: 491,542 CARE tickets, 21 non-CARE left out.

**DPDP:** UHID is shown (owner, 3 Dec 2026). Patient name, phone, email, age, date of birth, address and clinical free text are never selected.

## Parity checked against Command Center (read-only, 3 Dec 2026)

| Check                                                                                                         | cc_ai  | Command Center / Power BI    |
| ------------------------------------------------------------------------------------------------------------- | ------ | ---------------------------- |
| Hitech City, Mar 2026, OPD visits                                                                             | 10,127 | 10,127                       |
| Hitech City, Mar 2026, admissions excl. OPP and dialysis                                                      | 1,408  | 1,408                        |
| Hitech City, Mar 2026, advised (`is_duplicate=0`)                                                             | 1,110  | 1,110                        |
| Oct 2026 CTI consults: Hitech 8,676; Banjara + COPC 16,743; Malakpet 2,430; Musheerabad 2,373; Nampally 4,415 | same   | the 2 Dec Hyderabad analysis |

Known gap: about 62,000 OCTA tickets (Hitech's) have a blank `unit` in `octa.ticket`, so `octa_ticket.unit_key` is empty for them; use `advice` for unit-level lead counts.

## Run order (each step needs the owner's go-ahead)

1. `npx tsx data/cc_ai/build-sql.ts` (regenerates `01-views.sql` after any ccmain update)
2. As the cluster admin: `01-views.sql`, then `02-access.sql` (the reader signs in through IAM, no password)
3. WLM queue for `cc_ai_readers` in the cluster parameter group
4. Undo: `99-undo.sql`

## Keeping each person's Claude usage low (token budget)

Each user pays with their own Claude plan, so the connector is built to send Claude as little as possible:

- **Answers are computed on the server.** Fixed tools (`op_to_ip`, `cti_admissions`, `pipeline`, `doctor_impact`, `volume_trend`, `get_kpis`) return a small table of finished numbers, not rows.
- **`query_data` returns compact results.** It returns CSV, not JSON: column names once, numbers rounded. It shows the first 200 rows plus the total count, and tells Claude to aggregate in SQL rather than read rows. Asking for more is an explicit choice.
- **Context is loaded on demand.** The server instructions are a few lines. The rulebook is split into topics, and `get_context(topic)` returns only the topic asked for.
- **Tool descriptions are short.** The view catalogue is a single short tool result, not part of every request.
- **Memory recall is ranked and capped.** `recall` returns the five most relevant notes, not the whole memory.
- **Repeated questions are cheap.** Results are cached under the SQL and the data load, so a repeat costs no Redshift time. It still costs the tokens of the answer, but that answer is already small.
- **Users are encouraged to:** start a new chat per topic, and ask for totals and trends before patient lists.

## The connector (apps/api/src/talk)

Tools every signed-in user gets in Claude:

| Tool                                                                                                                           | What it does                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_context(topic)`                                                                                                           | Command Center's rules and definitions from ccmain's code, one topic at a time: start, units, payor, conversion, leads, kpis, data; `team` lists the latest team notes |
| `recall(question)`                                                                                                             | the 5 best matches from team notes, the user's own notes and earlier worked queries                                                                                    |
| `remember(text, topic, scope)`                                                                                                 | saves a note: `me` is personal; `team` is proposed and shared only after an admin approves it (an admin's own team note is approved as saved)                          |
| `review_notes(action, id)`                                                                                                     | admins only (listed only for them): list pending team notes, approve or reject one                                                                                     |
| `forget(id)`                                                                                                                   | deletes a note its author saved                                                                                                                                        |
| `query_data(question, sql)`                                                                                                    | one SELECT on cc_ai, compact CSV, 200 rows by default, cached for the day; the question and SQL are logged for `recall`                                                |
| `kpi_summary`, `op_to_ip`, `volume_trend`, `pipeline`, `doctor_impact`, `doctor_trend`, `specialty_compare`, `slm_performance` | fixed analyses on the D-1 tables, using only Command Center's measures (headline OP to IP, lead outcomes, care.doc labels)                                             |
| `get_kpis`, `compare_units`, `my_units`, `define`, `get_rules`                                                                 | the dashboard's own figures, as before                                                                                                                                 |

Memory lives in the copy's platform config table (`OCTA#MEMORY`), so no new table is needed.

## Deploying the connector copy (owner runs; nothing here deploys)

1. Redshift: `01-views.sql`, `02-access.sql`, the WLM queue (above).
2. Build and upload the release ZIP as for any own-UAT copy.
3. `cdk deploy --app "tsx src/own-uat-app.ts" -c suffix=ask ... -c connectorCluster=<cluster id> -c connectorDatabase=<db>`. Connector mode:
   - the MCP, OAuth and `/.well-known/oauth-*` paths skip the site password;
   - `/.well-known/*` at the host root reaches stage `uat`;
   - the API reads cc_ai as `cc_ai_reader` through IAM;
   - `ASTER_SHARED_TABLES_READ_ONLY=1` and no list-leads schedule, so the copy never rebuilds ccmain's `care.*` tables.
4. Each person adds a custom connector in Claude with `https://<SiteUrl host>/uat/mcp` and signs in with their Command Center user ID.

## D-1 daily tables (4 Dec 2026)

The connector answers on yesterday's data (owner, 3 Dec 2026), so the heavy work is done once a morning:

- `03-daily.sql` creates `cc_ai.refresh_daily()`, run with its owner's rights, which rebuilds each table as `<name>_next` and swaps it in. It writes only in `cc_ai`. The tables are:
  - `opd_visit`, `admission` and `advice`, from the source views `v_*`, with ccmain's own flags: `is_captured` (capture-keys.ts), `headline_eligible` (cohort.ts `VISIT_ELIGIBLE` and `headlineCtes`), `er_only` and `attribution_unknown`, and the care.doc `doctor_label` / `department_label`;
  - `doctor_month` and `specialty_month`: per doctor label or department label and month, consults, headline billed, admissions, headline admitted and OCTA advice outcomes;
  - `slm_month`: ccmain's lead outcomes per SLM and month;
  - `refresh_log`: the dates the data runs to.
- `cc_ai_refresher` may only run that procedure. The connector stack starts it daily at 09:45 IST (EventBridge `CcAiDailyRefresh` → warm Lambda job `cc-ai-refresh`). A full run takes about 2 minutes.
- Speed, measured as `cc_ai_reader` once Redshift has compiled a query shape: every connector tool answers in under 2 s. The first run of a new shape can take 5–15 s, and anything over ~17 s answers with a `get_result` ticket.

## Per-user context

`get_context(start)` adds an "About you" part for the signed-in user: name, their profile (`update_profile`: role, focus units, interests, answer style), their 5 latest personal notes and their 5 latest questions. Team notes and the query log stay shared.

## Hashed UHIDs, parity and a slim copy (4 Dec 2026)

- **Hashed UHIDs for non-analysts.** `cc_ai_m` holds the same objects as `cc_ai` with every UHID replaced by a salted hash (the same patient always gets the same code). Line-level billing is left out. The salt is in `cc_ai_secret`, which no reader can see. `refresh_daily()` rebuilds `cc_ai_m` after each swap. Admins, and users ticked under Analyst access, read `cc_ai` as `cc_ai_reader`; everyone else reads `cc_ai_m` as `cc_ai_reader_m`.
- **Compliance as the dashboard counts it.** `opd_visit.is_captured` marks billed visits with an OCTA capture on location + UHID + date + doctor (the department is not compared since 5 Dec). The keys come from ccmain's own `capture-keys.ts`. `kpi_summary` uses this.
- **Nightly parity.** At 10:30 IST the warm Lambda runs `cc-ai-parity` (`talk/parity.ts`). It compares last month's OPD billed, captured, advised, admissions and the headline OP to IP's billed and admitted per unit against Command Center's own engine, and checks the refresh ran today. Any gap logs `cc_ai_parity_mismatch`, which raises the `CcAiParityAlarm` CloudWatch alarm on the `ConnectorAlerts` SNS topic. Add `-c alertEmail=<address>` to the deploy to receive it by email.
- **Slim copy.** In connector mode the stack keeps only the daily refresh and the parity check. It runs no dashboard warm-ups, scheduled reports, WhatsApp ticks or deploy warm-up, so it can't send anything ccmain already sends.

## Only Command Center's rules (3 Dec 2026)

Owner decision: every business rule in the connector comes from ccmain; the connector has none of its own. Payor (`VISIT_PAYOR`, `COMPANY_TYPE`, `BILL_PAYOR`), capture keys, lead outcomes, the pipeline cohort, the headline OP to IP and the care.doc labels are imported from ccmain's code, and the definitions quote ccmain's code and metric spec. The connector's own design choices stay: hashed UHIDs for non-analysts, CARE-only filtering by ccmain's unit map, D-1 tables, and admin approval for team notes.

## Brought to ccmain v62 (15 Dec 2026)

The definitions, rulebook and analyst text follow ccmain `a57d1da`, and so do three figures:

- `advice.counts_in_pipeline` is ccmain's `pipelineLead`. Before 1 Dec 2026 it still used the older Pipeline-page doctor rule, which left out open leads the dashboard counts.
- `opd_visit.counts_as_billed` (new) is ccmain's `countedDoctor`: from 1 Dec 2026 a doctor the doctor master lists without a department is not in OPD billed. Every OPD billed figure sums it. The headline OP to IP has no doctor rule, as in ccmain's engine.
- Admissions and billing stop at yesterday (ccmain `d1.ts`).

Apply `04-ccmain-v62.sql` in Redshift **before** deploying the connector: the new code reads `counts_as_billed`. Take a snapshot first. Undo: `04-ccmain-v62.undo.sql`, after going back to the earlier connector release.
