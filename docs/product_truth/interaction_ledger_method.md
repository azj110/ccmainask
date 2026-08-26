# Interaction Ledger Method

Source of truth:

- Path: `C:/Users/shubh/AppData/Local/hermes/attachments/OCTA-Command-Center-Dashboard__v20.html`
- SHA-256: `5AC7E240E6ACCC0CC98BA41008A8DB79B55740376B5BFDB1E9E9E1DEF617ACA7`
- PORTABLE artifact SHA-256: `A3A724C7FD04007B6275C0418AA18F0F109047A0AE3920B3446277ACB4A21E52`

Strict local algorithm:

- `scripts/product-truth/interaction-ledger.mjs` reads the exact attached source (`ASTER_UI_EVIDENCE_PATH`, defaulting to the path above), verifies the source hash, and scans it line-by-line with Node stdlib only.
- It emits one ledger row per observed inline handler, standalone interactive tag, or `document`/`window` interaction listener for the allowed user-event set.
- Stable IDs are deterministic from source line plus evidence identity and are hashed into `INT-L<line>-<digest>` form. They do not depend on array position.
- Output is sanitized to structural evidence only: source line, tag/control type, structural attributes, handler identity, category, expected behavior enum, disposition, and implementation status.
- Embedded values, names, record IDs, email addresses, and free text are excluded from the ledger output.

Portable hosted algorithm:

- `scripts/product-truth/interaction-ledger.mjs` validates the committed `docs/product_truth/interaction_ledger.csv` artifact by checking:
  - exact required header columns in exact order,
  - row count is exactly `204`,
  - artifact digest matches `PORTABLE artifact SHA-256`,
  - each row has stable unique IDs and allowed categories/events/control types,
  - evidence source lines are valid integers in `1..6074`,
  - no forbidden sensitive patterns (`email` / `>=7` digit strings) remain.
- `sourceVerified` is explicitly `false` in portable mode to prevent confusion with strict regeneration.

Current output:

- Row count: `204`
- Categories observed: `action`, `back`, `clickable`, `drill`, `export`, `filter`, `hover_focus`, `keyboard`, `modal`, `navigation`, `selectable`, `selection`, `settings`, `typable`

Limitations:

- The extractor is mechanical and structural. It does not infer hidden runtime branches, data-dependent modal content, or downstream business meaning beyond the fixed category/behavior heuristics in the generator.
- Behavior/disposition remains `TBD` where the source shape alone cannot prove the exact preserved outcome.
- Library/vendor code is not interpreted as product interaction evidence; the generator filters to the allowed control surfaces and listener events to avoid false positives.

Honest coverage:

- This ledger covers the observed control surfaces and flows present in the exact attached `v20` source at structural level, including clickable, typable, selectable, hover/focus, keyboard, navigation, filter, modal, drill, Back, export, settings, and action evidence.
- It is suitable for Milestone 0/1 product-truth validation and later Playwright mapping, but it is not a substitute for route/component/API preservation tests.
