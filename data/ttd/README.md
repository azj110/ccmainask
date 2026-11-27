# Talk to your data: Redshift layer and DPDP controls

Two ways to ask, both inside Command Center (the **Ask** panel), both as the signed-in user:

| Mode               | Answers from                                                  | Rules                                                                                                                                       | Who                                         |
| ------------------ | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| **Command Center** | the dashboard's own routes (same engine, cache, scope, audit) | Command Center rules (Power BI parity)                                                                                                      | every signed-in leader                      |
| **Analysis**       | `ttd_rules` views in Redshift, read-only SQL                  | analysis rules R1–R7: HIS-checked 90-day conversion, ER 45 days, in-hospital advice separate, Banjara + COPC, payor at visit, no exclusions | roles with `ask.analysis` (admin / analyst) |

The same question can give two different numbers in the two modes; each answer says which rules it used.

## Schemas (all new; nothing existing is changed)

| Schema       | Holds                                                                                                                                                                            | Who can read                         |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `ttd_secure` | the key salt (one row)                                                                                                                                                           | build role only                      |
| `ttd_raw`    | de-identified rows from `care.*` (OPD visits, prescriptions, admissions) and `octa.*` (leads, every activity event, calls, note authors, lost reasons, call-backs, staff by day) | build role only                      |
| `ttd_rules`  | views: `funnel_unit_month`, `advice_outcome`, `lead_work`, `staff_activity_day`, `staff_login`, `data_status`, `catalog`                                                         | `ttd_reader` (the Ask analysis mode) |

## Run order (each step needs the owner's go-ahead)

1. Manual snapshot: `aws redshift create-cluster-snapshot --cluster-identifier arete1 --snapshot-identifier pre-ttd-schema-YYYY-MM-DD`.
2. `01-create.sql`, then set the salt once: generate 64 random hex characters, store in SSM `/aster/ttd/key-salt` (SecureString), `INSERT INTO ttd_secure.salt VALUES ('<salt>')`.
3. `02-refresh.sql` (first full build), `03-rules.sql`, `04-access.sql`.
4. Check: `SELECT DISTINCT unit FROM ttd_raw.lead WHERE unit LIKE 'Unmapped%'` and add OCTA unit spellings to `dim_unit`, re-run step 3's refresh.
5. Schedule `02-refresh.sql` daily after the OCTA D-1 load (05:30 IST).

Undo: `99-undo.sql` drops the three schemas and the reader. Snapshot from step 1 restores anything else.

## DPDP Act 2023 / DPDP Rules 2025: how the platform supports compliance

CARE (the hospital) is the **Data Fiduciary**. This platform, AWS and the AI provider act as **Data Processors** on CARE's instructions. Compliance is CARE's, organisation-wide; the controls below are what this platform does to support it. Items marked **CARE** need a decision or document from CARE's DPO / legal.

| Obligation                                      | Section        | Control here                                                                                                                                                                                                                                                               |
| ----------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Purpose limitation, data minimisation           | s.4, s.6       | Purpose: improving OPD-to-admission care pathways and staff follow-up. Only fields needed for that are copied; no names, phones, addresses, notes text, call recordings or free-text descriptions. OCTA's outcome-linked `admission_payor` is left out.                    |
| De-identification                               | s.8(4)         | Patient, lead and encounter IDs replaced by salted SHA-256 keys; the salt sits in `ttd_secure` and SSM, never with readers. Rare free-text reasons (seen < 20 times) become "Other". Pseudonymised data is still personal data, so every control below still applies.      |
| No keys or patient rows reach the AI            | s.8(4)         | `ttd_rules` views output no keys. Command Center mode returns aggregates only. Analysis mode accepts only aggregate queries (COUNT/SUM/AVG… or GROUP BY), returns at most 200 rows, and masks any count under 5 as "<5".                                                   |
| Access control                                  | s.8(4)         | Signed-in Command Center users only; role and unit scope enforced on every call; analysis mode only for `ask.analysis` roles; Redshift reader limited to `ttd_rules`, IAM credentials, 30-second limit.                                                                    |
| Reasonable security safeguards                  | s.8(5), Rule 6 | Encryption at rest (Redshift, DynamoDB KMS) and in transit (TLS); least-privilege IAM; no secrets in code; logs of every Ask (user, role, mode, tool, SQL, row count, time), kept **1 year** (Rule 6 minimum).                                                             |
| Breach intimation                               | s.8(6), Rule 7 | Audit trail supports investigation. **CARE:** incident runbook naming who informs the Data Protection Board and affected persons within 72 hours.                                                                                                                          |
| Erasure and retention                           | s.8(7), s.12   | `ttd_raw` is rebuilt from source every night, so a correction or erasure at source reaches this layer within 24 hours. Ask conversations are not stored beyond the audit record. **CARE:** retention period for OPD/admission history used here (currently from Jan 2025). |
| Processor contracts                             | s.8(2)         | **CARE:** data processing agreement with the platform vendor and the AI provider; AI provider set to no training on inputs and minimal retention.                                                                                                                          |
| Cross-border transfer                           | s.16           | Default AI: Claude on Amazon Bedrock, called from CARE's own AWS account in ap-south-1 (no API key, no third-party account). **CARE:** confirm whether Bedrock cross-region routing within Asia-Pacific is acceptable, or require India-only inference.                    |
| Children's data                                 | s.9            | Patients under 18 appear only inside aggregates; analysis mode never returns rows. **CARE:** confirm, or ask us to drop under-18 patients from `ttd_raw` (needs an age field from HIS).                                                                                    |
| Notice and lawful basis                         | s.5, s.7       | **CARE:** confirm the basis for using treatment data for service-quality analytics (patient notice wording or legitimate use) — needed before go-live.                                                                                                                     |
| Grievance and DPO contact                       | s.8(10)        | **CARE:** DPO contact shown in the Ask panel footer.                                                                                                                                                                                                                       |
| Significant Data Fiduciary duties (if notified) | s.10           | Data protection impact assessment and periodic audit: this README and the audit log are inputs. **CARE:** DPIA sign-off.                                                                                                                                                   |

## Known limits

- Staff name resolution in SQL credits a first-name call to the lead's owner only; the full resolver (unit and prefix matching, duplicate records) is in the analysis scripts and should move into the refresh.
- OCTA unit spellings for `lead` are filled after the first build (Run order, step 4).
- Login history exists only from 26 Nov 2026.
