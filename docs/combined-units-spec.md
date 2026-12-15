# Combined units and sub-filter (owner decisions 2026-12-03)

## What the owner asked for

- The Unit dropdown shows one entry per pair:
  - **Banjara Hills** = Banjara Hills (`banjara`) + COPC (`copc`).
  - **Vizag** = Vizag Health City (`vizag-healthcity`) + Vizag Ramnagar (`vizag-ramnagar`).
- Picking one shows a sub-filter. The default is **Both**.
  - Banjara Hills: Both / Banjara Hills (IP) / COPC.
  - Vizag: Both / Health City / Ramnagar.
- Combined everywhere: the group, cluster and Overview hospital tables show one row per pair. The split is only available through the sub-filter.

## Counting rules

### Banjara Hills

- **Both** is exactly today's `unit=banjara`. COPC is rolled into everything: OPD billed, compliance, conversion, and admissions at both HIS facilities.
- **No overlap** between the sub-views: IP + COPC = Both.
  - An admission belongs to the OPD that saw the patient: the latest visit at Banjara or COPC OPD in the 45 days before the admission date.
  - An admission with no such visit stays with its facility. "CARE Hospital Banjara Hills" goes to IP; "CARE Hospital COPC" goes to COPC.
  - Dialysis is out and the usual rules apply (ER-only, admitting specialties, 45-day ER rule).
- **COPC**:
  - Its own OPD billed and compliance.
  - Its own leads (location `banjaracopc`) for the lead-based conversion figures.
  - Admissions per the attribution rule above. That means COPC OPD patients admitted at either facility, plus COPC-facility admissions with no OPD visit.
- **Banjara Hills (IP)**:
  - Its own OPD billed and compliance.
  - Its own leads (location `banjaraip`).
  - Admissions per the attribution rule. That means Banjara OPD patients admitted at Banjara Hills, plus Banjara-facility admissions with no OPD visit.
  - A Banjara OPD patient admitted at the COPC facility (17 in Nov) goes to IP under "OPD that saw the patient".
- **Viewers who hold Banjara but not COPC**: unchanged (masked view). The sub-filter is hidden for them.

### Vizag

- **Both**: both units pooled. Doctor and department rows merge by name with both units added, as "All units" does.
- **Health City / Ramnagar**: each unit as today.

## November 2026 reference (Redshift)

- HIS admissions: CARE Hospital COPC 683 (dialysis 331, chemotherapy 157, OPD 178); CARE Hospital Banjara Hills 1,280.
- COPC OPD patients admitted (Nov OPD, admitted Nov–Dec): 398 at Banjara Hills, 256 at the COPC facility.
- Banjara OPD patients admitted: 546 at Banjara Hills, 17 at the COPC facility.

## Request shape

- `unit=<memberKey>` keeps working as today.
- New: `unit=banjara-hills|vizag` and an optional `member=<memberKey>`.
- The server resolves these to `selected` and a split mode. Members outside the viewer's units are never added.
