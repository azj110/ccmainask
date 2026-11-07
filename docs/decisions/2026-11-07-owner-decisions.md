# Owner Decisions — Nov 7 2026

## Typed email recipients

Typed addresses are for the company's own domains. An Admin keeps the approved domains in Settings (setting `typedEmailDomains`, audited as `settings.update`); the list is empty until saved.

- A typed address is accepted only if its exact domain is listed, compared case-insensitively. A subdomain counts only when listed itself.
- The server checks at compose and at send. With an empty list, typing is refused and the sender is told an Admin must add the domain.
- Staff-list picks are unaffected. Typed addresses on CC and BCC follow the same rule. A CC or BCC that is already authorized staff for the unit is treated as staff, because those boxes are free text and have no staff picker.
- Attached patient lists to typed addresses stay refused.

Pending owner confirmation, applied for now:

- A CC or BCC that is already authorized staff for the unit stays exempt from the list. A staff member with a personal address therefore passes.
- A staff email with no patient list attached may CC or BCC a non-staff address on an approved domain.
- A staff address typed into To counts as typed, so it needs an approved domain.

## HCO contact

The HCO contact stays the unit's Unit Head. No change.

## First automatic send

The first automatic send starts fresh. Items due before the switch-on moment are skipped, not sent, and audit-logged as `scheduler.skipped`. This covers nudges, the 4-day SLM Head copy and alerts. Scheduled reports resume at their next normal slot. Switching off and on again applies the same rule from the newest switch-on.

An alert is one per unit, metric and closed Monday to Sunday week (owner decision, D-38 alerts). It falls due when that week closes, on the Monday. The switch-on's own IST day counts as due before it, so a week due on or before that day is skipped, and alerts start with the next week to close.

## Revenue with no billing feed

In the Conversion page's Hospital Actuals card, the revenue of a selection with any unit that has no billing feed (no `care.master`, for example Raipur) is labelled Lead revenue. The figure itself is unchanged.

## SLM report Advised to IP

Advised to IP shows the same value as Won % (won ÷ advised), row and total.

## Capacity block priced in rupees

The Compliance opportunity (capacity gap) block stays in rupees, as v21 shows it (owner rule: v21 wins). This is recorded against PRD 407, "priced in compliance points, never in rupees". Focus and insight lines stay in points.

## Pipeline value with no ARPD

With no ARPD, Pipeline value shows Not available. There is no sample value, marked or otherwise. This replaces D-13 and PRD 273, 366 and 434 for launch. Settings says so.

## Settings ARPD and service windows

They will drive the numbers, so they stay on screen, and their wording says what they affect.

## Diagnostics

Diagnostics is visible to every role that sees the Command page, in plain words. A row with no target says so plainly. Raw Configuration provenance and server source details stay Admin-only.

## Movement alert history

An alert needs at least 10 of the 12 complete weeks usable by default, an Admin value under `movement` in `octaExceptions`. Fewer usable weeks read "insufficient history for trend, N of 12 complete weeks usable" and send nothing. This replaces the PRD's "under 12 weeks".

## Launch scope reading

Launch without OPP, Radiation Oncology and LINAC keeps those metrics visibly unavailable (2026-11-06, unchanged). v21 shows their cards, tabs and the LINAC matrix row, so they stay on screen reading Not available. They are hidden only where a unit is set to not run them.

## Command page order

v21 has cards, then month-on-month, then Top 3 specialties. The blocks only the PRD has (priorities, insights, diagnostics, compliance visual, capacity gap) keep their PRD order, between month-on-month and Top 3 specialties. v21 wins on where month-on-month sits; the PRD lists it last.
