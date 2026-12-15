# Phase 3 PRD: Patient journeys

## Product in one paragraph

Phase 3 lets a user describe a patient communication in Claude and have the server run it as a journey. A journey is a set of timed steps sent from CARE's patient number until every patient in it reaches a named end. A reply takes the patient down its own branch. Silence leads to a reminder, a hand-off to an SLM or a closure. The Marketing Head or a Marketing Manager approves each journey, opt-outs are honoured automatically, every message is kept in one conversation log, and monitoring prompts turn what the journeys show into actions.

## Principles

- **Every path ends.** No patient is left in a journey without a next step or a closure.
- **Templates at the edges, free text in the middle.** A template starts or restarts a conversation; a reply opens 24 hours of free-form content.
- **No clinical detail and no medical advice** in any automated message.
- **Phone numbers never reach Claude.** The server passes a patient ID and the content to OCTA's WhatsApp integration, which holds the number.
- **Consent is the marketing team's responsibility.** The server records their confirmation at approval and honours opt-outs.
- **A hand-off is an action.** It joins the worklist with the same limits, verification and escalation.
- **Measure against a holdout.** A share of each audience receives nothing, so the effect can be seen.

## Personas

| Persona                              | What they do in this phase                             |
| ------------------------------------ | ------------------------------------------------------ |
| Unit Head                            | Builds journeys for their unit; watches results        |
| Marketing Head or Marketing Manager  | Approves journeys; confirms consent                    |
| Clinical lead of a specialty         | Reviews the template wording for clinical cohorts once |
| SLM                                  | Receives hand-offs with the conversation so far        |
| Patient                              | Receives messages; chooses, replies or opts out        |
| Corporate review owner, Regional CEO | Read results in the weekly journey review              |
| Prodigy admin                        | Manages templates, limits and the journey library      |

## Goals and non-goals

**Goals**

1. The patient number live with about eight approved templates.
2. An audience builder: a fixed cohort, or a trigger that adds patients as they qualify.
3. The journey model: message, wait, reply choice, no-reply rule, hand-off, closure and guardrails.
4. Drafting in Claude, server validation, a test run on test numbers, approval, launch, pause, edit and stop.
5. A journey engine that chooses template or free text by the reply window, throttles sends and respects quiet hours, caps and the shared messaging limit.
6. Inbound handling for buttons, keywords and free text.
7. An opt-out register that applies across all journeys.
8. Hand-offs that become worklist items.
9. A daily check for patients with no next step.
10. One conversation log and a `conversation_history` tool.
11. Holdout groups and results.
12. Six monitoring prompts and the website's journey pages.
13. A starting library: untouched lead, win-back, cohort campaign, estimate follow-up.

**Non-goals**

SMS and email to patients, voice bots, open-ended chat with patients, clinical triage, consent checks per patient, and triggers that fire on same-day events.

## Metrics

| Metric                                                      | Target                          |
| ----------------------------------------------------------- | ------------------------------- |
| Patients in a live journey with no next step and no closure | None                            |
| Journeys launched without passing validation                | None                            |
| Messages sent to an opted-out patient                       | None                            |
| Hand-offs acted on within 24 hours                          | Baseline from the first journey |
| Delivery, read and reply rates                              | Baseline from the first journey |
| Bookings and admissions against the holdout                 | Reported for every journey      |

## Information architecture

| Area           | Contents                                                                                                                                                                                                                                                        |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tools          | `build_audience`, `draft_journey`, `validate_journey`, `test_journey`, `approve_journey`, `launch_journey`, `pause_journey`, `edit_journey`, `journey_status`, `journey_results`, `non_responders`, `template_status`, `opt_out_status`, `conversation_history` |
| Webhook        | Inbound messages and delivery statuses from the patient number                                                                                                                                                                                                  |
| Data           | Journeys and their versions, steps, enrolments, messages, opt-outs, templates, holdouts                                                                                                                                                                         |
| Settings       | Message caps, quiet hours, maximum journey length, holdout share, exclusions, opt-out keywords, auto-pause thresholds, audience size per approval                                                                                                               |
| Website pages  | Journeys list; journey detail with its flow and numbers; conversations; templates                                                                                                                                                                               |
| Scheduled jobs | Trigger evaluation after the refresh; the step runner; the stuck check; daily results                                                                                                                                                                           |

## Flows

**Flow 3.1: build and launch a journey**

- _Golden path._ A Unit Head describes the journey. Claude drafts the audience, steps, wording per language, timings and closures. The server validates it. The Unit Head runs it on test numbers. A marketing approver sees the audience size, sample messages, schedule and cost, confirms consent and approves. The server launches it.
- _Screens._ Claude; the journey detail page; the approval page.
- _Edge cases._ Validation fails with the reason: a path with no closure, an unapproved template, clinical wording. An audience above the size limit per approval is refused. A person without the approver role cannot approve.

**Flow 3.2: one patient's path**

- _Golden path._ The patient receives the opening template with buttons. They tap one. The branch continues in free text and ends in a booking, a hand-off or a decline.
- _Screens._ The patient's WhatsApp; the conversation page.
- _Edge cases._ No reply leads to a reminder template, then a call task for the SLM, then closure as unreachable. A reply outside the choices is sorted into an intent; anything unclear or clinical goes to a person with a fixed holding line. Words that suggest an emergency send the hospital's number and an urgent hand-off. A patient the data shows as converted is closed as admitted. A patient an SLM spoke to in the last 48 hours is held.

**Flow 3.3: opting out**

- _Golden path._ The patient replies stop or taps the opt-out button. They are removed from every journey at once, the opt-out is recorded, and a one-line confirmation is sent.
- _Screens._ The patient's WhatsApp; the conversation page.
- _Edge cases._ An SLM can record an opt-out given on a call. Only the patient's own message opts them back in.

**Flow 3.4: changing a live journey**

- _Golden path._ The owner pauses the journey, edits a step and resumes. The edit applies to patients who have not reached that step.
- _Screens._ The journey detail page; Claude.
- _Edge cases._ An edit creates a new version and needs approval again if the wording changes. Stopping a journey closes every enrolled patient with the closure stopped.

**Flow 3.5: monitor and act**

- _Golden path._ The owner runs a monitoring prompt. Claude shows the dashboard and proposes actions, which enter the ledger.
- _Screens._ Claude; the journey detail page.
- _Edge cases._ An opt-out or failure rate above its threshold pauses the journey and tells the owner. The stuck check lists any patient with no next step.

**Flow 3.6: a cohort campaign**

- _Golden path._ A Unit Head builds a clinical cohort. The specialty's clinical lead reviews the template wording once. Marketing approves. The journey runs with a holdout, and results compare the two groups.
- _Screens._ Claude; the approval page; the results page.
- _Edge cases._ A cohort that overlaps a live journey leaves those patients out and reports the count.

## User stories

**US-3.1 Build an audience** GIVEN a Unit Head WHEN they define a cohort or a trigger THEN the tool returns counts by unit, specialty and segment, with no patient name or phone number, limited to their units.

**US-3.2 Exclusions** GIVEN an audience WHEN it is built or a trigger is evaluated THEN converted patients, opted-out patients, do-not-disturb dispositions, patients an SLM contacted in the last 48 hours and patients already in a live journey are left out, and each count is reported.

**US-3.3 Draft a journey** GIVEN a description in plain words WHEN Claude calls `draft_journey` THEN a draft is stored with its steps, timings, wording per language and closures, and can be shown as a flow.

**US-3.4 Validate: every path ends** GIVEN a draft with a branch that has no closure WHEN it is validated THEN validation fails and names the branch.

**US-3.5 Validate: templates** GIVEN a draft whose first message, or any message after a wait longer than the reply window, is not an approved template WHEN it is validated THEN validation fails and names the step.

**US-3.6 Validate: wording** GIVEN a draft whose text names a diagnosis or procedure, or gives medical advice WHEN it is validated THEN validation fails and quotes the phrase.

**US-3.7 Test run** GIVEN a valid draft WHEN the owner runs a test THEN every step is sent only to the registered test numbers, with waits shortened.

**US-3.8 Approval** GIVEN a valid draft and a user with the marketing approver role WHEN they confirm consent and approve THEN the approval is recorded with their identity, the audience size and the consent confirmation, and the journey can be launched.

**US-3.9 No approval, no launch** GIVEN a draft without a current approval WHEN anyone tries to launch it THEN the launch is refused.

**US-3.10 Template or free text** GIVEN a step due for a patient WHEN the patient's last message is within 24 hours THEN the step is sent as free text; otherwise it is sent as the step's template.

**US-3.11 Phone numbers stay out** GIVEN any send WHEN the server calls OCTA's WhatsApp integration THEN it passes the patient ID and the content, and no tool result, log line or page ever shows the number.

**US-3.12 Reply choice** GIVEN a message with buttons WHEN the patient taps one THEN they move to that choice's next step and the choice is recorded.

**US-3.13 No-reply rule** GIVEN a wait that ends with no reply WHEN the step runner fires THEN the journey's no-reply rule runs: a reminder, a hand-off or a closure.

**US-3.14 Free-text reply** GIVEN a reply outside the choices WHEN it is received THEN the server sorts it into wants a call, cost question, already treated, stop or other; unclear or clinical replies go to a person with a fixed holding line.

**US-3.15 Emergency wording** GIVEN a reply with words that suggest an emergency WHEN it is received THEN the patient is sent the hospital's number at once and an urgent hand-off is raised.

**US-3.16 Hand-off** GIVEN a step that hands off WHEN it runs THEN a worklist item is created for the lead's SLM with the conversation so far, under the 24-hour limit.

**US-3.17 Opt-out** GIVEN a patient who replies with an opt-out keyword or taps the opt-out button WHEN it is received THEN they are removed from every journey, recorded in the opt-out register, sent one confirmation, and never messaged again by any journey.

**US-3.18 Caps and quiet hours** GIVEN the message caps and quiet hours WHEN a step would break them THEN it waits until it no longer does.

**US-3.19 Closure for everyone** GIVEN a live journey WHEN the daily stuck check runs THEN any patient with no scheduled step and no closure is listed for the owner, and the count is shown on the journey page.

**US-3.20 Converted patients leave** GIVEN an enrolled patient WHEN a complete data day shows them as converted THEN they are closed as booked or admitted and receive nothing further.

**US-3.21 Pause, edit, stop** GIVEN a live journey WHEN its owner pauses, edits or stops it THEN sends stop at once on pause, an edit makes a new version for patients who have not reached the step, and a stop closes every patient.

**US-3.22 Auto-pause** GIVEN a live journey WHEN its opt-out rate or failure rate passes its threshold THEN it is paused and the owner and approver are told.

**US-3.23 Holdout and results** GIVEN a launched journey WHEN results are requested THEN replies, bookings and admissions are reported for the messaged group and the holdout.

**US-3.24 Conversation log** GIVEN a patient in scope WHEN `conversation_history` is called THEN every message in both directions is returned with its step, sending number, status, choice and any opt-out, and without the phone number.

**US-3.25 Monitoring prompts** GIVEN a journey owner WHEN they run journey health, non-responders, choice analysis, conversion, overdue hand-offs or the weekly review THEN Claude returns the dashboard and a list of proposed actions that can be accepted into the ledger.

**US-3.26 Messaging limit** GIVEN the business's daily messaging limit WHEN journeys queue more new conversations than the patient share allows THEN the rest wait for the next day, in priority order.

## Not built in this phase

SMS and email to patients, voice, open-ended chat with patients, consent checks per patient, same-day triggers, and writing notes or tasks into OCTA.

## Open items

- The wording and languages of the setup templates.
- The values for caps, quiet hours and the auto-pause thresholds.
- Which exclusions can be read reliably from SLM notes.
- The display name of the patient number.

## Forward version

Phase 4 writes a journey's hand-offs and outcomes into OCTA as call tasks and notes. Later versions add SMS and email, and same-day triggers once a live status read exists.

## Permissions

| Capability                            | Who                                                         |
| ------------------------------------- | ----------------------------------------------------------- |
| Build an audience and draft a journey | Unit Head for their unit; roles above for their scope       |
| Approve a journey                     | Marketing Head or Marketing Manager                         |
| Launch, pause, edit, stop             | The journey's owner; the approver; process admins           |
| Read conversations                    | Unit Head for their unit; SLM for their own leads; analysts |
| Record an opt-out from a call         | SLM, Unit Head                                              |
| Manage templates and limits           | Prodigy admin                                               |

## Decisions

- The Marketing Head or a Marketing Manager approves patient journeys.
- Consent is the marketing team's responsibility; the server does not check it patient by patient.
- Opt-outs are honoured automatically.
- The design does not depend on blank templates.
- For clinical cohorts, the specialty's clinical lead reviews the template wording once.
- Lead status is a day old, so triggers are evaluated once a day after the refresh.
- The WhatsApp account is CARE's; the patient number is separate from the staff number.
