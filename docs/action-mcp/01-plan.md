# CARE Action MCP: process, architecture, build and rollout plan

Dec 6, 2026 · @ayush

## Summary

The CARE connector moves from answering questions to running the conversion loop. It detects a gap, proposes an action, gets it accepted, drives the work, and verifies the result on data. It also lets a user build any patient communication in Claude as an automated journey, with reminders, reply choices and a defined end for every patient.

The design rule is that Claude orchestrates and the MCP executes. Every state change, message and CRM write happens inside a server tool that checks the caller's role, asks for approval where needed, and logs the result. Scheduled jobs on the server run detection, verification and escalation, so the loop keeps moving when nobody has Claude open.

CARE users down to Unit Head work in Claude, and CARE can change the process itself: Prodigy supplies best-practice defaults, CARE adjusts them, and a small set of guardrails stays fixed. SLMs work on WhatsApp. Patients receive WhatsApp or SMS from CARE's own sender.

| Decision                        | Position                                                                                            |
| ------------------------------- | --------------------------------------------------------------------------------------------------- |
| Where the capability lives      | Inside the MCP, not a separate layer                                                                |
| Who uses Claude                 | Group, cluster and corporate users, down to Unit Heads                                              |
| Everyone below Unit Head        | Reached by WhatsApp and email                                                                       |
| Review of proposed actions      | Go straight to CARE; no Prodigy review step                                                         |
| SLM time limits                 | 24 hours per worklist lead; escalation at 48 hours                                                  |
| Lead prioritisation             | Needed to cap the daily worklist; design owned by Ayush                                             |
| Cluster level outside Hyderabad | None yet; escalations go straight to the CEO for now                                                |
| How it is built                 | Software factory: Claude Code sessions run by Ayush, in the ccmainask repo, then merged into ccmain |

The build runs in five phases over about 14 weeks from 7 Dec 2026. The weeks are estimates for one person running parallel Claude Code sessions, and Phase 0 has one external dependency: the Claude Team plan.

## How the loop works

Every action moves through seven steps, and the server enforces each one.

1. **Detect.** After the 09:45 data refresh, a server job confirms the feed is complete and then runs the diagnostic rules for each unit: the four Command Center logics, stale and overdue leads, SLM gaps and compliance gaps. On a missing-feed day it detects nothing.
2. **Propose.** Each finding becomes a proposed action with its target, the numbers behind it, a suggested owner, a target value and a check date. A unit holds at most 3 open performance actions; the rest wait in a ranked backlog.
3. **Accept.** The Unit Head sees the proposals in Claude and accepts, edits or rejects each within 1 working day. A rejection needs a reason, and the reasons are used to tune the rules.
4. **Act.** An accepted action goes where the work happens. Lead actions go to the SLM's WhatsApp worklist. Doctor and process actions stay with the Unit Head. Patient outreach goes to the campaign queue. CRM changes go to the write tools.
5. **Claim done.** The owner marks the action done: an SLM by reply code on WhatsApp, a Unit Head in Claude with a note.
6. **Verify on data.** The server checks the next morning's data. A claim alone never closes an action.
7. **Close or escalate.** A landed action closes with its measured result. A slipped action reopens once with a new date. A second slip escalates one level up.

| Action type | Example                                 | Owner             | Verified by                                                                               |
| ----------- | --------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------- |
| Lead        | Call these 14 overdue admission leads   | SLM               | A call or note logged in the CRM by the next morning                                      |
| Performance | Bring Ortho advise % from 6% back to 8% | Unit Head         | Leading indicators at 7 days; the metric on the check date, once the 90-day window allows |
| Process     | Fix prescription capture in Cardiology  | Unit Head         | Compliance % for that department                                                          |
| Outreach    | Message open leads no SLM has touched   | Campaign approver | Replies, bookings and admissions against a holdout group                                  |

## Process by stakeholder

Each role has one channel, one job in the loop and one time limit.

| Stakeholder            | Channel        | Receives                                                                              | Does                                                                                         | Time limit                | Escalates to               |
| ---------------------- | -------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------- | -------------------------- |
| SLM                    | WhatsApp       | Daily worklist at 9:30: overdue and stale leads, ranked, with the last note on each   | Calls the patient, updates the CRM, replies with a code (done, not reachable, lost + reason) | 24 hours per lead         | Unit Head at 48 hours      |
| Unit Head              | Claude         | Morning digest: new proposals, SLM slippage, open actions                             | Accepts, edits or rejects proposals; assigns SLM actions; owns doctor and process actions    | 1 working day to respond  | Regional CEO after 2 slips |
| Doctor                 | None automated | A one-page brief the Unit Head brings: advise %, volumes, lost reasons from SLM notes | Agrees a change with the Unit Head, who logs it                                              | Set per action            | Not applicable             |
| Regional CEO           | Claude         | Weekly cluster view: landed and slipped actions by unit, escalations                  | Decides escalations; owns cross-unit actions such as a doctor exit                           | Before the Tuesday review | Group leadership           |
| Corporate review owner | Claude         | Review pack per unit on Monday evening                                                | Runs the Tuesday review from the pack; records commitments as actions in the meeting         | Weekly                    | Group leadership           |
| Group leadership       | Email          | Weekly MD report: actions landed and slipped, admissions recovered, at most 3 asks    | Acts on asks that need group authority                                                       | Weekly                    | Not applicable             |
| Prodigy data lead      | Alarms         | Feed and parity alarms each morning                                                   | Fixes the feed; the gate holds detection and verification until then                         | Same day                  | Ayush                      |
| Prodigy client success | Claude         | Weekly list of rejected proposals and slipped verifications                           | Tunes rules and thresholds                                                                   | Weekly                    | Ayush                      |
| Prodigy CRM support    | ClickUp        | Approved CRM changes, until write-back ships                                          | Executes the change and marks it done                                                        | 1 working day             | Ayush                      |

Units outside Hyderabad have no cluster level yet, so their escalations go straight to the CEO for now.

## Actions people raise, and how they cascade

Any leader can raise an action for someone in their scope, in a review or at any time. The owner can break it into actions for their own people, and every one of them runs the same loop.

&#91;embedded content: action cascade · three levels, six people\]

The raiser sees the whole tree: each action's owner, status, last update and days to its due date.

| Step              | What happens                                                                                                                                                     | With WhatsApp                                                                                    | Without WhatsApp                                                                                      |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Raise             | The leader states the action in Claude: owner, expected result, due date and how it will be verified                                                             | Same                                                                                             | Same                                                                                                  |
| Notify            | The owner is told who raised it, what is expected and by when                                                                                                    | A message from CARE's staff number with Accept and Discuss buttons                               | An email with a link to the action in the workspace website; Claude users also see it in their digest |
| Accept            | The owner accepts or asks to discuss. No answer in 1 working day goes back to the raiser                                                                         | Tap a button                                                                                     | Click the link, or answer in Claude                                                                   |
| Cascade           | The owner raises child actions for their own people                                                                                                              | In Claude, or by a WhatsApp reply naming the person and the task, which the server confirms back | On the action page, or in Claude                                                                      |
| Act and update    | The owner adds progress notes and evidence                                                                                                                       | Reply with text, a photo or a document                                                           | The action page, a reply to the email, or Claude                                                      |
| Monitor           | The raiser follows the tree                                                                                                                                      | A daily summary message; any question in Claude                                                  | A daily email; Claude; the Actions view in Command Center                                             |
| Claim done        | The owner marks it done with evidence                                                                                                                            | Reply done                                                                                       | The action page, or Claude                                                                            |
| Verify            | An action tied to a number is checked by the server on the data. Any other action is confirmed by the raiser from the evidence within 2 working days             | The raiser gets Confirm and Reject buttons                                                       | The link, or Claude                                                                                   |
| Close or escalate | A confirmed action closes with its result. An overdue one reminds the owner on the due date, tells the raiser 2 days later and the raiser's manager 5 days later | Messages                                                                                         | Emails                                                                                                |

**Rules for the cascade**

- **No Claude seat is needed to own an action.** A Marketing Head, a Medical Director or an SLM takes part fully through WhatsApp, or through email and the action page.
- **Two kinds of verification.** A result the data can show, such as a conversion rate, is verified by the server. A result it cannot show, such as a hire or a meeting with a doctor, is verified by the person who raised it.
- **Staff messages use their own number.** They go from a CARE staff number that is separate from the patient number, which keeps staff threads, the display name and the number's quality rating apart from patient messaging. Each message names the person who raised the action.
- **Four setup templates** cover staff messages: new action, reminder, verification request and the daily worklist. A reply opens the free-form window for everything else.
- **Everything is logged against the action:** each message, reply, note, piece of evidence and status change, on either channel.
- **The review closes the loop.** Every review pack opens with the actions raised in the last review and where each one stands.

Cascade tools: `raise_action`, `add_child_action`, `action_tree`, `confirm_done`, `reject_done`.

## The collaboration workspace

The action ledger in the MCP is the one shared record, so the workspace website, Claude and WhatsApp run in parallel: an update made in one shows in all three.

| Piece                                   | What it is                                                                                                                                                                                                            | Who uses it                             |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Shared project per unit and per cluster | A Claude project shared with the team: standing instructions, playbooks and reference documents. Each member works in it with their own connector login, so they see only their units                                 | Everyone with a Claude seat             |
| Action board                            | The website's main page, reading the ledger: the action tree, each action's thread, status and evidence. People comment, update, raise child actions and claim done on it                                             | Everyone with a login                   |
| Review pack                             | A shared document each week. Comments on it become actions or answers                                                                                                                                                 | Review owner, Unit Heads, Regional CEO  |
| Workspace website                       | One website with a login for every CARE user, built as new pages in Command Center: actions, journeys, conversations, review packs and process settings. Emails and WhatsApp messages link straight to the right page | Everyone, with or without a Claude seat |
| WhatsApp                                | The same actions as messages and replies                                                                                                                                                                              | Anyone who prefers it                   |

**How the channels stay in step**

- **One thread per action.** A comment typed on the board, a reply on WhatsApp and a note on the action page all land in the same thread, each marked with its author and channel.
- **Mentions reach people where they are.** Naming a person in a thread notifies them on their own channel: the board and digest for a Claude user, WhatsApp or email for the rest.
- **Each person picks a channel.** WhatsApp, email, or both. The choice is a setting they can change.
- **Discussion stays on the action.** Claude is not a chat app between people, so conversation happens as threads on actions and comments on documents. CARE's existing meeting and chat tools stay as they are.
- **One login.** The website, Command Center and the Claude connector share one user list, so a person's role and units are the same everywhere.

Workspace tools: `action_thread`, `add_comment`, `mention`, `set_channel_preference`.

## Processes CARE sets up and changes itself

Every rule in the loop is a setting, not code. CARE can run Prodigy's best-practice process as shipped, change it, or build its own, all from Claude.

| Layer                 | Owner                                                                                                 | Contains                                                                                                                                                                                   | Can CARE change it                   |
| --------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| Best-practice library | Prodigy                                                                                               | A default process for each workflow: rules, thresholds, time limits, escalation routes, journey templates, review packs and playbooks. Versioned, and updated from what works across units | Adopt as shipped, or copy and change |
| CARE's process        | The two process admins, CARE's corporate review owner and Prodigy; Unit Heads for unit-level settings | CARE's own values, rules, journeys and playbooks                                                                                                                                           | Yes                                  |
| Guardrails            | Fixed in the server                                                                                   | Opt-out, audit, role and unit scope, approval on every write and send, the feed gate, no clinical advice in messages                                                                       | No                                   |

The numbers elsewhere in this document (24 hours, 48 hours, 3 open actions, 1 working day) are the best-practice defaults.

| Setting                           | Best-practice default                                                                  | Who can change it                                 |
| --------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Detection rules and thresholds    | The four diagnostic logics, stale and overdue leads, SLM and compliance gaps           | Process admin                                     |
| Open performance actions per unit | 3                                                                                      | Process admin                                     |
| Time limits                       | 24 hours per lead, escalation at 48 hours, 1 working day to answer a proposal          | Process admin                                     |
| Escalation route                  | SLM to Unit Head to Regional CEO                                                       | Process admin                                     |
| Approvers                         | The Marketing Head or a Marketing Manager for journeys; named per unit for CRM changes | Process admin                                     |
| Worklist ranking and daily cap    | The prioritisation score                                                               | Unit Head, for their unit                         |
| Review rhythm and pack contents   | Pack on Monday, review on Tuesday                                                      | Corporate review owner                            |
| Journeys and templates            | The journey library                                                                    | Unit Head builds; the approver launches           |
| Playbook prompts                  | The role's defaults                                                                    | Each user for their own; process admin for a role |

**How a change is made**

1. **Ask in Claude,** for example: escalate untouched leads at Malakpet after 72 hours instead of 48.
2. **See the difference.** Claude shows the current value, the best-practice value and the proposed one.
3. **Simulate.** The server replays the last 30 days and reports how many actions, escalations and messages would have differed.
4. **Confirm.** An authorised person confirms and sets the date it takes effect.
5. **Keep the history.** Every change is versioned, logged and reversible in one step.

**Beyond changing values**

- **New rules.** A user can define a rule of their own: a condition on the data, the action it proposes, the owner and the check. It runs like any shipped rule.
- **New journeys and playbooks.** Built in Claude without Prodigy, inside the guardrails.
- **What still comes to Prodigy.** Anything that needs new data or a new tool.
- **Staying comparable.** The weekly review shows each unit's settings beside its results, and a comparison prompt lists where CARE differs from best practice. When Prodigy updates the library, CARE chooses whether to adopt the update.

Process tools: `list_settings`, `get_process`, `propose_setting_change`, `simulate_change`, `apply_change`, `rollback_change`, `create_rule`, `adopt_best_practice`, `compare_to_best_practice`.

## Patient communication and campaigns

The MCP drafts and sends patient messages for three cases, and CARE approves each campaign before its first send. Phone numbers never reach Claude: the server's sender turns a patient ID into a number.

The pool is large. Of 18,877 advised leads with a consult between 1 Sep and 5 Dec 2026 across all 11 units, 3,323 are open. Of those, 1,017 have no call and no comment logged, and 903 are past their follow-up date (connector data through 5 Dec, duplicates out).

| Case            | Trigger                                                                                               | Message purpose                                                                                        | Approval                                                                                              |
| --------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Untouched lead  | An open advised lead with no call and no note 48 hours after it reached a worklist                    | Remind the patient of the doctor's advice and offer a callback; a reply goes back to the SLM as a task | Template approved once per unit; sends then run inside the caps                                       |
| Win-back        | Lost or aged-out leads, grouped by the lost reason in SLM notes (cost, second opinion, not reachable) | A message fitted to the reason, such as an estimate review or a callback from the doctor's team        | Each campaign approved before launch                                                                  |
| Cohort campaign | A defined clinical cohort, such as unconverted angiogram patients                                     | A two-week engagement sequence                                                                         | Each campaign approved before launch; the specialty's clinical lead reviews the template wording once |

A campaign runs in seven steps:

1. **Build the cohort.** A tool returns counts by unit, specialty and segment. Converted patients, opt-outs, do-not-disturb dispositions and anyone an SLM spoke to in the last 48 hours are excluded.
2. **Draft.** Claude drafts the messages per segment in the unit's languages.
3. **Preview.** The approver sees counts, sample messages, the schedule and the cost.
4. **Approve.** The Marketing Head or a Marketing Manager confirms, in Claude or on the workspace website. The approval is logged with their identity.
5. **Send.** The server sends the approved template through CARE's WhatsApp Business sender, throttled.
6. **Handle replies.** A reply creates or updates a task for the SLM. An opt-out is honoured at once and recorded.
7. **Measure.** Replies, bookings and admissions are compared with a 10% holdout group that received nothing.

Rules that hold for every send:

- **Consent is the marketing team's responsibility.** The Marketing Head or Marketing Manager who approves a journey confirms that its patients have agreed to that kind of message, and the confirmation is recorded with the approval. The server does not check consent patient by patient. It does honour opt-outs automatically: a patient who replies stop is removed from every journey and is not messaged again.
- **No clinical detail in the message.** The text refers to the doctor's advice, not the diagnosis or procedure, because phones are often shared.
- **No medical advice.** Messages invite a call or a visit. Anything urgent points to the hospital's number.
- **Caps.** One message per patient in 7 days and three per campaign, as starting values.
- **Exclusions from notes.** Patients whose SLM notes record a death, treatment elsewhere or a complaint are never messaged.

The angiogram campaign planned for the Hyderabad cluster from 14 Dec 2026 starts before this engine exists. Its cohort comes from the connector's read tools, its sends go through CARE's current channel, and its results are recorded by hand. It serves as the template for the engine.

## Journeys: any communication, with the loop closed

A user describes a communication in Claude, and the MCP turns it into a journey: a set of timed steps that runs on the server until every patient in it reaches a named end.

One engine carries every kind of message: follow-up on a doctor's advice, appointment and admission reminders, estimate follow-up, win-back, health camps and packages, post-discharge check-ins and feedback requests. The SLM worklist and the Unit Head digest run on the same engine.

| Building block | What it does                                                  | Example                                                                      |
| -------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Audience       | A fixed cohort, or a trigger that adds people as they qualify | Open cardiology leads at Hitech untouched for 7 days                         |
| Message step   | Sends an approved template on WhatsApp, SMS or email          | A reminder of the doctor's advice with three buttons                         |
| Wait           | Holds for a set time, or until a reply arrives                | 48 hours                                                                     |
| Reply choice   | Each button or keyword leads to its own next step             | Book a callback, send the estimate, not now                                  |
| No-reply rule  | What happens when a wait ends in silence                      | Second message at 48 hours; a call task for the SLM at 96 hours              |
| Hand-off       | Creates a task for a person, with the conversation so far     | SLM calls within 24 hours                                                    |
| Closure        | The named end of every path                                   | Booked, admitted, declined, opted out, unreachable, moved to another journey |
| Guardrails     | Limits that apply to every journey                            | Message caps, quiet hours, opt-outs, exclusions, a maximum length            |

**How a user builds one in Claude**

1. **Describe it** in plain words: who it is for, what to say, what to do on each reply and on no reply.
2. **Claude drafts the journey:** the audience count, the steps, the wording in each language, the timings and the closures, shown as a flow.
3. **The server validates it.** Every path must end in a closure, every template must be approved, and no message may carry clinical detail.
4. **Test** on the user's own test numbers.
5. **Approve.** The Marketing Head or a Marketing Manager confirms.
6. **Launch.** The server runs the journey. Nobody needs Claude open.
7. **Monitor and change.** The user can pause it, edit a step for patients who have not reached it, or stop it.

**Rules that close the loop**

- **Nobody is left hanging.** After the last no-reply rule a patient is closed as unreachable with one call task for the SLM, or moved to a slower journey that itself has an end. A daily check lists any patient with no next step and no closure.
- **Replies outside the choices** are sorted on the server into a few intents: wants a call, cost question, already treated, stop, other. Anything unclear or clinical goes to a person. No automated message answers a medical question.
- **Templates only at the edges.** A small set of templates is approved once at setup. After a patient replies, content goes out free-form with no approval step. Only messages to patients who have stayed silent use a template.
- **Hand-offs join the action loop.** A journey's call task is a lead action with the same 24-hour limit, verification and escalation as any other.

**Monitoring and analysis prompts**

Each prompt returns a dashboard in Claude and a list of proposed actions that enter the same ledger.

| Prompt                | For                     | Shows                                                           | Leads to                                               |
| --------------------- | ----------------------- | --------------------------------------------------------------- | ------------------------------------------------------ |
| Journey health        | Journey owner, daily    | Sent, delivered, read and replied by step; errors; opt-outs     | Pause or fix a failing step                            |
| Non-responders        | Unit Head               | Who is silent after the last step, by SLM, doctor and specialty | Call tasks, another channel, closure, or a new journey |
| Choice analysis       | Journey owner           | Which choice patients pick and how each converts                | Reword or reorder the choices                          |
| Conversion            | Unit Head, Regional CEO | Bookings and admissions against the holdout group               | Scale, change or stop the journey                      |
| Overdue hand-offs     | Unit Head               | Journey call tasks not acted on in 24 hours                     | Escalation through the action loop                     |
| Weekly journey review | Corporate review owner  | Every live journey: reach, response, conversion, cost           | What to stop, change and start next week               |

Journey tools: `build_audience`, `draft_journey`, `validate_journey`, `test_journey`, `approve_journey`, `launch_journey`, `pause_journey`, `edit_journey`, `journey_status`, `journey_results`, `non_responders`, `template_status`.

## WhatsApp design: few templates, free-form after a reply

Journeys are built so the first message earns a reply. A reply opens a 24-hour window in which OCTA's direct integration with Meta's Cloud API pushes any content with no template approval, and each further reply resets the window.

| Situation                                                    | What is sent                                | Approval       |
| ------------------------------------------------------------ | ------------------------------------------- | -------------- |
| First contact                                                | A setup template with reply buttons         | Once, at setup |
| Patient replied in the last 24 hours                         | Any free-form content: text, media, buttons | None           |
| Patient silent after the first message                       | A setup reminder template                   | Once, at setup |
| Patient silent for more than 24 hours after an earlier reply | A setup re-engagement template              | Once, at setup |

**The setup template set.** About eight templates cover every journey: advice follow-up, callback offer, estimate ready, appointment reminder, reminder, final reminder, feedback request and campaign invitation. Each has fixed wording with variables for the patient's name, the unit and the doctor.

**No dependence on blank templates.** Meta's review rejects or flags templates that are mostly variables, and repeated use of a template outside its category can restrict the whole account ([Meta template review](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-review/), [360dialog](https://360dialog.com/blog/?p=764)). The design works without them: fixed-wording templates at the edges, free-form in the middle.

**Which number sends what**

| Sender                  | Number                                                                                         | How it works                                                    | Tracked                           |
| ----------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------- |
| Automated journeys      | CARE's corporate number on the API                                                             | OCTA's WhatsApp integration sends and receives                  | Fully                             |
| SLM follow-up, option A | A company-owned number per SLM or per unit, on the WhatsApp Business app and linked to the API | The SLM chats from their phone; the server sees the same thread | Fully                             |
| SLM follow-up, option B | The corporate or unit number                                                                   | The SLM replies from a shared inbox in the CRM                  | Fully                             |
| SLM's personal WhatsApp | The SLM's own number                                                                           | The SLM taps a prepared link and sends                          | No: only the outcome the SLM logs |

**One conversation log.** Every message in either direction is stored against the patient ID: the journey step, the sending number, the staff member, delivery and read status, the reply, the choice picked and any opt-out. A `conversation_history` tool returns it without the phone number, and the monitoring prompts read from it.

**One Meta account, two numbers.** A single WhatsApp account carries both numbers, with one integration, one webhook and one template library behind them.

|                | Patient number                             | Staff number                                       |
| -------------- | ------------------------------------------ | -------------------------------------------------- |
| Used for       | Journeys, campaigns, replies from patients | Actions, worklists, digests, verification requests |
| Display name   | The hospital                               | A staff desk name                                  |
| Templates      | The patient set                            | New action, reminder, verification request         |
| Routing        | A reply goes to the patient's journey      | A reply goes to the action or worklist it answers  |
| Quality rating | Its own                                    | Its own                                            |

Meta sets the daily limit on new conversations for the whole business, and both numbers share it ([Meta messaging limits](https://developers.facebook.com/documentation/business-messaging/whatsapp/messaging-limits)). The server therefore reserves part of the limit for staff messages, so a large patient campaign cannot use it all. One number for everything also works, but it mixes staff and patient threads under one name and one rating.

## Architecture

Claude reasons and drafts; the MCP server is the only component that reads data, changes the CRM or sends a message.

&#91;embedded content: architecture · Claude, the MCP server, four systems, two message channels\]

Every call from Claude passes the policy gate before a tool runs. SLMs and patients never touch Claude: they exchange WhatsApp messages with the sender, which the server drives.

**What runs where**

- **Claude** reads, analyses, drafts and chooses which tool to call. It holds no state and has no other route to the data, the CRM or the sender.
- **The MCP server** holds every tool, the policy gate in front of them, and the scheduled jobs.
- **Scheduled jobs** run without a Claude session: the feed gate and detection after the morning refresh, the 9:30 worklist send, verification, escalation and the campaign send queue.

| Store           | Technology                                                                | Holds                                                                | Status         |
| --------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------- | -------------- |
| Analysis tables | Redshift `cc_ai`, rebuilt daily at 09:45 IST                              | Visits, admissions, advice, follow-up, SLM notes                     | Live           |
| Action store    | DynamoDB                                                                  | Actions and their events, campaigns, approvals, the opt-out register | New            |
| Audit log       | Append-only object storage with a lock                                    | Every write, send and approval: who, what, when, result              | New            |
| CRM             | OCTA through its API or a browser robot, CarePro next, behind one adapter | Leads, follow-ups, SLM mapping                                       | Adapter is new |
| Message sender  | CARE's WhatsApp Business account behind a small send service              | Templates, the send queue, phone lookup by patient ID                | New            |

**Safeguards built into the server**

- **Identity and scope.** Each user signs in with their own login. Every tool applies the user's unit scope; the connector tools do not do this today.
- **Approval.** Every write and every send takes two calls: a preview that returns a short-lived token, then a confirm that needs it. This works in every Claude client.
- **No double sends.** Each confirm carries a key, so a retry never repeats a send or a change.
- **Limits.** Rate limits per user and per unit, and a cap on campaign size per approval.
- **Patient data.** Hashed IDs for everyone but analysts. No tool returns a name or a phone number.
- **Long jobs.** A slow job returns a ticket that is collected later, as `get_result` does today, so nothing depends on optional parts of the MCP standard.

## CRM access: API first, RPA where there is no API

CRM changes go through OCTA's API for the functions it exposes, and through a scripted browser robot (RPA) for the rest. The tools Claude calls are the same either way; the adapter picks the route.

- **Each change type declares its route:** API, RPA, or manual by Prodigy support until one of the two exists.
- **The robot has its own named login,** never a person's, so the audit log shows what the MCP did.
- **One change at a time, then a read-back.** After each change the robot reads the record again and confirms the new value. A mismatch stops the run and raises a ticket.
- **It stops on anything unfamiliar.** A screen the robot does not recognise ends the run; it never guesses.
- **A nightly smoke test** on a test record catches a changed screen before a real change fails.
- **RPA is the fallback.** It is slower and breaks when the screen changes, so every RPA function is a candidate for an API request. CarePro is API only.

| OCTA function                        | Route                                   |
| ------------------------------------ | --------------------------------------- |
| Reassign a lead to another SLM       | API, with RPA as fallback               |
| Set or change a follow-up date       | API, with RPA as fallback               |
| Add a note or call outcome to a lead | API, with RPA as fallback               |
| Create a call task for an SLM        | API, with RPA as fallback               |
| Transfer a departed SLM's pipeline   | API, with RPA as fallback               |
| Map a doctor to an SLM               | Outside the MCP: Prodigy support        |
| Create or disable a user account     | Outside the MCP: Prodigy support        |
| Read a lead's current status live    | Not available: lead status is a day old |

Because lead status is a day old, the server treats its own writes as known at once and everything else as of yesterday. A journey checks both before each send, and a change an SLM makes directly in OCTA today is seen tomorrow morning.

## MCP tool surface

The connector keeps its current read tools and gains about 25 tools, grouped by loop stage. Each write family is one preview tool and one confirm tool, so the tool list stays small.

| Stage             | Tools                                                                                                                                                           | Who can call                                                          |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Detect            | `data_status`, `run_detection`                                                                                                                                  | Scheduler; admins on demand                                           |
| Propose           | `list_proposals`, `propose_action`                                                                                                                              | Scheduler; any Claude user, inside their unit scope                   |
| Accept            | `accept_action`, `edit_action`, `reject_action`                                                                                                                 | Unit Head for their unit; roles above for their scope                 |
| Act               | `assign_action`, `get_worklist`, `send_worklist`                                                                                                                | Unit Head; scheduler for the daily send                               |
| Claim done        | `update_action`, `claim_done`                                                                                                                                   | The action's owner; SLM replies arrive by webhook, not through Claude |
| Verify            | `verify_action`, `action_history`                                                                                                                               | Scheduler; any user in scope on demand                                |
| Close or escalate | `close_action`, `escalate_action`                                                                                                                               | Scheduler; the owner's manager                                        |
| Review            | `review_pack`, `my_actions`, `unit_actions`, `payor_split`                                                                                                      | Any Claude user, inside their scope                                   |
| Outreach          | `build_cohort`, `draft_campaign`, `preview_campaign`, `approve_campaign`, `launch_campaign`, `pause_campaign`, `campaign_results`, `opt_out_status`             | Unit Head and above; approval limited to named approvers              |
| CRM writes        | `preview_change`, `confirm_change` for five change types: reassign a lead, set a follow-up, add a note or call outcome, create a call task, transfer a pipeline | Unit Head for their unit; Prodigy admins                              |

Four playbooks ship as MCP prompts, so each routine runs the same way every time: the morning digest, the Tuesday review, campaign setup and the doctor brief.

## Claude setup for each CARE user

Prodigy sets up every user's Claude, so the loop runs from the first day without the user configuring anything.

| Item              | What Prodigy sets up                                                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Seat              | A seat in CARE's own Claude Team account, the subscription CARE pays Anthropic for. Prodigy holds an admin seat in it to set users up                  |
| Connector         | The CARE connector, signed in with the user's own login, which fixes their role and units                                                              |
| Role instructions | Standing instructions for the role (Unit Head, Regional CEO, review owner, analyst): what to open with, what they may approve, how answers are written |
| Playbooks         | The role's prompts ready to run: morning digest, review pack, build a journey, journey health, non-responders, doctor brief                            |
| Scheduled runs    | The morning digest on working days, the review pack on Monday evening, the journey review on Friday                                                    |
| Alerts            | Email or WhatsApp alerts for approvals waiting and escalations, each linking back into Claude                                                          |
| Handover          | A one-hour session and a one-page guide for the role                                                                                                   |
| Leaving           | Disabling the login ends access at once                                                                                                                |

The server does not depend on any of this to keep running. Journeys send, verification runs and escalations fire whether or not a user opens Claude. What waits for the user is approval, and an approval left waiting escalates.

## Ways to use the MCP: the workflow catalogue

Each workflow ships as a best-practice playbook that CARE can run as it is or change. A `list_workflows` tool shows any user what is available for their role.

| Area                  | Workflow                             | For                      | Ends in                                                         |
| --------------------- | ------------------------------------ | ------------------------ | --------------------------------------------------------------- |
| Conversion            | Daily conversion check               | Unit Head                | Digest and proposed actions                                     |
| Conversion            | Why a number moved                   | Unit Head, Regional CEO  | The cause by specialty and doctor, with proposed actions        |
| Conversion            | Unit comparison                      | Regional CEO             | Ranked units and cross-unit actions                             |
| Leads and SLMs        | Stale pipeline sweep                 | Unit Head                | SLM worklists                                                   |
| Leads and SLMs        | SLM coaching brief                   | Unit Head                | One SLM's conversion, calls and notes against peers             |
| Leads and SLMs        | Lost-reason analysis                 | Unit Head                | Reasons from SLM notes; a win-back journey or a process action  |
| Leads and SLMs        | Pipeline handover when an SLM leaves | Unit Head                | A CRM change                                                    |
| Doctors               | Doctor brief                         | Unit Head                | A one-page brief for the conversation                           |
| Doctors               | Doctor exit impact                   | Regional CEO             | Volume at risk and a cross-unit action                          |
| Doctors               | New doctor setup                     | Unit Head                | A request to Prodigy support: doctor added and mapped to an SLM |
| Patients              | Untouched-lead journey               | Unit Head                | A live journey                                                  |
| Patients              | Win-back journey                     | Unit Head                | A live journey                                                  |
| Patients              | Cohort campaign                      | Unit Head, clinical lead | A live journey for a defined cohort                             |
| Patients              | Estimate follow-up                   | Unit Head                | A live journey                                                  |
| Patients              | Non-responder closure                | Unit Head                | Call tasks, closures or a slower journey                        |
| Compliance and data   | Prescription capture gaps            | Unit Head                | A process action per department                                 |
| Compliance and data   | Data health                          | Analyst, Prodigy         | Feed status and missing days                                    |
| Reviews and reporting | Weekly review pack                   | Corporate review owner   | The pack, and commitments recorded as actions                   |
| Reviews and reporting | Weekly MD report                     | Group leadership         | The report by email                                             |
| Reviews and reporting | Payor split on demand                | Regional CEO             | OP to IP by cash and insurance                                  |
| Reviews and reporting | Open analysis                        | Analyst                  | Any question the data can answer                                |
| Administration        | Change a process setting             | Process admin            | A simulated, versioned change                                   |
| Administration        | Add or remove a user                 | Prodigy, process admin   | Access set or ended                                             |

The catalogue grows as CARE adds its own workflows and as Prodigy publishes new ones to the library.

## Build plan with the software factory

One owner runs the build as a factory: written specs go in, tested increments come out. Claude Code sessions write the code, and automated gates decide what ships.

**Setup in week 1**

- **Repo.** One `ccmainask` repo with a `CLAUDE.md` that states the standing rules: the architecture, naming, ccmain stays untouched until a merge, tests before code, no patient data in logs. Everything is built in ccmainask, which is ccmain plus the connector and keeps pulling ccmain's changes, and is merged into ccmain once at the end. Until that merge, pilot users sign in to the ccmainask deployment.
- **Specs.** One PRD per phase in `/specs`, in the house PRD format. Every user story carries GIVEN / WHEN / THEN, and the acceptance tests are written from those lines.
- **Pipeline.** Lint, type check, unit tests and contract tests on every change. A merge deploys to UAT. Production needs a tagged release and a manual approval. This replaces deploys from a laptop.
- **Environments.** Dev runs on synthetic patients. UAT runs on CARE data with sends limited to test numbers. Production is the only place real messages leave.

**Parallel sessions, each on its own branch**

| Session     | Job                                                                                   | Output                          |
| ----------- | ------------------------------------------------------------------------------------- | ------------------------------- |
| Planner     | Turns the phase PRD into tasks and the interfaces between modules                     | Task list and interface file    |
| Test writer | Writes acceptance tests from the GIVEN / WHEN / THEN lines before any module is built | Failing tests                   |
| Builders    | One per module: ledger, detection, messaging, outreach, CRM adapter                   | Code that passes the tests      |
| Reviewer    | A fresh session that reads each change against the spec and the security checklist    | Review notes; changes requested |
| Evaluator   | Runs a fixed set of real questions and commands through Claude and the MCP            | Pass rate per release           |

**Gates before anything merges**

- Acceptance tests and the existing connector tests pass.
- The nightly parity job against Command Center stays green.
- Every write tool passes the security checklist: role and unit scope, approval, audit entry, idempotency.
- Tool definitions stay inside the size budget the current test enforces.
- The evaluator's pass rate does not drop from the last release.
- Ayush reads the change summary and sees it work in UAT.

**Practices that keep it safe to scale**

- A feature flag per unit, and a kill switch per unit for sends and for writes.
- Dry-run mode for every send and every write, on by default in UAT.
- Every migration ships with its undo script.
- One structured log line per tool call: user, tool, scope, result.
- A runbook for each scheduled job, and a named recipient for each alarm.
- A reusable skill for the repeated factory step of adding a tool: scaffold, tests, rulebook entry and docs together.

Three modules get an outside code review before production, on top of the automated tests and Ayush's own check, because a mistake in them exposes patient data or messages the wrong people: sign-in and scope, the opt-out register, and the message sender.

## Execution plan

The build runs in five phases from 7 Dec 2026 to 12 Mar 2027, and each phase ends at a gate that must pass before the next begins.

&#91;embedded content: roadmap · 5 phases, 7 Dec 2026 to 12 Mar 2027, a gate at the end of each\]

The diamond on each phase is its gate. Phase 1 is the first point where CARE sees the loop working.

| Phase            | Delivers                                                                                                                                                                                                        | Exit gate                                                                                                                                       |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 Foundations    | Unit scope on every tool; feed gate and `data_status`; deploys from the pipeline; alarm recipients; Claude Team plan; PRDs for Phases 1 and 2                                                                   | Parity green 5 days running; a release deployed from the pipeline; scope tests pass                                                             |
| 1 Action ledger  | Action store; versioned process settings with simulation and rollback; propose, accept, update, verify, close and escalate tools; detection job; review pack; payor split; the workspace website's action pages | One Tuesday review run from the pack; its actions verified the following week                                                                   |
| 2 SLM worklist   | Prioritisation score; daily WhatsApp worklist; reply codes by webhook; Unit Head digest; automatic escalation                                                                                                   | Replies update the ledger in both pilot units for 5 working days; verification matches the CRM                                                  |
| 3 Journeys       | Opt-out register; audience builder; the journey engine with waits, reply choices, no-reply rules, hand-offs and closures; template library; monitoring prompts; holdout measurement                             | One approved journey live through the MCP with a reminder, a choice branch and a closure for every patient; opt-outs honoured; results reported |
| 4 CRM write-back | CRM adapter over the OCTA API with an RPA fallback; preview and confirm for five change types; locked audit log; rules CARE writes itself; the merge into ccmain                                                | 20 real changes made through the MCP with no rollback; the ClickUp queue for those types retired                                                |

From mid-March 2027 the remaining Hyderabad units come on, then the units outside Hyderabad, then the CarePro back end for the CRM adapter.

The dates assume one person running parallel build sessions. One outside dependency can move them: the Claude Team plan in Phase 0.

## CARE implementation plan

The rollout starts in the Hyderabad cluster with Banjara and Hitech, because the cluster already runs a Tuesday conversion review that asks units for root causes and action plans with owners and dates.

**Why these two units.** Banjara has the unworked pipeline and the widest gap between SLMs. Hitech is the mature unit and carries the growth target. Nampally, Malakpet and Musheerabad follow, then the units outside Hyderabad once their escalation route is set.

**People**

| Side    | Role                           | Part in the rollout                                      |
| ------- | ------------------------------ | -------------------------------------------------------- |
| CARE    | Regional CEO, Hyderabad        | Sponsor; decides escalations                             |
| CARE    | Corporate review owner         | Runs the Tuesday review from the pack; first CARE user   |
| CARE    | Unit Heads, Banjara and Hitech | Accept proposals; own unit actions                       |
| CARE    | Marketing                      | Approves journeys and is responsible for patient consent |
| CARE    | SLMs in the two units          | Work the daily worklist                                  |
| Prodigy | Ayush                          | Owner of the build and the rollout                       |
| Prodigy | Client success                 | Onboarding, weekly rule tuning                           |
| Prodigy | Data lead                      | Feed gate and alarms                                     |
| Prodigy | CRM support                    | Executes CRM changes until write-back ships              |

**Steps**

1. **Alignment meeting.** Show the sponsor and the review owner the loop on their own data, starting with the open leads nobody has touched. Agree the pilot units and the approvers.
2. **Access.** Claude Team seats and connector logins, each limited to the user's units.
3. **Onboarding.** One hour per Unit Head on the morning digest, accepting and rejecting, and the review pack. Thirty minutes per SLM group on the worklist and reply codes. A one-page guide for each.
4. **Shadow week.** Proposals are generated and discussed in the Tuesday review, but nothing is sent on WhatsApp. Thresholds are tuned from what Unit Heads reject.
5. **Go live by phase.** Ledger and review pack first, then SLM worklists, then patient outreach, then CRM writes. A unit moves to the next phase only after the previous one has run clean for two weeks.
6. **Weekly rhythm.** Review pack on Monday evening, review on Tuesday, MD report on Friday.
7. **Expand.** Add a unit when its feed has been complete for 10 working days and its Unit Head is onboarded.

**Success measures**

| Measure                                                       | Baseline                                                  | Target                         |
| ------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------ |
| Open leads with no call and no comment                        | 1,017 across 11 units (consults since 1 Sep, as of 5 Dec) | To agree with CARE             |
| Open leads past their follow-up date                          | 903 across 11 units (same base)                           | To agree with CARE             |
| Proposals answered within 1 working day                       | Set in shadow week                                        | To agree with CARE             |
| Actions closed by their due date                              | Set in shadow week                                        | To agree with CARE             |
| Actions verified as landed                                    | Set in shadow week                                        | To agree with CARE             |
| Admissions from leads worked through the loop                 | Set in shadow week                                        | To agree with CARE             |
| Campaign replies, bookings and admissions against the holdout | First campaign                                            | To agree with CARE             |
| CRM change tickets handled by hand each week                  | Count from ClickUp before Phase 4                         | Zero for the five change types |

## Risks and open decisions

The two risks that can stop the rollout are an action raised on bad data and a patient message sent without valid consent.

| Risk                                                  | Why it matters                                                                                                                                             | Mitigation                                                                                                                                  |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Missing data feeds                                    | The 28 Nov admission feed was missing for all 11 units; an action raised that day would be wrong                                                           | Feed gate: no detection or verification on an incomplete day                                                                                |
| Uneven logging by SLMs                                | Since 1 Sep, Musheerabad has a follow-up date on 36 of 422 leads and Raipur has a call logged on 340 of 2,215, so a lead can look untouched when it is not | Read calls, notes and dates together; make logging the first action in low-logging units                                                    |
| No Prodigy review of proposals                        | A wrong proposal reaches a Unit Head directly                                                                                                              | Evidence on every proposal, a reason on every rejection, weekly tuning, a kill switch per unit                                              |
| Consent for patient messages                          | A send without opt-in risks CARE's WhatsApp account and a DPDP complaint                                                                                   | Consent is the marketing team's responsibility, confirmed and recorded at each approval; opt-outs honoured at once; approved templates only |
| Patient data in personal Claude accounts              | Analysts' answers can carry real patient IDs                                                                                                               | Claude Team or Enterprise for every user; hashed IDs for everyone but analysts                                                              |
| OCTA being replaced by CarePro                        | Writes built for OCTA would be rebuilt                                                                                                                     | One CRM adapter with two back ends; build for CarePro first where a unit is on it                                                           |
| One person building a system that writes and messages | A defect in sign-in, consent or sending has real consequences                                                                                              | Outside code review of those three modules; phase gates; dry-run by default                                                                 |
| Named comparisons of SLMs and doctors                 | An automated message naming a person can damage trust                                                                                                      | Doctors are reached only through the Unit Head; SLM comparisons go only to the Unit Head                                                    |
| CARE leadership is questioning the product's impact   | A visible mistake weakens that case                                                                                                                        | Shadow week first; start with two units; report results weekly                                                                              |

**Open decisions**

- [x] Escalation route for units outside Hyderabad: decided, straight to the CEO for now
- [ ] Lead prioritisation formula and the daily cap per SLM (parked; the proposal on the table is to rank by value and likelihood of converting, cap the list at 20 a day, and send an SLM with more than 100 qualifying leads to the Unit Head for review)
- [x] Who approves patient journeys and campaigns at CARE: decided, the Marketing Head or a Marketing Manager
- [x] Consent for patient messages: decided, the marketing team's responsibility, confirmed at each approval; the server does not check it patient by patient
- [x] WhatsApp account: decided, owned by CARE's Meta business and operated by Prodigy. Prodigy is not yet a Meta Tech Provider; registration starts in Phase 0
- [x] Claude Team seats: decided, CARE pays; the number is set at onboarding
- [x] Merge of ccmainask into ccmain: decided, one merge at the end
- [x] Commercial model: decided, a paid add-on to the current contract; the price and what it is charged on are still to be set
- [x] Review of sign-in, opt-out and the sender: decided, automated tests, Ayush's own check and an outside code reviewer; the reviewer is still to be named
- [x] OCTA functions: decided, five by API with RPA as fallback; doctor mapping, user accounts and live status are outside the MCP
- [x] Process admin role: decided, held jointly by CARE's corporate review owner and Prodigy; each is told of the other's changes

## Sources

- Connector data: `lead_followup`, all 11 CARE units, consults 1 Sep to 5 Dec 2026, queried 6 Dec 2026
- [Command Center Connector (MCP): Architecture](https://app.clickup.com/90141505872/docs/2kydmeag-11954/2kydmeag-7434), ClickUp, updated 3 Dec 2026
- Email, Mahua Dey, 17 Nov 2026: OP to IP Conversion Performance, preparation for the weekly review meeting
- Email, Ritesh Mittal, 3 Dec 2026: Admissions conversion, deep insights, Hyderabad cluster
- Email, Prodigy Health Insights, 30 Nov 2026: OCTA weekly report not sent, source incomplete
- [MCP specification changelog](https://modelcontextprotocol.io/specification/latest/changelog)
- [WhatsApp compliance in India: DPDP Act and Meta policy](https://myoperator.com/blog/whatsapp-compliance-india-dpdp-meta-policy-2026), MyOperator
- [WhatsApp Business API for India](https://www.messagecentral.com/en-in/blog/whatsapp-business-api-india-guide), Message Central
