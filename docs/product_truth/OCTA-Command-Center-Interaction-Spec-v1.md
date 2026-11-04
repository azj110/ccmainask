# OCTA Command Center — Interaction Specification

**Version:** 1.0
**Date:** 12 September 2026
**Source build:** `OCTA-Command-Center-Dashboard__v20.html`
**Status:** Decisions captured in interview. Items marked **OPEN** still need a decision.
**Prepared for:** Product & Engineering

---

## How to read this document

Section 1 sets **global rules** (G1–G14). They apply everywhere. Screen tables reference them by ID rather than repeating them.

Section 3 has one table per screen. Columns:

- **Today** — what the v20 build does now
- **Intended** — what it should do
- **Carries** — which filter state travels with the click
- **Empty** — what shows when there is no data
- **Notes** — build gaps, changes, open items

Back behaviour is uniform (G3), so it is not repeated per row. Empty-state behaviour is uniform (G8) and is only noted where it differs.

---

## 1. Global rules

| ID      | Rule                                                                                                                                                                                                                                                                                                                                                         |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **G1**  | **Two user classes.** _Leadership_ (Unit Head, Cluster Head, Group CEO) have no tab row — they land on their own Command Center and reach everything by drilling. _Operational_ (Ops Head, OPD Manager, SLM Head, Coordinators, SLMs, Finance) have a tab row and are scoped to their own unit.                                                              |
| **G2**  | **Role is set at login,** not switched in the UI. The three role buttons are removed from the build.                                                                                                                                                                                                                                                         |
| **G3**  | **Back** restores the exact prior screen with its full filter state. One step per press, however deep. It survives tab switches. With a pop-up open, Back closes the pop-up and leaves the user in place.                                                                                                                                                    |
| **G4**  | **Breadcrumb** is fully clickable at every level; tapping a level jumps straight there.                                                                                                                                                                                                                                                                      |
| **G5**  | **Filters persist** across tabs, drill-downs and returns. Nothing resets on navigation. **Exception: no pipeline figure anywhere responds to the date filter** — pipeline is always the position as on today, since inception (see Pipeline).                                                                                                                |
| **G6**  | **Hidden filters are never applied.** If a filter is not shown on a page, that page shows unfiltered data for that dimension. The user's choice is retained and reapplied when they return to a page where it is shown.                                                                                                                                      |
| **G7**  | **Pop-up vs full page.** Patient-level lists open as pop-ups. Aggregate analysis opens as a full page.                                                                                                                                                                                                                                                       |
| **G8**  | **Zero is always clickable.** The destination opens and shows a clear "nothing here" message. No greying out, no hiding.                                                                                                                                                                                                                                     |
| **G9**  | **Standard patient-list pop-up** offers exactly three actions: view, download to Excel, email. Summary tiles inside pop-ups are display only. Filters inside pop-ups clear on close.                                                                                                                                                                         |
| **G10** | **Charts are drillable.** Tapping a bar or segment drills into what it represents. Tapping a point on a trend line shows a small box with that month's numbers only — it does not navigate.                                                                                                                                                                  |
| **G11** | **Tables are sortable.** Any column heading, on any table. Sort resets on leaving the table.                                                                                                                                                                                                                                                                 |
| **G12** | **Standard drill chain: Department → Doctor → Payor → Patient list.** Applies on Conversion, Advised and (below SLM level) SLM Performance.                                                                                                                                                                                                                  |
| **G13** | **Email** is composed inside the dashboard, never handed to Outlook or Gmail. Template pre-filled; To pre-filled from the staff list with a search box to add more; CC and BCC available; summary in the body, full list attached as Excel. Where several recipients are ticked, **each gets their own personalised email containing only their own items.** |
| **G14** | **Exports** match the filters on screen exactly. Every file carries an identifying filename _and_ a header row inside listing the filters applied.                                                                                                                                                                                                           |

---

## 2. Visibility matrix

|                 | Unit Head   | Cluster Head        | Group CEO            | Ops Head / OPD Mgr / SLM Head / Finance | Coordinators / SLMs | Admin       |
| --------------- | ----------- | ------------------- | -------------------- | --------------------------------------- | ------------------- | ----------- |
| Tab row         | —           | —                   | —                    | ✅                                      | ✅                  | ✅          |
| Command Center  | ✅ Unit     | ✅ Cluster          | ✅ Group             | —                                       | —                   | —           |
| Compliance      | via drill   | via drill           | via drill            | ✅                                      | ✅                  | ✅          |
| Conversion      | via drill   | via drill           | via drill            | ✅                                      | ✅                  | ✅          |
| Advised         | via drill   | via drill           | via drill            | ✅                                      | ✅                  | ✅          |
| Pipeline        | via drill   | via drill           | via drill            | ✅                                      | ✅                  | ✅          |
| SLM Performance | via drill   | via drill           | via drill            | ✅                                      | ✅                  | ✅          |
| Reports         | ✅          | ✅                  | ✅                   | ✅                                      | ✅                  | ✅          |
| Settings        | —           | —                   | —                    | —                                       | —                   | ✅          |
| Data scope      | Own unit    | Own cluster → units | All clusters → units | Own unit                                | Own unit            | Per config  |
| League tables   | Full, named | Full, named         | Full, named          | Full, named                             | Full, named         | Full, named |

**Operational tab row:** Compliance · Conversion · Advised · Pipeline · SLM Performance · Reports.

**Access control** is configured per user in Settings: **role + unit + per-page ticks.** The matrix above is the default the role provides; the ticks can narrow it.

---

## 3. Interaction tables

### 3.1 Global chrome

| #   | Element                             | Today                                               | Intended                                                                                                  | Carries     | Notes                |
| --- | ----------------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------- | -------------------- |
| C1  | Role buttons (Unit/Cluster/Group)   | Switches persona and view                           | **Removed**                                                                                               | —           | Role from login (G2) |
| C2  | Tab row (8 tabs)                    | Visible to all; wipes drill history                 | **Leadership: removed.** Operational: 6 tabs, history preserved                                           | All filters | Change from build    |
| C3  | User menu (top right)               | Does not exist                                      | Name + unit; menu with Settings (admin only) and Log out                                                  | —           | New                  |
| C4  | Back                                | Stack pop, effectively depth 1, wiped by tab clicks | Full stack, one step per press, survives tabs, closes pop-ups                                             | Full state  | G3                   |
| C5  | Breadcrumb                          | Static label                                        | Every level tappable                                                                                      | Full state  | G4                   |
| C6  | Unit dropdown                       | Live dropdown for all                               | Leadership: live. Operational: **hidden**, unit name as plain text                                        | —           |                      |
| C7  | Advised / OP switch                 | Applies on some views                               | Applies on **every** page                                                                                 | —           |                      |
| C8  | Payor (All / CTI / Non-CTI)         | Global                                              | Applies on **every** page                                                                                 | —           |                      |
| C9  | Case Mix (All / Medical / Surgical) | Global                                              | Shown on **Conversion, Advised, Pipeline, SLM only.** Hidden and not applied elsewhere; choice remembered | —           | G6                   |
| C10 | Period (MoM / QoQ / YoY)            | Coexists with date range                            | **Overrides** the date range. Date box auto-updates to the real range (e.g. Jan–Dec 2026)                 | —           |                      |
| C11 | Date picker trigger                 | Opens panel                                         | Unchanged                                                                                                 | —           |                      |
| C12 | Date presets (9)                    | Sets range                                          | Sets range, closes panel, **switches Period off**                                                         | —           |                      |
| C13 | From / To fields                    | No validation                                       | **Invalid dates not selectable** — out-of-range, future and reversed dates greyed out at source           | —           | Change from build    |
| C14 | Cancel / Apply                      | Standard                                            | Apply also switches Period off                                                                            | —           |                      |
| C15 | Point in Time / Trendline           | Shown on Compliance, Conversion, OPP                | Shown **only where trend charts exist**: Compliance, Conversion, OPP, **Advised (new)**. Hidden elsewhere | —           |                      |
| C16 | Pop-up ✕ / tap outside              | Closes                                              | Unchanged; Back also closes (G3)                                                                          | —           |                      |

---

### 3.2 Command Center

Landing screen for leadership. Not visible to operational users.

| #    | Element                                    | Today                                 | Intended                                                                                                       | Carries                  | Notes                      |
| ---- | ------------------------------------------ | ------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------ | -------------------------- |
| CC1  | KPI card — Compliance                      | → Compliance page                     | Unchanged                                                                                                      | All filters              |                            |
| CC2  | KPI card — Advised %                       | → Conversion page                     | **→ Advised page**                                                                                             | All filters              | Corrected                  |
| CC3  | KPI card — OP→IP                           | → Conversion, Admission service       | Unchanged                                                                                                      | All filters              |                            |
| CC4  | KPI card — OP→OPP                          | → Conversion, OPP service             | Unchanged                                                                                                      | All filters              |                            |
| CC5  | KPI card — LINAC                           | → Conversion, LINAC service           | Unchanged                                                                                                      | All filters              |                            |
| CC6  | KPI cards — PET-CT, CT, MRI, Pharmacy, Lab | → Advised page, that service          | Unchanged                                                                                                      | All filters              |                            |
| CC7  | ⓘ mark and status chip                     | Hover tooltip only                    | **Tap** opens pop-up: definition + how it is calculated                                                        | —                        | Unreachable on touch today |
| CC8  | Mini graph inside card                     | Same as card                          | Opens the full page **on the trend view**                                                                      | All filters              |                            |
| CC9  | Insight lines (10)                         | → relevant page only                  | Drill **all the way**: correct page, correct department, already expanded. Dates unchanged                     | All filters + department |                            |
| CC10 | Priority queue action buttons              | Rule-engine generated                 | Perform their action (page / pop-up / composer). Queue is **live** — items clear themselves, no manual ticking | All filters + context    | **OPEN-1**                 |
| CC11 | Diagnostic panel buttons                   | Rule-engine generated                 | —                                                                                                              | —                        | **OPEN-1**                 |
| CC12 | MoM service tabs (7)                       | Switches table below                  | Unchanged, in place                                                                                            | —                        | _Inferred_ — confirm       |
| CC13 | Compliance visual links (2)                | → Compliance page                     | → Compliance page, **that department expanded**                                                                | All filters + department |                            |
| CC14 | Capacity-gap department rows               | Expand in place                       | Unchanged                                                                                                      | —                        |                            |
| CC15 | "All departments →"                        | Pop-up                                | Unchanged                                                                                                      | All filters              |                            |
| CC16 | Missed-captures link                       | Pop-up                                | Unchanged (G9)                                                                                                 | All filters              |                            |
| CC17 | Capacity-gap chart                         | → missed-captures pop-up              | Tap a bar → **that department's** missed-captures pop-up                                                       | All filters + department | G10                        |
| CC18 | Advised-department link                    | → Advised page                        | Unchanged                                                                                                      | All filters              |                            |
| CC19 | Send leads — Surgical                      | `mailto:` Ops Head, hardcoded figures | **Composer** (G13)                                                                                             | All filters              |                            |
| CC20 | Send leads — Medical                       | `mailto:` Ops Head                    | **Composer** (G13)                                                                                             | All filters              |                            |
| CC21 | Never-called link                          | Pop-up                                | Unchanged (G9)                                                                                                 | All filters              |                            |
| CC22 | Metric owner tag                           | Pop-up                                | Pop-up: owner details + email them via composer                                                                | —                        |                            |
| CC23 | Focus tabs                                 | Switches in place                     | Unchanged                                                                                                      | —                        | _Inferred_ — confirm       |
| CC24 | Focus document rows                        | Expand in place                       | Unchanged                                                                                                      | —                        | _Inferred_ — confirm       |
| CC25 | Month-on-month table cells                 | Not clickable                         | **Stays not clickable** — reference only                                                                       | —                        | Explicit decision          |
| CC26 | Point in Time / Trendline                  | Hidden                                | Remains hidden                                                                                                 | —                        | Card sparklines always on  |

---

### 3.3 Compliance

| #    | Element                            | Today                         | Intended                                                                                        | Carries               | Notes   |
| ---- | ---------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------- | --------------------- | ------- |
| CM1  | Captured-not-billed box            | Pop-up                        | Pop-up patient list (G9)                                                                        | All filters           |         |
| CM2  | Billed-not-captured box            | Pop-up                        | Pop-up patient list (G9)                                                                        | All filters           |         |
| CM3  | "Alert a department's SLM"         | Pop-up list, one ✉ per row   | Pop-up list of departments below target; **tick several**; one personalised email per SLM (G13) | All filters           | Changed |
| CM4  | "Alert a coordinator's SLM"        | Pop-up list, one ✉ per row   | Same, for coordinators                                                                          | All filters           | Changed |
| CM5  | Department row                     | Expands to doctors            | Unchanged                                                                                       | —                     |         |
| CM6  | Doctor row                         | No action                     | **Drills to that doctor's missed prescriptions** (pop-up)                                       | All filters + doctor  | New     |
| CM7  | Coordinator row                    | Expands                       | Unchanged                                                                                       | —                     |         |
| CM8  | ✉ buttons (dept / coord / doctor) | `mailto:` with hardcoded text | Composer (G13)                                                                                  | All filters           |         |
| CM9  | 6 trend charts                     | Static                        | Tap a point → that month's numbers (G10)                                                        | —                     |         |
| CM10 | OCTA vs EMR split bar              | Static                        | Tap a segment → drills into it (G10)                                                            | All filters + segment |         |
| CM11 | Column headings                    | Not sortable                  | Sortable (G11)                                                                                  | —                     |         |
| CM12 | Case Mix filter                    | Shown                         | **Hidden** on this page (C9)                                                                    | —                     |         |
| CM13 | Point in Time / Trendline          | Shown                         | Retained                                                                                        | —                     |         |

---

### 3.4 Conversion

Container with service tabs; each service renders its own view below.

| #    | Element                           | Today                                            | Intended                                                                     | Carries               | Notes                  |
| ---- | --------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------- | --------------------- | ---------------------- |
| CV1  | Service tabs                      | Switch view below                                | Unchanged. Page **always opens on Admission**                                | All filters           |                        |
| CV2  | Funnel (Admission view)           | Static                                           | Tap a stage → **those patients** (pop-up)                                    | All filters + stage   | New                    |
| CV3  | Department table                  | Only Cardiology expands                          | **All rows expand.** Drill: Department → Doctor → Payor → patient list (G12) | All filters + level   | Build gap + new levels |
| CV4  | Column headings                   | `setConvSort` on some                            | Sortable throughout (G11)                                                    | —                     |                        |
| CV5  | Column show/hide panel            | Opens chooser                                    | Unchanged                                                                    | —                     |                        |
| CV6  | Save template / template dropdown | Saved to browser only                            | **Saved to the user's account**, private, follows them across devices        | —                     | Changed                |
| CV7  | Download report                   | Downloads                                        | G14                                                                          | All filters           |                        |
| CV8  | Lost leads tile                   | Pop-up + filters + email + download + select-all | Standard pattern (G9); internal filters clear on close                       | All filters           |                        |
| CV9  | Lead source tile                  | Pop-up                                           | Standard pattern (G9)                                                        | All filters           |                        |
| CV10 | Moved-to-another-hospital tile    | Pop-up                                           | Standard pattern (G9)                                                        | All filters           |                        |
| CV11 | Reconciliation tile               | Pop-up + 4 filters + email                       | Standard pattern (G9); filters clear on close                                | All filters           |                        |
| CV12 | Lost-reason / lead-source charts  | Static                                           | Tap a segment → drills into it (G10)                                         | All filters + segment |                        |
| CV13 | 6 trend charts                    | Static                                           | Tap a point → month's numbers (G10)                                          | —                     |                        |
| CV14 | Case Mix filter                   | Shown                                            | Retained                                                                     | —                     |                        |
| CV15 | Point in Time / Trendline         | Shown                                            | Retained                                                                     | —                     |                        |

---

### 3.5 Advised

| #    | Element                                               | Today                               | Intended                                                 | Carries                 | Notes                  |
| ---- | ----------------------------------------------------- | ----------------------------------- | -------------------------------------------------------- | ----------------------- | ---------------------- |
| AD1  | Service cards (PET-CT, CT, MRI, LINAC, Pharmacy, Lab) | Select service, refresh block below | Unchanged, **plus auto-scroll down to the detail block** | All filters + service   | Confirmed: no redirect |
| AD2  | ⓘ / status chip on cards                              | Hover                               | Tap → definition pop-up                                  | —                       | As CC7                 |
| AD3  | Trend chart                                           | Static                              | Tap a point → month's numbers (G10)                      | —                       |                        |
| AD4  | Breakup doughnut                                      | Static                              | Tap a segment → drills into it (G10)                     | All filters + segment   |                        |
| AD5  | Department table                                      | Expands                             | Department → Doctor → Payor → patient list (G12)         | All filters + level     | New levels             |
| AD6  | Column headings                                       | Not sortable                        | Sortable (G11)                                           | —                       |                        |
| AD7  | Top 5 Advised Procedures & Surgeries                  | Static                              | Tap a row → **patients behind it**                       | All filters + procedure | New                    |
| AD8  | Top 5 Diagnosis — Medical Management                  | Static                              | Tap a row → **patients behind it**                       | All filters + diagnosis | New                    |
| AD9  | Case Mix filter                                       | Shown                               | Retained                                                 | —                       |                        |
| AD10 | Point in Time / Trendline                             | **Hidden**                          | **Shown** — page has a trend chart                       | —                       | Change from build      |

---

### 3.6 Pipeline

> **Pipeline is an as-on-date position.** It shows every lead open right now, counting from inception, and **does not respond to the date filter** — here or anywhere else in the product. A lead leaves the pipeline when it converts, is marked lost, or reaches **90 days**, at which point it is marked lost with the reason "aged out". Age buckets: 0–14d · 15–30d · 31–60d · 61–90d.

| #    | Element                              | Today                                  | Intended                                                                                                   | Carries                                | Notes                   |
| ---- | ------------------------------------ | -------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------- | ----------------------- |
| PL0  | Date range control                   | Shown and applied                      | **Not shown.** Replaced by a line reading "Pipeline as on [today]"                                         | —                                      | New                     |
| PL1  | Full pipeline tile                   | Pop-up                                 | Pop-up, full open-case list (G9), as on today                                                              | All filters **except date**            |                         |
| PL2  | 4 age bucket tiles + challenge tiles | Pop-up filtered                        | Unchanged (G9)                                                                                             | All filters **except date**, + segment | Buckets trimmed to four |
| PL3  | Age chart                            | Static                                 | Tap a bar → that age band's list (G10)                                                                     | All filters except date, + band        |                         |
| PL4  | Challenge chart                      | Static                                 | Tap a bar → that challenge's list (G10)                                                                    | All filters except date, + reason      |                         |
| PL5  | Patient row (SLM name shown)         | No action                              | **"Ask for follow-up"** → composer, addressed to that patient's own SLM                                    | All filters + patient                  | New                     |
| PL6  | "Work now" ×2                        | One-shot email to all SLMs, no preview | Opens the stale list **grouped by SLM**; tick who to chase; one personalised email each (G13)              | All filters                            | Changed                 |
| PL7  | 2-day nudge                          | Does not exist                         | If a chased case is still open after 2 days, the requester gets an **email**; SLM Head copied 2 days later | —                                      | New                     |
| PL13 | Lead at day 91                       | Stays open forever                     | **Marked lost, reason "aged out"**, leaves the pipeline                                                    | —                                      | New                     |
| PL8  | Download UHID list                   | Downloads                              | G14                                                                                                        | All filters                            |                         |
| PL9  | Clear preset                         | Resets tile filter in pop-up           | Unchanged                                                                                                  | —                                      |                         |
| PL10 | Column headings                      | Not sortable                           | Sortable (G11)                                                                                             | —                                      |                         |
| PL11 | Case Mix filter                      | Shown                                  | Retained                                                                                                   | —                                      |                         |
| PL12 | Point in Time / Trendline            | Hidden                                 | Remains hidden — no trend charts                                                                           | —                                      |                         |

> **Explicitly out of scope:** assigning patients to SLMs. SLM routing is owned by the CRM. The dashboard only requests follow-up from the SLM already named on the record.

> **SLM remapping.** When an SLM is reassigned, leaves, or joins, **open pipeline moves to the incoming SLM** from the date of the change and shows under her name from then on. Calls and conversions already closed stay with the outgoing SLM in the periods they occurred. A lead that converts after the transfer is credited to **whoever is mapped at the moment of conversion**.

---

### 3.7 SLM Performance

| #   | Element                       | Today                     | Intended                                                                                  | Carries                 | Notes                  |
| --- | ----------------------------- | ------------------------- | ----------------------------------------------------------------------------------------- | ----------------------- | ---------------------- |
| SL1 | Calls tile                    | Pop-up                    | Standard pattern (G9)                                                                     | All filters             |                        |
| SL2 | Conversion tile               | Pop-up                    | Standard pattern (G9)                                                                     | All filters             |                        |
| SL3 | SLM row                       | Only Jethwani expands     | **All rows expand** → Department → Doctor → Payor → patient list                          | All filters + level     | Build gap + new levels |
| SL4 | Patient row                   | No action                 | "Ask for follow-up" → composer to that SLM                                                | All filters + patient   | New                    |
| SL5 | League table                  | Full, named, for everyone | Unchanged — individual SLMs and coordinators see the full table                           | —                       | Explicit decision      |
| SL9 | Pipeline figures on this page | Follow the date filter    | **Ignore the date filter**; labelled "as on today". Calls and conversions still follow it | All filters except date | New                    |
| SL6 | Column headings               | Not sortable              | Sortable (G11)                                                                            | —                       |                        |
| SL7 | Case Mix filter               | Shown                     | Retained                                                                                  | —                       |                        |
| SL8 | Point in Time / Trendline     | Hidden                    | Remains hidden                                                                            | —                       |                        |

---

### 3.8 Cluster / Group

Reached as the Cluster Head's and Group CEO's own Command Center, per their login role.

| #    | Element                    | Today                          | Intended                                                                                   | Carries                     | Notes   |
| ---- | -------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------ | --------------------------- | ------- |
| CL1  | Cluster selector           | Switches cluster               | Unchanged                                                                                  | All filters                 |         |
| CL2  | KPI matrix metric row      | Expands to units               | Unchanged                                                                                  | —                           |         |
| CL3  | Unit inside the matrix     | → that unit                    | → **that unit's page for that specific metric** (e.g. their Compliance page)               | All filters + unit + metric |         |
| CL4  | Unit name in league table  | → unit view, flips role button | → **that unit's Command Center.** No role flip. Back returns to the cluster                | All filters + unit          | Changed |
| CL5  | League service selector    | Switches service               | Unchanged                                                                                  | —                           |         |
| CL6  | League sort                | Sortable                       | Unchanged (G11)                                                                            | —                           |         |
| CL7  | Stale drill                | Pop-up                         | Standard pattern (G9)                                                                      | All filters                 |         |
| CL8  | Email HCO / Email all HCOs | `mailto:`                      | Composer; one personalised email each (G13)                                                | All filters                 |         |
| CL9  | Group vitals tiles         | Static                         | Tap → **clusters ranked best to worst** for that metric; open a cluster → its units ranked | All filters + metric        | New     |
| CL10 | Group queue rows           | Static                         | Drill all the way, as CC9                                                                  | All filters + context       | New     |
| CL11 | Case Mix filter            | Shown                          | Hidden (C9)                                                                                | —                           |         |
| CL12 | Point in Time / Trendline  | Hidden                         | Remains hidden                                                                             | —                           |         |

**Group drill path:** Group → Cluster → Unit → that unit's Command Center or metric page.

---

### 3.9 Opportunity (OPP service view, inside Conversion)

| #   | Element                                        | Today          | Intended                                                                                                              | Carries               | Notes      |
| --- | ---------------------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------- | ---------- |
| OP1 | 2 drill tiles                                  | Pop-up         | Standard pattern (G9)                                                                                                 | All filters           |            |
| OP2 | Download report                                | Downloads      | G14                                                                                                                   | All filters           |            |
| OP3 | Split doughnut, department chart               | Static         | Tap a segment → drills into it (G10)                                                                                  | All filters + segment |            |
| OP4 | 6 trend charts                                 | Static         | Tap a point → month's numbers (G10)                                                                                   | —                     |            |
| OP5 | Own PIT / Trendline panels                     | Present        | Retained                                                                                                              | —                     |            |
| OP6 | **Top 5 Opportunities — Advised vs Converted** | Does not exist | **New table.** Columns: opportunity, advised, converted, conversion %. Sortable (G11). Tap a row → patients behind it | All filters + row     | **OPEN-2** |

---

### 3.10 Reports

| #    | Element                      | Today                              | Intended                                                                                                      | Carries                        | Notes |
| ---- | ---------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------ | ----- |
| RP1  | Export flash report to Excel | Downloads                          | G14                                                                                                           | All filters                    |       |
| RP2  | Flash column toggle          | Show/hide columns                  | Unchanged                                                                                                     | —                              |       |
| RP3  | Flash grid cells             | Static                             | **Tap any cell → the patients behind that number**                                                            | All filters + doctor + measure | New   |
| RP4  | Export MoM to Excel          | Downloads                          | G14                                                                                                           | All filters                    |       |
| RP5  | Open / Close custom report   | Opens builder                      | Unchanged                                                                                                     | —                              |       |
| RP6  | Generate                     | Builds on screen                   | Unchanged                                                                                                     | All filters                    |       |
| RP7  | Download Excel               | Downloads                          | G14                                                                                                           | All filters                    |       |
| RP8  | Download PDF                 | `window.document.write` print view | G14; retain print layout                                                                                      | All filters                    |       |
| RP9  | Save custom report           | Does not exist                     | **Save by name** to the user's account; syncs across devices                                                  | —                              | New   |
| RP10 | Schedule                     | Does not exist                     | **Any report, daily or weekly, by email.** Recipient defaults to the user; others addable from the staff list | Saved filters                  | New   |
| RP11 | Column headings              | Not sortable                       | Sortable (G11)                                                                                                | —                              |       |
| RP12 | Case Mix / PIT / Trendline   | Hidden                             | Remain hidden                                                                                                 | —                              |       |

---

### 3.11 Settings — admin only

| #   | Element                | Today          | Intended                                                                                           | Notes         |
| --- | ---------------------- | -------------- | -------------------------------------------------------------------------------------------------- | ------------- |
| ST1 | + Add user             | `alert()` stub | Form: **role + unit + per-page ticks.** Writes to CarePro identity service                         | Stub replaced |
| ST2 | Edit user              | `alert()` stub | Same form, pre-filled                                                                              | Stub replaced |
| ST3 | Apply thresholds       | Saves          | **Group-wide, one standard** — no per-unit override. Logged; **CEO emailed when a target changes** |               |
| ST4 | Save status bands      | Saves          | Group-wide; logged                                                                                 |               |
| ST5 | Save exception rules   | Saves          | Logged                                                                                             |               |
| ST6 | Test exception         | Runs rule      | Runs against current data, shows what would fire                                                   |               |
| ST7 | Save metric owners     | Saves          | **Per unit, per metric**                                                                           |               |
| ST8 | Change log             | Does not exist | **New** — who changed what and when, visible in Settings                                           | New           |
| ST9 | Threshold input fields | No validation  | Validate at source, as C13                                                                         |               |

---

## 4. Pop-up catalogue

All twelve follow **G9**: view, download to Excel, email. Summary tiles inside are display only. Internal filters clear on close. Closed by ✕, tapping outside, or Back (G3).

| Pop-up                        | Opened from                               | Contents                      | Extra actions                      |
| ----------------------------- | ----------------------------------------- | ----------------------------- | ---------------------------------- |
| Captured not billed           | Compliance CM1                            | Patient list                  | —                                  |
| Billed not captured           | Compliance CM2; Command Center rule chips | Patient list                  | —                                  |
| Alert department SLMs         | Compliance CM3                            | Departments below target      | Tick several → personalised emails |
| Alert coordinator SLMs        | Compliance CM4                            | Coordinators below target     | Tick several → personalised emails |
| Missed prescriptions          | Compliance CM6                            | Patient list for one doctor   | —                                  |
| Lost leads                    | Conversion CV8                            | Patient list + 6 filters      | Tick rows, select-all              |
| Lead source                   | Conversion CV9                            | Patient list                  | —                                  |
| Moved to another hospital     | Conversion CV10                           | Patient list                  | —                                  |
| Reconciliation                | Conversion CV11                           | Patient list + 4 filters      | —                                  |
| Pipeline full / segment       | Pipeline PL1, PL2                         | Open cases, SLM named per row | Ask for follow-up                  |
| Stale (grouped by SLM)        | Pipeline PL6; Cluster CL7                 | Stale cases grouped by SLM    | Tick SLMs → personalised emails    |
| SLM calls / SLM conversion    | SLM SL1, SL2                              | Patient list                  | —                                  |
| OPP leakage tiles             | Opportunity OP1                           | Patient list                  | —                                  |
| All departments — opportunity | Command Center CC15                       | Department list, expandable   | —                                  |
| Never called                  | Command Center CC21                       | Patient list                  | —                                  |
| Metric owner                  | Command Center CC22                       | Owner details                 | Email via composer                 |
| Metric definition             | Any ⓘ or status chip                      | Definition + calculation      | —                                  |

---

## 5. Open questions

| ID         | Question                                                                                                                                                            | Blocks           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| **OPEN-1** | The rule engine drives the priority queue, its action chips and the diagnostic panel buttons. Need the full rule list and the intended destination for each action. | CC10, CC11       |
| **OPEN-2** | The new "Top 5 Opportunities — Advised vs Converted" table: are the five rows keyed on procedure, department or doctor?                                             | OP6              |
| **OPEN-3** | Which fields appear in the standard patient list (UHID, name, doctor, department, payor, value, age, SLM)? Needs one definition used everywhere.                    | G9               |
| **OPEN-4** | Focus section tabs and document rows, and the MoM service tabs on Command Center — behaviour inferred from the build, not confirmed.                                | CC12, CC23, CC24 |
| **OPEN-5** | The LINAC view has its own "Top 5 RT Procedures" and "Top 5 Diagnoses". Assumed to behave as AD7/AD8 — confirm.                                                     | LINAC view       |
| **OPEN-6** | Wording of the follow-up request email template, and of the 2-day nudge.                                                                                            | PL5, PL7         |
| **OPEN-7** | Delivery time for scheduled reports, and behaviour when a scheduled report has no data.                                                                             | RP10             |
| **OPEN-8** | Does a Cluster Head drilling into a unit see that unit's Command Center in full, including anything unit-private?                                                   | CL4              |
| **OPEN-9** | Data retention for the Settings change log.                                                                                                                         | ST8              |

---

## 6. Change log

Decisions that override the v20 build.

| #   | Change                           | From                                            | To                                                                         |
| --- | -------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------- |
| 1   | Role switching                   | Three buttons in the header                     | Set at login; buttons removed                                              |
| 2   | Navigation for leadership        | Tab row                                         | No tabs; drill-driven from Command Center                                  |
| 3   | Navigation for operational users | Same tabs as everyone                           | Six tabs, unit-scoped, no Command Center                                   |
| 4   | Top-right corner                 | Role buttons                                    | User menu: name, unit, Settings (admin), Log out                           |
| 5   | Back after a tab click           | History wiped                                   | History preserved                                                          |
| 6   | Back depth                       | Effectively one level                           | Full stack, one step per press                                             |
| 7   | Back with a pop-up open          | Exits the screen                                | Closes the pop-up in place                                                 |
| 8   | Breadcrumb                       | Static label                                    | Fully clickable                                                            |
| 9   | Advised % KPI card               | → Conversion                                    | → Advised                                                                  |
| 10  | ⓘ and status chips               | Hover only                                      | Tap opens definition pop-up                                                |
| 11  | Charts                           | 1 of 30 interactive                             | All drillable                                                              |
| 12  | Tables                           | 1 sortable                                      | All sortable                                                               |
| 13  | Department tables                | Cardiology only                                 | All rows                                                                   |
| 14  | SLM rows                         | Jethwani only                                   | All rows                                                                   |
| 15  | Drill depth                      | Department → Doctor                             | Department → Doctor → Payor → Patients                                     |
| 16  | Doctor-level compliance          | No drill                                        | Drills to missed prescriptions                                             |
| 17  | Top 5 tables                     | Static                                          | Drill to patients                                                          |
| 18  | Flash report grid                | Static                                          | Every cell drills to patients                                              |
| 19  | Email                            | `mailto:` with hardcoded recipients and figures | In-dashboard composer, staff-list recipients, CC/BCC, summary + attachment |
| 20  | Multi-recipient alerts           | One combined email                              | One personalised email per recipient                                       |
| 21  | Exports                          | Unqualified files                               | Match on-screen filters; identifying filename + header row                 |
| 22  | Column layout templates          | Browser storage                                 | User account, syncs across devices                                         |
| 23  | Custom reports                   | Rebuilt each time                               | Saveable by name                                                           |
| 24  | Report delivery                  | On-demand download only                         | Schedulable daily or weekly                                                |
| 25  | Date validation                  | None                                            | Invalid dates not selectable                                               |
| 26  | Period vs date range             | Coexist ambiguously                             | Period overrides; date box auto-updates; custom dates cancel Period        |
| 27  | Hidden filters                   | Applied silently                                | Never applied when hidden                                                  |
| 28  | Case Mix scope                   | Global                                          | Conversion, Advised, Pipeline, SLM only                                    |
| 29  | Trendline switch                 | Compliance, Conversion, OPP                     | Wherever trend charts exist — adds Advised, hidden elsewhere               |
| 30  | Zero values                      | Undefined                                       | Always clickable, clear empty state                                        |
| 31  | Pipeline follow-up               | One-shot email to all SLMs                      | Grouped list, tick to chase, personalised emails, 2-day nudge              |
| 32  | Settings — access control        | Two `alert()` stubs                             | Real form: role + unit + page ticks                                        |
| 33  | Settings — thresholds            | Editable, no trace                              | Group-wide, logged, CEO notified on target change                          |
| 34  | Settings — metric owners         | Flat list                                       | Per unit, per metric                                                       |
| 35  | OPP view                         | —                                               | New Top 5 Advised vs Converted table                                       |
| 36  | MoM table on Command Center      | Static                                          | Confirmed static — deliberate, not a gap                                   |
| 37  | Pop-up summary tiles             | Static                                          | Confirmed static — deliberate                                              |
| 38  | Pop-up internal filters          | Persist in session                              | Clear on close                                                             |
