# Actions: the complete user flow (lane am-actions-ux, 7 Dec 2026)

Owner ask: "Make sure the Actions section is designed properly, well thought, with a complete user
flow with edit, delete and new options." This page is the reference: every state, who can move it,
and where on screen the move is. A screen shows a button only when the server lists the move in
`allowed` for that person, so nothing on screen is a move the person can't make.

## TL;DR: decisions

1. **Delete is soft and only for a mistake.** Status `deleted`, only from `proposed`, only a person's
   own proposal (raiser) or a process admin in scope; never a proposal from the data (those are
   rejected). Reason required. Hidden from every board, count and the owner. A process admin sees it
   under the board's **Deleted** filter and can **Restore** it (back to `proposed`) within
   `actions.restore_days` (30).
2. **Cancel stops live work.** Status `cancelled` from every live status (proposed, accepted,
   in_progress, done_claimed, awaiting_data, slipped, escalated). Reason required. Raiser, a leader
   above the raiser, a Unit Head / Cluster Head / Group CEO in scope, or a process admin. The owner
   can't cancel work given to them (they escalate instead). Open children are cancelled with it
   (default, at most 10, one write); unticked, the cancel is refused while a child is open.
3. **Edit is inline** on the action page: title, what done looks like, owner, due, check date, about
   (inside the same unit), measure and target value. Preview shows Now → After; save is versioned and
   a clash says "Someone changed this action while you were editing". The thread keeps every old value
   (Changes filter). There is no priority field in the contract, so none is offered. The unit can't
   change: cancel and raise it in the other unit.
4. **Reassign after acceptance** is allowed (playbook C13): the new owner is told; the status stays.
5. **New** from My day (leaders), the board (unit prefilled from the filter), and an action page
   (Add child action, or Raise a related action with unit, about, measure and type prefilled). The
   form keeps a draft in this browser (the ledger records actions, not drafts) and always previews.
6. **Evidence files**: PDF, PNG or JPEG, up to `actions.file_max_kb` (2048) and
   `actions.files_per_action` (10). Stored in the UAT stack's evidence bucket (S3, private, encrypted);
   served only to people who may see the action, only for a key its thread names.
7. **Preferences**: a person changes their own channel (WhatsApp needs a phone on the account).
   Quiet hours and the digest hour are group-wide; they show read-only with that reason.
8. **My day's digest line** names the channel the digest really goes by (own channel if on, else
   WhatsApp, else email); with no channel on it says nothing about a digest.

## States × who × where

Roles: GCEO group-ceo, CH cluster-head, RO review-owner (process admin), UH unit-head, MD/CL/MKT
medical-director / clinical-lead / marketing, SLM, AN analyst, ADM prodigy-admin (process admin).
"Raiser" and "Owner" are relationships, whatever the role.

| State                          | Move                                 | Who                                                                              | Where on screen                                                        |
| ------------------------------ | ------------------------------------ | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| proposed                       | Accept / Reject (reason)             | Owner; UH/CH/GCEO in scope for data proposals                                    | My day "Waiting for your answer", action page header, WhatsApp buttons |
| proposed                       | Edit                                 | Raiser; for data proposals a decider; process admin in scope                     | Action page Edit (inline)                                              |
| proposed                       | Delete (reason)                      | Raiser (not data proposals); process admin in scope                              | Action page header (red)                                               |
| proposed                       | Cancel (reason)                      | Leader above the raiser, when they can't reject                                  | Action page header                                                     |
| accepted                       | Start                                | Owner                                                                            | My day, action page                                                    |
| accepted, in_progress          | Claim done                           | Owner (blocked while children are open)                                          | My day "Due or overdue", action page                                   |
| accepted, in_progress          | Edit, reassign                       | Raiser; process admin in scope                                                   | Action page Edit; board bulk Reassign / Extend due                     |
| accepted, in_progress          | Add child action                     | Owner who has people under them, or a leader                                     | Action page Child actions card                                         |
| accepted, in_progress, slipped | Escalate (reason)                    | Owner or raiser                                                                  | Action page header                                                     |
| any open                       | Add evidence (note, file)            | Owner                                                                            | Action page header and Files card                                      |
| any open                       | Comment with @mentions               | Anyone who sees it                                                               | Action page thread                                                     |
| any live                       | Cancel (reason, branch)              | Raiser; leader above raiser; UH/CH/GCEO in scope; process admin; never the owner | Action page header (red)                                               |
| done_claimed (raiser check)    | Confirm done / Reject claim (reason) | Raiser                                                                           | My day "Claims to confirm", action page                                |
| slipped (first time)           | Reopen with new date                 | Owner or raiser                                                                  | Action page                                                            |
| escalated                      | Extend / Close                       | Raiser, GCEO, the person it went to                                              | My day "Escalations", action page; red banner says to whom and why     |
| landed                         | Close                                | Raiser                                                                           | Action page                                                            |
| deleted                        | Restore                              | Process admin in scope, within 30 days                                           | Board "Deleted" filter → action page; amber banner says who and why    |
| cancelled, rejected, closed    | none                                 | –                                                                                | Grey banner (cancelled: who, when, why)                                |

## Screens

- **My day**: what needs me first, five sections, bulk accept; Raise action for leaders; empty state
  names the real digest channel.
- **Board**: tree or columns; filters unit, owner, type, status, due, whose (I own, I raised, for me to
  verify), Deleted (process admins), search, sort (due, last changed, newest, needs attention), saved
  views; tick rows you may edit for bulk Reassign or Extend due (each previewed, one summary, Save all;
  anything not allowed is listed as skipped with the reason).
- **Action page**: state banner, header with chips, facts (owner, raised by, about, due, check, last
  change) and every next move; inline edit; what done looks like; child actions with roll-up; thread
  with All / Notes / Changes; evidence and measure; Files card. Not found / out of scope, loading,
  error and conflict states each say what to do next.
- **Raise**: prefilled from the address (`unit`, `type`, `target`, `measure`, `owner`, `title`,
  `parent`), draft kept in this browser, preview then confirm.
- **Preferences**: own channel with Save; quiet hours and digest read-only (group-wide).
- **Staff editor** (Settings): roles review-owner, marketing, medical-director, clinical-lead;
  Reports to picker and Action notices channel, checked by the server (no self, no loop, enabled
  manager, WhatsApp needs a phone).

## Claude

No new tool. `update_action` takes `op: cancel | delete | restore` with `reason` (and `cascade` for
cancel), preview then `confirm_write`, the same as the website.

## Open

- Restore window and file limits are settings; defaults 30 days, 2 MB, 10 files.
- Quiet hours per person would need a profile field and the sender to read it; not built.
- Drafts live in the browser only; a shared draft would need a ledger record kind.
