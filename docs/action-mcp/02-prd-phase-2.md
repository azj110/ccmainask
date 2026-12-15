# Phase 2 PRD: SLM worklist and staff messaging

## Product in one paragraph

Phase 2 adds WhatsApp as a channel for staff, on the same ledger. Action notices, reminders and verification requests arrive from CARE's staff number, and people act by tapping a button or replying. Each SLM gets a ranked daily worklist of leads. Their replies, and the next morning's CRM data, close each item or escalate it. Each Unit Head gets a morning digest.

## Principles

- **Each person picks a channel:** WhatsApp, email, or both.
- **A reply is a claim; the CRM is the proof.** A lead counts as worked only when a call or note shows in the CRM.
- **Four templates, then free text.** A template starts the conversation; a reply opens the window for everything else.
- **No patient name or phone number in a staff message.** A lead is shown by its CRM ID, department, doctor and advised service, with a link into OCTA.
- **Respect the day.** Quiet hours and a daily cap apply to every staff member.

## Personas

| Persona                            | What they do in this phase                                          |
| ---------------------------------- | ------------------------------------------------------------------- |
| SLM                                | Receives the worklist, works the leads in OCTA, replies with a code |
| Unit Head                          | Reads the digest; handles leads untouched for 48 hours              |
| Action owner without a Claude seat | Accepts, updates and claims done on WhatsApp                        |
| Raiser                             | Confirms or rejects a claim with one tap                            |
| Prodigy admin                      | Sets reply codes, times and caps                                    |

## Goals and non-goals

**Goals**

1. The staff number live, with four approved templates: new action, reminder, verification request, daily worklist.
2. A channel preference per person.
3. Action notices, updates, claims and confirmations over WhatsApp.
4. An inbound webhook that turns button taps and replies into ledger updates.
5. A ranked, capped daily worklist per SLM at 9:30.
6. Next-morning verification of each worklist item against the CRM.
7. Escalation of untouched leads to the Unit Head at 48 hours.
8. A Unit Head digest at 9:00.
9. A reserved share of the daily messaging limit for staff messages.
10. Website pages: my worklist, unit worklist.

**Non-goals**

Patient messages, CRM writes, a linked WhatsApp number per SLM, and the final prioritisation formula.

## Metrics

| Metric                                                 | Target                           |
| ------------------------------------------------------ | -------------------------------- |
| Worklists delivered by 9:35                            | All SLMs in pilot units          |
| Replies parsed correctly on the test set               | At least 95%                     |
| A reply shown in the ledger                            | Within 1 minute                  |
| Worklist leads with a CRM call or note within 24 hours | Baseline set in the first week   |
| Open leads with no call and no note, pilot units       | Baseline at go-live, then weekly |

## Information architecture

| Area           | Contents                                                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tools          | `get_worklist`, `send_worklist`, `set_channel_preference`, `staff_message_log`                                                                   |
| Webhook        | Inbound replies and delivery statuses from the staff number; not a Claude tool                                                                   |
| Data           | Worklist items, staff messages, channel preferences                                                                                              |
| Settings       | Worklist time, daily cap, ranking weights, backlog threshold, reply codes, quiet hours, escalation hours, the staff share of the messaging limit |
| Website pages  | My worklist; unit worklist                                                                                                                       |
| Scheduled jobs | Build worklists after the refresh, send at 9:30, verify next morning, escalate daily, digest at 9:00                                             |

## Flows

**Flow 2.1: the daily worklist**

- _Golden path._ After the refresh the server ranks each SLM's qualifying leads and keeps the top ones up to the cap. At 9:30 the SLM gets a template with the count. They tap it and receive the list. They work the leads in OCTA and reply with a code per lead.
- _Screens._ WhatsApp; the my-worklist page.
- _Edge cases._ On an incomplete data day yesterday's unfinished list is sent again with a notice. A lead that converted is dropped. An SLM who has not opened the list by 14:00 is reminded once. An SLM silent for 2 working days is flagged to the Unit Head. An SLM above the backlog threshold triggers a review action for the Unit Head.

**Flow 2.2: handling a reply**

- _Golden path._ The SLM replies with a lead number and a code: done, not reachable, lost with a reason, or call back on a date. The server updates the item and confirms in one line.
- _Screens._ WhatsApp.
- _Edge cases._ An unclear reply is asked about once. A photo or voice note is stored as evidence and not interpreted. A reply about a lead that is not on the list is refused with the reason.

**Flow 2.3: verify and escalate**

- _Golden path._ Next morning the server looks for a call or note on each lead in the CRM data. Found means verified. A lead still untouched 48 hours after it first appeared goes to the Unit Head in the digest.
- _Screens._ The digest; the unit worklist page.
- _Edge cases._ A lead marked done with no CRM record is shown to the SLM as not verified and returns to the list. Reassigning a lead is a request to Prodigy support until Phase 4.

**Flow 2.4: action notices on WhatsApp**

- _Golden path._ A new action arrives as a template with Accept and Discuss. A tap opens the window and the details follow. The owner updates and claims done by reply. The raiser gets Confirm and Reject.
- _Screens._ WhatsApp; the action page shows the same thread.
- _Edge cases._ A person who prefers email gets email only. A number that is not on WhatsApp falls back to email. A message due in quiet hours waits until morning. A reply that could belong to two actions is asked about once.

**Flow 2.5: the Unit Head digest**

- _Golden path._ At 9:00 the Unit Head receives proposals awaiting an answer, yesterday's worklist completion by SLM, leads untouched for 48 hours and overdue actions.
- _Screens._ WhatsApp or email; Claude for the detail.
- _Edge cases._ Nothing to report sends a one-line all-clear.

## User stories

**US-2.1 Channel preference** GIVEN a staff member WHEN they or an admin set their channel to WhatsApp, email or both THEN every notice for them follows that choice from the next message on.

**US-2.2 Template first** GIVEN a staff member with no open reply window WHEN the server needs to message them THEN it sends one of the four approved templates and nothing free-form.

**US-2.3 Free text inside the window** GIVEN a staff member who replied in the last 24 hours WHEN the server sends details or a confirmation THEN it sends them free-form with no template.

**US-2.4 Build the worklist** GIVEN a complete data day WHEN the worklist job runs for an SLM THEN it selects open leads with no call and no note, or past their follow-up date, ranks them by the ranking settings and keeps the top ones up to the cap.

**US-2.5 Send the worklist** GIVEN a built worklist WHEN 9:30 arrives THEN the SLM receives the worklist template with the count, and after a tap the list with each lead's CRM ID, department, doctor, advised service and days since last contact.

**US-2.6 No patient identity in staff messages** GIVEN any staff message WHEN it is composed THEN it contains no patient name and no phone number.

**US-2.7 Parse a reply** GIVEN an SLM reply naming a lead and a code WHEN the webhook receives it THEN the worklist item is updated with the code, the reason or the callback date, and a one-line confirmation is sent.

**US-2.8 Unclear reply** GIVEN a reply the server cannot map to a lead and a code WHEN it is received THEN the server asks once, and stores the original text in the thread either way.

**US-2.9 Verify against the CRM** GIVEN a worklist item WHEN the next complete data day shows a call or note on that lead after the item was sent THEN the item is marked verified.

**US-2.10 Done without proof** GIVEN an item the SLM marked done WHEN the next complete data day shows no call or note THEN the item is marked not verified, the SLM is told once, and the lead returns to the list.

**US-2.11 Escalate at 48 hours** GIVEN a lead that first appeared on a worklist 48 hours ago and is still untouched WHEN the escalation job runs THEN it appears in the Unit Head's digest with the SLM's name.

**US-2.12 Backlog review** GIVEN an SLM with more qualifying leads than the backlog threshold WHEN the worklist job runs THEN one review action is raised for the Unit Head, and no second one while it is open.

**US-2.13 Incomplete data day** GIVEN an incomplete data day for a unit WHEN the worklist job runs THEN no new ranking is made, and yesterday's unfinished items are sent again with a notice.

**US-2.14 Action notice with buttons** GIVEN a new action for a person on WhatsApp WHEN it is created THEN they receive the new-action template with Accept and Discuss, and their tap updates the action.

**US-2.15 Confirm by tap** GIVEN an action claimed done that the data cannot verify WHEN the raiser taps Confirm or Reject THEN the action closes, or reopens with a request for the reason.

**US-2.16 Fallback to email** GIVEN a number that cannot receive WhatsApp WHEN a message fails THEN the notice goes by email and the failure is logged.

**US-2.17 Quiet hours** GIVEN a message due inside quiet hours WHEN it is queued THEN it is sent when quiet hours end.

**US-2.18 Staff share of the limit** GIVEN the business's daily messaging limit WHEN staff messages and other sends compete THEN the reserved staff share is never used by other sends.

**US-2.19 Digest** GIVEN 9:00 on a working day WHEN the digest job runs THEN each Unit Head receives proposals awaiting an answer, yesterday's completion by SLM, leads untouched for 48 hours and overdue actions.

**US-2.20 One thread** GIVEN an action updated on WhatsApp WHEN anyone opens it on the website or in Claude THEN the same message appears in its thread with the author and the channel.

## Not built in this phase

Patient messages, CRM writes, a linked number per SLM, and worklists in units outside the pilot.

## Open items

- Lead prioritisation and the cap are parked. This phase ships placeholder defaults as settings: rank by value and likelihood of converting, 20 leads a day, review above 100.
- The wording and languages of the reply codes.
- The display name of the staff number.
- Quiet hours.

## Forward version

Phase 3 adds the patient number and journeys; a journey's hand-off to an SLM becomes a worklist item. Phase 4 lets a Unit Head reassign an untouched lead directly.

## Permissions

| Capability                    | Who                                                                      |
| ----------------------------- | ------------------------------------------------------------------------ |
| Receive and answer a worklist | The SLM it belongs to                                                    |
| See a unit's worklists        | Unit Head for their unit; roles above for their scope                    |
| Set a channel preference      | The person; Prodigy admin                                                |
| Change worklist settings      | Unit Head for cap and ranking in their unit; process admins for the rest |
| Read the staff message log    | Process admins                                                           |

## Decisions

- One Meta account owned by CARE, with a patient number and a staff number.
- Staff messages go from the staff number and name the person who raised the action.
- SLMs have 24 hours per lead; escalation is at 48 hours.
- No linked number per SLM until Prodigy is a Tech Provider.
- Lead prioritisation is parked; placeholder defaults ship as settings.
