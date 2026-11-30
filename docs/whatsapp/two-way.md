# Two-way WhatsApp — being defined with the owner (not built)

Status: draft for joint definition, started 30 Nov 2026. Phase 1 already handles STOP / START and keeps a count of other inbound messages, so nothing here blocks it.

## Ground rules (proposed)

- A reply is trusted only if its number belongs to exactly one active, opted-in user; the answer is limited to that user's role and units, as in the app.
- Replies carry totals and rates only, the same as outbound messages.
- Meta lets us answer freely for 24 hours after the user's last message; after that only approved templates can be sent.
- Every reply that changes something (acknowledge, reason, delegate, resolve, snooze) is written to the app and audited, and can be a trigger's WHEN.
- Chains of triggers: at most 3 deep, a trigger never fires itself, and each step has a cooldown.

## Candidate features and what we need to decide

| #   | Feature                                       | Decide                                                                                            |
| --- | --------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| T1  | **Acknowledge** an alert (button)             | Wording of the buttons; does acknowledging on WhatsApp also stop escalation (same as in the app)? |
| T2  | **Give a reason** (list + optional text)      | The reason list per alert type; is free text allowed (risk: someone types a patient name)?        |
| T3  | **Show details**                              | Which breakdown per KPI (specialty, doctor, service)? Doctor names on WhatsApp: yes or no?        |
| T4  | **Send me the report**                        | Which reports can be asked for; PDF only?                                                         |
| T5  | **Ask for a KPI** (menu: unit → KPI → period) | Which KPIs and periods; menu only, or free-text questions later via Ask?                          |
| T6  | **Delegate** to an HCO / SLM                  | Who can delegate to whom; does it create a follow-up in the app?                                  |
| T7  | **Snooze / mute**                             | Allowed durations; can a unit head mute a High-priority alert?                                    |
| T8  | **Resolve**                                   | Who can resolve; does resolving need a reason?                                                    |
| T9  | **No reply in N hours** → escalate            | Default N; escalation path per role.                                                              |
| T10 | **Daily brief on request** ("brief")          | Content and time; does it replace the scheduled report for that person?                           |
| T11 | **In-chat forms** (WhatsApp Flows)            | Which form first (reason + action + date?).                                                       |

## Owner's answers

Round 1 (30 Nov 2026):

- Define first: **T1 Acknowledge + T8 Resolve**, **T4/T5 Ask for a report or KPI**, **T6 Delegate to HCO/SLM**. T2 (reason) and the rest wait.
- **Lists only**: replies are buttons and list picks; nothing typed is stored, so no patient data can come in. Typed text other than keywords (STOP, START, menu, report) gets a short "please use the buttons" answer.
- **No reply escalates**: no acknowledgement within N hours (set per trigger) sends the alert to the next level (unit head, then cluster head, then group).

Round 2 (30 Nov 2026): owner paused the two-way definition here ("build what we have for now"). Open again after phase 1.

**Parked entirely (owner, 30 Nov 2026):** the whole two-way section is set aside, including the round 1 answers above. Nothing two-way is built or planned until the owner reopens it.
