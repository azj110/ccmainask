# CARE Action MCP: PRDs for Phases 0 to 4

Dec 6, 2026 · @ayush

Five PRDs, one per phase, each in its own tab. Each is written to be handed to a Claude Code session in the ccmainask repo together with this overview.

| Phase            | Dates                     | Delivers                                                                                                 | Exit gate                                                                                  |
| ---------------- | ------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 0 Foundations    | 7 to 18 Dec 2026          | Unit scope, feed gate, release pipeline, production hosting, roles, WhatsApp account setup               | Parity green 5 days running; a release deployed from the pipeline; scope tests pass        |
| 1 Action ledger  | 21 Dec 2026 to 8 Jan 2027 | Actions, the cascade, verification, process settings, review pack, workspace action pages, email notices | One Tuesday review run from the pack; its actions verified the following week              |
| 2 SLM worklist   | 11 to 22 Jan 2027         | Staff WhatsApp number, daily worklists, replies, digests, escalation messages                            | Replies update the ledger in both pilot units for 5 working days                           |
| 3 Journeys       | 25 Jan to 26 Feb 2027     | Patient number, journey engine, opt-outs, conversation log, monitoring prompts                           | One approved journey live with a reminder, a choice branch and a closure for every patient |
| 4 CRM write-back | 1 to 12 Mar 2027          | Five CRM changes through the OCTA API with RPA as fallback, locked audit log                             | 20 real changes made through the MCP with no rollback                                      |

## Rules that hold in every phase

- **One codebase.** Everything is built in ccmainask and merged into ccmain once, at the end. ccmainask keeps pulling ccmain's changes.
- **Claude orchestrates, the MCP executes.** Every state change, message and CRM write happens in a server tool. Claude holds no state.
- **Preview, then confirm.** Every write and every send takes two calls: a preview that returns a short-lived token, then a confirm that needs it.
- **Scope on every tool.** Each tool applies the caller's role and units before it reads or writes.
- **Rules are settings.** Thresholds, time limits, escalation routes and approvers are stored as versioned settings, never written into code.
- **No patient name or phone number** in any tool result, log line or message to staff.
- **Consent is the marketing team's responsibility,** confirmed and recorded at each approval. The server honours opt-outs automatically.
- **Tests first.** Every story carries GIVEN / WHEN / THEN, and the acceptance tests are written from those lines before the code.
- **Story numbers** are US-\<phase>.\<number>, for example US-1.4.

## Roles

| Role                                | Channel                            | Claude seat                         |
| ----------------------------------- | ---------------------------------- | ----------------------------------- |
| Group CEO                           | Claude, workspace website, email   | Yes                                 |
| Regional CEO or Cluster Head        | Claude, workspace website          | Yes                                 |
| Corporate review owner              | Claude, workspace website          | Yes; also a process admin           |
| Unit Head                           | Claude, workspace website          | Yes                                 |
| Marketing Head or Marketing Manager | Workspace website, WhatsApp, email | Optional; approves patient journeys |
| Medical Director                    | Workspace website, WhatsApp, email | No                                  |
| SLM                                 | WhatsApp, workspace website        | No                                  |
| Analyst                             | Claude                             | Yes                                 |
| Prodigy admin                       | Claude, workspace website          | Yes; also a process admin           |

## Parked

Lead prioritisation and the daily worklist cap are parked. Phase 2 ships them as settings with placeholder defaults: rank by value and likelihood of converting, 20 leads a day, and a Unit Head review above 100 qualifying leads.
