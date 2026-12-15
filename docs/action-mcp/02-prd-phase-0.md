# Phase 0 PRD: Foundations

## Product in one paragraph

Phase 0 makes the CARE connector safe to act on. Today it answers questions for three pilot users from a test stack deployed from a laptop, and every user sees all 11 units. After Phase 0 it applies each user's units on every tool, refuses to act on an incomplete data day, ships through a release pipeline to production hosting, knows every role the later phases need, and has CARE's WhatsApp account and Claude account ready.

## Principles

- **Nothing new on screen.** Phase 0 changes what is safe, not what the user sees.
- **Refuse, do not guess.** On an incomplete data day the server says so and stops.
- **Scope lives in the server.** It is never left to the wording of a prompt.
- **No shortcuts.** Every write in later phases rests on these checks.

## Personas

| Persona               | What they need from this phase                                                   |
| --------------------- | -------------------------------------------------------------------------------- |
| Ayush, owner          | To release without a laptop, and to read each gate's pass or fail in plain words |
| Prodigy data lead     | To be told when a feed is incomplete or parity fails                             |
| CARE Unit Head, pilot | To see only their own unit                                                       |
| Outside code reviewer | A clear checklist for sign-in and scope                                          |
| Claude Code session   | Standing rules, this spec and tests to build against                             |

## Goals and non-goals

**Goals**

1. Unit scope on every connector tool, including the open SQL tool.
2. A feed gate and a `data_status` tool.
3. A release pipeline: tests, then UAT, then a tagged production release with approval.
4. Production hosting for the ccmainask deployment, which pilot users sign in to until the merge.
5. The full role model with reporting lines.
6. An append-only record of every tool call.
7. Outside setup: CARE's Claude Team account with a Prodigy admin seat; CARE's Meta app with a patient number and a staff number; 12 setup templates submitted, 4 for staff and about 8 for patients; Tech Provider registration started; the outside reviewer engaged.
8. Factory setup: `CLAUDE.md`, `/specs`, the test harness, synthetic data and the evaluator's question set.

**Non-goals**

No actions, no messages, no CRM writes, no website pages, no merge into ccmain.

## Metrics

| Metric                                | Target                                               |
| ------------------------------------- | ---------------------------------------------------- |
| Scope tests passing                   | Every tool against every role                        |
| Parity check                          | Green 5 days running                                 |
| Production releases from the pipeline | At least 1, and none from a laptop afterwards        |
| Feed gate                             | Blocks on a simulated missing day                    |
| Alarm delivery                        | A test alarm reaches its recipients within 5 minutes |
| Templates                             | All 12 submitted to Meta by 18 Dec 2026              |

## Information architecture

- **Tools changed:** every existing connector tool applies scope.
- **Tools added:** `data_status`, and an internal check `is_actionable(unit, day)` for later phases.
- **Stores added:** roles and reporting lines on the user record; the tool-call record.
- **Environments:** dev on synthetic patients, UAT on CARE data, production.
- **Settings:** the completeness threshold per feed.

## Flows

**Flow 0.1: a scoped answer**

- _Golden path._ A Unit Head asks for a KPI. The server reads their units from the login, the tool filters to them, and the answer names the unit.
- _Screens._ The Claude chat only.
- _Edge cases._ A request for another unit is refused with the list of units the user may see. Open SQL naming another unit returns no rows from it. A site counted inside another unit follows its parent's scope.

**Flow 0.2: an incomplete data day**

- _Golden path._ After the morning refresh the server checks each unit's feeds for the previous day. A unit and day below the threshold is marked incomplete, the data lead is alarmed, and any answer that covers that day carries a warning.
- _Screens._ The Claude chat; the alarm email.
- _Edge cases._ Only one unit missing marks only that unit. Late data clears the mark on the next check. A refresh that did not run marks every unit.

**Flow 0.3: a release**

- _Golden path._ A merged change runs the tests, the scope tests, parity and the tool-size test, then deploys to UAT. Ayush checks it there, tags it, approves, and it deploys to production with a smoke test.
- _Screens._ The pipeline's run page with a plain-language result per gate.
- _Edge cases._ A failed gate blocks the deploy and names the reason. A rollback redeploys the previous tag and runs the migration's undo script.

**Flow 0.4: setting up a user**

- _Golden path._ A Prodigy admin creates the user with a role, units and the person they report to. The user signs in through the connector and sees their role and units.
- _Screens._ Settings, People and access.
- _Edge cases._ A deactivated user loses access at once. A user with no units sees no data.

## User stories

**US-0.1 Unit scope on fixed tools** GIVEN a Unit Head whose login lists one unit WHEN they call any fixed tool with no unit, or with another unit THEN the result holds only their unit's data, and a request naming another unit is refused with the list of units they may see.

**US-0.2 Unit scope on open SQL** GIVEN a user scoped to certain units WHEN they run any SELECT through `query_data` THEN no row from another unit is returned, whatever the SQL says.

**US-0.3 Roll-up roles** GIVEN a Regional CEO scoped to the Hyderabad units WHEN they ask for a unit comparison THEN all of those units appear and no others.

**US-0.4 Feed completeness** GIVEN the morning refresh has run WHEN a unit's feed for the previous day is missing or below the threshold THEN `data_status` marks that unit and day incomplete, and an alarm goes to the data lead.

**US-0.5 Warning on incomplete data** GIVEN an incomplete unit and day WHEN a tool's date range includes it THEN the answer carries one line naming the unit and the day.

**US-0.6 Gate for later phases** GIVEN an incomplete unit and day WHEN a job calls `is_actionable(unit, day)` THEN it returns false with the reason.

**US-0.7 Pipeline release** GIVEN a merged change WHEN the pipeline runs THEN it deploys to UAT only if every test passes, and production deploys only from a tagged release after a manual approval.

**US-0.8 Rollback** GIVEN a production release WHEN a rollback is requested THEN the previous tag is redeployed and each migration is reversed by its undo script.

**US-0.9 Roles and reporting lines** GIVEN a Prodigy admin WHEN they create or edit a user THEN they can set the role, the units and who the user reports to, and a unit outside Hyderabad with no cluster head reports to the Group CEO.

**US-0.10 Tool-call record** GIVEN any tool call WHEN it completes or is refused THEN one append-only entry records the user, role, tool, scope, time and outcome, with no patient-level content.

**US-0.11 Alarms** GIVEN a failed refresh, a parity gap or an incomplete feed WHEN the check runs THEN the named recipients get an email within 5 minutes.

**US-0.12 Production hosting** GIVEN the production stack WHEN it is deployed THEN it has its own database credentials, backups of the user and settings stores, and monitoring on errors and response time.

**US-0.13 Factory setup** GIVEN a new Claude Code session WHEN it opens the repo THEN `CLAUDE.md` states the standing rules, `/specs` holds this PRD, and one command runs every test on synthetic data.

## Not built in this phase

Actions, messaging, website pages, CRM writes, process settings, journeys and the merge into ccmain.

## Open items

- The completeness threshold. Proposal: a unit and day is incomplete when any of its four feeds has no rows, or its volume is under half its average for that weekday over the last 4 weeks.
- The named alarm recipients.
- The outside reviewer.

## Forward version

Phase 1 uses `is_actionable`, the roles and reporting lines, and the tool-call record. Phase 4 moves the record to locked storage.

## Permissions

| Capability                             | Who                                                        |
| -------------------------------------- | ---------------------------------------------------------- |
| Create and edit users, roles and units | Prodigy admin                                              |
| Read data                              | Each role, inside its units; analysts see real patient IDs |
| Read `data_status`                     | Everyone                                                   |
| Approve a production release           | Ayush                                                      |
| Receive alarms                         | Prodigy data lead, Ayush                                   |

## Decisions

- Built in ccmainask; one merge into ccmain at the end.
- Pilot users sign in to the ccmainask production deployment until the merge.
- The WhatsApp account belongs to CARE's Meta business, with a patient number and a staff number. Prodigy starts Tech Provider registration now.
- CARE pays for Claude; Prodigy holds one admin seat in CARE's account.
- Review is by automated tests, Ayush and an outside code reviewer.
- Units outside Hyderabad escalate to the Group CEO.
