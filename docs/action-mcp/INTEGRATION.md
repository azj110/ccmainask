# Integration protocol (integrator only)

How lane branches get into `feature/ask-poc`. Every merge follows the same steps; nothing is merged on a lane's word alone.

## Lane hygiene (sent to every lane, 2026-12-07)

- `.factory/` is never committed. It is ignored via the shared `info/exclude`; lane state stays in the worktree.
- Lanes don't edit `PROGRESS.md`, `BUILD_PLAN.md`, `CLAUDE.md`, briefs or `contracts.ts`. The integrator keeps `PROGRESS.md` below.
- Lanes commit only the files they own. Shared files (`talk/tools.ts`, `runtime.js`, `package.json`) change only in a marked block, and the lane lists those lines in its proof.
- Lanes never rebase, merge, reset or switch branches.

## Merge order

Wave 1 merges in dependency order, so each later lane's tests run on top of the earlier code:

1. am-factory: provides `test:action-mcp`, so every later merge is checked by it.
2. am-ledger
3. am-scope
4. am-feedgate
5. am-pipeline
6. am-workspace

If a lane isn't ready, the next one goes; the order is a preference, not a blocker.

## Per-lane checks before merge

1. Lane `status.md` says ready-to-merge, and `proof.md` covers every story in the brief, with test names.
2. `git diff feature/ask-poc...lane/<x> --stat` touches only owned files and the declared shared blocks. Anything else goes back to the lane.
3. No `.factory/`, no `.env`, no secrets, and no patient names or phones (grep the diff).
4. In the lane worktree, run the gates again myself: eslint, `tsc -b`, the lane's vitest, prettier, LF.

## Merge

1. Run `git merge --no-ff lane/<x>` on `feature/ask-poc` in `C:/Users/DELL/ccmainask`.
2. Resolve conflicts in shared files by keeping every lane's marked block.
3. Run the integrated gates: eslint, `tsc -b`, `npx vitest run`, and `npm run test:action-mcp` once it exists. Compare failures with `docs/whatsapp/baseline.md`.
4. If a new failure appears, fix it if trivial; otherwise `git reset --hard ORIG_HEAD` (local, unpushed) and send it back to the lane.
5. Add a line to `PROGRESS.md`.

## Contract changes

Requests in each lane's `decisions.md` are collected. They're applied to `contracts.ts` once, after Wave 1 merges, so lanes never chase a moving file. Wave 2 lanes are cut from the integrated branch after that.

## Never

- Push.
- Merge into ccmain, or prepare that merge, without the owner's yes in chat.
- Start the demo MCP before every phase lane is merged.

## Ignored files (added 2026-12-07)

`.gitignore` refuses `*patient*`, `*PHI*` and `*UHID*` to keep patient data out of git, so a source file with those words in its name never commits, while the lane's own gates still pass because the file exists in the worktree. Before finishing, lanes run `git status --ignored --short -- apps tests scripts infra` and rename any source file it lists (am-optout-audience's `patient-send.ts` became `journey-send.ts`). The integrator runs the same check before every merge.
