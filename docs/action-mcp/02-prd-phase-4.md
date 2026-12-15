# Phase 4 PRD: CRM write-back

## Product in one paragraph

Phase 4 lets Claude change the CRM. A Unit Head asks for a change in plain words. The server previews it, takes a confirmation, makes the change in OCTA through its API, falls back to a browser robot if the API fails, and reads the record back to confirm. Five change types are covered. Journeys and worklists begin writing call tasks and follow-up dates into OCTA. The tool-call record moves to locked storage, CARE can write its own rules, and the phase ends with the merge of ccmainask into ccmain.

## Principles

- **Preview, then confirm.** Nobody changes the CRM in one step.
- **API first, robot second.** The tool is the same either way; the adapter picks the route.
- **Read back after every write.** A change counts only when the record shows it.
- **Stop on anything unfamiliar.** The robot never guesses at a screen.
- **One change, once.** A retry never repeats a change.
- **Its own login.** Every change is made by a named service account, never a person's.

## Personas

| Persona               | What they do in this phase                                            |
| --------------------- | --------------------------------------------------------------------- |
| Unit Head             | Reassigns leads, sets follow-ups, transfers a departed SLM's pipeline |
| SLM                   | Sees leads, tasks and follow-up dates arrive in OCTA                  |
| Prodigy CRM support   | Handles failed changes, and the two change types outside the MCP      |
| Process admins        | Write and retire rules                                                |
| Outside code reviewer | Reviews the adapter and the robot                                     |
| Ayush                 | Approves the merge                                                    |

## Goals and non-goals

**Goals**

1. A CRM adapter with a route per change type: API, robot, or manual.
2. Five change types: reassign a lead, set a follow-up, add a note or call outcome, create a call task, transfer a pipeline.
3. Preview and confirm with a short-lived token and a retry key.
4. Read-back after every write.
5. The robot: service login, one change at a time, evidence kept, a nightly smoke test.
6. Bulk pipeline transfer with progress, pause and resume.
7. Automatic writes from approved journeys and from an SLM's own reply: call tasks and follow-up dates.
8. Reassigning an untouched lead straight from the Unit Head's digest.
9. The tool-call record, every write, send and approval in locked, append-only storage.
10. Rules that CARE writes itself, with simulation and versions.
11. The manual ClickUp queue retired for the five change types.
12. The merge of ccmainask into ccmain, with one user list.

**Non-goals**

Mapping doctors to SLMs, creating or disabling user accounts, a live status read, the CarePro back end, and any change to the hospital's own system.

## Metrics

| Metric                                             | Target                     |
| -------------------------------------------------- | -------------------------- |
| Real changes made through the MCP with no rollback | 20 before the phase closes |
| Changes confirmed by read-back                     | All of them                |
| Writes, sends and approvals with a locked record   | All of them                |
| Manual tickets for the five change types           | None after go-live         |
| Time from confirm to done, API route               | Under 2 minutes            |
| Parity after the merge                             | Green 5 days running       |

## Information architecture

| Area           | Contents                                                                                                                                        |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Tools          | `preview_change`, `confirm_change`, `change_status`, `create_rule`, `list_rules`, `retire_rule`                                                 |
| Data           | Change requests and their events, robot runs and evidence, rules and their versions, the locked record                                          |
| Settings       | Route per change type, bulk batch size, hours allowed for bulk runs, robot schedule, the catalogue of measures a rule may use, record retention |
| Website pages  | Changes, with history and status; rules                                                                                                         |
| Scheduled jobs | The robot's nightly smoke test; the bulk runner                                                                                                 |

## Flows

**Flow 4.1: a single change**

- _Golden path._ A Unit Head asks to reassign a lead. The server previews the lead, the current SLM and the new one. The Unit Head confirms. The adapter calls the API, reads the lead back and reports done.
- _Screens._ Claude; the changes page.
- _Edge cases._ The API fails and the robot makes the change. Both fail and a ticket goes to Prodigy support with the details. The new SLM is outside the unit and the change is refused. The lead is already closed and the change is refused. The token has expired and a new preview is needed.

**Flow 4.2: transferring a pipeline**

- _Golden path._ A Unit Head asks to move a departed SLM's open leads to a named SLM. The preview shows the count by doctor and department. After confirmation the leads move in batches, with progress shown.
- _Screens._ Claude; the changes page.
- _Edge cases._ A failure pauses the run and lists what moved and what did not; the Unit Head resumes it. Disabling the departed SLM's account is a request to Prodigy support.

**Flow 4.3: automatic writes**

- _Golden path._ A journey hands a patient to an SLM and a call task appears in OCTA. An SLM replies call back on a date and the follow-up date is set in OCTA.
- _Screens._ OCTA; the action or conversation thread.
- _Edge cases._ A failed write leaves the worklist item in place and raises a ticket. Automatic writes are limited to call tasks and follow-up dates that come from an approved journey or the lead's own SLM.

**Flow 4.4: the robot**

- _Golden path._ The robot signs in with its service login, makes one change, reads the record back and stores a screenshot.
- _Screens._ None for users; evidence on the changes page.
- _Edge cases._ An unfamiliar screen stops the run and raises a ticket. A failed nightly smoke test switches the robot route off and alarms the data lead; changes then use the API only.

**Flow 4.5: writing a rule**

- _Golden path._ A process admin describes a rule: a condition on the data, the action it proposes, the owner and the check. Claude drafts it from the catalogue of measures. The server replays 30 days. The admin applies it, and it runs with the next detection.
- _Screens._ Claude; the rules page.
- _Edge cases._ A condition outside the catalogue is refused. A rule that would have fired more than a set number of times in the replay needs a second confirmation. Retiring a rule leaves its open actions in place.

**Flow 4.6: the merge**

- _Golden path._ ccmainask pulls ccmain one last time. The full test suite, parity and the scope tests pass. Users move to ccmain's user list. ccmainask merges into ccmain in a quiet window, production is checked, and the ccmainask deployment is switched off.
- _Screens._ The pipeline's run page.
- _Edge cases._ Any failed check stops the merge. A rollback restores ccmain's previous release and keeps the ccmainask deployment running.

## User stories

**US-4.1 Preview a change** GIVEN a Unit Head and a lead in their unit WHEN they ask for one of the five change types THEN the server returns the current values, the proposed values and a token that expires in 10 minutes, and changes nothing.

**US-4.2 Confirm a change** GIVEN a valid token WHEN the Unit Head confirms THEN the adapter makes the change through the route set for that type and records the request, the route and the outcome.

**US-4.3 No change without a token** GIVEN a missing or expired token WHEN a confirm is called THEN nothing changes and a new preview is requested.

**US-4.4 Retry never repeats** GIVEN a confirm that timed out WHEN it is sent again with the same retry key THEN the change is made at most once.

**US-4.5 Read back** GIVEN a change the adapter reports as made WHEN the record is read back THEN the change is marked done only if the record shows the new value; a mismatch stops the run and raises a ticket.

**US-4.6 Fall back to the robot** GIVEN an API call that fails WHEN the change type has a robot route THEN the robot makes the change and the record shows which route was used.

**US-4.7 Both routes fail** GIVEN the API and the robot both fail WHEN the adapter gives up THEN a ticket goes to Prodigy support with the request details, and the user is told the change is not made.

**US-4.8 Scope on changes** GIVEN a Unit Head WHEN they request a change for a lead or an SLM outside their unit THEN the request is refused.

**US-4.9 Closed leads** GIVEN a lead that is converted or lost WHEN a reassignment or follow-up is requested THEN the request is refused with the lead's status.

**US-4.10 Pipeline transfer preview** GIVEN a departed SLM and a receiving SLM in the same unit WHEN a transfer is previewed THEN the count of open leads is shown by doctor and department.

**US-4.11 Pipeline transfer run** GIVEN a confirmed transfer WHEN the bulk runner works through it THEN leads move in batches, progress is visible, and a failure pauses the run with the list of moved and unmoved leads.

**US-4.12 Resume** GIVEN a paused transfer WHEN the Unit Head resumes it THEN only the unmoved leads are attempted.

**US-4.13 Automatic call task** GIVEN an approved journey that hands a patient to an SLM WHEN the hand-off runs THEN a call task is created in OCTA for that SLM and linked to the worklist item.

**US-4.14 Automatic follow-up date** GIVEN an SLM's reply call back on a date for their own lead WHEN it is parsed THEN the follow-up date is set in OCTA and read back.

**US-4.15 Limits on automatic writes** GIVEN any automatic write WHEN it is attempted THEN it is allowed only for a call task or a follow-up date that comes from an approved journey or the lead's own SLM.

**US-4.16 Robot safety** GIVEN the robot meets a screen it does not recognise WHEN it checks the page THEN it stops, saves a screenshot and raises a ticket.

**US-4.17 Nightly smoke test** GIVEN the nightly test on a test record WHEN it fails THEN the robot route is switched off, the data lead is alarmed, and changes use the API only.

**US-4.18 Reassign from the digest** GIVEN a lead untouched for 48 hours in a Unit Head's digest WHEN they choose reassign and confirm the preview THEN the lead moves to the chosen SLM and appears on that SLM's next worklist.

**US-4.19 Locked record** GIVEN any write, send or approval WHEN it completes THEN an entry is stored in append-only, locked storage and cannot be edited or deleted before its retention date.

**US-4.20 Write a rule** GIVEN a process admin WHEN they define a condition from the catalogue, a proposed action, an owner and a check THEN the rule is stored as a version, can be simulated on the last 30 days, and runs with the next detection once applied.

**US-4.21 Retire a rule** GIVEN an active rule WHEN a process admin retires it THEN it stops proposing, and its open actions stay open.

**US-4.22 Merge checks** GIVEN the merge is requested WHEN any of the test suite, parity or the scope tests fails THEN the merge does not proceed.

**US-4.23 One user list** GIVEN the merge is complete WHEN a pilot user signs in THEN they use their Command Center login, with the same role and units they had in ccmainask.

## Not built in this phase

Doctor mapping, user accounts, a live status read, the CarePro back end, and a linked WhatsApp number per SLM.

## Open items

- OCTA's API details for the five functions: addresses, sign-in and rate limits.
- A test record in OCTA for the robot's smoke test.
- The retention period for the locked record.
- The date and quiet window for the merge.

## Forward version

After Phase 4: the CarePro back end for the adapter, a live status read, the remaining Hyderabad units, then the units outside Hyderabad.

## Permissions

| Capability                   | Who                                             |
| ---------------------------- | ----------------------------------------------- |
| Request and confirm a change | Unit Head for their unit; Prodigy admin         |
| Transfer a pipeline          | Unit Head for their unit                        |
| Resume a paused run          | The person who confirmed it; Prodigy admin      |
| Write and retire rules       | The two process admins                          |
| Read the locked record       | Process admins; the outside reviewer on request |
| Approve the merge            | Ayush                                           |

## Decisions

- Five OCTA functions go by API with the robot as fallback.
- Doctor mapping, user accounts and a live status read stay outside the MCP.
- Lead status is a day old; the server treats its own writes as known at once.
- ccmainask merges into ccmain once, at the end of this phase.
- An outside reviewer reads the adapter and the robot before production.
