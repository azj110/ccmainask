# Business Decisions — Frozen (Purnika, Oct 14-16 2026, ClickUp)

1. Top-5 Opportunities rows: **procedure**
2. Patient list fields (all popups/exports): UHID, name, date, unit, department, doctor, SLM,
   payor, lead age, estimate amount, challenge/lost reason, status, last activity date,
   **remarks, next follow-up date**
3. Go-live approvers: Prodigy — Purnika + Ritesh; Client (Care) — Mahua (Business SPOC)
4. UAT: **Hitech City, March 2026, ±1%** (tighter than proposed ±2%)
5. Doctor page: completed procedure counts within unit service window after advice — yes; 7d default
6. SLM call does NOT stop 14-day stale clock
7. Problem Doctors: no tie-break; ranked+coloured, no minimum volume (3-patient doctor can top)
8. System "aged out" leads: separate bucket beside hospital lost reasons — yes
9. Departed SLM in past-period league: yes, marked "left"

## Roles & rights (Purnika, Oct 16)

- CXO View: group CEO view + all pages except Config
- Unit Head View: unit-head view + all pages except Config
- Cluster Head View: cluster-head view + all pages except Config
- Unit Users View: all pages except CXO/Unit Head/Cluster Head views and Config
- Admin View: all pages including Config
- All roles: view + Excel download wherever available

OPP procedure list/service IDs: attachment held by Shubham (to be added to repo).
