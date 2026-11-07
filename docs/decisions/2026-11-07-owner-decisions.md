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

Get the most out of both. v21's look comes first, exactly as v21 places it: cards, month-on-month, Top 3 specialties. Then every block only the PRD has (Priorities, Insights, Diagnostics, the Compliance visual, Capacity gap, Top 5 Problem Doctors) stays on the page, in PRD order, each under its own v21-styled expander. An expander starts closed and shows a count or short summary while closed, for example "Priorities (2)". Which are open is remembered per user on that browser. Expanders work from the keyboard. A deep link (`#priorities`) or a drill into a closed block opens it. This replaces the earlier reading that placed these blocks between month-on-month and Top 3.

## Patient lists on the hourly table

Lists read `care.captured_leads_summary`, so they are fast and reconcile with their card, and show the same refresh stamp as the cards. Until the owner has run `tools/captured-leads-summary.sql` the catalog shows the columns are absent and lists read the live view, as they also do on a read error. Patient rows never enter the figure cache. The table now holds patient name and remarks, which it did not before.

A service funnel's last stage honors saved service windows on both its figure and its list. The default stays 7 days.

## SLM Pipeline %

SLM Pipeline % shows current pipeline ÷ advised, as v21, and its heading says "as on today". The numerator is today's open leads and the denominator is the window's advised, so it can pass 100%. This replaces the earlier choice to leave it blank.

## Status colours and BIC

BIC stays green, Lowest stays red, and the best pill stays, as v21. A card's own status colour still needs an approved target: with none it stays neutral, and nothing here changes that.

## Group totals with a unit that has no billing feed

Group and cluster PET, CT, MRI and Lab show the total without a unit that has no billing feed, plainly marked, for example "excludes Raipur", on the tile and the Group and cluster rows. No billing feed means the read answered and the feed holds no bill at all for those dates, or the unit has no feed defined. A feed that covers only part of the dates still gives no total. This is a deliberate exception to the all-units-or-nothing rule, for units with no billing feed only. A unit that has a feed but whose read failed still makes the total Not available, so a failed read can never quietly shrink the number. The mark is worded from the data, not from a fixed name, so it stays right if another unit loses its feed or Raipur gains one. Pharmacy is not named in this decision and stays all-or-nothing. No export holds these totals today; a future one must carry the mark.

## Funnel last stage and service card

Both counts stay and neither changes. A funnel's stages count lead rows, the service card counts patient-date pairs, and a short label says which is which.

## Card and list after a refresh

For a few minutes after an hourly refresh a card can be one refresh behind its list. Accepted: each keeps its own time stamp, and nothing is built for it.

## Target-change notice while automatic emails are off

Automatic emails stay off until go-live. A target saved while they are off sends no notice to the CEO, is audited as `email.target_change_held`, and is never sent later: it is not queued. So Admin saves the launch targets before switch-on with no notice going out.

## Movement alert history range

The setting is `movement.minUsableWeeks`, 8 to 26, default 10, on Settings and on the server. The floor of 8 stays because with fewer weeks the usual range rests on too little to judge a move by; the screen refuses lower values in words rather than the server ignoring them. Confirmed by the owner: it stays unless the owner says otherwise.
