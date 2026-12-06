# CARE Action MCP: the complete playbook

Dec 6, 2026 · @ayush

## How to use this playbook

This is the operating manual for running CARE on the Action MCP. It holds 103 playbooks in 11 groups. Each playbook is one routine or one situation, written the same way: who runs it, when, the phase it becomes available, the steps, what it ends in, and what happens if it goes wrong.

Every playbook is available as a saved prompt in Claude for users with a seat, and as a page or button on the website for everyone else. Prodigy ships these as the best-practice version. CARE can run them as they are, change them, or add its own (group J).

**Rules that hold in every playbook**

- Claude plans and explains; the server does the work. Nothing is sent or changed without a preview and a confirmation.
- Every user sees only their own units and their own actions.
- No proposal, worklist or patient message is built from a day of incomplete data.
- Every action has an owner, a due date and a check. Done is a claim until the check passes.
- Everything works on the website and email if WhatsApp is not used.
- Patient name, phone, age and address are never shown in Claude.
- Consent to contact patients is the marketing team's responsibility; opt-outs are honoured automatically.
- Every tool call, send, approval and change is recorded.

**Index**

| Group | Playbooks | Count |
| --- | --- | --- |
| A. Setup and onboarding | Onboard a unit, onboard a user, set up Claude, link WhatsApp, role change, user leaves, cover for leave | 7 |
| B. Daily rhythm | Data health, Unit Head digest, SLM worklist, Cluster Head summary, CEO exceptions, end-of-day carry-over | 6 |
| C. Action loop | Proposal, raise, raise in a meeting, cascade, accept, work, claim done, verify on data, verify by confirmation, failed check, escalate, decide an escalation, change an action, work without WhatsApp | 14 |
| D. Leads and SLMs | Untouched lead, overdue follow-up, stale sweep, overload, not my lead, SLM on leave, SLM leaves, coaching brief, lost reasons, notes quality | 10 |
| E. Conversion, doctors and data quality | Conversion check, why a number moved, unit comparison, specialty deep dive, doctor brief, doctor exit, new doctor, prescription gaps, payor split, open analysis | 10 |
| F. Patient journeys: build | Build, test, approve, launch, and seven standard journeys | 11 |
| G. Patient journeys: run | Health, hand-offs, choices, conversion, non-responders, opt-out, clinical reply, emergency, complaint, pause, auto-pause, weekly review | 13 |
| H. Reviews | Unit, cluster, corporate, CEO, MD report, monthly process review | 6 |
| I. CRM changes | Five change types, changes outside the MCP, failed change | 7 |
| J. Process administration | Settings, rollback, rules, playbooks, templates, the record | 9 |
| K. When things go wrong | Data, WhatsApp, limits, templates, robot, scope, outage, wrong message, patient detail | 10 |

Phases: 0 Foundations (Dec 2026), 1 Action ledger (to 8 Jan 2027), 2 SLM worklist (to 22 Jan), 3 Patient journeys (to 26 Feb), 4 CRM write-back (to 12 Mar). Playbooks marked Now run on the connector as it is today.

## A. Setup and onboarding

**A1. Onboard a unit** · Prodigy admin with the Unit Head · Once per unit · Phase 0

1. Confirm the unit's feeds arrive daily and pass the checks for 5 days running.
2. List the unit's people by role: Unit Head, Medical Director, SLMs, and who they report to.
3. Confirm each SLM's doctor mapping in OCTA is current.
4. Set the unit's limits to the defaults, or to values the process admins agree.
5. Run A2 for each person.
6. Run one real action through the full loop with the Unit Head.

*Ends in:* the unit marked live. *If it goes wrong:* a unit with failing feeds stays off until they pass.

**A2. Onboard a user** · Prodigy admin · Once per user · Phase 0

1. Create the user with role, units and reporting line.
2. Send the invitation with the sign-in link.
3. User signs in to the website with their Command Center login.
4. Run A3 for seat holders and A4 for everyone.
5. Hold a 30-minute walkthrough on a real action.

*Ends in:* a user who has accepted or raised one action. *If it goes wrong:* a user who has not signed in within 3 days is flagged to their manager.

**A3. Set up a user's Claude** · Prodigy admin · Once per seat holder · Phase 0

1. Add the user to CARE's Claude Team account.
2. Connect the Action MCP with the user's own login.
3. Add the user to the shared project that holds the role's playbooks and standing instructions.
4. Ask Claude what is available; check the list matches the role.
5. Run the role's first playbook together.

*Ends in:* Claude answering for the right units only. *If it goes wrong:* K7.

**A4. Link WhatsApp** · Each user · Once · Phase 0

1. User sends the first message to the staff number from their own phone.
2. Server matches the phone to the user and confirms.
3. User chooses which notices come on WhatsApp, email or both.

*Ends in:* replies attributed to the user. *If it goes wrong:* an unlinked user gets everything by email and on the website (C14).

**A5. Role or unit change** · Prodigy admin or a process admin · When a person moves · Phase 0

1. Change the role, units or reporting line.
2. Review the user's open actions: keep, or reassign to the successor.
3. Tell the user and both managers.

*Ends in:* new scope live at once, old scope removed. *If it goes wrong:* actions left without an owner go to the manager.

**A6. User leaves** · Prodigy admin or a process admin · On the last day · Phase 0

1. End access in one place: Claude connector, website and WhatsApp link.
2. Send the leaver's open actions to their manager to reassign.
3. For an SLM, run D7.
4. For an approver or process admin, name the replacement first.

*Ends in:* no access and no orphaned actions. *If it goes wrong:* any action still owned by a disabled user is listed in the manager's next digest.

**A7. Cover for a user on leave** · The user or their manager · Before planned leave · Phase 1

1. Name the cover person and the dates.
2. New actions and escalations go to the cover person for those dates.
3. Open actions stay with the owner unless moved one by one.
4. Cover ends on the return date without anyone acting.

*Ends in:* nothing waits on an absent person. *If it goes wrong:* unplanned absence is handled by the manager using C13; for SLMs, D6.

## B. Daily rhythm

**B1. Data health** · Analyst or Prodigy admin · Daily after the 09:45 refresh · Now

1. Check each unit's feeds for yesterday: arrived, complete, within normal range.
2. Check the 10:30 parity job against Command Center.
3. Mark any unit and day that is not actionable.
4. Tell the Unit Head of an affected unit, with the reason.

*Ends in:* a status every other playbook respects. *If it goes wrong:* K1.

**B2. Unit Head morning digest** · Unit Head · Daily after the refresh · Phase 2

1. Read the digest: advised leads and conversions yesterday, leads untouched for 48 hours, overdue follow-ups.
2. Read each SLM's worklist size and yesterday's outcomes.
3. Read actions awaiting acceptance, due today, and checks that failed.
4. Accept or decline the proposals raised for the unit (C1).
5. Act on the untouched leads (D1) and any overload (D4).

*Ends in:* every item in the digest either acted on or consciously left. *If it goes wrong:* if the data day is incomplete, the digest says so and shows open actions only.

**B3. SLM daily worklist** · SLM · Daily after the refresh · Phase 2

1. Receive the list: leads to call today in priority order, with doctor, advice, last note and follow-up date.
2. Reply to open the conversation.
3. Call each patient from OCTA.
4. Reply with the outcome for each lead: booked, call back on a date, not reachable, not interested, treated elsewhere, not mine.
5. Answer any new action from the Unit Head.

*Ends in:* an outcome against every lead called. *If it goes wrong:* an unclear reply gets one question, then goes to the Unit Head; see D4, D5, D6.

**B4. Cluster Head morning summary** · Cluster Head · Daily · Phase 1

1. Read by unit: new proposals, actions not accepted in time, failed checks, escalations.
2. Decide the escalations (C12).
3. Accept or decline cluster-level proposals.

*Ends in:* no escalation older than its limit. *If it goes wrong:* undecided escalations move to the Group CEO.

**B5. CEO daily exceptions** · Group CEO · Only when there is something · Phase 1

1. Receive a notice only for escalations that reach him and for his own actions not accepted.
2. Decide each one from the notice or in Claude (C12).

*Ends in:* a decision recorded. *If it goes wrong:* undecided items appear at the top of his next review (H4).

**B6. End-of-day carry-over** · Server · Daily · Phase 2

1. Leads with no outcome stay on tomorrow's list, marked carried over.
2. Leads carried over twice appear in the Unit Head's digest.
3. Actions past due are marked overdue and reminded once.

*Ends in:* nothing silently dropped. *If it goes wrong:* repeated carry-over for one SLM triggers D4 or D8.

## C. Action loop

The loop is: detect, propose, accept, act, claim done, verify on data, close or escalate. These playbooks cover every state an action can be in.

**C1. Proposal from data** · Server, then the proposed owner's manager · Daily after the refresh · Phase 1

1. Server runs the rules on a complete data day and raises proposals: what was seen, the suggested action, owner, due date and check.
2. Proposals go straight to the CARE user in whose scope they fall. Prodigy does not review them first.
3. The user accepts, edits and accepts, or declines with a reason.
4. An accepted proposal becomes an action and follows C5 onwards.

*Ends in:* an action, or a recorded decline. *If it goes wrong:* a proposal not decided within its limit is listed in the next digest; repeated declines of one rule prompt a rule review (H6).

**C2. Raise an action** · Any leader, for someone in their reporting line · Any time · Phase 1

1. Say or type it in plain words: who, what, by when.
2. Claude or the website shows it as it will be recorded, with a suggested check.
3. Choose the check: a metric on a date, or the raiser's confirmation.
4. Confirm. The owner is notified on every channel they use.

*Ends in:* an action awaiting the owner's acceptance. *If it goes wrong:* an owner outside the raiser's scope is refused; a vague action with no possible check is sent back for a clearer outcome.

**C3. Raise in a meeting** · The review chair, or the corporate review owner on their behalf · During a review · Phase 1

1. As each commitment is made, record it at once (C2) with the meeting as its source.
2. Read the list back at the end of the meeting.
3. Owners accept in the room or within the limit.

*Ends in:* every commitment from the meeting as an action. *If it goes wrong:* commitments noted on paper are entered the same day by the review owner.

**C4. Cascade** · The owner of an action · After accepting · Phase 1

1. Break the action into child actions for people in the owner's reporting line.
2. Each child gets its own owner, due date and check, and keeps the link to the parent.
3. Watch the parent: it shows children accepted, done and verified.
4. The parent can be claimed done only when its children are verified, or its own check passes.

*Ends in:* a tree of owned actions, CEO to SLM. *If it goes wrong:* a child that fails reopens and holds the parent open.

**C5. Accept, decline or push back** · The owner · Within the acceptance limit · Phase 1

1. Read the action on WhatsApp, email or the website.
2. Accept as it is; or propose a different date or scope; or decline with a reason.
3. A proposed change goes to the raiser, who agrees or holds the original.

*Ends in:* an accepted action with an agreed date, or a decline the raiser has seen. *If it goes wrong:* no response by the limit sends one reminder, then escalates (C11).

**C6. Work and update** · The owner · While the action is open · Phase 1

1. Do the work.
2. Add a note or a blocker to the action's thread when something changes.
3. Ask for more time before the due date if needed (C13).

*Ends in:* a thread anyone in the line can read. *If it goes wrong:* a blocker that needs someone else is raised as a new action, linked to this one.

**C7. Claim done** · The owner · When the work is finished · Phase 1

1. Reply done with a line on what was done.
2. Server sets the check date and tells the raiser.
3. The action shows as done, awaiting verification.

*Ends in:* a dated claim. *If it goes wrong:* done claimed after the due date is recorded as late.

**C8. Verify on data** · Server · At 7 days and on the check date · Phase 1

1. At 7 days, read the leading indicators: calls made, follow-ups set, leads touched.
2. On the check date, read the metric the action named, on complete data days only.
3. Pass closes the action and tells owner and raiser.
4. Conversion checks use the 90-day conversion window, and report early movement in the meantime.

*Ends in:* closed as verified, or C10. *If it goes wrong:* if the data for the check date is incomplete, the check waits for the next complete day.

**C9. Verify by confirmation** · The raiser · When no metric fits · Phase 1

1. Raiser receives a verification request when the owner claims done.
2. Confirms, or rejects with a reason.

*Ends in:* closed, or reopened. *If it goes wrong:* no answer by the limit sends one reminder, then escalates to the raiser's manager.

**C10. Failed check** · Server, owner and raiser · When a check does not pass · Phase 1

1. The action reopens with the numbers attached.
2. The owner chooses: do more with a new date, or say why the action cannot work.
3. The raiser agrees the new plan, changes the action, or closes it as not achieved with a reason.

*Ends in:* a new plan, or an honest closure. *If it goes wrong:* a second failure escalates one level.

**C11. Escalate** · Server · When a limit passes · Phase 1

1. Triggers: not accepted in time, overdue with no update, second failed check, verification not answered.
2. The action moves up one level in the reporting line with its history.
3. Units outside Hyderabad escalate directly to the Group CEO.
4. The owner is told that it has been escalated and to whom.

*Ends in:* a named decider. *If it goes wrong:* an escalation with no decider configured goes to the process admins.

**C12. Decide an escalation** · The person escalated to · Within the limit · Phase 1

1. Read the action, its history and the numbers.
2. Choose one: extend, reassign, change the action, or close with a reason.
3. The decision is recorded and everyone on the action is told.

*Ends in:* the action moving again, or closed. *If it goes wrong:* no decision moves it up again, and it is listed in the next review.

**C13. Reassign, extend, change or cancel** · The raiser, or anyone above in the line · Any time · Phase 1

1. Name the action and the change.
2. Preview what changes, including the effect on child actions.
3. Confirm. Old owner and new owner are told.

*Ends in:* a changed action with its history kept. *If it goes wrong:* a cancelled parent asks what to do with each open child.

**C14. Working without WhatsApp** · Any user · Always available · Phase 1

1. Every notice also arrives by email with the same buttons: accept, decline, done, confirm.
2. The website shows my actions, actions I raised, my team's actions and each action's thread.
3. Replies by email or on the website are recorded the same way as WhatsApp replies.

*Ends in:* the same loop on any channel. *If it goes wrong:* K2 covers the staff number being unavailable for everyone.

## D. Leads and SLMs

**D1. Untouched lead** · Unit Head · When a lead has had no call and no note for 48 hours · Phase 2

1. See the lead in the digest with its SLM, doctor and advice.
2. Choose: remind the SLM, reassign to another SLM, or leave with a reason.
3. From Phase 4, a reassignment is made in OCTA from the digest (I1). Before that, it goes to Prodigy support.
4. From Phase 3, leads still untouched can enter the untouched-lead journey (F5).

*Ends in:* the lead with an owner who will call. *If it goes wrong:* the same lead untouched again after reassignment goes to the Cluster Head's summary.

**D2. Overdue follow-up** · SLM, then Unit Head · When a follow-up date has passed · Phase 2

1. The lead goes to the top of the SLM's worklist, marked overdue.
2. The SLM calls and replies with the outcome or a new date.
3. Still overdue after the limit, it appears in the Unit Head's digest.

*Ends in:* a new outcome or a new date. *If it goes wrong:* leads with no follow-up date at all are listed separately, so the gap in dates is visible by SLM.

**D3. Stale pipeline sweep** · Unit Head · Weekly, or when a backlog shows · Phase 2

1. List open leads by age, SLM and doctor: no call and no note, and past follow-up date.
2. Split into still worth calling and too old to call.
3. Put the callable leads on worklists, spread across days within the daily cap.
4. For the rest, choose: a journey (F5 or F6), or close as lost with a reason.

*Ends in:* no open lead without a next step. *If it goes wrong:* a backlog too large for the unit's SLMs is raised to the Cluster Head as an action.

**D4. Worklist overload** · Unit Head · When an SLM's eligible leads exceed the review threshold · Phase 2

1. See the SLM's eligible leads against the daily cap.
2. Choose: move leads to other SLMs, lengthen the period, or send the lower-priority leads to a journey.
3. Confirm the split.

*Ends in:* a workable list for each SLM. *If it goes wrong:* overload across the whole unit becomes a staffing action for the Cluster Head.

**D5. Not my lead** · SLM, then Unit Head · When a lead is on the wrong list · Phase 2

1. SLM replies not mine.
2. The lead leaves the SLM's list and goes to the Unit Head.
3. Unit Head assigns it, and asks Prodigy support to correct the doctor mapping if that is the cause.

*Ends in:* the lead with the right SLM. *If it goes wrong:* repeated cases for one doctor raise a mapping check.

**D6. SLM on leave** · Unit Head · Before or on the first day of leave · Phase 2

1. Mark the SLM as away with dates.
2. Choose a cover SLM, or spread the list across the team.
3. Due and overdue leads move to the cover's worklist for those dates.
4. Leads return on the SLM's first day back, with what happened noted.

*Ends in:* no lead waiting on an absent SLM. *If it goes wrong:* unplanned absence is spotted when no replies arrive by midday, and the Unit Head is asked to run this playbook.

**D7. SLM leaves** · Unit Head · On resignation · Phase 2, with CRM transfer from Phase 4

1. Count the SLM's open leads by doctor and department.
2. Name who takes each doctor's leads.
3. Transfer the pipeline (I5), or request it from Prodigy support before Phase 4.
4. Ask Prodigy support to remap the doctors and disable the account.
5. Run A6.

*Ends in:* every open lead with a working SLM. *If it goes wrong:* a paused transfer lists moved and unmoved leads and is resumed.

**D8. SLM coaching brief** · Unit Head · Monthly, or when an SLM falls behind · Now

1. Compare one SLM with peers: leads, time to first touch, calls, follow-ups set, conversion.
2. Read a sample of their notes for what was actually said.
3. Agree two or three changes with the SLM.
4. Raise them as an action with a check date.

*Ends in:* a brief and a verified action. *If it goes wrong:* no change at the check date escalates to the Cluster Head with the brief attached.

**D9. Lost-reason analysis** · Unit Head · Monthly · Now

1. Group lost leads by reason, drawn from SLM notes and dispositions.
2. Split reasons the hospital can influence, such as cost or delay, from those it cannot.
3. For each influenceable reason, choose a process action or a win-back journey (F6).

*Ends in:* actions or a journey per reason. *If it goes wrong:* if most lost leads have no usable reason, run D10 first.

**D10. Notes quality check** · Unit Head · Monthly · Now

1. Measure by SLM: share of touched leads with a note, a disposition and a follow-up date.
2. Show examples of notes that helped and notes that did not.
3. Raise an action for SLMs below the unit's standard.

*Ends in:* a standard for notes and an action to reach it. *If it goes wrong:* poor notes limit journey exclusions, so the affected leads are held out of journeys.

## E. Conversion, doctors and data quality

**E1. Daily conversion check** · Unit Head · Daily · Now

1. Read OP to IP conversion, advised admissions and conversions for yesterday and month to date.
2. Compare with the same period last month.
3. Note anything outside the normal range and run E2 on it.

*Ends in:* a view of the day and, from Phase 1, proposed actions. *If it goes wrong:* an incomplete data day is stated and not compared.

**E2. Why a number moved** · Unit Head or Cluster Head · When conversion or volume shifts · Now

1. Fix the two periods being compared.
2. Break the change down by specialty, doctor, SLM and payor.
3. Separate a change in volume from a change in conversion.
4. Name the two or three causes that explain most of it.
5. Raise an action for each, with an owner and a check.

*Ends in:* causes named and actions raised. *If it goes wrong:* if the change comes from late or missing data, it is reported as a data issue (K1).

**E3. Unit comparison** · Cluster Head · Weekly · Now

1. Rank units on conversion, untouched leads, follow-up coverage and action closure.
2. Show what the best unit does differently, by specialty.
3. Raise cross-unit actions for the units that lag.

*Ends in:* ranked units and actions for Unit Heads. *If it goes wrong:* units with different case mix are compared within specialty only.

**E4. Specialty deep dive** · Unit Head with the specialty's clinical lead · Quarterly, or when a specialty lags · Now

1. Show the specialty's consults, advice, conversions and lost leads by doctor.
2. Compare with the same specialty in other units.
3. Agree actions with the clinical lead.

*Ends in:* actions owned by the clinical lead or Medical Director. *If it goes wrong:* a specialty with too few cases is reviewed over a longer period.

**E5. Doctor brief** · Unit Head or Medical Director · Before a conversation with a doctor · Now

1. Pull the doctor's consults, advice, conversions and lost leads against peers.
2. Summarise what SLM notes say about why leads were lost.
3. Produce a one-page brief without patient details.
4. After the conversation, record what was agreed as an action.

*Ends in:* the brief and an action. *If it goes wrong:* a doctor with few advised cases is shown trends, not rates.

**E6. Doctor exit impact** · Cluster Head · When a doctor resigns · Now

1. Size the doctor's volume, revenue share and open leads.
2. Show which doctors and units can take the patients.
3. Raise actions: lead transfer, patient communication from Phase 3, replacement.

*Ends in:* owned actions across units. *If it goes wrong:* open leads with no receiving doctor are flagged to the Medical Director.

**E7. New doctor setup** · Unit Head · When a doctor joins · Now

1. Request Prodigy support to add the doctor and map an SLM.
2. Check after the first week that advice is being captured and leads are reaching the SLM.
3. Run the doctor brief after the first month.

*Ends in:* the doctor's leads flowing to an SLM. *If it goes wrong:* advised cases with no lead are reported by E8.

**E8. Prescription capture gaps** · Unit Head · Weekly · Now

1. Compare consults with prescriptions captured, by department and doctor.
2. Find where admission advice is likely given but not recorded.
3. Raise a process action per department, owned by the Medical Director or the department head.

*Ends in:* an action per gap, checked on capture rate. *If it goes wrong:* a gap caused by scanning or feed problems goes to Prodigy.

**E9. Payor split** · Cluster Head or Unit Head · On demand · Now

1. Show OP to IP conversion by cash, insurance and other payors.
2. Show where conversion differs most.
3. Raise an action where a payor process is the cause, such as estimate or approval delay.

*Ends in:* the split and any action. *If it goes wrong:* payor missing in the data is reported with its share.

**E10. Open analysis** · Analyst · On demand · Now

1. Ask any question the data can answer.
2. Claude states the unit, dates and base with every number.
3. Save a finding worth keeping, for the user or proposed for the team.
4. Turn any finding into an action (C2).

*Ends in:* an answer with its basis. *If it goes wrong:* a question the data cannot answer is said to be so.

## F. Patient journeys: build and the standard journeys

All of group F starts in Phase 3. Any communication can be built with F1; F5 to F11 are ready-made versions of it.

**F1. Build any journey** · Unit Head, or a role above for their scope · Whenever a patient group needs contacting

1. Describe in plain words who should be contacted, what they should be told and what they can choose.
2. Claude builds the audience and reports counts by unit, specialty and segment, with each exclusion counted: converted, opted out, do-not-disturb, spoken to by an SLM in the last 48 hours, already in a live journey.
3. Claude drafts the steps: opening template, reply choices, what each choice leads to, the wait, the no-reply rule, the hand-off and the closures, with wording in each language.
4. Check the flow. Every path must end in a closure.
5. The server validates: approved templates where needed, no clinical detail, no medical advice, caps and quiet hours respected.
6. Continue with F2, F3 and F4.

*Ends in:* a valid draft. *If it goes wrong:* validation names the branch, step or phrase that failed.

**F2. Test a journey** · The journey's owner · Before approval

1. Run the draft on the registered test numbers with waits shortened.
2. Walk each branch: every button, no reply, a free-text reply, stop.
3. Check wording and language on a real phone.

*Ends in:* a tested draft. *If it goes wrong:* fix the draft and run the test again; an untested draft can still be approved, but the approval page shows that it was not tested.

**F3. Approve a journey** · Marketing Head or Marketing Manager · Before launch

1. Open the approval page: audience size, sample messages, schedule, expected cost, holdout share.
2. For a clinical cohort, check that the specialty's clinical lead has reviewed the template wording.
3. Confirm that the audience has consented to be contacted.
4. Approve, or send back with a comment.

*Ends in:* a recorded approval with the approver's name. *If it goes wrong:* an audience above the size limit per approval is split or refused; changed wording needs a fresh approval.

**F4. Launch a journey** · The journey's owner · After approval

1. Choose the start: now, or after the next morning refresh.
2. The server sets aside the holdout and enrols the rest.
3. Sends are spread within the patient share of the daily messaging limit.
4. Watch the first hour on the journey page (G1).

*Ends in:* a live journey. *If it goes wrong:* launch is refused without a current approval.

**F5. Untouched-lead journey** · Unit Head · Continuous trigger

1. Audience: advised, open, no SLM touch beyond the set limit.
2. Opening: a reminder of the advice in general terms, with call me back, send the estimate, not now.
3. Call me back and send the estimate hand off to the SLM. Not now asks whether to check back later, then closes.
4. No reply: one reminder, then a call task for the SLM, then closure as unreachable.

*Ends in:* every untouched lead contacted or closed.

**F6. Win-back journey** · Unit Head · Monthly cohort

1. Audience: leads marked lost, grouped by reason from SLM notes.
2. Leave out treated elsewhere, deceased, do-not-disturb and reasons that should not be contacted.
3. One message per reason group, such as a revised estimate offer for cost.
4. Interested replies hand off to the SLM and reopen the lead.

*Ends in:* reopened leads and a result against the holdout.

**F7. Cohort campaign** · Unit Head with the clinical lead · As planned

1. Define the cohort from the data, such as patients advised a procedure in a specialty within a period.
2. Clinical lead reviews the wording once.
3. Offer a consultation, a call or more information.
4. Run with a holdout and compare.

*Ends in:* bookings from the cohort, measured.

**F8. Estimate follow-up** · Unit Head · Continuous trigger

1. Audience: patients given an estimate who have not booked within the set days.
2. Offer a call back, a revised estimate or not now.
3. Hand off call back and revised estimate to the SLM.

*Ends in:* a decision from the patient, or a call task.

**F9. Appointment reminder** · Unit Head · Continuous trigger

1. Audience: patients with a booked admission or procedure date.
2. Remind before the date with confirm, reschedule, cancel.
3. Reschedule and cancel hand off to the SLM the same day.

*Ends in:* a confirmed, moved or cancelled booking. *Note:* triggers run once a day after the refresh, so this suits reminders a day or more ahead.

**F10. Callback offer** · Unit Head · When SLMs cannot reach patients

1. Audience: leads with repeated not-reachable outcomes.
2. Ask for a convenient time, with morning, afternoon, evening.
3. Create a call task for the SLM at that time.

*Ends in:* a call at a time the patient chose.

**F11. Feedback request** · Marketing or Unit Head · After discharge or after a declined advice

1. Audience: recently discharged patients, or patients who declined.
2. Ask one question with fixed choices.
3. A poor rating or a complaint hands off to the Unit Head (G10).

*Ends in:* a response rate and reasons, by unit.

## G. Patient journeys: run, monitor and exceptions

All of group G starts in Phase 3.

**G1. Journey health** · The journey's owner · Daily while live

1. Read sent, delivered, read, replied, failed and opted out.
2. Read how many patients are at each step and how many have no next step.
3. Act on anything outside the normal range: pause (G11) or fix a step.

*Ends in:* a healthy journey or a pause. *If it goes wrong:* thresholds pause it automatically (G12).

**G2. Handle a hand-off** · SLM · Within 24 hours

1. Receive the hand-off on the worklist with the conversation so far and what the patient chose.
2. Call the patient from OCTA.
3. Reply with the outcome.

*Ends in:* an outcome and a closure for that patient. *If it goes wrong:* G3.

**G3. Overdue hand-offs** · Unit Head · Daily

1. List hand-offs past 24 hours, by SLM.
2. Remind, reassign, or call the patient through another SLM.

*Ends in:* no patient who asked for a call left waiting. *If it goes wrong:* a pattern for one SLM triggers D4 or D8; a pattern across the unit slows the journey's send rate.

**G4. Choice analysis** · The journey's owner · Weekly

1. Read which choices patients made, by specialty and segment.
2. Read free-text replies grouped by intent.
3. Change wording or choices for the next version (G11).

*Ends in:* a better next version, or an action where replies point to a process problem such as cost.

**G5. Conversion against the holdout** · The journey's owner and Marketing · Weekly, and at the end

1. Compare bookings and admissions between messaged patients and the holdout.
2. Read the result by unit and specialty.
3. Decide: continue, change, extend to other units, or stop.

*Ends in:* a decision based on measured effect. *If it goes wrong:* a result too small to judge is reported as such, with the audience size needed.

**G6. Non-responder closure** · The journey's owner · Weekly

1. List patients who received every step and never replied.
2. For each group choose: a call task, a slower journey after a set gap, or closure as unreachable.
3. Confirm. The stuck check then shows no patient without a next step or a closure.

*Ends in:* every patient in a named end state.

**G7. Opt-out** · Patient, or SLM on the patient's behalf · Any time

1. Patient replies stop or taps the opt-out button; or says so on a call and the SLM records it.
2. The patient is removed from every journey at once and sent one confirmation.
3. No journey messages them again unless they write in themselves.

*Ends in:* a recorded opt-out. *If it goes wrong:* a message sent to an opted-out patient is an incident (K9).

**G8. Clinical or unclear reply** · Server, then SLM or the unit's clinical contact · On receipt

1. The server sorts free-text replies into wants a call, cost question, already treated, stop, or other.
2. Anything clinical or unclear gets a fixed holding line. No automated message gives medical advice.
3. The reply is handed to a person with the conversation.

*Ends in:* a person answering. *If it goes wrong:* unanswered within the limit, it follows G3.

**G9. Emergency reply** · Server, then the unit · Immediately

1. Words that suggest an emergency send the hospital's emergency number at once.
2. An urgent hand-off goes to the SLM and the Unit Head.
3. The patient's journey is held until a person closes the hand-off.

*Ends in:* a person in contact with the patient. *If it goes wrong:* an urgent hand-off not picked up within the limit escalates to the Medical Director.

**G10. Patient complaint** · Unit Head · Same day

1. A complaint in a reply, or a poor rating, is handed to the Unit Head.
2. The patient is removed from marketing journeys while it is open.
3. The Unit Head raises an action for whoever must resolve it, with the raiser's confirmation as the check.

*Ends in:* a resolved complaint on record. *If it goes wrong:* several complaints about one journey pause it.

**G11. Pause, edit or stop** · The journey's owner, the approver or a process admin · Any time

1. Pause stops sends at once.
2. An edit makes a new version, applied to patients who have not reached that step. Changed wording goes back for approval.
3. Stop closes every enrolled patient as stopped.

*Ends in:* a journey in a known state. *If it goes wrong:* K9 for a wrong message already sent.

**G12. Auto-pause** · Server, then owner and approver · When a threshold passes

1. Opt-out rate or failure rate passes its threshold and the journey pauses.
2. Owner and approver are told with the numbers.
3. They fix and resume, or stop.

*Ends in:* a corrected journey or a stopped one. *If it goes wrong:* a paused journey with no decision appears in the weekly journey review.

**G13. Weekly journey review** · Marketing Head with Unit Heads · Weekly

1. Read every live journey: reach, replies, opt-outs, hand-offs and their timeliness, conversion against holdout.
2. Decide for each: continue, change, extend, stop.
3. Record decisions as actions.

*Ends in:* a decision per journey.

## H. Reviews

**H1. Unit weekly review** · Unit Head with SLMs and the Medical Director · Weekly · Phase 1

1. Read the week: conversion, untouched leads, follow-up coverage, by SLM and doctor.
2. Read actions raised, done, verified and failed.
3. Agree next week's actions and record them (C3).

*Ends in:* a short list of owned actions for the week.

**H2. Cluster review** · Cluster Head with Unit Heads · Weekly or fortnightly · Phase 1

1. Run the unit comparison (E3).
2. Read each unit's open, overdue and failed actions.
3. Decide escalations and raise cross-unit actions.

*Ends in:* actions for Unit Heads and the Marketing Head.

**H3. Corporate weekly review pack** · Corporate review owner · Before the Tuesday review · Phase 1

1. Build the pack by unit: numbers, open actions, verified and failed checks, escalations, live journeys.
2. Flag units with late data.
3. Share the review page with the group in place of a compiled report.
4. In the meeting, record each commitment as an action (C3).

*Ends in:* the pack and the new actions. *If it goes wrong:* a unit with incomplete data is reviewed on actions only.

**H4. CEO review** · Group CEO · As scheduled · Phase 1

1. Read each cluster's position and the actions he raised.
2. Read escalations waiting for him and decide them (C12).
3. Raise new actions for Cluster Heads.

*Ends in:* decisions and actions recorded in the room.

**H5. Weekly MD report** · Group leadership · Weekly · Now, with the ledger from Phase 1

1. Assemble the week's headline numbers by unit.
2. Add the state of the action ledger and live journeys.
3. Send by email.

*Ends in:* the report, sent on time. *If it goes wrong:* a missed send is flagged to the review owner the same day.

**H6. Monthly process review** · The two process admins · Monthly · Phase 1

1. Read which rules raised proposals, and how many were accepted, declined, verified and failed.
2. Read how long acceptance, completion and escalation decisions took.
3. Change settings that are too tight or too loose (J1), retire rules that are always declined (J4).
4. Record what worked as an updated playbook (J5).

*Ends in:* a process that improves each month.

## I. CRM changes

All of group I starts in Phase 4. Before then, each request goes to Prodigy support as it does today. Every change follows the same pattern: preview, confirm within 10 minutes, the change is made through the API or the robot, and the record is read back.

**I1. Reassign a lead** · Unit Head · When a lead needs a different SLM

1. Name the lead and the new SLM, or choose reassign from the digest.
2. Check the preview: lead, current SLM, new SLM.
3. Confirm. The lead appears on the new SLM's next worklist.

*Ends in:* the lead with the new SLM in OCTA. *If it goes wrong:* a closed lead or an SLM outside the unit is refused.

**I2. Set a follow-up** · Unit Head; or automatically from the SLM's own reply · When a call-back date is agreed

1. SLM replies call back on a date for their own lead; or the Unit Head asks for it.
2. The date is set in OCTA and read back.
3. The lead returns to the worklist on that date.

*Ends in:* a follow-up date in OCTA. *If it goes wrong:* a date the server cannot read gets one clarifying question.

**I3. Add a note or call outcome** · Unit Head; SLM by reply · After a call

1. The outcome and a short note are previewed.
2. On confirmation they are added to the lead in OCTA.

*Ends in:* the note on the lead. *If it goes wrong:* I7.

**I4. Create a call task** · Unit Head; or automatically from an approved journey · When a patient needs a call

1. A journey hand-off, or a Unit Head's request, names the lead and the SLM.
2. A call task is created in OCTA and linked to the worklist item.

*Ends in:* a task the SLM sees in OCTA. *If it goes wrong:* the worklist item stays in place while the task is retried or ticketed.

**I5. Transfer a pipeline** · Unit Head · When an SLM leaves or a doctor is remapped

1. Name the departing and the receiving SLM.
2. Check the preview: open leads by doctor and department.
3. Confirm. Leads move in batches within the hours allowed, with progress shown.

*Ends in:* all open leads moved. *If it goes wrong:* a failure pauses the run and lists moved and unmoved leads; resume attempts only the unmoved.

**I6. Changes outside the MCP** · Unit Head · When needed

1. Doctor mapping to an SLM, and creating or disabling a user account, are requested from Prodigy support.
2. The request is raised as an action so it has an owner and a due date.
3. Prodigy support confirms when done.

*Ends in:* the change made by Prodigy and confirmed. *If it goes wrong:* an overdue request escalates like any action.

**I7. Failed change** · Prodigy CRM support · When both routes fail

1. The user is told the change was not made.
2. A ticket carries the request details and the evidence.
3. Support makes the change by hand or fixes the route, and closes the ticket.

*Ends in:* the change made, or the user told why not. *If it goes wrong:* a read-back mismatch stops further changes of that type until checked.

## J. Process administration

Process admin is held jointly by CARE's corporate review owner and Prodigy. This group is how CARE sets up and changes its own processes.

**J1. Change a setting** · Process admin · When a limit or threshold needs to change · Phase 1

1. Name the setting and the new value: an acceptance limit, a threshold, a cap, quiet hours, an escalation route.
2. Read the replay of the last 30 days under the new value.
3. Apply for all units or for named units.

*Ends in:* a new version of the setting, in force from the next run. *If it goes wrong:* J2.

**J2. Roll back** · Process admin · When a change misbehaves · Phase 1

1. Open the setting's versions.
2. Choose the previous version and confirm.

*Ends in:* the earlier value in force, with the rollback recorded.

**J3. Write a rule** · Process admin · When CARE wants a new detection · Phase 4

1. Describe in plain words the condition, the action to propose, the owner and the check.
2. Claude drafts it from the catalogue of measures.
3. Read the 30-day replay: how often it would have fired, and for whom.
4. Apply. It runs with the next detection.

*Ends in:* a live rule with a version. *If it goes wrong:* a condition outside the catalogue is refused; a rule that fires too often needs a second confirmation.

**J4. Retire a rule** · Process admin · When a rule no longer helps · Phase 4

1. Name the rule and confirm.
2. It stops proposing. Its open actions stay open.

*Ends in:* a retired rule that can be restored.

**J5. Adapt a playbook** · Any seat holder; a process admin to share it · Any time · Phase 1

1. Run the playbook and tell Claude what to change: a step, a threshold, the output, the audience.
2. Save it as CARE's version. Prodigy's version stays beside it.
3. A process admin publishes it to a role or a unit.

*Ends in:* CARE's own version in the list for that role. *If it goes wrong:* a version that tries to act outside the user's role or the guardrails is refused by the server, whatever the playbook says.

**J6. Write a new playbook** · Any seat holder; a process admin to share it · Any time · Phase 1

1. Describe the routine: who runs it, when, the steps and what it should end in.
2. Claude writes it using the tools the role is allowed.
3. Run it once on real data and correct it.
4. A process admin publishes it.

*Ends in:* a new entry in the catalogue.

**J7. Take a Prodigy update** · Process admin · When Prodigy publishes a new version · Phase 1

1. Read what changed and why.
2. Choose: take it, keep CARE's version, or merge the two.

*Ends in:* a recorded choice. CARE's version is never overwritten without it.

**J8. Request a new template** · Journey owner, through the Prodigy admin · When no approved template fits · Phase 3

1. Check first whether an existing template with free text after the reply will do.
2. If not, give the wording, languages and buttons.
3. Prodigy submits it to Meta and reports its status.
4. Build the journey once it is approved.

*Ends in:* an approved template. *If it goes wrong:* K5.

**J9. Look up the record** · Process admin; the outside reviewer on request · When someone asks who did what · Phase 1, locked from Phase 4

1. Name the action, journey, change or user and the dates.
2. Read every call, send, approval and change in order, with who and when.

*Ends in:* a factual account. The record cannot be edited.

## K. When things go wrong

**K1. Late or missing data** · Prodigy admin and the Unit Head · When a feed is late or incomplete

1. The unit's day is marked not actionable. No proposals, worklists or journey triggers are built from it.
2. Digests say so and show open actions only.
3. Checks due that day wait for the next complete day.
4. Prodigy chases the feed and confirms when the day is complete; the missed run then happens.

**K2. WhatsApp unavailable** · Prodigy admin · When the staff or patient number cannot send

1. Staff notices switch to email and the website (C14). Nothing is lost.
2. Patient journeys hold at their current step; waits are extended by the outage.
3. Prodigy restores the number and confirms.

**K3. Messaging limit reached** · Server and Prodigy admin · When the day's new conversations hit the limit

1. The staff share of the limit is kept back for worklists and actions.
2. Patient sends beyond the patient share wait for the next day, in priority order.
3. The journey owner sees the queue and can slow or split the audience.

**K4. Quality rating drops** · Prodigy admin with Marketing · When Meta lowers a number's rating

1. Pause the journeys with the highest opt-out and block rates.
2. Review their audience and wording (G4).
3. Resume at a lower rate once the rating recovers.

**K5. Template rejected or paused** · Prodigy admin · When Meta rejects or pauses a template

1. Journeys that depend on it cannot launch; live ones hold at that step.
2. Fix the wording and resubmit, or switch the step to another approved template.
3. Changed wording goes back to Marketing for approval.

**K6. Robot stops** · Prodigy CRM support · When the robot meets an unfamiliar screen or fails its nightly test

1. The robot route is switched off and the data lead is alarmed.
2. Changes use the API only; those that need the robot become tickets (I7).
3. Support fixes the robot, passes the smoke test and switches it back on.

**K7. Wrong scope** · Any user, then Prodigy admin · When a user sees too much or too little

1. The user reports it.
2. Prodigy corrects role and units the same day.
3. Prodigy reads the record for what the user saw or did outside scope, and tells the process admins.

**K8. Claude or the server unavailable** · Prodigy admin · During an outage

1. If Claude is unavailable, the website still shows actions, worklists, journeys and reviews.
2. If the server is unavailable, nothing is sent or changed; scheduled runs happen when it returns.
3. SLMs carry on from OCTA as they do today.
4. Prodigy tells the pilot users at the start and the end.

**K9. Wrong message sent to patients** · The journey's owner, the approver and Prodigy admin · Immediately

1. Stop the journey (G11).
2. Read the record: who received what.
3. Marketing decides whether a correction goes out, as a new approved message.
4. Record the cause and change the playbook, the validation or the approval step.

**K10. Patient detail found where it should not be** · Whoever finds it, then Prodigy admin · Immediately

1. Report it: a name, phone number or clinical detail in a message, a note shown in Claude, or a file shared outside its audience.
2. Prodigy removes or restricts it and finds how it got there.
3. The process admins are told, and CARE's own incident process is followed.
4. The check that should have caught it is added to the tests.

## Coverage check

Each row is a part of the design; each is covered by at least one playbook.

| Part of the design | Playbooks |
| --- | --- |
| Detect and propose | C1, E1, E2, J3 |
| Raise and cascade, CEO to SLM | C2, C3, C4 |
| Accept, act, claim done | C5, C6, C7 |
| Verify, close, escalate | C8 to C13 |
| With and without WhatsApp | A4, C14, K2 |
| SLM worklist and outcomes | B3, B6, D1 to D7 |
| Reviews and dashboards | B2, B4, B5, H1 to H6 |
| Any patient communication | F1 to F4 |
| Standard journeys | F5 to F11 |
| Reminders, choices, non-responders, closure | F1, G4, G6 |
| Monitoring and analysis | G1, G3, G5, G13 |
| Opt-out, clinical and emergency replies, complaints | G7 to G10 |
| Templates and Meta limits | J8, K3, K4, K5 |
| CRM changes by API and robot | I1 to I7, K6 |
| CARE sets up and changes its own process | J1 to J7 |
| Users, seats and scope | A1 to A7, K7 |
| Audit | J9 |
| Failure and recovery | K1 to K10 |

Not covered because it is parked or outside the design: the lead prioritisation formula and daily cap (placeholder settings until decided), SMS and email to patients, a WhatsApp number per SLM, and a live status read from OCTA.

## Related documents

- [Process, architecture, build and rollout plan](https://claude.ai/artifact/15BAsPv4AMT3LL7tEha5Pv)
- [PRDs for Phases 0 to 4](https://claude.ai/artifact/W5Lxuuec4uioAMyv1oCQ4E)
- [User journeys](https://claude.ai/artifact/5nEZVB1YyPsKbpMLmM5WjG)
