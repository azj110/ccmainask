# Owner Decisions — Nov 6 2026 (Shubham)

## Patient data

- Patient names and UHIDs are shown unmasked to authorized roles, with audit logging. Role and unit checks and audit-before-read stay in `data-routes.ts`.
- Patient list field mappings, all from `care.opd_captured_ultimate`, are confirmed: estimate amount uses `estimate`, remarks uses `note`, payor uses `estimate_payors`.
- Status is derived, not a source column: Open for source-open leads; for lost leads, Aged out on an expiration reason and Lost otherwise.
- Full patient name: join `octa_care.lastname` the way Power BI does, without fanning out rows, unless the key is not unique, in which case keep first name only.

  **Outcome: first name only.** Power BI's `Patient Name` (`opd_captured.tmdl:993`) looks up by UHID and the latest `date` on or before `cons_date`, then takes `MAX(lastname)` over any ties. That key is not unique: `octa_care.tmdl:357-365` deduplicates on UHID, doctor, department, admission type and date, so one patient can hold several rows on one date. This comes from the model definition; duplicate counts were not measured.

## COPC

Banjara users automatically get COPC for conversion metrics only. OPD volume stays separate per decision 2 of 2026-11-01. A Banjara-only user sees conversion that includes COPC, and cannot select COPC or see COPC's OPD volume or patient rows.

## Acceptance

Exact Power BI match for all 11 units.

## Mail

Mail is sent via Google Workspace.

# Further decisions — Nov 6 2026 (Shubham)

## U13 Top 5 Problem Doctors

- Shortfall = max(0, advised x target - admitted-from-advised), using the approved Advised to IP target.
- Follows the selected dashboard period and ranks doctors within the selected unit. Shows the top 5 with advised, converted, rate, target and shortfall.
- No minimum volume. Equal scores keep equal rank, with no hidden tie-break, so a tie at rank 5 can show more than five rows.
- Missing inputs show "Source not available", never a score. No approved target means U13 shows unavailable.
- Colors are against the approved target and the status bands configured in Settings. With no approved band the color stays neutral. No band thresholds are invented.

This settles the U13 question left open on 2026-11-02. The target is stored as `ADVISED_TO_IP_TARGET`.

## Approved targets at launch

Compliance 95%, Advised 9%, Advised to IP 80% for all units, saved by an Admin in Settings at go-live; per 2026-11-02 that save is the approval. Not seeded in code or migrations. All other metrics stay grey.

## CTI

CTI = Corporate, Cash, TPA, Insurance. The owner chose this knowing it reverses decision 3 of 2026-11-01.

## Acceptance

Within +1% of Power BI. Intended differences must be listed. This replaces the exact-match statement above.

## Launch scope

Launch without OPP service IDs, Radiation Oncology and LINAC; those metrics stay visibly unavailable. The real user list comes from Purnika. Shubham sets up the Google Workspace mail login.
