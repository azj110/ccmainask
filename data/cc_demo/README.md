# cc_demo: the demo MCP's masked snapshot

Spec: `docs/action-mcp/05-demo-mcp.md`. Owner runs these, in order, as the Redshift admin, after the
spec's open decisions. Nothing here is run by a lane.

1. `01-key.sql`: the locked key schema `cc_demo_key` (parameters with the spec's defaults, a random
   seed, alias tables). Then fill `cc_demo_key.unit_alias` (one row per real unit, invented demo
   key, label and cluster; the same keys as the demo stack's catalogue) and `cc_demo_key.name_pool`
   (invented doctor and SLM names).
2. `02-build.sql`: creates `cc_demo` and the procedure; then `CALL cc_demo_key.build_demo_snapshot();`
3. `03-access.sql`: the read-only user `cc_demo_reader` (cc_demo only; nothing on the key).
4. The leak test on the real-name list, before any demo deploy. Export a snapshot JSON (the
   `Snapshot` type in `apps/api/src/demo/snapshot.ts`): every `cc_demo` table read as
   `cc_demo_reader`; one `SELECT 1 FROM <schema>.<any table> LIMIT 1` as `cc_demo_reader` for each of
   `cc_ai`, `cc_ai_m`, `cc_demo_key`, `ttd`, `public` with whether it was refused; the invented names
   from `cc_demo_key.name_pool`; real monthly OPD volumes per unit and `unit_alias`'s demo-to-real key
   map (both read as admin). Keep the snapshot and the real-name list outside the repository. Then
   `npx tsx scripts/demo/leak-test.ts --names <list> --snapshot <export> --out <report>` with the
   demo stack's `CC_DEMO_*` values set; exit 0 means all seven checks passed.
5. Synth the demo stack with that report (`infra/cdk/src/demo-app.ts`, context `leakReport`); it
   refuses to synth on a failed or missing report.

`99-undo.sql` removes all of it.
