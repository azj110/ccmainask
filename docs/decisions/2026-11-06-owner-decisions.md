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
