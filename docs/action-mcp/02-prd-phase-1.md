# Phase 1 PRD: Action ledger and workspace

## Product in one paragraph

Phase 1 turns findings into owned, tracked and verified actions. A leader raises an action, or the server proposes one from the data. The owner accepts it, can break it into actions for their own people, updates it and claims it done. The server then verifies it on the data, or the person who raised it confirms it, and it closes or escalates. Everything shows in Claude and on the workspace website, with email notices. The rules behind it are versioned settings that CARE can change, and the Tuesday review runs from a generated pack.

## Principles

- **One ledger.** Every channel reads and writes the same action record.
- **A claim is not a close.** An action closes on data or on the raiser's confirmation.
- **Evidence with every proposal.** A proposed action shows the numbers behind it.
- **Settings, not code.** Every threshold and time limit can be changed without a release.
- **No seat needed to own an action.** In this phase the website and email are enough.

## Personas

| Persona                               | What they do in this phase                                           |
| ------------------------------------- | -------------------------------------------------------------------- |
| Group CEO                             | Raises actions in a review; follows the tree; receives escalations   |
| Regional CEO or Cluster Head          | Owns and raises actions; decides escalations                         |
| Corporate review owner                | Runs the Tuesday review from the pack; is a process admin            |
| Unit Head                             | Accepts, edits or rejects proposals; raises actions for their people |
| Marketing Head, Medical Director, SLM | Own actions through the website and email                            |
| Prodigy admin                         | Tunes rules; is a process admin                                      |

## Goals and non-goals

**Goals**

1. An action store with a full history of every action.
2. Raising and cascading, with a tree the raiser can follow.
3. A detection job that proposes actions from the four diagnostic logics, stale pipeline, SLM gaps and compliance gaps.
4. Accept, edit and reject, with a reason on every rejection.
5. Updates, evidence and claiming done.
6. Verification on data, or by the raiser where the data cannot show the result.
7. Closing and escalating along the reporting lines.
8. Versioned process settings with simulation and rollback, shipped with the first best-practice set.
9. The weekly review pack and the payor split.
10. Workspace website pages: action board, action page, my actions, review pack, settings.
11. Email notices and a daily digest.

**Non-goals**

WhatsApp, SLM worklists, patient messages, CRM writes and rules that CARE writes from scratch.

## Metrics

| Metric                                                | Target                      |
| ----------------------------------------------------- | --------------------------- |
| Actions with an owner, a due date and a way to verify | All of them                 |
| Verification run on its check date                    | All data-linked actions     |
| Proposals raised on an incomplete data day            | None                        |
| Proposals answered within 1 working day               | Baseline set in shadow week |
| Actions closed by their due date                      | Baseline set in shadow week |
| Tuesday review run from the pack                      | By the end of the phase     |

## Information architecture

**Action record:** type, parent, raiser, owner, unit, target (specialty, doctor, SLM or lead list), baseline, target value, due date, check date, verification kind, status.

**Statuses:** proposed, accepted, in progress, done claimed, landed, slipped, closed, escalated, rejected.

| Area              | Tools                                                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Raise and cascade | `raise_action`, `add_child_action`, `action_tree`                                                                                          |
| Proposals         | `run_detection`, `list_proposals`, `accept_action`, `edit_action`, `reject_action`                                                         |
| Work              | `assign_action`, `update_action`, `claim_done`, `action_thread`, `add_comment`                                                             |
| Verify and close  | `verify_action`, `confirm_done`, `reject_done`, `close_action`, `escalate_action`                                                          |
| Views             | `my_actions`, `unit_actions`, `review_pack`, `payor_split`                                                                                 |
| Settings          | `list_settings`, `get_process`, `propose_setting_change`, `simulate_change`, `apply_change`, `rollback_change`, `compare_to_best_practice` |

**Website pages:** action board, action page with its thread, my actions, review pack, settings.

**Scheduled jobs:** detection after the morning refresh, verification daily, escalation daily, digest email at 9:00, review pack on Monday at 18:00.

## Flows

**Flow 1.1: raise and cascade in a review**

- _Golden path._ The CEO tells Claude the action, its owner, the expected result, the due date and how it is verified. Claude previews it, the CEO confirms, and the owner gets an email. The owner accepts on the website and adds child actions for their people. The CEO's tree shows all of them.
- _Screens._ Claude; the action board; the action page; the email.
- _Edge cases._ An owner outside the raiser's scope is refused. A due date in the past is refused. A near-duplicate of an open action is shown before confirming.

**Flow 1.2: the server proposes, the Unit Head decides**

- _Golden path._ After the refresh the detection job runs the rules for each unit and creates proposals with evidence. The Unit Head accepts, edits or rejects each one.
- _Screens._ The morning digest; the proposals list in Claude or on the website.
- _Edge cases._ An incomplete data day creates nothing. A unit at its cap of open performance actions holds new ones in a ranked backlog. No answer in 1 working day sends a reminder, then tells the Unit Head's manager.

**Flow 1.3: update, claim and verify**

- _Golden path._ The owner adds notes and evidence, then claims done. For a data-linked action the server checks leading indicators after 7 days and the metric on the check date. For any other action the raiser confirms or rejects from the evidence.
- _Screens._ The action page; Claude.
- _Edge cases._ A claim with no evidence on an action the data cannot verify is refused. A metric whose 90-day window is not mature shows as awaiting data. A raiser who does not answer in 2 working days is reminded, then the request goes to their manager.

**Flow 1.4: close or escalate**

- _Golden path._ A landed action closes with its measured result. A slipped action reopens once with a new date. A second slip escalates to the owner's manager.
- _Screens._ The action page; the escalation email; the review pack.
- _Edge cases._ An owner with no manager on record escalates to the Group CEO. An overdue action reminds the owner on the due date, tells the raiser 2 days later and the raiser's manager 5 days later.

**Flow 1.5: change a setting**

- _Golden path._ A process admin asks for a change. Claude shows the current value, the best-practice value and the proposed one. The server replays the last 30 days and reports the difference. The admin confirms with a start date, and the other admin is told.
- _Screens._ Claude; the settings page.
- _Edge cases._ A value outside the allowed range is refused. A Unit Head can change only unit-level settings for their unit. A rollback restores the previous version in one step.

**Flow 1.6: the Tuesday review**

- _Golden path._ The pack is ready on Monday evening. It opens with last week's actions and where each stands, then each unit's bottleneck, cause and proposals. Commitments made in the meeting are raised as actions on the spot.
- _Screens._ The review pack page; Claude.
- _Edge cases._ A unit with an incomplete feed is shown as not available, never estimated.

## User stories

**US-1.1 Raise an action** GIVEN a leader and a person inside their scope WHEN the leader confirms a previewed action with an owner, a result, a due date and a verification kind THEN the action is created awaiting the owner's acceptance, the owner is notified, and the tool-call record shows who raised it.

**US-1.2 Refuse an out-of-scope owner** GIVEN a leader WHEN they name an owner outside their units or reporting line THEN the action is not created and the reason is stated.

**US-1.3 Cascade** GIVEN an accepted action WHEN its owner adds a child action for a person who reports to them THEN the child links to the parent and appears in the raiser's tree.

**US-1.4 Parent waits for children** GIVEN a parent with open child actions WHEN the parent's owner claims done THEN the claim is refused until every child is closed.

**US-1.5 Detection proposes** GIVEN a complete data day for a unit WHEN the detection job runs THEN each rule that fires creates a proposal with its target, the numbers behind it, a suggested owner, a target value and a check date.

**US-1.6 Detection respects the gate** GIVEN an incomplete data day for a unit WHEN the detection job runs THEN no proposal is created for that unit, and the run is logged as skipped with the reason.

**US-1.7 Cap and backlog** GIVEN a unit already at its cap of open performance actions WHEN a new proposal is created THEN it is held in a ranked backlog and released when a slot opens.

**US-1.8 Accept, edit, reject** GIVEN a proposal for a Unit Head's unit WHEN they accept, edit or reject it THEN its status changes, an edit keeps the original values in history, and a rejection requires a reason.

**US-1.9 Unanswered proposal** GIVEN a proposal with no answer after 1 working day WHEN the escalation job runs THEN the Unit Head is reminded, and after a second working day their manager is told.

**US-1.10 Update and evidence** GIVEN an action's owner WHEN they add a note, a file or a status THEN it is stored in the action's thread with the author, the channel and the time.

**US-1.11 Claim done** GIVEN an action the data cannot verify WHEN its owner claims done without evidence THEN the claim is refused and evidence is requested.

**US-1.12 Verify on data** GIVEN a data-linked action whose check date has arrived and whose data day is complete WHEN the verification job runs THEN the action is marked landed or slipped with the baseline, the target and the measured value.

**US-1.13 Wait for a mature window** GIVEN a conversion metric whose 90-day window is not mature WHEN the check date arrives THEN the action shows as awaiting data, and leading indicators are reported in its place.

**US-1.14 Raiser confirms** GIVEN an action the data cannot verify, claimed done with evidence WHEN the raiser confirms or rejects THEN it closes, or reopens with the raiser's reason.

**US-1.15 Slip and escalate** GIVEN a slipped action WHEN it slips for the second time THEN it is escalated to the owner's manager, or to the Group CEO where no manager is recorded.

**US-1.16 Overdue reminders** GIVEN an action past its due date with no claim WHEN the escalation job runs THEN the owner is reminded on the due date, the raiser is told 2 days later, and the raiser's manager 5 days later.

**US-1.17 Settings are versioned** GIVEN a process admin WHEN they apply a change THEN a new version is stored with who, when and the start date, and the other process admin is notified.

**US-1.18 Simulate before applying** GIVEN a proposed setting change WHEN the admin asks for a simulation THEN the server replays the last 30 days and reports how many proposals, escalations and reminders would have differed.

**US-1.19 Rollback** GIVEN an applied change WHEN an admin rolls it back THEN the previous version is active again and the rollback is logged.

**US-1.20 Review pack** GIVEN Monday at 18:00 WHEN the pack job runs THEN each unit's pack opens with last week's actions and their status, then the bottleneck, the cause by specialty and doctor, and the open proposals.

**US-1.21 Payor split** GIVEN a user in scope WHEN they ask for OP to IP by payor for a date range THEN the result gives cash, insurance and the other payor groups under Command Center's own payor rules.

**US-1.22 Website action board** GIVEN a signed-in user WHEN they open the action board THEN they see the actions they raised and own, as a tree, limited to their scope.

**US-1.23 Email notices** GIVEN a new action, a reminder or a verification request WHEN it is created THEN the person receives an email that links to the action on the website and contains no patient-level detail.

## Not built in this phase

WhatsApp messages, SLM worklists, patient journeys, CRM writes, and rules that CARE writes from scratch.

## Open items

- Grouping the tools so their definitions stay inside the size budget.
- The starting thresholds for each detection rule.
- The allowed range for each setting.

## Forward version

Phase 2 adds WhatsApp as a channel on the same ledger and turns lead actions into daily worklists. Phase 4 lets CARE write its own rules.

## Permissions

| Capability                        | Who                                                        |
| --------------------------------- | ---------------------------------------------------------- |
| Raise an action                   | Any leader, for people inside their scope                  |
| Accept, edit or reject a proposal | Unit Head for their unit; roles above for their scope      |
| Add a child action                | The action's owner, for people who report to them          |
| Update and claim done             | The action's owner                                         |
| Confirm or reject a claim         | The raiser                                                 |
| Change a setting                  | The two process admins; Unit Heads for unit-level settings |
| Run detection on demand           | Prodigy admin                                              |

## Decisions

- Proposals go straight to CARE; there is no Prodigy review step.
- A unit holds at most 3 open performance actions by default.
- The process admin role is held jointly by CARE's corporate review owner and Prodigy.
- Units outside Hyderabad escalate to the Group CEO.
- The workspace is a website built as pages in Command Center, inside ccmainask.
