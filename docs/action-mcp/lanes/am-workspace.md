# Lane am-workspace (Wave 1, Phases 1–3 screens)

**Stories:** US-1.22, US-1.23 (link targets), and the screens named in Flows 1.1–1.6 of `02-prd-phase-1.md`. The website halves of `03-user-journeys.md` for every role. **Depends on:** contracts (on base).

The workspace is new pages inside Command Center (old design), so it gets the same login, shell and look. Load the `octa-old-design-map` skill first. Pages live in their own files (`ws-*.js`, `ws.css`), the way the WhatsApp pages use `wa-*.js`. `runtime.js` changes only in one marked block (nav entry and routes).

Build against a mock API that returns fixtures typed from `action/contracts.ts`, behind one `ws-api.js` module. When am-ledger-tools ships the real routes, only that module changes.

## Design principles (the bar)

1. **Start from "what needs me".** The home page is **My day**: proposals waiting for my answer, actions due or overdue, claims I must confirm, escalations, then everything else. Each item is one line with one primary button. An empty state says what's next ("Nothing waiting. Next check: Tue 10:00"). It never just says "No data".
2. **Fast decisions.** Accept, reject (reason picker plus free text) and confirm/reject a claim are each one click from the list, with undo for 10 seconds. Bulk accept works for proposals.
3. **Show why.** Every proposal and verification shows its evidence: baseline, target, measured value, the rule that fired, and the settings version. Every number links to the Command Center view it comes from.
4. **One thread per action.** Comments, WhatsApp replies, email replies and system events appear in one timeline, each with an author and channel icon. `@` mentions people inside scope.
5. **See the cascade.** The action board is a tree (parent → children), with a status roll-up on each parent ("3 of 5 done, 1 slipped") and a toggle between tree and status-column views. Filters cover unit, owner, type, status and due date, and filter views can be saved.
6. **Time is visible.** Due and check dates show as relative chips ("due in 2 days", "check Thu") in colours that pass AA contrast. Overdue sorts first.
7. **Deep links work on a phone.** Every email and WhatsApp link opens one action page that works at 375 px wide, without the desktop shell getting in the way. Many owners will only ever open it from WhatsApp.
8. **Honest states.** Unknown is shown as "not available" with a reason, never 0. An incomplete data day shows a banner and blocks the verify display.
9. **Keyboard and command palette** for heavy users (`/` search, `j`/`k` move, `a` accept, `r` reject, `Ctrl+K` palette).
10. **Accessible.** WCAG 2.2 AA, focus order, labels, no colour-only meaning. Run the existing a11y spec (`npm run test:a11y`) on the new pages.
11. **Fast.** Optimistic updates with the action `version`, plus a light poll (30 s) so a WhatsApp reply shows up while the page is open. Every update shows a "Saved" or "Changed by X, reload" state.
12. **Respect scope and privacy.** Show only what the API returns. Never put patient identifiers in the DOM or URLs. Escape all text (no `innerHTML` with data).

## Pages

| Page           | For                                     | Must show                                                                                                                                                              |
| -------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| My day         | everyone                                | Queue as in principle 1; counts per section                                                                                                                            |
| Action board   | leaders                                 | Tree/columns, filters, saved views, unit roll-up row                                                                                                                   |
| Action page    | everyone                                | Header (owner, due, check, status, verification), evidence panel, thread, children, actions allowed for this user only                                                 |
| Raise action   | leaders                                 | Form with owner picker limited to scope, verification kind, metric picker (when data), preview step showing warnings (near-duplicate), then confirm                    |
| Review pack    | review owner, leaders                   | Last week's actions and where each stands, then per unit: bottleneck, cause, proposals; a **presentation mode** for Tuesday, with "record commitment as action" inline |
| Settings       | process admins, Unit Heads (unit-level) | Current, best-practice and proposed values side by side, simulation result, start date, version history with rollback                                                  |
| My preferences | everyone                                | Channel (WhatsApp/email/both), quiet hours (read-only for now)                                                                                                         |

Later waves add worklist, journey and conversation pages using the same parts. Build the parts (list row, status chip, date chip, evidence panel, thread, tree, preview/confirm dialog, empty/unknown state) as a small reusable set in `ws-ui.js`, and show them all in a component gallery page that only admins can see.

## Not in this lane

Server routes, real data, messages.

## Done when

Every page works on fixtures at desktop and 375 px. Playwright screenshots of each page are in the proof. The a11y spec passes. The byte pins are untouched, or updated in the same commit and reported.
