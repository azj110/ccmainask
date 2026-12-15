# CARE Action MCP: user journeys

Dec 6, 2026 · @ayush

## Summary

This document follows each person who touches the CARE Action MCP through their day and week: what they see, what they do, and what the server does in response. It sits beside the plan and the phase PRDs, and uses the same roles, limits and phases.

Every journey runs on the same loop: detect, propose, accept, act, claim done, verify on data, then close or escalate. People differ only in where they meet it.

| Person                          | Where they work           | What they mainly do                                          |
| ------------------------------- | ------------------------- | ------------------------------------------------------------ |
| Group CEO                       | Claude, website           | Raises actions in reviews; receives escalations              |
| Cluster Head                    | Claude, website           | Raises and owns actions across units; escalates              |
| Unit Head                       | Claude, website, WhatsApp | Runs the unit's loop daily; builds journeys; changes the CRM |
| Marketing Head or Manager       | Website, WhatsApp, email  | Owns marketing actions; approves patient journeys            |
| Medical Director, clinical lead | WhatsApp, email, website  | Owns clinical actions; reviews template wording              |
| SLM                             | WhatsApp, email           | Works the daily worklist; replies with outcomes              |
| Corporate review owner          | Claude, website           | Runs the weekly review; holds process admin with Prodigy     |
| Patient                         | WhatsApp                  | Receives messages; chooses, replies or opts out              |
| Prodigy admin                   | Claude, website           | Sets up users, templates and limits; supports failures       |

Claude seats go down to Unit Heads. Everyone else is reached on WhatsApp and email, and can sign in to the website. Every step works without WhatsApp: the website and email carry the same action, with the same buttons.

## Getting started

Every user goes through the same first week. Prodigy does the setup; the user's part takes about 30 minutes.

| Step                          | What the user does                                                                                         | What happens behind it                                               |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| 1. Invitation                 | Receives an email with their role, units and sign-in link                                                  | Prodigy admin creates the user with role and unit scope              |
| 2. Sign-in                    | Signs in to the website with their Command Center login                                                    | The same identity is used for Claude, the website and WhatsApp       |
| 3. Claude (seat holders only) | Opens the Claude that Prodigy has set up, with the connector and the role's saved prompts already in place | The connector checks role and scope on every call                    |
| 4. WhatsApp                   | Sends the first message to the staff number from their own phone                                           | The number is linked to the user; replies are now attributed to them |
| 5. First run                  | Runs the role's opening prompt, or reads the first worklist                                                | The server shows only their units and their own actions              |
| 6. Walkthrough                | Sits one 30-minute session with Prodigy on a real action                                                   | The action is raised, accepted, done and verified in front of them   |

**If something goes wrong**

- A user who has not messaged the staff number still gets everything by email and on the website.
- A user who sees a unit they should not, or misses one they should, reports it to Prodigy; scope is corrected the same day and the correction is recorded.
- A user who leaves is disabled in one place, and their open actions go to their manager for reassignment.

## Group CEO

**Goal.** Know which units are off track, give direction in the review, and be sure the direction was carried out.

**Before the review**

1. Opens Claude and runs the review prompt.
2. Sees each unit's numbers, the actions open against them, and what was verified or failed since the last review.
3. Reads the escalations waiting for him. Units outside Hyderabad escalate straight to him.

**In the review**

1. Says what he wants done, in plain words: who, what, by when, and how it will be checked.
2. Claude shows the action as it will be recorded. He confirms.
3. The owner is told on WhatsApp, email and the website at once.

**After the review**

1. Does nothing unless something fails. Accepted, done and verified actions close on their own.
2. Is told only when an owner has not accepted in time, a check has failed, or an action has been escalated to him.
3. For an escalation, chooses one: extend, reassign, change the action, or close it with a reason.

**What he never has to do.** Chase an owner, ask for a status, or check a number himself.

## Cluster Head

**Goal.** Turn the CEO's direction into unit-level actions and keep them moving.

**Weekly**

1. Receives an action from the CEO and accepts it, or pushes back with a reason.
2. Breaks it into child actions for Unit Heads and the Marketing Head. Each child keeps a link to the parent.
3. Watches the parent on the website: it shows how many children are accepted, done and verified.
4. Receives escalations from the units in the cluster and decides them.

**Daily, in two minutes**

1. Reads the morning summary: new proposals from the data, overdue acceptances, failed checks.
2. Accepts or declines proposals raised for the cluster.

**If something goes wrong**

- A child action that fails its check reopens, and the parent cannot close until it is resolved.
- An action he does not decide within its limit moves up to the Group CEO.

## Unit Head

**Goal.** Run the unit's loop every day: no advised lead left untouched, every action owned, every claim checked.

The Unit Head is the heaviest user and the only role that uses every part of the system.

**Morning, after the data refresh at 09:45**

1. Receives the daily digest on WhatsApp and email: leads untouched for 48 hours, overdue follow-ups, each SLM's worklist size, actions awaiting acceptance, checks that failed overnight.
2. Opens Claude and runs the morning prompt for more detail on anything in the digest.
3. Accepts or declines the proposals the data has raised for the unit. A decline needs a reason.
4. If a feed is late for the unit, sees that stated at the top, and no proposal is raised from that day's data.

**During the day**

1. Raises actions for SLMs and the Medical Director, in Claude or on the website.
2. Reads SLM replies as they arrive on the action's thread.
3. From Phase 4, reassigns an untouched lead straight from the digest: preview, confirm, done.
4. Marks his own actions done with a short note. The server sets the check date.

**Weekly**

1. Runs the unit review prompt before the review meeting: what was raised, done, verified and failed.
2. Receives actions from the Cluster Head or CEO, accepts them, and cascades them to SLMs.
3. Looks at what verification showed after 7 days and on the check date, and decides what to repeat.

**Building a patient journey, from Phase 3**

1. Describes the audience and the message in Claude.
2. Reviews the draft flow: steps, waits, reply choices, closures.
3. Runs it on test numbers.
4. Sends it to the Marketing Head or Manager for approval.
5. Watches results against the holdout and acts on the non-responders.

**When an SLM leaves, from Phase 4**

1. Asks Claude to transfer the open pipeline to a named SLM.
2. Checks the preview by doctor and department, and confirms.
3. Asks Prodigy support to disable the account.

**If something goes wrong**

- An SLM who does not act within the limit appears in the next digest, and the item escalates to the Unit Head.
- A check that fails reopens the action with the numbers attached.
- A CRM change that fails on both routes becomes a support ticket, and he is told it was not made.

## SLM

**Goal.** Know each morning which leads to call, and record the outcome in one reply.

The SLM has no Claude seat. The whole journey happens on WhatsApp, with email and the website as the same thing in another place.

**Morning**

1. Receives the daily worklist from the staff number after the refresh: the leads to call today, in priority order, each with the doctor, the advice, the last note and the follow-up date. Patient name and phone are not in the message; the SLM opens the lead in OCTA as today.
2. Replies to open the conversation. From that point the server can send free-form detail for 24 hours.

**Through the day**

1. Calls the patient from OCTA as usual.
2. Replies on the lead's line with the outcome: called and booked, call back on a date, not reachable, not interested, or already treated elsewhere.
3. The reply is recorded against the lead. From Phase 4, a call-back date is written into OCTA automatically.
4. Receives a new action from the Unit Head with Accept and Decline buttons, and answers it.
5. From Phase 3, receives hand-offs from patient journeys: a patient who asked for a call, with the conversation so far. These carry a 24-hour limit.

**End of day**

1. Anything not answered stays on tomorrow's list, marked as carried over.
2. A lead untouched for 48 hours goes to the Unit Head's digest.

**What changes for the SLM**

| Today                                | With the worklist                                  |
| ------------------------------------ | -------------------------------------------------- |
| Decides alone which leads to call    | Gets a ranked list each morning                    |
| Outcome typed into OCTA only         | One reply records it; OCTA is updated from Phase 4 |
| Follow-up dates set unevenly         | A call-back reply sets the date                    |
| Review happens weekly, from a report | The Unit Head sees untouched leads next morning    |

**If something goes wrong**

- No WhatsApp: the same list arrives by email and is on the website, with the same outcome buttons.
- A reply the server cannot read gets one clarifying question, then goes to the Unit Head.
- A lead that belongs to someone else: the SLM replies not mine, and it goes to the Unit Head to reassign.
- More leads than one person can call: the list is capped per day, and the overflow is flagged to the Unit Head.

## Marketing Head or Marketing Manager

**Goal.** Deliver the marketing actions raised by the cluster, and make sure every patient journey that goes out is one marketing stands behind.

**As an action owner**

1. Receives an action from the Cluster Head on WhatsApp, email and the website.
2. Accepts it, does the work, and marks it done with a note.
3. Is told when the check passes, or sees the action reopen if it fails.

**As the approver of patient journeys, from Phase 3**

1. Receives an approval request with the audience size, sample messages in each language, the schedule and the expected cost.
2. Opens the approval page on the website and reads the flow.
3. Confirms that the audience has consented to be contacted. This confirmation is recorded with their name; the server does not check consent patient by patient.
4. Approves, or sends it back with a comment.
5. Reads the weekly journey review: delivery, replies, opt-outs, bookings against the holdout.

**If something goes wrong**

- A journey paused for a high opt-out or failure rate comes back to the approver and the owner together.
- A change to approved wording needs a fresh approval.

## Medical Director and clinical leads

**Goal.** Act on the clinical items only they can fix, with as little screen time as possible.

1. Receives an action from the Unit Head, for example a doctor whose advised admissions are not converting, or advice not being recorded.
2. Accepts on WhatsApp with one tap, or declines with a reason.
3. Speaks to the doctor or department, and replies done with a line on what was agreed.
4. Hears back only if the check fails.
5. From Phase 3, a specialty's clinical lead reviews the template wording for a clinical cohort once, on the website, before the first journey to that cohort.

## Corporate review owner

**Goal.** Run the weekly review from live actions, and keep the process itself in good order.

**Weekly**

1. Runs the weekly review prompt in Claude: actions raised, accepted, done, verified, failed and escalated, by unit.
2. Shares the review page on the website with the group in place of a compiled report.
3. Records decisions from the meeting as actions on the spot.

**As process admin, with Prodigy**

1. Changes a setting, such as a limit or a threshold, in Claude.
2. Sees a replay of the last 30 days under the new value before applying it.
3. Applies it, or rolls back to the previous version.
4. From Phase 4, writes a new rule in plain words and simulates it the same way.

## Patient

**Goal.** Get a clear next step after the doctor's advice, without being pestered.

The patient never sees Claude or the website. Their journey is a short WhatsApp conversation with CARE's patient number, starting in Phase 3.

**The usual path**

1. Is advised admission or a procedure in the OPD. Some days pass with no booking and no call.
2. Receives one message from CARE's patient number, in their language, with two or three buttons such as call me back, send the estimate, or not now.
3. Taps a button.
4. Gets a short reply that matches the choice. For a call back, an SLM phones within 24 hours, already knowing what was said.
5. Books, or declines. Either way the journey ends and no further messages come.

**If the patient does not reply**

1. Receives one reminder after the wait set in the journey.
2. If still silent, an SLM gets a call task.
3. If the call does not reach them, the journey closes as unreachable.

**If the patient writes something else**

- A question about cost or timing is answered with a fixed line and passed to an SLM.
- Anything clinical or unclear gets a holding line and goes to a person. No automated message gives medical advice or names a diagnosis.
- Words that suggest an emergency bring the hospital's number at once, and an urgent hand-off.

**If the patient wants it to stop**

1. Replies stop, or taps the opt-out button.
2. Receives one confirmation.
3. Is removed from every journey and is not messaged again unless they write in themselves.

**Limits that protect the patient**

- No more than one message in 7 days, and three in a campaign.
- No messages in quiet hours.
- No message if an SLM spoke to them in the last 48 hours, or if they have already booked.
- Their phone number is held by OCTA's WhatsApp integration and is never shown to Claude.

## Prodigy admin

**Goal.** Keep the system trustworthy: right people, right scope, clean data days, working routes.

**Setup, once per user**

1. Creates the user with role and units.
2. Sets up their Claude with the connector and the role's prompts.
3. Runs the walkthrough session.

**Daily**

1. Checks the refresh and the parity job. A late feed marks the unit's day as not actionable.
2. Checks template status, the messaging limit and the quality rating of both numbers.
3. Clears support tickets: failed CRM changes, robot stops, scope corrections.

**Weekly**

1. Reviews usage by role with the corporate review owner.
2. Adds proven processes to the best-practice library, which CARE can adopt or change.

## Playbooks

A playbook is a routine that runs the same way every time: a saved prompt in Claude that calls the right tools in the right order and ends in something concrete, such as a digest, a set of proposed actions, a live journey or a CRM change. Prodigy ships a best-practice version of each. CARE can run it as it is, change it, or write its own.

**How a user works with a playbook**

1. **Find.** Asks Claude what is available. `list_workflows` shows the playbooks for their role.
2. **Run.** Picks one and gives the unit and dates. Claude runs the steps and shows the result.
3. **Act.** Accepts the proposed actions that make sense. They enter the ledger with an owner and a check.
4. **Adapt.** Asks Claude to change a step, a threshold or the output. The changed version is saved as CARE's own, with the Prodigy version kept beside it.
5. **Share.** A process admin publishes the changed version to a role or a unit.
6. **Update.** When Prodigy improves a playbook from what worked across units, CARE sees what changed and chooses whether to take it.

### Unit Head playbooks

**Morning digest.** Daily, after the 09:45 refresh.

1. Check that yesterday's data is complete for the unit.
2. Show advised leads, conversions, leads untouched for 48 hours and overdue follow-ups.
3. Show each SLM's worklist size and yesterday's outcomes.
4. List actions awaiting acceptance and checks that failed.
5. Propose actions. Ends in the digest and a short list to accept or decline.

**Stale pipeline sweep.** Weekly, or when the digest shows a backlog.

1. List open leads with no call and no note, and leads past their follow-up date, by SLM and doctor.
2. Separate what an SLM can still call from what is too old to call.
3. Put the callable leads on SLM worklists.
4. Propose a journey for the rest, from Phase 3. Ends in worklists and, where chosen, a journey draft.

**Why a number moved.** When conversion or volume shifts.

1. Compare the period with the one before.
2. Break the change down by specialty, doctor, SLM and payor.
3. Name the two or three causes that explain most of it.
4. Propose an action for each cause, with an owner and a check. Ends in accepted actions.

**Doctor brief.** Before a conversation with a doctor.

1. Pull the doctor's consults, advice, conversions and lost leads against peers in the specialty.
2. Summarise what SLM notes say about why leads were lost.
3. Produce a one-page brief. Ends in the brief and, after the conversation, an action for the Medical Director or the doctor's SLM.

**SLM coaching brief.** Monthly, or when an SLM falls behind.

1. Compare one SLM's leads, calls, follow-ups and conversion against peers.
2. Show the quality of their notes and how fast they touch a new lead.
3. Propose two or three specific changes. Ends in a brief and an action with a check date.

**Pipeline handover when an SLM leaves.** From Phase 4.

1. Count the departing SLM's open leads by doctor and department.
2. Preview the transfer to a named SLM.
3. Confirm; the leads move in batches.
4. Raise the request to Prodigy support to disable the account. Ends in a completed CRM change.

### Patient playbooks, from Phase 3

**Untouched-lead journey.** For leads no SLM has reached.

1. Build the audience: advised, open, untouched beyond the limit, exclusions applied.
2. Draft the opening message with reply choices, one reminder and the closures.
3. Test on test numbers.
4. Send to Marketing for approval.
5. Launch with a holdout. Ends in a live journey and hand-offs to SLMs.

**Win-back journey.** For leads marked lost.

1. Group lost leads by reason from SLM notes.
2. Leave out reasons that should not be contacted, such as treated elsewhere.
3. Draft a message per reason.
4. Approve, launch and compare with the holdout. Ends in a live journey.

**Cohort campaign.** For a defined clinical group.

1. Define the cohort with the specialty's clinical lead.
2. Clinical lead reviews the template wording once.
3. Marketing approves and confirms consent.
4. Launch and measure. Ends in a live journey for that cohort.

**Estimate follow-up.** For patients given an estimate who have not booked.

1. Build the audience from estimates older than the set number of days.
2. Offer a call back, a revised estimate or not now.
3. Hand off call-back and estimate requests to the SLM. Ends in a live journey.

**Non-responder closure.** Weekly, for every live journey.

1. List patients who received every step and never replied.
2. Choose for each group: a call task, a slower journey, or closure.
3. Confirm. Ends with every patient in a named end state.

### Leadership and review playbooks

**Unit comparison.** Cluster Head, weekly.

1. Rank the cluster's units on conversion, untouched leads and action closure.
2. Show what the best unit does differently.
3. Propose cross-unit actions. Ends in actions for Unit Heads.

**Doctor exit impact.** Cluster Head, when a doctor leaves.

1. Size the volume and open leads tied to the doctor.
2. Show which doctors and units can absorb them.
3. Propose a cross-unit action. Ends in an owned action.

**Weekly review pack.** Corporate review owner, before the Tuesday review.

1. Build the pack by unit: numbers, open actions, verified and failed checks, escalations.
2. Flag units with late data.
3. In the meeting, record each commitment as an action. Ends in the pack and the new actions.

**Weekly MD report.** Group leadership.

1. Assemble the week's headline numbers and the state of the action ledger.
2. Send by email. Ends in the report.

### Administration playbooks

**Change a process setting.** Process admins.

1. Name the setting and the new value.
2. Replay the last 30 days under it.
3. Apply, or leave as is. Ends in a versioned change that can be rolled back.

**Data health.** Analyst or Prodigy, daily.

1. Show feed status and missing days by unit.
2. Mark days that are not actionable. Ends in a status every other playbook respects.

**Add or remove a user.** Prodigy or a process admin.

1. Set role and units, or end access.
2. Reassign the open actions of a user who leaves. Ends in access set or ended.

This section is a short selection. All 103 playbooks, covering setup, the daily rhythm, every state of an action, leads, doctors, patient journeys, reviews, CRM changes, administration and failures, are in the complete playbook: https://claude.ai/artifact/KKJLMSydJtswmjaMLtwmdR

## One action, end to end

A single direction from the CEO, followed through every person it touches.

| Step          | Who              | Where                 | What happens                                                                          |
| ------------- | ---------------- | --------------------- | ------------------------------------------------------------------------------------- |
| 1. Detect     | Server           | After the refresh     | A unit's conversion of advised leads has fallen for three weeks; a proposal is raised |
| 2. Raise      | Group CEO        | Claude, in the review | Tells the Cluster Head to recover it within four weeks                                |
| 3. Accept     | Cluster Head     | WhatsApp or website   | Accepts, and raises child actions for the Unit Head and the Marketing Head            |
| 4. Cascade    | Unit Head        | Claude                | Accepts, and raises actions for two SLMs and the Medical Director                     |
| 5. Act        | SLMs             | WhatsApp              | Work the untouched leads from the daily worklist and reply with outcomes              |
| 6. Act        | Medical Director | WhatsApp              | Speaks to the doctors concerned and replies done                                      |
| 7. Act        | Marketing Head   | Website               | Approves a follow-up journey to patients no SLM has reached                           |
| 8. Claim done | Each owner       | WhatsApp or website   | Marks their action done; the server sets a check date                                 |
| 9. Verify     | Server           | Data                  | Checks leading indicators at 7 days and the metric on the check date                  |
| 10. Close     | Server           | All channels          | Children close as they pass; the parent closes when all have passed                   |
| 11. Escalate  | Server           | All channels          | Any child that fails reopens and moves up one level with the numbers attached         |

Nobody in this chain writes a status update. The record of who accepted, what was done and what the data showed is built from the replies and the checks.

## What each person gets, by phase

| Phase              | Dates                     | Who starts using it                                                            | What they can do                                                    |
| ------------------ | ------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| 0 Foundations      | 7 to 18 Dec 2026          | Prodigy admin                                                                  | Users, scope, feed checks, staff number, templates submitted        |
| 1 Action ledger    | 21 Dec 2026 to 8 Jan 2027 | CEO, Cluster Heads, Unit Heads, Marketing Head, Medical Director, review owner | Raise, cascade, accept, claim done, verify, escalate; website pages |
| 2 SLM worklist     | 11 to 22 Jan 2027         | SLMs, Unit Heads                                                               | Daily worklist and digest; outcome replies                          |
| 3 Patient journeys | 25 Jan to 26 Feb 2027     | Patients, Marketing approvers, Unit Heads                                      | Build, approve and run journeys; hand-offs to SLMs                  |
| 4 CRM write-back   | 1 to 12 Mar 2027          | Unit Heads, process admins                                                     | Change OCTA from Claude; write rules; merge into ccmain             |

The pilot runs at Banjara and Hitech. Other units join after Phase 4.

## Where a journey can break

| Moment        | Risk                                | What the design does                                                  |
| ------------- | ----------------------------------- | --------------------------------------------------------------------- |
| First week    | A user never links WhatsApp         | Email and website carry everything                                    |
| Morning       | Data is late                        | No proposals or worklists from an incomplete day; the delay is stated |
| Acceptance    | An owner ignores the action         | Reminder, then escalation along the reporting line                    |
| Claim done    | Done is claimed but nothing changed | The check on data reopens the action                                  |
| Worklist      | Too many leads for one SLM          | Daily cap; overflow goes to the Unit Head                             |
| Patient reply | A clinical or urgent message        | Hand-off to a person; hospital number for emergencies                 |
| Approval      | Marketing is unavailable            | A Marketing Manager can approve; nothing launches without one         |
| CRM change    | API and robot both fail             | Ticket to Prodigy support; the user is told it was not made           |

## Related documents

- [CARE Action MCP: process, architecture, build and rollout plan](https://claude.ai/artifact/15BAsPv4AMT3LL7tEha5Pv)
- [CARE Action MCP: PRDs for Phases 0 to 4](https://claude.ai/artifact/W5Lxuuec4uioAMyv1oCQ4E)
