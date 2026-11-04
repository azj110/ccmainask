# Command Center – Aster Hospitals: Final Business Interaction Specification

**Version:** 2.1
**Date:** 25 September 2026
**Prototype baseline:** OCTA Command Center Dashboard v20
**Decisions captured:** D-01 to D-53, plus the earlier interaction decisions carried forward from v1
**Changed in 2.1:** Pipeline is now an as-on-date position since inception, independent of the date filter (D-47). Leads age out at 90 days. SLM remapping moves open pipeline to the incoming SLM.
**Prepared for:** Product, Engineering, and the named business approver

---

## A. Executive summary

**Product purpose.** One screen per level of the organisation that answers a single question: where is outpatient demand leaking, and who needs to act today. It carries the Group CEO from a red cluster all the way to a named patient an SLM hasn't called.

**Primary users.** Group CEO · Cluster Head · Unit Head · Operations Head · OPD Manager · SLM Head · SLMs · Coordinators · Finance · Doctors · Admin.

**CEO outcomes.** Compliance on prescription capture; OP→IP conversion; leakage across PET, CT, MRI, LINAC, Pharmacy and Lab; an open pipeline that gets worked; and one ranked view of every unit.

**Prototype baseline.** The v20 design language, page hierarchy, visual feel and interaction rhythm are preserved. Where this document is silent, the prototype governs.

**Approved changes from prototype.** Role buttons removed in favour of sign-in. A full Doctor page added, with doctor logins. Every chart made drillable and every table sortable. Email moved from the desktop mail app into an in-dashboard composer with personalised multi-send. All drill chains extended to Department → Doctor → Payor → Patient. Illustrative target numbers kept on screen but barred from driving any colour. Full list in Section K.

**Explicitly deferred.** Special views X1–X4 (dropped entirely, D-36). Assigning patients to SLMs from the dashboard (CRM owns routing). Minimum-volume thresholds before a doctor is ranked (D-17: none).

---

## B. Personas and access

Role, unit and per-page access are set per user in Settings by the admin. The table below is the default each role carries; the per-page ticks can narrow it.

|                          | Unit Head           | Cluster Head            | Group CEO            | Ops Head / OPD Mgr / SLM Head / Finance | SLM / Coordinator | Doctor          | Admin          |
| ------------------------ | ------------------- | ----------------------- | -------------------- | --------------------------------------- | ----------------- | --------------- | -------------- |
| Tab row                  | —                   | —                       | —                    | ✅                                      | ✅                | —               | ✅             |
| First page after sign-in | Unit Command Center | Cluster Command Center  | Group Command Center | Compliance                              | Compliance        | Own Doctor page | Settings       |
| Command Center           | ✅ Unit             | ✅ Cluster              | ✅ Group             | —                                       | —                 | —               | —              |
| Compliance               | via drill           | via drill               | via drill            | ✅                                      | ✅                | —               | ✅             |
| Conversion               | via drill           | via drill               | via drill            | ✅                                      | ✅                | —               | ✅             |
| Advised                  | via drill           | via drill               | via drill            | ✅                                      | ✅                | —               | ✅             |
| Pipeline                 | via drill           | via drill               | via drill            | ✅                                      | ✅                | —               | ✅             |
| SLM Performance          | via drill           | via drill               | via drill            | ✅                                      | ✅                | —               | ✅             |
| Doctor page              | via drill           | via drill               | via drill            | via drill                               | via drill         | Own only        | ✅             |
| Reports                  | ✅                  | ✅                      | ✅                   | ✅                                      | ✅                | —               | ✅             |
| Settings                 | —                   | —                       | —                    | —                                       | —                 | —               | ✅             |
| Organisation scope       | Own unit            | Own cluster → its units | All clusters → units | Own unit                                | Own unit          | Own patients    | Per config     |
| Patient names and UHID   | ✅                  | ✅                      | ✅                   | ✅                                      | ✅                | ✅ own only     | ✅             |
| Download                 | ✅                  | ✅                      | ✅                   | ✅                                      | ✅                | ❌              | ✅             |
| Send actions and emails  | ✅                  | ✅                      | ✅                   | ✅                                      | ✅                | ❌              | ✅             |
| Change settings          | —                   | —                       | —                    | —                                       | —                 | —               | ✅             |
| Approve changes          | —                   | —                       | —                    | —                                       | —                 | —               | Named approver |

**Operational tab row:** Compliance · Conversion · Advised · Pipeline · SLM Performance · Reports.

**"All units"** means every unit inside that person's own responsibility — a Cluster Head's cluster, a Group CEO's group. It never reaches outside it.

**Role selection does not exist in the interface.** It comes from sign-in (D-01), so it changes both presentation and scope, and cannot be used to look at another level.

**When access is not allowed:** the page is not shown in navigation at all, and a direct link lands on a plain message naming the admin to contact. No blank screens, no partial data.

---

## C. Common navigation and filters

| Control    | Default       | Choices                                                                       | Pages affected                                   | Persists between pages                   | When not applicable                           | Reset restores |
| ---------- | ------------- | ----------------------------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------- | --------------------------------------------- | -------------- |
| Unit       | Own unit      | Leadership: units in scope. Operational: none — unit name shown as plain text | All                                              | Yes                                      | n/a                                           | Own unit       |
| Base       | Advised       | Advised · OP                                                                  | **Every page**                                   | Yes                                      | n/a                                           | Advised        |
| Payor      | All           | All · CTI · Non-CTI                                                           | **Every page**                                   | Yes                                      | n/a                                           | All            |
| Case Mix   | All           | All · Medical · Surgical                                                      | Conversion · Advised · Pipeline · SLM **only**   | Yes — remembered and reapplied on return | Hidden, and **not applied behind the scenes** | All            |
| Period     | MoM           | MoM · QoQ · YoY                                                               | All                                              | Yes                                      | n/a                                           | MoM            |
| Date range | Current month | 9 presets plus custom                                                         | All                                              | Yes                                      | n/a                                           | Current month  |
| Mode       | Point in Time | Point in Time · Trendline                                                     | Compliance · Conversion · OPP · Advised **only** | Yes                                      | Hidden                                        | Point in Time  |

**Period and date interact.** Choosing MoM, QoQ or YoY overrides the date range and the date box updates itself to show the real range. Choosing custom dates switches the comparison off.

**Invalid dates cannot be selected** — reversed, future and out-of-data ranges are greyed out at source rather than rejected after Apply.

**Pipeline is the one exception to the date filter.** Every pipeline figure — anywhere in the product — shows the position as on today, counting from inception, and does not respond to the date range at all. This covers the Pipeline page, the pipeline count on Command Center, pipeline value, stale share and the SLM to Pipeline Ratio. On pages that mix both kinds of number, everything else still follows the date filter, and each pipeline figure carries a small **"as on today"** label so the two are not confused.

**Opened rows survive filter changes** (D-43) — an expanded department stays expanded and refreshes with the new numbers.

**Navigation.** Back restores the exact prior screen with its full filter state, one step per press, however deep, surviving everything. With a popup open it closes the popup and leaves the user in place. The breadcrumb is clickable at every level.

**Where nothing matches a filter:** the section stays visible and shows a plain "no records for this selection" line. Nothing is hidden and no zero is invented.

---

## D. Page specifications

### D.1 Command Center

**Business question:** where is my level leaking today, and what should I deal with first?
**Personas:** Unit Head, Cluster Head, Group CEO (each sees their own level).
**Entry:** first page after sign-in for leadership.
**Sections in order:** 10 KPI cards · priority queue (5 items) · insight lines · diagnostic panel · compliance visual · capacity-gap block · focus section · month-on-month table.

| Visible item                            | Trigger | What happens next                                           | Information shown           | Who        | Reset / back  | Empty or error                        |
| --------------------------------------- | ------- | ----------------------------------------------------------- | --------------------------- | ---------- | ------------- | ------------------------------------- |
| KPI card — Compliance %                 | Tap     | Compliance page                                             | Capture rate, trend, status | Leadership | Back restores | Grey badge if no target               |
| KPI card — Advised %                    | Tap     | **Advised page** (changed from Conversion)                  | Advisory rate               | Leadership | Back restores | As above                              |
| KPI card — OP to IP %                   | Tap     | Conversion → Admission                                      | Conversion rate             | Leadership | Back restores | As above                              |
| KPI card — OP to OPP %                  | Tap     | Conversion → OPP                                            | OPP conversion              | Leadership | Back restores | As above                              |
| KPI card — OP to LINAC %                | Tap     | Conversion → LINAC                                          | RT conversion               | Leadership | Back restores | Hidden where unit has no LINAC        |
| KPI cards — PET, CT, MRI, Pharmacy, Lab | Tap     | Advised page, that service                                  | Service conversion          | Leadership | Back restores | PET hidden where unit has no PET      |
| ⓘ and status chip                       | Tap     | Definition popup: meaning and how it is calculated          | Definition, owner           | All        | Close         | —                                     |
| Mini graph inside card                  | Tap     | Full page, landing on the trend view                        | Last 8 periods              | Leadership | Back restores | —                                     |
| Priority item (5)                       | Tap     | The page, department and row it names, already expanded     | Issue, owner, action        | Leadership | Back restores | Fewer than 5 shown if fewer fired     |
| Insight line                            | Tap     | Same — drills all the way, dates unchanged                  | Movement and cause          | Leadership | Back restores | —                                     |
| Diagnostic panel button                 | Tap     | **OPEN-1** — rule list not yet supplied                     | —                           | Leadership | —             | —                                     |
| Compliance visual link                  | Tap     | Compliance page, that department expanded                   | Department capture          | Leadership | Back restores | —                                     |
| Capacity-gap department row             | Tap     | Expands in place                                            | Advised vs converted        | Leadership | Collapse      | —                                     |
| Capacity-gap chart bar                  | Tap     | That department's missed-captures popup                     | Patient list                | Leadership | Back closes   | "No missed captures"                  |
| All departments →                       | Tap     | Popup, department list                                      | All departments             | Leadership | Back closes   | —                                     |
| Missed captures                         | Tap     | Popup, patient list                                         | Standard fields             | Leadership | Back closes   | "Nothing here"                        |
| Never called                            | Tap     | Popup, patient list                                         | Standard fields             | Leadership | Back closes   | "Nothing here"                        |
| Send leads — Surgical / Medical         | Tap     | Email composer, pre-filled, summary in body, Excel attached | Draft, editable             | Leadership | Cancel        | Missing recipient named, nothing sent |
| Metric owner tag                        | Tap     | Owner popup                                                 | Name, role, email           | Leadership | Close         | "Owner not configured"                |
| Focus tabs / document rows              | Tap     | Switches or expands in place                                | Focus detail                | Leadership | Collapse      | —                                     |
| Month-on-month table cells              | —       | **Not clickable** — reference only                          | 8 periods by service        | Leadership | —             | Blank cells where no activity         |

**Priority queue is live** — items clear themselves as the underlying number moves. Nothing is ticked off manually.

**Phone and print.** KPI cards stack one per row; tables scroll sideways inside their own frame so the page never shifts. Print gives the KPI cards and the month-on-month table on one A4 landscape page.

---

### D.2 Compliance

**Business question:** which prescriptions are we failing to capture, and who is responsible?

| Visible item              | Trigger       | What happens next                                                                        | Who                  | Empty or error                         |
| ------------------------- | ------------- | ---------------------------------------------------------------------------------------- | -------------------- | -------------------------------------- |
| Captured-not-billed box   | Tap           | Popup patient list — view, download, email                                               | All with page access | "Nothing here"                         |
| Billed-not-captured box   | Tap           | Same                                                                                     | All with page access | "Nothing here"                         |
| Alert a department's SLM  | Tap           | Popup listing departments below target; tick several; **one personalised email per SLM** | All with page access | Missing recipients named, nothing sent |
| Alert a coordinator's SLM | Tap           | Same, for coordinators                                                                   | All with page access | As above                               |
| Department row            | Tap           | Expands to doctors                                                                       | All                  | —                                      |
| Doctor row                | Tap           | **New** — that doctor's missed prescriptions popup                                       | All                  | "Nothing here"                         |
| Coordinator row           | Tap           | Expands to detail                                                                        | All                  | —                                      |
| ✉ buttons                | Tap           | Composer, pre-filled                                                                     | All                  | As above                               |
| 6 trend charts            | Tap a point   | Box with that month's numbers                                                            | All                  | —                                      |
| OCTA vs EMR split bar     | Tap a segment | Drills into that segment                                                                 | All                  | —                                      |
| Column headings           | Tap           | Sorts; resets on leaving                                                                 | All                  | —                                      |

Case Mix is hidden here and not applied. Point in Time / Trendline is available.

---

### D.3 Conversion

**Business question:** of everyone advised, how many converted, and where did the rest go?

Container with service tabs: Admission · PET-CT · CT · MRI · USG · LAB · Pharmacy · LINAC · OPP. **Always opens on Admission.**

| Visible item                                                     | Trigger       | What happens next                                                              | Who | Empty or error                      |
| ---------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------ | --- | ----------------------------------- |
| Service tabs                                                     | Tap           | Switches the view below; filters carry                                         | All | —                                   |
| Funnel stage (Admission view)                                    | Tap           | Those patients, in a popup                                                     | All | "Nothing here"                      |
| Conversion report — department row                               | Tap           | **Department → Doctor → Payor → patient list.** All rows, not only Cardiology  | All | —                                   |
| Column show/hide                                                 | Tap           | Column chooser                                                                 | All | —                                   |
| Save template / dropdown                                         | Tap           | Saved to the user's account, syncs across devices; **shareable with the unit** | All | —                                   |
| Download report                                                  | Tap           | Excel matching on-screen filters, named file plus header row                   | All | Message explaining why not prepared |
| Lost leads / Lead source / Moved hospital / Reconciliation tiles | Tap           | Popup patient list — view, download, email; internal filters clear on close    | All | "Nothing here"                      |
| Lost-lead detail control                                         | Tap           | **Opens the Lost-lead popup** — not a Back action                              | All | —                                   |
| Lost-reason and lead-source charts                               | Tap a segment | Drills into it                                                                 | All | —                                   |
| 6 trend charts                                                   | Tap a point   | That month's numbers                                                           | All | —                                   |

Case Mix and Trendline both available.

---

### D.4 Advised

| Visible item                                          | Trigger       | What happens next                                                                    | Who | Empty or error                        |
| ----------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------ | --- | ------------------------------------- |
| Service cards (PET-CT, CT, MRI, LINAC, Pharmacy, Lab) | Tap           | Selects that service, refreshes the block below, **scrolls down to it**. No redirect | All | PET card hidden where unit has no PET |
| ⓘ / status chip                                       | Tap           | Definition popup                                                                     | All | —                                     |
| Trend chart                                           | Tap a point   | That month's numbers                                                                 | All | —                                     |
| Breakup doughnut                                      | Tap a segment | Drills into it                                                                       | All | —                                     |
| Department & Doctor Advices Report                    | Tap a row     | Department → Doctor → Payor → patient list. **Columns unchanged from prototype**     | All | —                                     |
| Top 5 Advised Procedures & Surgeries                  | Tap a row     | Patients behind it                                                                   | All | "Nothing here"                        |
| Top 5 Diagnosis — Medical Management                  | Tap a row     | Patients behind it                                                                   | All | "Nothing here"                        |

Point in Time / Trendline is **newly shown** on this page. Case Mix available.

---

### D.5 Pipeline

**Business question:** as of today, who is sitting in the pipeline, and who is going cold?

**Pipeline is an as-on-date position, not a period figure.** It answers "how many leads are open right now, counting from inception" — not "how many entered during the selected dates". The date filter has no effect on any pipeline number, on this page or anywhere else.

**A lead sits in the pipeline until one of three things happens:** it converts, it is marked lost, or it reaches **90 days**, at which point it is **marked lost with the reason "aged out"** and leaves the pipeline.

**Age buckets:** 0–14 days · 15–30 days · 31–60 days · 61–90 days. Stale remains **14 days old and not converted**, so the 15–30, 31–60 and 61–90 bands are all stale by definition and the chasing list is driven by the bands, not by the stale flag alone.

| Visible item                         | Trigger                 | What happens next                                                             | Who               | Empty or error                        |
| ------------------------------------ | ----------------------- | ----------------------------------------------------------------------------- | ----------------- | ------------------------------------- |
| Date range control                   | —                       | **Not shown on this page.** A line reads "Pipeline as on [today's date]"      | All               | —                                     |
| Full pipeline tile                   | Tap                     | Popup, full open-case list, as on today                                       | All               | "Nothing here"                        |
| 4 age bucket tiles + challenge tiles | Tap                     | Popup filtered to that segment                                                | All               | "Nothing here"                        |
| Age chart / challenge chart          | Tap a bar               | That segment's list                                                           | All               | —                                     |
| Patient row                          | Tap "Ask for follow-up" | Composer addressed to **that patient's own SLM**                              | All except Doctor | Missing recipient named, nothing sent |
| Work now ×2                          | Tap                     | Stale list **grouped by SLM**; tick who to chase; one personalised email each | All except Doctor | As above                              |
| Download UHID list                   | Tap                     | Excel, on-screen filters                                                      | All except Doctor | Explanatory message                   |
| Clear preset                         | Tap                     | Resets the segment filter inside the popup                                    | All               | —                                     |

**Stale = 14 days old and still not converted** (D-19). Contact does not stop the clock.
**Pipeline value = ARPD × pipeline volume**, ARPD supplied by each unit at onboarding. Until supplied, a clearly marked **sample value** is shown. Because pipeline now runs from inception, this figure will be materially larger than in the prototype.
**Escalation:** requester nudged by email at 2 days; SLM Head copied 2 days after that.

**SLM remapping.** SLMs leave, join, and get reassigned to different doctors and departments. When the mapping changes, **the open pipeline moves with it** — every lead still open transfers to the incoming SLM from the date of the change, and shows under her name from then on. Closed history does not move: calls made and conversions closed before the change stay with the outgoing SLM on the SLM Performance page for those periods.

_Worked example._ Purnika handles Dr Ritesh's leads from 1–15 September, and 10 are open on the 15th. From 16 September the mapping moves to Priyanka. Those 10 leads now show under **Priyanka**. If one converts on the 20th, **Priyanka** gets the conversion credit — credit follows whoever is mapped at the moment of conversion.

The dashboard never assigns individual patients to SLMs — CRM owns routing, including the remapping itself.

---

### D.6 SLM Performance

| Visible item                 | Trigger | What happens next                                                | Who               | Empty or error          |
| ---------------------------- | ------- | ---------------------------------------------------------------- | ----------------- | ----------------------- |
| Calls tile / Conversion tile | Tap     | Popup patient list                                               | All               | "Nothing here"          |
| SLM row                      | Tap     | **All rows** expand → Department → Doctor → Payor → patient list | All               | —                       |
| Patient row                  | Tap     | Ask for follow-up → composer                                     | All except Doctor | Missing recipient named |
| League table                 | —       | Full, named, visible to everyone including individual SLMs       | All               | —                       |

**Five rows retained exactly as they are:** Follow-up Completed · Call Not Attempted · Follow-up Attempted but Not Completed · Inorganic Conversion · Organic Conversion. No separate Status filter added.

**SLM to Pipeline Ratio** = how much open pipeline each SLM is carrying — a workload figure, **as on today**, not for the selected period.

**Remapping.** When an SLM is reassigned, leaves, or a new one joins, the open pipeline moves to the incoming SLM from the date of the change; calls and conversions already closed stay with the outgoing SLM in the periods they occurred. So a period view can legitimately show an SLM with closed activity and no pipeline.

**On this page the date filter applies to everything except the pipeline figures**, which are labelled "as on today".

---

### D.7 Doctor page — new

**Business question:** how is one doctor performing, and what does he need to do?
**Reached by:** tapping any doctor's name anywhere in the product. It is the bottom of every drill.
**Also reached by:** the doctor himself, at sign-in.

| Visible item                  | Trigger   | What happens next                                              | Who                                      | Notes                                                    |
| ----------------------------- | --------- | -------------------------------------------------------------- | ---------------------------------------- | -------------------------------------------------------- |
| Advised and converted summary | —         | —                                                              | Leadership, Ops, SLM, the doctor himself |                                                          |
| OP→PET                        | —         | Shown only where his hospital offers PET                       | As above                                 | D-34                                                     |
| OP→CT, OP→MRI, Pharmacy       | —         | —                                                              | As above                                 |                                                          |
| Procedure Mix                 | Tap a row | Patients behind it                                             | Leadership and Ops; doctor sees own      | Window: **OPEN-4**                                       |
| How You Compare               | —         | His rate against the **same specialty across the whole group** | As above                                 | **Group average only — no colleague names, no position** |
| Open pipeline                 | Tap       | His open cases                                                 | As above                                 |                                                          |
| Prescription compliance       | Tap       | His missed prescriptions                                       | As above                                 |                                                          |
| Download / email              | —         | **Not available to the doctor.** Available to everyone else    | —                                        | D-24                                                     |

A doctor signing in sees the same page limited to his own patients. He is never shown the Problem Doctors list.

---

### D.8 Cluster and Group

| Visible item                    | Trigger | What happens next                                                           | Who                     |
| ------------------------------- | ------- | --------------------------------------------------------------------------- | ----------------------- |
| Cluster selector                | Tap     | Switches cluster                                                            | Cluster Head, Group CEO |
| Performance Matrix — metric row | Tap     | Expands to units                                                            | Cluster Head, Group CEO |
| Performance Matrix — unit       | Tap     | **That unit's page for that metric**                                        | Cluster Head, Group CEO |
| Cluster League — unit name      | Tap     | **That unit's Command Center.** Back returns to the cluster                 | Cluster Head, Group CEO |
| League service selector / sort  | Tap     | Switches or sorts                                                           | Cluster Head, Group CEO |
| Stale drill                     | Tap     | Popup list                                                                  | Cluster Head, Group CEO |
| Email HCO / Email all HCOs      | Tap     | Composer; one personalised email each                                       | Cluster Head, Group CEO |
| Group vitals tile               | Tap     | **Clusters ranked** for that metric; open a cluster to see its units ranked | Group CEO               |
| Group queue row                 | Tap     | Drills all the way                                                          | Group CEO               |
| Heatmap cell                    | Tap     | Drills into that specialty and unit                                         | Cluster Head, Group CEO |

**Cluster League ranks on OP→IP conversion.** Ties broken by **higher admission volume**. **No minimum volume** — every unit and doctor is ranked and coloured.

**Heatmap colours run against target, and stay grey where no target is set.** Illustrative numbers never produce a colour.

**Group drill path:** Group → Cluster → Unit → that unit's Command Center or metric page.

---

### D.9 Opportunity — OPP service view inside Conversion

| Visible item                                   | Trigger       | What happens next                                                                         |
| ---------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------- | -------------------------- |
| 2 leakage tiles                                | Tap           | Popup patient list — view, download, email                                                |
| Split doughnut, department chart               | Tap a segment | Drills into it                                                                            |
| 6 trend charts                                 | Tap a point   | That month's numbers                                                                      |
| Download report                                | Tap           | Excel, on-screen filters                                                                  |
| **Top 5 Opportunities — Advised vs Converted** | Tap a row     | Patients behind it. **New table.** Columns: opportunity, advised, converted, conversion % | **OPEN-2** — row dimension |

**OP→OPP counts when the procedure is marked converted after advice** (D-06). Note this differs from Pharmacy, CT and MRI, which count on billing.

---

### D.10 Reports

| Visible item               | Trigger | What happens next                                                                                | Who                         |
| -------------------------- | ------- | ------------------------------------------------------------------------------------------------ | --------------------------- |
| Export flash report        | Tap     | Excel, on-screen filters, named file, header row                                                 | Anyone who can see the page |
| Flash column toggle        | Tap     | Show/hide columns                                                                                | Same                        |
| Flash grid cell            | Tap     | **Patients behind that number**                                                                  | Same                        |
| Export MoM                 | Tap     | Excel                                                                                            | Same                        |
| Open / Close custom report | Tap     | Opens the builder                                                                                | Same                        |
| Generate                   | Tap     | Builds on screen, preview before download                                                        | Same                        |
| Download Excel / PDF       | Tap     | Excel for working data, PDF for presentation                                                     | Same                        |
| Save custom report         | Tap     | **Saved by name** to the account, shareable with the unit                                        | Same                        |
| Schedule                   | Tap     | **Any report, daily or weekly.** Goes to the user by default; others addable from the staff list | Same                        |

Doctors have no Reports access.

---

### D.11 Settings — admin only

| Setting                             | Who views | Who changes                        | Who approves   | Effective             | Preview                           | If not configured                         |
| ----------------------------------- | --------- | ---------------------------------- | -------------- | --------------------- | --------------------------------- | ----------------------------------------- |
| Clusters and unit assignment        | Admin     | Admin                              | Named approver | Immediate             | No                                | Units sit outside any cluster             |
| PET capability per unit             | Admin     | Admin                              | Named approver | Immediate             | No                                | PET cards hidden for that unit            |
| OPP service list per unit           | Admin     | Admin                              | Named approver | Immediate             | No                                | OPP shows no conversions                  |
| Service time window per unit        | Admin     | Admin                              | Named approver | Immediate             | No                                | **Group default 7 days**                  |
| ARPD per department per unit        | Admin     | Admin                              | Named approver | Immediate             | No                                | **Sample value, visibly marked**          |
| Medical / Surgical classification   | Admin     | Set once at hospital configuration | Named approver | Immediate             | No                                | Case Mix filter inactive                  |
| KPI targets                         | Admin     | Admin                              | Named approver | **Immediate, logged** | No                                | **Illustrative number shown, badge grey** |
| Status bands                        | Admin     | Admin                              | Named approver | Immediate, logged     | No                                | No colour                                 |
| Alerts and exceptions               | Admin     | Admin                              | Named approver | Immediate, logged     | Test button shows what would fire | No alerts                                 |
| Metric owners                       | Admin     | Admin                              | Named approver | Immediate             | No                                | Owner tag reads "not configured"          |
| Users, roles, page access           | Admin     | Admin                              | Named approver | Immediate             | No                                | No access                                 |
| Recipient groups                    | Admin     | Admin                              | Named approver | Immediate             | No                                | Emails blocked, missing names shown       |
| Email templates and sender identity | Admin     | Admin                              | Named approver | Immediate             | Yes — composer shows the draft    | Default template used                     |
| Saved and shared views              | All users | Owner of the view                  | —              | Immediate             | No                                | Approved defaults                         |
| Change log                          | Admin     | System                             | —              | —                     | —                                 | —                                         |

**Add user** and **Edit user** open a real form: role, unit, per-page ticks. Every change is logged with who and when. **The group CEO is emailed whenever a target changes.**

---

## E. Metric catalogue

Metric names below are taken from the v20 build and confirmed. Each Command Center metric exists in two forms, switched by the **Base** control: an OP-based rate and an Advised-based rate.

| Visible name                          | Level                        | Plain meaning                                                                                                       | Target         | Click result                             | Hidden when                                                       |
| ------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------- | ---------------------------------------- | ----------------------------------------------------------------- |
| Compliance %                          | Group, Cluster, Unit, Doctor | Share of prescriptions captured against those written                                                               | Not configured | Compliance page                          | Never                                                             |
| Advised %                             | Group, Cluster, Unit, Doctor | Share of OP patients advised for admission                                                                          | Not configured | Advised page                             | Never                                                             |
| OP to IP % / Advised to IP %          | Group, Cluster, Unit, Doctor | Share converted to admission. **Headline includes all admissions; a separate "without ER" view excludes emergency** | Not configured | Conversion → Admission                   | Never                                                             |
| OP to OPP % / Advised to OPP %        | Group, Cluster, Unit, Doctor | Share converting to an outpatient procedure. **Counts when marked converted after advice**                          | Not configured | Conversion → OPP                         | Never                                                             |
| OP to PET % / Advised to PET-CT %     | Group, Cluster, Unit, Doctor | PET conversion. **Counts when billed, inside the unit's window (default 7 days)**                                   | Not configured | Advised → PET-CT                         | Unit has no PET. Cluster and Group include PET-enabled units only |
| OP to CT % / Advised to CT %          | Group, Cluster, Unit, Doctor | CT conversion, billed, inside window                                                                                | Not configured | Advised → CT                             | Never                                                             |
| OP to MRI % / Advised to MRI %        | Group, Cluster, Unit, Doctor | MRI conversion, billed, inside window                                                                               | Not configured | Advised → MRI                            | Never                                                             |
| OP to LINAC % / Advised to LINAC %    | Group, Cluster, Unit         | Radiation oncology conversion. **Radiation Oncology is a department named by each unit at onboarding**              | Not configured | Conversion → LINAC                       | Unit has no LINAC                                                 |
| Pharmacy conversion                   | Group, Cluster, Unit, Doctor | Dispensed and billed inside window                                                                                  | Not configured | Advised → Pharmacy                       | Never                                                             |
| Lab conversion                        | Group, Cluster, Unit, Doctor | Billed inside window                                                                                                | Not configured | Advised → LAB                            | Never                                                             |
| Admission Volume                      | Group, Cluster, Unit         | Count of admissions. **Compared against previous period and target, via a toggle**                                  | Not configured | Conversion → Admission                   | Never                                                             |
| Revenue                               | Cluster, Unit                | **From the Discharge Report** — lands on discharge date                                                             | Not configured | Revenue detail                           | Never                                                             |
| Open pipeline (count)                 | Group, Cluster, Unit, Doctor | Advised, not admitted, not lost, under 90 days old. **As on today, since inception — ignores the date filter**      | —              | Pipeline page                            | Never                                                             |
| Pipeline value                        | Group, Cluster, Unit         | **ARPD × pipeline volume.** As on today, since inception                                                            | —              | Pipeline page                            | Sample value shown until ARPD supplied                            |
| Stale share                           | Unit, Cluster                | Share of pipeline **14 days old and not converted.** As on today                                                    | Not configured | Stale popup                              | Never                                                             |
| SLM to Pipeline Ratio                 | Unit                         | **Open pipeline carried per SLM** — workload. As on today; moves with remapping                                     | Not configured | SLM Performance                          | Never                                                             |
| Aged out                              | Unit, Cluster, Group         | Leads that reached 90 days open and were **marked lost with reason "aged out"**                                     | —              | Lost-lead popup, filtered to that reason | Never                                                             |
| Follow-up Completed                   | Unit, SLM                    | Per the supplied SLM definitions                                                                                    | —              | SLM detail                               | Never                                                             |
| Call Not Attempted                    | Unit, SLM                    | Per the supplied SLM definitions                                                                                    | —              | SLM detail                               | Never                                                             |
| Follow-up Attempted but Not Completed | Unit, SLM                    | Per the supplied SLM definitions                                                                                    | —              | SLM detail                               | Never                                                             |
| Organic Conversion                    | Unit, SLM                    | Per the supplied SLM definitions                                                                                    | —              | SLM detail                               | Never                                                             |
| Inorganic Conversion                  | Unit, SLM                    | Per the supplied SLM definitions                                                                                    | —              | SLM detail                               | Never                                                             |
| How You Compare                       | Doctor                       | His rate against **same specialty, whole group**                                                                    | —              | —                                        | Fewer than 2 doctors in that specialty group-wide                 |
| Procedure Mix                         | Doctor                       | Procedures advised vs completed                                                                                     | —              | Patients behind the row                  | Window **OPEN-4**                                                 |

> **OPEN-5.** Your brief refers to 52 numbered metrics (F1–F3, G1–G10, C1–C11, U1–U17, D1–D11 — X1–X4 dropped per D-36). That numbered list was never supplied in this conversation. The table above is everything verifiable in the v20 build. Someone must reconcile the two lists before build sign-off; anything in your numbered list that isn't above is currently unspecified.

---

## F. Work queues and patient-detail views

Every patient-list popup follows the same pattern: **view, download to Excel, email**. Summary tiles inside are display only. Internal filters clear on close. Closed by ✕, tapping outside, or Back — which leaves the user exactly where they were.

| Queue                                         | Opened from                | Scope inherited                                            | Actions                                      | Empty                       |
| --------------------------------------------- | -------------------------- | ---------------------------------------------------------- | -------------------------------------------- | --------------------------- |
| Captured not billed                           | Compliance                 | All filters                                                | Standard three                               | "Nothing here"              |
| Billed not captured                           | Compliance, Command Center | All filters                                                | Standard three                               | "Nothing here"              |
| Missed prescriptions                          | Compliance, doctor row     | Filters + that doctor                                      | Standard three                               | "Nothing here"              |
| Alert departments / coordinators below target | Compliance                 | All filters                                                | Tick several → personalised emails           | "All departments on target" |
| Lost leads                                    | Conversion                 | All filters                                                | Standard three, plus 6 filters and row ticks | "Nothing here"              |
| Lead source                                   | Conversion                 | All filters                                                | Standard three                               | "Nothing here"              |
| Moved to another hospital                     | Conversion                 | All filters                                                | Standard three                               | "Nothing here"              |
| Reconciliation                                | Conversion                 | All filters                                                | Standard three, plus 4 filters               | "Nothing here"              |
| Pipeline full / by segment                    | Pipeline                   | **All filters except date** — as on today, since inception | Standard three, plus Ask for follow-up       | "Nothing here"              |
| Stale, grouped by SLM                         | Pipeline, Cluster          | **All filters except date**                                | Tick SLMs → personalised emails              | "No stale leads"            |
| SLM calls / SLM conversion                    | SLM Performance            | All filters                                                | Standard three                               | "Nothing here"              |
| OPP leakage                                   | Opportunity                | All filters                                                | Standard three                               | "Nothing here"              |
| All departments — opportunity                 | Command Center             | All filters                                                | Expand rows                                  | "Nothing here"              |
| Never called                                  | Command Center             | All filters                                                | Standard three                               | "Nothing here"              |
| Metric owner                                  | Command Center             | —                                                          | Email the owner                              | "Owner not configured"      |
| Metric definition                             | Any ⓘ or status chip       | —                                                          | —                                            | —                           |

**Select All ticks only the rows currently showing** after filters. Selection alone never sends or changes anything.

**Patient fields shown — OPEN-3.** One standard set is needed, used everywhere. Candidate list awaiting confirmation: UHID, patient name, date, unit, department, doctor, SLM, payor, lead age, estimate, challenge or lost reason, status, last activity.

**Visibility:** everyone who can open a page sees patient names and UHID, and the same rule applies to downloads and emails. The only exception is the doctor, who sees his own patients on screen but cannot download or email.

---

## G. Actions and email catalogue

Every action opens the **in-dashboard composer**: template pre-filled, To pre-filled from the staff list with a search box, CC and BCC available, summary in the body, full list attached as Excel. Nothing sends without the user pressing send. Where several recipients are ticked, **each receives their own email containing only their own items**.

Sender identity carries human attribution — "[User Name] via Command Center". It never pretends to be a personal message.

| Action                           | Trigger        | Scope included                       | Review         | Recipient               | SLA    | Escalation                       | Patient detail | Failure                               |
| -------------------------------- | -------------- | ------------------------------------ | -------------- | ----------------------- | ------ | -------------------------------- | -------------- | ------------------------------------- |
| Send leads — Surgical            | Command Center | Current filters, surgical leads      | Yes            | Operations Head         | —      | —                                | Allowed        | Missing recipient named, nothing sent |
| Send leads — Medical             | Command Center | Current filters, medical leads       | Yes            | Operations Head         | —      | —                                | Allowed        | Same                                  |
| Alert department SLMs            | Compliance     | Ticked departments below target      | Yes            | Each department's SLM   | —      | —                                | Allowed        | Same                                  |
| Alert coordinator SLMs           | Compliance     | Ticked coordinators                  | Yes            | Each coordinator's SLM  | —      | —                                | Allowed        | Same                                  |
| Email SLM / coordinator / doctor | Compliance     | That row                             | Yes            | Named person            | —      | —                                | Allowed        | Same                                  |
| Ask for follow-up                | Pipeline, SLM  | That patient                         | Yes            | That patient's own SLM  | 2 days | **SLM Head copied 2 days later** | Allowed        | Same                                  |
| Work now                         | Pipeline       | Ticked SLMs' stale cases             | Yes            | Each SLM, personalised  | 2 days | SLM Head copied 2 days later     | Allowed        | Same                                  |
| Email reconciliation / lost list | Conversion     | Current filtered list or ticked rows | Yes            | Chosen from staff list  | —      | —                                | Allowed        | Same                                  |
| Email HCO / all HCOs             | Cluster        | That HCO's unit                      | Yes            | Each HCO, personalised  | —      | —                                | Allowed        | Same                                  |
| Email metric owner               | Command Center | That metric                          | Yes            | Named owner             | —      | —                                | n/a            | "Owner not configured"                |
| Scheduled report                 | Reports        | Saved report scope                   | Set once       | User, plus anyone added | —      | —                                | Allowed        | User notified it could not be sent    |
| Target change notice             | Settings       | The change                           | No — automatic | Group CEO               | —      | —                                | n/a            | Logged regardless                     |

---

## H. Reports and downloads

Every export matches the filters on screen and carries an identifying filename plus a header row listing unit, period and filters applied.

| Report                      | Purpose                          | Who                     | Format        | Preview                  | Patient detail | Failure             | Past copies               |
| --------------------------- | -------------------------------- | ----------------------- | ------------- | ------------------------ | -------------- | ------------------- | ------------------------- |
| Flash report                | Doctor-level daily grid          | Anyone with page access | Excel         | On screen                | Allowed        | Explanatory message | Via schedule history      |
| Month-on-month              | Service trend by period          | Anyone with page access | Excel         | On screen                | Not applicable | Same                | Same                      |
| Custom report               | User-defined                     | Anyone with page access | Excel and PDF | **Yes, before download** | Allowed        | Same                | Saved reports re-runnable |
| Conversion report           | Department and doctor conversion | Anyone with page access | Excel         | On screen                | Allowed        | Same                | —                         |
| Opportunity report          | OPP leakage                      | Anyone with page access | Excel         | On screen                | Allowed        | Same                | —                         |
| Pipeline UHID list          | Working list for SLMs            | Anyone except Doctor    | Excel         | On screen                | Allowed        | Same                | —                         |
| Patient list from any popup | Follow-up working list           | Anyone except Doctor    | Excel         | On screen                | Allowed        | Same                | —                         |

Saved report setups and column layouts belong to the user, sync across devices, and **can be shared with their unit**.

---

## I. Settings and admin catalogue

See section D.11. Two points that apply throughout:

- **Changes take effect immediately** and are recorded in the change log with who and when. There is no preview-and-confirm step (D-45).
- **A target change emails the group CEO** automatically.

---

## J. Cross-page journeys

**1. Group CEO finds a weak cluster.** Signs in → Group Command Center → taps a red vitals tile → clusters ranked for that metric → opens the worst cluster → its units ranked → taps the worst unit → that unit's Command Center → taps the failing KPI card → the service page → department table → doctor → payor → the patients. Back walks the whole path in reverse, one step per press.

**2. Cluster Head compares units.** Cluster Command Center → Cluster League ranked on OP→IP → taps a unit name → that unit's Command Center → Back returns to the league with the same filters.

**3. Unit Head from number to patient.** Unit Command Center → Compliance card → department → doctor → missed prescriptions popup → ticks nothing, reads the list, taps ✉ → composer to that doctor's SLM → sends.

**4. SLM works a queue.** Signs in → Compliance → Pipeline tab → taps the 14-day stale tile → popup list → Select All ticks the rows showing → Ask for follow-up → composer → sends. Two days later the requester is nudged; two days after that the SLM Head is copied.

**5. Building a report.** Reports → custom builder → picks scope and columns → Generate → reads the preview → Download Excel → saves the setup by name → schedules it weekly to himself and the Ops Head.

**6. Admin changes a target.** Settings → KPI targets → edits compliance from 85 to 88 → saves → change is live immediately, logged with name and time, group CEO emailed.

**7. Unauthorised attempt.** An SLM follows a link to Settings → plain message naming the admin to contact. The page never appears in his navigation.

**8. Missing information.** A unit with no ARPD loaded → Pipeline shows lead counts and a clearly marked sample value. A metric with no target → the number shows, the badge stays grey, the heatmap cell stays grey. A department with no stale leads → popup opens and says so.

---

## K. Changes from prototype

| #   | Item                     | Prototype                                              | Approved                                                                                | Decision   |
| --- | ------------------------ | ------------------------------------------------------ | --------------------------------------------------------------------------------------- | ---------- |
| 1   | Role buttons             | Three buttons switch view and scope                    | Removed; role from sign-in                                                              | D-01       |
| 2   | Leadership navigation    | Tab row                                                | No tabs; drill-driven                                                                   | v1         |
| 3   | Operational navigation   | Same tabs as everyone                                  | Six tabs, unit-scoped                                                                   | v1         |
| 4   | Top-right corner         | Role buttons                                           | User menu: name, unit, Settings, Log out                                                | v1         |
| 5   | Back                     | Wiped by tab clicks, depth 1                           | Full stack, survives everything, closes popups                                          | v1         |
| 6   | Breadcrumb               | Static                                                 | Clickable at every level                                                                | v1         |
| 7   | Advised % card           | → Conversion                                           | → Advised                                                                               | v1         |
| 8   | ⓘ and status chips       | Hover only                                             | Tap opens definition popup                                                              | v1         |
| 9   | Charts                   | 1 of 30 interactive                                    | All drillable                                                                           | v1         |
| 10  | Tables                   | 1 sortable                                             | All sortable                                                                            | v1         |
| 11  | Department tables        | Cardiology only                                        | All rows                                                                                | v1         |
| 12  | SLM rows                 | Jethwani only                                          | All rows                                                                                | v1         |
| 13  | Drill depth              | Department → Doctor                                    | Department → Doctor → Payor → Patients                                                  | v1         |
| 14  | Doctor detail            | A table row                                            | **Full Doctor page, plus doctor logins**                                                | D-03, D-20 |
| 15  | Email                    | Desktop mail app, hardcoded recipients                 | In-dashboard composer, staff list, CC/BCC, attachment                                   | v1         |
| 16  | Multi-recipient alerts   | One combined email                                     | One personalised email each                                                             | v1         |
| 17  | Exports                  | Unqualified                                            | Match filters; filename plus header row                                                 | v1         |
| 18  | Column layouts           | Browser only                                           | Account-bound, syncable, **shareable with unit**                                        | D-41       |
| 19  | Custom reports           | Rebuilt each time                                      | Saveable and schedulable                                                                | v1         |
| 20  | Flash grid               | Static                                                 | Every cell drills to patients                                                           | v1         |
| 21  | Targets                  | 82 hardcoded numbers driving colour                    | Shown as illustrative; **never drive colour**                                           | D-31       |
| 22  | Heatmap colour           | From hardcoded numbers                                 | Against real target; grey where none                                                    | D-28       |
| 23  | Date validation          | None                                                   | Invalid dates unselectable                                                              | v1         |
| 24  | Period vs dates          | Ambiguous                                              | Period overrides; date box updates; custom dates cancel Period                          | v1         |
| 25  | Hidden filters           | Applied silently                                       | Never applied when hidden                                                               | v1         |
| 26  | Case Mix scope           | Global                                                 | Four pages only                                                                         | v1         |
| 27  | Trendline switch         | Three pages                                            | Wherever trend charts exist; adds Advised                                               | v1         |
| 28  | Zero values              | Undefined                                              | Always clickable, clear empty state                                                     | v1         |
| 29  | Pipeline chasing         | One-shot email to all SLMs                             | Grouped, ticked, personalised, with 2-day and 4-day escalation                          | v1, D-27   |
| 30  | Stale definition         | Undefined                                              | 14 days old and not converted                                                           | D-19       |
| 31  | Access control           | Two placeholder buttons                                | Real form: role, unit, page ticks                                                       | v1         |
| 32  | Settings changes         | No trace                                               | Logged; CEO emailed on target change                                                    | v1         |
| 33  | Metric owners            | Flat list                                              | Per unit, per metric                                                                    | v1         |
| 34  | OPP view                 | —                                                      | New Top 5 Advised vs Converted table                                                    | v1         |
| 35  | Alert direction          | Bad movement only                                      | **Either direction**                                                                    | D-38       |
| 36  | Special views            | —                                                      | **Dropped**                                                                             | D-36       |
| 37  | **Pipeline logic**       | Leads advised within the selected dates and still open | **As on today, since inception; date filter has no effect on any pipeline number**      | D-47       |
| 38  | Date control on Pipeline | Shown and applied                                      | Not shown; replaced by "Pipeline as on [date]"                                          | D-47       |
| 39  | Lead life                | Unlimited                                              | **90 days**, then marked lost with reason "aged out"                                    | D-50, D-53 |
| 40  | Age buckets              | Day-based bands                                        | 0–14d · 15–30d · 31–60d · 61–90d                                                        | D-52       |
| 41  | SLM remapping            | Not handled                                            | Open pipeline transfers to the incoming SLM; closed history stays with the outgoing one | D-46       |
| 42  | Conversion credit        | Undefined                                              | Goes to whoever is mapped at the moment of conversion                                   | D-48       |

---

## L. Items kept exactly as prototype

| Page            | Item                                                                                                                                | Retained                                           | Decision |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | -------- |
| SLM Performance | Five rows: Follow-up Completed, Call Not Attempted, Follow-up Attempted but Not Completed, Inorganic Conversion, Organic Conversion | Labels and order unchanged; no Status filter added | D-15     |
| Advised, LINAC  | Department & Doctor Advices Report columns                                                                                          | Unchanged                                          | D-32     |
| Conversion      | Lost-lead detail control                                                                                                            | Opens the Lost-lead popup                          | D-37     |
| Command Center  | Month-on-month table                                                                                                                | Not clickable — reference only                     | v1       |
| All popups      | Summary tiles                                                                                                                       | Display only                                       | v1       |
| Whole product   | Design language, page hierarchy, visual feel                                                                                        | Unchanged                                          | Locked   |

---

## M. Open decisions and follow-ups

| ID      | Item                                                                                                                                                                                                                                                              | Impact                                                        | Owner         | Suggested default                                                                                         | Blocking? |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------- | --------- |
| OPEN-1  | Rule engine: the list of rules behind the priority queue, insight lines and diagnostic panel, and what each action opens                                                                                                                                          | A dozen interactions on the main landing screen are undefined | Product       | —                                                                                                         | **Yes**   |
| OPEN-2  | Top 5 Opportunities table — are the rows keyed on procedure, department or doctor?                                                                                                                                                                                | New table can't be built                                      | PM            | Procedure                                                                                                 | **Yes**   |
| OPEN-3  | Standard patient-list fields, used in every popup, download and attachment                                                                                                                                                                                        | Every queue and export                                        | PM            | UHID, name, date, unit, department, doctor, SLM, payor, lead age, estimate, reason, status, last activity | **Yes**   |
| OPEN-4  | Procedure Mix: how long after advice a completed procedure still counts                                                                                                                                                                                           | Doctor page                                                   | PM            | Same as service window — 7 days, unit override                                                            | No        |
| OPEN-5  | Reconcile the 52 numbered metrics (F, G, C, U, D) against the catalogue in Section E                                                                                                                                                                              | Anything in the numbered list not in Section E is unspecified | PM            | —                                                                                                         | **Yes**   |
| OPEN-6  | Name of the single approver who signs off go-live                                                                                                                                                                                                                 | Acceptance cannot complete                                    | PM            | —                                                                                                         | **Yes**   |
| OPEN-7  | ARPD per department per unit — who supplies and approves                                                                                                                                                                                                          | Pipeline value shows a sample until loaded                    | Unit Ops Head | —                                                                                                         | No        |
| OPEN-8  | Product naming — build says OCTA / CARE; brief says Aster                                                                                                                                                                                                         | Every screen heading and email template                       | PM            | —                                                                                                         | No        |
| OPEN-9  | Whether SLM contact should stop the 14-day stale clock                                                                                                                                                                                                            | A lead called yesterday still shows stale on day 14           | PM            | Leave as is                                                                                               | No        |
| OPEN-10 | UAT hospitals, periods and acceptable reconciliation tolerance                                                                                                                                                                                                    | Acceptance cannot be planned                                  | PM            | Hitech City, one full month, ±2%                                                                          | **Yes**   |
| OPEN-11 | Whether a tie-break is needed on Problem Doctors, given no minimum volume                                                                                                                                                                                         | A doctor with 3 patients can top the list                     | PM            | Leave as is                                                                                               | No        |
| OPEN-12 | "Aged out" is generated by the system, but your locked decision says lost reasons come from the operational source and the original reason is preserved. Does "aged out" sit alongside the operational reasons in the lost-reason chart, or in a separate bucket? | Lost-reason reporting and the Conversion page chart           | PM            | Separate bucket, shown next to the operational reasons                                                    | No        |
| OPEN-13 | Whether an SLM who has left the organisation still appears in the SLM Performance league for past periods                                                                                                                                                         | Historic reporting and leaver handling                        | PM            | Yes, shown with a "left" marker                                                                           | No        |

---

## N. Contradictions resolved

| #   | Earlier                                                                  | Later                                            | Final                                                                                                 | Superseded          |
| --- | ------------------------------------------------------------------------ | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ------------------- |
| 1   | Locked brief: targets show "Not configured", never zero                  | D-02: keep illustrative numbers                  | **D-31** — illustrative numbers display but never drive colour; badges grey until a real target loads | D-02                |
| 2   | D-42 (Compliance): one combined email to all ticked                      | Pipeline: one personalised email each            | **Personalised everywhere**                                                                           | Combined-email rule |
| 3   | Advised service cards were to navigate to that service's Conversion page | Detail block below already updates               | **Cards select and scroll; no redirect**                                                              | Navigate-on-tap     |
| 4   | Pipeline: assign patients to SLMs                                        | CRM owns routing                                 | **No assignment; follow-up requests only**                                                            | Assignment feature  |
| 5   | Opportunity listed as a tab                                              | Verified: it is a service view inside Conversion | **Service view**                                                                                      | Tab listing         |
| 6   | Age buckets extended to 3–6 months and 6 months+                         | Leads age out at 90 days                         | **90-day life holds; buckets trimmed to 0–14d, 15–30d, 31–60d, 61–90d**                               | 6-month buckets     |

---

## O. Final decision register

| ID   | Decision                                                                                                    | Status                      |
| ---- | ----------------------------------------------------------------------------------------------------------- | --------------------------- |
| D-01 | Role buttons removed; role from sign-in                                                                     | Confirmed                   |
| D-02 | Keep illustrative targets                                                                                   | Superseded by D-31          |
| D-03 | Full Doctor page, reached from any doctor's name                                                            | Confirmed                   |
| D-04 | Anyone with page access sees patient names and UHID                                                         | Confirmed                   |
| D-05 | Same rule for downloads and emails                                                                          | Confirmed                   |
| D-06 | OP→OPP counts when marked converted after advice                                                            | Confirmed                   |
| D-07 | Pharmacy, CT, MRI count when billed                                                                         | Confirmed                   |
| D-08 | Time window set per service, per unit                                                                       | Confirmed                   |
| D-09 | OP→IP headline includes all; separate without-ER view                                                       | Confirmed                   |
| D-10 | Group default window 7 days, unit override                                                                  | Confirmed                   |
| D-11 | Pipeline value = ARPD × pipeline volume                                                                     | Confirmed                   |
| D-12 | Revenue from the Discharge Report                                                                           | Confirmed                   |
| D-13 | Sample value until ARPD supplied, visibly marked                                                            | Confirmed                   |
| D-14 | Radiation Oncology is a department named at onboarding                                                      | Confirmed                   |
| D-15 | Five SLM rows unchanged                                                                                     | Keep as prototype           |
| D-16 | One onboarding list: department, doctor, coordinator, SLM                                                   | Confirmed                   |
| D-17 | No minimum volume — everyone ranked and coloured                                                            | Confirmed                   |
| D-18 | "Top 5 Problem Doctors" title kept                                                                          | Keep as prototype           |
| D-19 | Stale = 14 days old, not converted                                                                          | Confirmed                   |
| D-20 | Doctors log in and see only their own page                                                                  | Confirmed                   |
| D-21 | Doctor compared against same specialty, whole group                                                         | Confirmed                   |
| D-22 | Group average only — no colleague names                                                                     | Confirmed                   |
| D-23 | Doctor sees the same page, own patients only                                                                | Confirmed                   |
| D-24 | Doctor cannot download or email                                                                             | Confirmed                   |
| D-25 | SLM to Pipeline Ratio = pipeline carried per SLM                                                            | Confirmed                   |
| D-26 | Cluster League ranks on OP→IP conversion                                                                    | Confirmed                   |
| D-27 | Nudge at 2 days, SLM Head copied 2 days later                                                               | Confirmed                   |
| D-28 | Heatmap colours against target; grey where none                                                             | Confirmed                   |
| D-29 | Select All ticks only rows showing                                                                          | Confirmed                   |
| D-30 | Five priority items, plain operational wording                                                              | Confirmed                   |
| D-31 | Illustrative targets never drive colour                                                                     | Confirmed — supersedes D-02 |
| D-32 | Department & Doctor report columns unchanged                                                                | Keep as prototype           |
| D-33 | Admission Volume vs previous period and target, via toggle                                                  | Confirmed                   |
| D-34 | OP→PET on the Doctor page where the hospital offers PET                                                     | Confirmed                   |
| D-35 | Medical vs Surgical set once at hospital configuration                                                      | Confirmed                   |
| D-36 | Four levels only; Special views dropped                                                                     | Confirmed                   |
| D-37 | Lost-lead control opens the Lost-lead popup                                                                 | Keep as prototype           |
| D-38 | Alerts on unusual movement in either direction                                                              | Confirmed                   |
| D-39 | One named approver signs off everything                                                                     | Confirmed — name open       |
| D-40 | Anyone with page access can build and download reports                                                      | Confirmed                   |
| D-41 | Saved layouts shareable with the unit                                                                       | Confirmed                   |
| D-42 | Missing recipient: user told, nothing sent                                                                  | Confirmed                   |
| D-43 | Opened rows stay open when filters change                                                                   | Confirmed                   |
| D-44 | League ties broken by higher admission volume                                                               | Confirmed                   |
| D-45 | Settings changes apply immediately and are logged                                                           | Confirmed                   |
| D-46 | SLM remapping moves open pipeline to the **incoming** SLM                                                   | Confirmed                   |
| D-47 | Pipeline is as on today, since inception; **date filter has no effect on any pipeline number, on any page** | Confirmed                   |
| D-48 | Conversion credit goes to whoever is mapped at the moment of conversion                                     | Confirmed                   |
| D-49 | On mixed pages, only pipeline figures ignore the date filter; each carries an "as on today" label           | Confirmed                   |
| D-50 | Leads age out of the pipeline at **90 days**                                                                | Confirmed                   |
| D-51 | Age buckets extended and then trimmed — see D-52                                                            | Superseded by D-52          |
| D-52 | Age buckets: 0–14d · 15–30d · 31–60d · 61–90d                                                               | Confirmed                   |
| D-53 | At day 91 a lead is **marked lost with the reason "aged out"**                                              | Confirmed                   |

---

## P. Business acceptance scenarios

**Sign-in and scope**

1. Given a Unit Head at Hitech City, when she signs in, then she lands on the Hitech City Command Center, sees no tab row, sees no role buttons, and the unit name appears as plain text with no dropdown.
2. Given an SLM at Hitech City, when he signs in, then he lands on Compliance with six tabs and cannot reach Command Center or Settings by any route.
3. Given a doctor, when he signs in, then he lands on his own Doctor page showing only his patients, with no download or email control anywhere on it.
4. Given an SLM, when he opens a direct link to Settings, then he sees a message naming the admin to contact, and no data.

**Filters** 5. Given any user with dates set to June, when she moves to another page, then June is still selected. 6. Given a user with Case Mix set to Surgical, when she opens Compliance, then the Case Mix control is not shown and Compliance shows all cases, not surgical only. 7. Given that same user, when she returns to Conversion, then Case Mix is still set to Surgical. 8. Given a user on custom dates, when she taps YoY, then the date box updates itself to show the full year. 9. Given a user on YoY, when she picks custom dates, then the YoY selection switches off. 10. Given the date picker open, when she tries to pick an end date before the start date, then that date cannot be selected.

**Navigation** 11. Given a Cluster Head who has drilled cluster → unit → department → doctor, when she presses Back four times, then she passes back through each step with the same filters, ending on the cluster. 12. Given a user with a popup open, when she presses Back, then the popup closes and the page underneath is unchanged. 13. Given a user with Cardiology expanded to doctor level, when she changes the month, then Cardiology is still expanded and shows the new month's numbers.

**Drilldown** 14. Given any department table on Conversion, Advised or SLM Performance, when a row is opened, then it drills Department → Doctor → Payor → patient list. 15. Given the Cluster League, when a unit name is tapped, then that unit's Command Center opens and Back returns to the league. 16. Given the Performance Matrix, when a unit is tapped inside the Compliance row, then that unit's Compliance page opens.

**Targets and colour** 17. Given a KPI with no approved target, when the card is displayed, then the illustrative number is visible, the status badge is grey, and the heatmap cell for that metric is grey. 18. Given an admin who changes the compliance target, when he saves, then the change is live immediately, recorded with his name and the time, and the group CEO receives an email.

**Queues and selection** 19. Given a stale list of 400 patients with 30 showing after filters, when Select All is tapped, then 30 rows are ticked. 20. Given ticked rows, when nothing further is pressed, then no email is sent and no record changes. 21. Given a department with no missed captures, when the tile is tapped, then the popup opens and says there is nothing here.

**Actions and email** 22. Given four SLMs ticked in the stale list, when send is pressed, then four separate emails go out, each containing only that SLM's own patients, each attributed as "[User Name] via Command Center". 23. Given a department whose SLM has no email on file, when send is pressed, then the user is told which recipient is missing and nothing is sent. 24. Given a follow-up request sent on Monday and still open on Wednesday, then the requester receives an email; if still open on Friday, the SLM Head is copied.

**Reports and downloads** 25. Given a user filtered to June, CTI, Surgical, when she downloads the conversion report, then the file contains only those records, the filename identifies unit and period, and a header row inside lists all filters applied. 26. Given a custom report, when Generate is pressed, then a preview appears on screen before any download is possible. 27. Given a saved report scheduled weekly, then it arrives by email to the user and anyone she added.

**Pipeline and SLM remapping**
28a. Given a Unit Head with the date range set to 1–10 September, when she opens Pipeline, then the date control is not shown, a line reads "Pipeline as on [today]", and the count includes every open lead since inception regardless of when it was advised.
28b. Given that same user on SLM Performance, when she sets the date range to September, then calls and conversions show September's figures while the pipeline carried per SLM shows the position as on today, labelled accordingly.
28c. Given a lead advised 95 days ago, never converted and never marked lost, when the pipeline is displayed, then it does not appear, and it appears in the lost-lead list with the reason "aged out".
28d. Given Purnika mapped to Dr Ritesh until 15 September with 10 open leads, when the mapping moves to Priyanka on the 16th, then all 10 leads show under Priyanka from the 16th, and Purnika's calls and conversions for 1–15 September are unchanged on the SLM Performance page.
28e. Given one of those transferred leads converts on 20 September, then the conversion is credited to Priyanka.
28f. Given a pipeline list, when the age buckets are displayed, then exactly four are shown: 0–14 days, 15–30, 31–60, 61–90.

**Ranking** 28. Given two units with identical OP→IP conversion, when the league is displayed, then the unit with higher admission volume ranks first. 29. Given a doctor with three OP patients and no conversions, when the Problem Doctors list is displayed, then he appears in it, ranked and coloured like everyone else.

**Not configured** 30. Given a unit with no ARPD loaded, when Pipeline opens, then lead counts are correct and the value figure is visibly marked as a sample. 31. Given a unit with no PET service, then no PET card appears on that unit or on any of its doctors, and the cluster PET figure is unaffected by that unit.

**Print and phone** 32. Given a Unit Head on a phone, when she opens Command Center, then cards stack one per row and every table scrolls inside its own frame without moving the page.

---

## Q. Completeness checklist

- [x] All prototype pages reviewed
- [x] All personas and scope rules confirmed
- [x] All important clicks have outcomes — except the rule-engine actions (OPEN-1)
- [x] All filters have default, choices, scope, reset and no-match behaviour
- [x] All drilldowns, popups and queues specified
- [ ] **All 52 metric requirements represented** — Section E covers everything in the build; the numbered list needs reconciling (OPEN-5)
- [x] PET, OPP, CTI, Radiation Oncology, SLM, Pipeline, Lost, Revenue, Pharmacy, CT, MRI rules addressed
- [x] Patient-detail visibility confirmed by persona
- [x] Reports and downloads specified
- [x] Actions, emails, SLA and escalation specified
- [x] Settings and admin behaviour specified
- [x] Empty, not-configured, sample and error states specified
- [ ] **Named business owners and approvers captured** — one name outstanding (OPEN-6)
- [ ] **UAT scenarios and approvers captured** — scenarios written; hospitals, periods and tolerance outstanding (OPEN-10)
- [x] No unresolved contradiction
- [x] Every open item has an owner and a blocking status
- [x] No technical implementation question was put to the PM
