# Progress — WhatsApp

- 30 Nov 2026 — Factory set up for the old design; Wave 0 baseline taken (lint and type check pass; 3 tests already failing, listed in `baseline.md`). Phase 1 PRD and lane briefs written.
- 30 Nov 2026 — Correction: baseline lint had 10 errors already (see `baseline.md`), not a pass.
- 30 Nov 2026 — Lane wa-contracts ready for review: Settings → WhatsApp shell (admins only), master switch (off, versioned, audited), Meta connector contract and test fake. Gates match baseline; old UI test harnesses now load the WhatsApp files too.
- 30 Nov 2026 — Phase 1 built in three parallel lanes (wa-connector, wa-templates, wa-recipients) on a shared hooks contract, merged and proved in wa-phase1-prove: end-to-end test (draft → second-admin approval → Meta approval by webhook → opt-in → test send → delivered/read by webhook → STOP refuses the next send), independent security review SAFE TO REVIEW with its three MEDIUM and one LOW findings fixed, screens checked in a browser at desktop and phone width. `DEPLOY.md` lists what the owner sets up (Meta, SSM, IAM, webhook, settings). Nothing pushed or deployed.
