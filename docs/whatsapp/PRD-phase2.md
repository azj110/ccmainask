# WhatsApp phase 2: trigger builder — PRD (approved by owner 30 Nov 2026)

Phase 1 (connector, templates, recipients, delivery log) is built and merged locally, not pushed.
Phase 2 is the trigger builder from the approved v2 proposal (section C): **WHEN + IF + FOR + THEN +
LIMITS**, with maker-checker approval, test, backtest, a firing log and in-app alerts. Two-way stays
parked. Old design (ccmain) only.

This plan is built on what the old design already has. Where something the proposal assumed does
not exist yet, it says so and proposes what to do (section 3).

---

## 1. Stories

### Epic T1: trigger model and lifecycle

- **T1.1 Draft.** An admin creates a trigger: name, description, priority (High / Normal / Low),
  WHEN, IF, FOR, THEN, LIMITS. Saved versioned and audited.
- **T1.2 Approval (maker-checker).** Submit → "Waiting for approval"; **another** admin approves or
  rejects with a comment. Only approved triggers can be activated.
- **T1.3 States.** Draft → Waiting → Active ⇄ Paused → Retired. Editing an active trigger makes a new
  draft version; the active version keeps running until the new one is approved.
- **T1.4 List.** Name, version, state, WHEN summary, last fired, fires in last 7 days, messages sent,
  owner, filter by state.

### Epic T2: WHEN (what starts a check)

- **T2.1 Time.** Once at a date and time; daily at a time; chosen weekdays; day of month (incl.
  last day, first working day); every N hours; optional start and end date. IST throughout.
- **T2.2 Data refreshed.** Fires once after each new data load (when the warm job publishes a new
  data stamp). Default for KPI triggers so nothing is checked on half-loaded data.
- **T2.3 System events.** Data late (a feed older than its expected time), a WhatsApp message
  failed, a template rejected / paused / disabled by Meta.
- **T2.4 Base tick.** The engine wakes every 15 minutes; each trigger's frequency is configurable
  on top of that (decision 7).

### Epic T3: IF (conditions)

- **T3.1 Condition = KPI + filters + period + compare with + operator.**
  - KPIs: Compliance, Admission advice %, Advised→IP (and OP→IP), OPP, PET-CT, CT, MRI, Lab,
    Pharmacy, LINAC conversion; counts: OPD billed, captured, advised, admitted, open pipeline,
    stale leads, lost. Each as % or count where both make sense.
  - Filters: specialty (All / CONGO / Admitting / Non-admitting), CTI / Non-CTI, basis (OP / advised).
  - Period: yesterday, week to date, last closed week, month to date, last closed month, rolling
    7 / 14 / 30 days.
  - Compare with: a fixed number; the approved target; status band (On / Watch / Off-track); the
    previous period; same period last month; group average; cluster average; rank among units.
  - Operator: above, below, between, rose / fell by ≥ X points or X %, crossed (only at the moment
    it crosses), entered / left a band, in top / bottom N, no data.
- **T3.1a Period vs period (owner, 30 Nov).** Compare one period with another and fire when the
  change passes a threshold you set per KPI (points, % change, or count), up or down or either:
  - this quarter vs last quarter; last closed quarter vs the one before;
  - this month vs last month; last closed month vs the one before;
  - this week vs last week; last closed week vs the one before;
  - the same period last year; any two custom date ranges.
  - A period still running can be compared **like for like** (month to date vs the same days of
    last month), so a half-finished month never looks like a fall. Fair comparison is the default.
- **T3.1b Several KPIs at once.** One trigger can watch one KPI or many: "any of these KPIs
  changed by more than its own threshold", "all of them", or AND / OR combinations, each KPI with
  its own threshold.
- **T3.2 Groups.** Any number of conditions joined with AND / OR, one level of grouping.
- **T3.3 Persistence.** True now; true N runs in a row; true on N of the last M days.
- **T3.4 Minimum base.** Skip a scope when the base count is under X (default 20).
- **T3.5 Data safety.** A scope whose data is stale or unavailable is "not checked", never "fired"
  and never "cleared" (same rule the app uses on screen).

### Epic T4: FOR (scope) — every condition type works at every level (owner, 30 Nov)

- **T4.1 Levels.** Group; cluster; hospital (unit); **specialty** (department such as Cardiology,
  and the specialty groups All / CONGO / Admitting / Non-admitting); **doctor**. Specialty and
  doctor can sit inside a hospital ("Cardiology at Hitech", "Dr X at Banjara") or across hospitals
  ("Cardiology across the group").
- **T4.2 One or many.** A single hospital / specialty / doctor, a chosen list, or all of them.
- **T4.3 Each or combined.** With several chosen, check **each separately** (each one that matches
  fires) or **combined** (the figure of the chosen set together, e.g. "Hitech + Banjara combined").
- **T4.4 Grouping of the message.** Each matching scope gets its own message, or one message lists
  all matches ("3 doctors at Hitech fell by more than 10 points in conversion this month: …").
- **T4.5 Who receives it** follows the level: unit head for a hospital, the department's SLM / HCO
  for a specialty, the doctor's unit head (not the doctor) for a doctor, unless you choose others.
- **T4.6 What each level can show.** Doctor and specialty figures come from the doctor and
  department reads the app already has. The builder only offers a KPI at a level where the app can
  compute it honestly (table below); everything else is greyed out with the reason, never estimated.

| KPI                                              | Group / cluster / hospital      | Specialty (department)      | Doctor             |
| ------------------------------------------------ | ------------------------------- | --------------------------- | ------------------ |
| OPD billed, captured, advised, admitted          | yes                             | yes                         | yes                |
| Compliance %, Admission advice %, Advised→IP     | yes                             | yes                         | yes                |
| OP→IP, OPP                                       | yes                             | yes                         | yes                |
| PET-CT, CT, MRI, Lab, Pharmacy, LINAC conversion | yes                             | to be confirmed in the lane | by advising doctor |
| Open pipeline, stale leads, lost                 | yes                             | yes                         | yes                |
| Revenue / opportunity                            | after its formula is signed off | same                        | same               |

Doctors not mapped in the doctor master are "not checked" and listed in the firing log (ties to
the doctor-mapping work). The minimum base (T3.4) matters most here, so a doctor with 3 patients
never fires.

### Epic T5: THEN (actions)

- **T5.1 WhatsApp.** An approved template; its fields map to what fired (unit, cluster, KPI name,
  value, target, change, period, date, link, first name). Uses the phase 1 send path, so consent,
  switch, budget and request keys all apply.
- **T5.2 Email.** Same content by email, as well or only as a fallback when WhatsApp is refused or
  fails. Uses the existing email path (idempotent, uncertain never resent).
- **T5.3 Report attachment.** A saved report from the report builder, run for the scope that fired
  under the recipient's own access. By email as Excel (existing). On WhatsApp only as a PDF and only
  for datasets with no patient rows; reports with patient rows go by email to authorised staff only
  (rule F).
- **T5.4 Recipients.** Any mix of named users; roles resolved for the scope that fired (unit head of
  the unit, cluster head of its cluster, ops head, SLM head, CXO); WhatsApp groups of users.
  Resolved at fire time, so a new unit head is picked up automatically.
- **T5.5 Escalation.** Step 1 to the unit head; if not acknowledged in the app within N hours, step
  2 to the cluster head; then step 3 to the group. Stops on acknowledge.
- **T5.6 In-app alert.** Every firing writes an alert row (scope, KPI, value, what it was compared
  with, trigger, time) with status open → acknowledged (with reason) → resolved. Shown on the
  Command Center and Insights for users who can see that unit.

### Epic T6: LIMITS

- **T6.1 Cooldown** per trigger and scope (N hours / days).
- **T6.2 Re-arm.** Fire again only after the condition cleared, or repeat every N days while true.
- **T6.3 Quiet hours** (default 21:00–08:00 IST): hold Normal, drop Low, send High.
- **T6.4 Daily cap per person** across all triggers (default 10); over the cap goes to the digest.
- **T6.5 Digest.** Low priority items for a person combined into one message at a set time.
- **T6.6 Active window.** Start / end dates; pause / resume.

### Epic T7: test, backtest, log

- **T7.1 Test now.** Runs the trigger on today's data and sends only to the admin who pressed it.
- **T7.2 Backtest.** Runs it over the last 30–90 days: when it would have fired, for which scopes,
  with what values, and how many messages each person would have received. Nothing is sent.
- **T7.3 Firing log.** Every run: time, scopes checked, values seen, fired / not fired / not
  checked (why), who was messaged, delivery and read status (linked to the phase 1 delivery log).

---

## 2. Lanes (software factory, same as phase 1)

| Wave | Lane             | What                                                                                                                                                                                                                                   |
| ---- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | `trg-contracts`  | Trigger types, storage keys, hooks between lanes, admin routes shell, Settings → WhatsApp → **Triggers** tab and **Alerts** placeholder. Server-side status-band classifier (a straight port of the screen's rule, tested against it). |
| 2    | `trg-engine`     | WHEN (time, data refreshed, system events, 15-minute tick), IF evaluation over `loadMetrics`, FOR scopes, persistence, minimum base, data-safety rule; shared reads so many triggers cost one query per period and filter; backtest.   |
| 2    | `trg-actions`    | THEN: recipient resolution, WhatsApp and email sends, report attachment, escalation, LIMITS (cooldown, re-arm, quiet hours, cap, digest), firing log.                                                                                  |
| 2    | `trg-builder-ui` | The builder screen (WHEN / IF / FOR / THEN / LIMITS in plain sentences), approval panel, test, backtest view, firing log view.                                                                                                         |
| 2    | `trg-alerts`     | In-app alert rows on the Command Center and Insights, acknowledge with reason, resolve; escalation reads acknowledgement from here.                                                                                                    |
| 3    | `trg-prove`      | End-to-end test (build → approve → data refresh → fire → WhatsApp + email + alert → acknowledge stops escalation), security review, screens at desktop and phone, DEPLOY additions.                                                    |

Done when (proposal G): you build and backtest **3 real triggers** and sign them off. Backtests on
real data need the UAT deploy, so the last step happens after you deploy.

---

## 3. What does not exist today, and what I propose (decide each)

1. **The hourly scheduler is not wired in UAT.** Scheduled reports, nudges and alerts have no
   EventBridge rule in the own-UAT stack. Triggers need a **15-minute rule** too.
   _Proposal:_ I add both rules to the CDK stack in the lane; you deploy them.
2. **No "data refreshed" event.** The warm job publishes a new data stamp, but nothing records it.
   _Proposal:_ the warm job writes "data refreshed at T (stamp S)"; T2.2 fires on a new stamp.
3. **Cost of other periods.** Only this month and last month per unit are cached; yesterday, weeks
   and rolling days are live Redshift reads (~5–7 s each).
   _Proposal:_ the engine reads each (period, filter) once per run for all units and shares it
   across triggers, and runs right after the warm job. Backtest is capped at 90 days and runs in
   the background with a progress bar.
4. **Doctor and specialty figures exist only inside page reads**, not as a general "figure for
   this doctor / department" call, and there is no capture-source (EMR / manual) filter.
   _Proposal (updated for your request):_ the engine lane adds one breakdown read per level
   (hospital × department, hospital × doctor) for each period, reusing the app's existing SQL so
   the numbers match the screens, with a test per KPI and level that the trigger figure equals the
   page figure. Departments are taken from the data (no master list yet). Capture-source stays out.
5. **Quarters.** _Proposal:_ Indian financial-year quarters (Q1 = Apr–Jun … Q4 = Jan–Mar). Say if
   you want calendar quarters instead.
6. **Cost of doctor-level checks.** Doctor × period reads are the heaviest. _Proposal:_ they run
   once per data refresh, shared by all doctor triggers, and doctor backtests are capped at 6
   months of monthly / quarterly points.
7. **Status bands are only computed on screen.**
   _Proposal:_ port the screen's rule to the server unchanged, with a test that both give the same
   answer. No rule changes.
8. **No Command Center snapshot PDF on the server.**
   _Proposal:_ leave the snapshot out of phase 2; the WhatsApp message itself carries the figures,
   and a report can be attached.
9. **Recipient groups in Settings are email lists that nothing reads.**
   _Proposal:_ WhatsApp groups are lists of **users** (so consent and number come from the user);
   email groups keep working as they are.
10. **No in-app alert store.** _Proposal:_ new `OCTA#TRIGGER#ALERT` rows (lane `trg-alerts`).

## 4. Defaults to confirm

- Quiet hours 21:00–08:00 IST; daily cap 10 messages per person; minimum base 20 (hospital and
  specialty), 10 (doctor).
- Period comparisons are like-for-like by default while a period is still running.
- Default WHEN for KPI triggers = after data refreshed.
- Escalation default 4 hours per step.

## 5. Rules carried over

Totals and rates only on WhatsApp; never send without opt-in and an approved template; every admin
write audited; no data rule changes without your approval; nothing pushed or deployed by me.

## 6. Owner sign-off

30 Nov 2026: plan approved with all proposals and defaults, financial-year quarters, plus the owner's
additions (period vs period comparisons with per-KPI thresholds; doctor, specialty and one-or-many
hospital levels for every condition type). Contract: `apps/api/src/octa/whatsapp/triggers/`
(`schema.ts`, `keys.ts`, `hooks.ts`), `docs/whatsapp/TRIGGERS-API.md`, `apps/api/test/trg-fixtures.ts`.
