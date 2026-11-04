# Owner Decisions — Nov 1 2026 (Shubham, chat)

## Go-live

- Deadline: **everything ready by 4 Nov 2026** (full PRD v1.0 scope; weekend work approved)
- URL: keep CloudFront (`d16b1pj1tip7m9.cloudfront.net/uat/`)
- Units: **all 11 Redshift units** from day one

## Authority

- Business definition: **Purnika PRD v1.1 wins** (`docs/product_truth/OCTA-Command-Center-PRD-v1.1.docx`)
- Calculation reference: **Hitech Power BI model** (`Octa Care - Hitech v1.1` PBIP/TMDL) — same formulas for all units
- Acceptance: **100% match with Power BI** for Hitech (no MIS exists); other units via same SQL

## Design

- **v21 HTML prototype is the pixel reference**; agent applies own design critique with little-to-no change
- Targets: entered by Admin in Settings (PRD: "Targets are configuration, not code"; illustrative numbers never drive colour)

## Scope

- Rule engine (OCTARules priority queue / insights / diagnostics): **in v1.0**
- AI documents/PPT: **after go-live**
- Patient-level rows (UHID, name…) shown to authorized roles **with audit logging**; Excel export per PRD
- Email: real sends from `insights@aretehealth.tech` (composer, 2d/4d nudges, target-change notice, schedules)

## Test personas

- 5 test accounts created by agent (CXO, Cluster Head, Unit Head, Unit User, Admin); passwords handed to owner privately

## Units → clusters (from carehospitals.com addresses)

| Redshift unit (opvisit.unitname) | captured.location               | Hospital                             | City / State      | Cluster        |
| -------------------------------- | ------------------------------- | ------------------------------------ | ----------------- | -------------- |
| HITECH CITY                      | hitech                          | CARE Hospitals HITEC City            | Hyderabad, TS     | Hyderabad      |
| BANJARA                          | banjaraip                       | CARE Hospitals Banjara Hills         | Hyderabad, TS     | Hyderabad      |
| COPC                             | banjaracopc                     | CARE Outpatient Centre Banjara Hills | Hyderabad, TS     | Hyderabad      |
| NAMPALLY                         | nampally                        | CARE Hospitals Nampally              | Hyderabad, TS     | Hyderabad      |
| MALAKPET                         | malakpet                        | CARE Hospitals Malakpet              | Hyderabad, TS     | Hyderabad      |
| MSRD                             | musheerabad                     | Gurunanak CARE Musheerabad           | Hyderabad, TS     | Hyderabad      |
| VISAKHA1                         | vizag_ramnagar                  | CARE Hospitals Ramnagar              | Visakhapatnam, AP | Andhra Pradesh |
| VIZAGHC                          | vizag_healthcity                | CARE Hospitals Health City Arilova   | Visakhapatnam, AP | Andhra Pradesh |
| BBSR2                            | care hospital bhubaneswar       | CARE Hospitals Bhubaneswar           | Bhubaneswar, OD   | Odisha         |
| RAIPUR                           | ramkrishna care hospital-raipur | Ramkrishna CARE Raipur               | Raipur, CG        | Central        |
| CARECHL                          | care chl hospital-indore        | CARE CHL Indore                      | Indore, MP        | Central        |
