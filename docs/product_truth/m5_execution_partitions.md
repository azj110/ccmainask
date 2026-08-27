# M5 Execution Partitions

Generated from `docs/product_truth/m5_interaction_implementation_ledger.csv` after `validateM5InteractionGapLedger()` passed against the 204-row authoritative source order.

## Validation Snapshot

- Source interaction rows: 204
- Status totals: conforming=30, missing=105, partial=69
- Category totals: action=27, back=3, clickable=24, drill=20, export=9, filter=38, hover_focus=14, keyboard=1, modal=14, navigation=13, selectable=11, selection=9, settings=11, typable=10
- Layer totals: configuration=27, frontend-accessibility=15, frontend-feature=67, frontend-shell=54, product-security=41
- Partition bundles below retain the fixed delivery ordering for this worktree; counts distinguish reviewed rows from still-open rows.
- `REPLACED-SECURELY` blocks the insecure prototype handler, not the required governed replacement. Those 41 rows remain `missing` and are retained in partition 5.

## Explicit Gaps

- Visual inspection gap: no manual browser or GUI inspection was performed for this ledger; no visual parity is inferred.
- User acceptance gap: no UAT or product-owner acceptance evidence exists for the missing/partial rows.
- Live data gap: current evidence is isolated test/runtime code only; no production API, Redshift, or live operational source proves these interactions.
- Security gap: prototype action/export/config handlers must not be copied. Their governed replacements require server-side authorization, configuration, audit, idempotency, and approved providers.

## Execution Partitions

### 1. Frontend Shell State And Route Completion

- Reviewed rows: 54
- Open rows: 41
- Reviewed status: conforming=13, missing=13, partial=28
- Open categories: back=2, filter=33, navigation=6
- Dependency layer: Must land before deeper feature work because it owns URL state, route availability, global/page filter normalization, and shell back behavior.
- Disjoint file ownership:
  - apps/web/src/App.tsx
  - apps/web/src/secure-app.tsx
  - apps/web/src/App.test.tsx
  - apps/web/src/shell/AppShell.tsx
  - apps/web/src/shell/date.ts
  - apps/web/src/shell/url-state.ts
  - apps/web/src/shell/types.ts
  - apps/web/src/shell/views.tsx
  - apps/web/src/shell/url-state.test.ts
  - apps/web/src/styles/dashboard.css
  - tests/e2e/auth-helper.ts
  - tests/e2e/full-stack-server.mjs
  - tests/e2e/hitech-summary.spec.ts
  - tests/e2e/shell.a11y.spec.ts
  - tests/e2e/shell.spec.ts
- Interaction IDs:
  - INT-L1036-D706AB99B6, INT-L1047-7130B498EE, INT-L1048-6166B6FA94, INT-L1049-F11B8C1CB4, INT-L1050-3AF3D7A74C, INT-L1051-91CC1EA44E, INT-L1052-44DECACD57, INT-L1053-1E8052C3B6, INT-L1059-7C1C2F355F, INT-L1060-05E6CDD65B, INT-L1060-0D3D8CD380, INT-L1061-5507057347, INT-L1061-F00DB095CB, INT-L1062-126146118C, INT-L1062-916377760A, INT-L1063-719C1EC353, INT-L1063-BC041BF5EA, INT-L1071-7ADA64680A, INT-L1072-5FAD465B1A, INT-L1074-6E5D7672B2, INT-L1074-FE0A977B49, INT-L2795-703E47FCB7, INT-L3024-63A9B3B43B, INT-L3024-E989A0BFF1, INT-L3054-49119CD8D5, INT-L3113-DEEFDCEE9D, INT-L3284-3081455523, INT-L3359-AA84BF5552, INT-L3427-7F525A9D99, INT-L3504-2BFA48A905, INT-L3504-3E73175514, INT-L3504-545E498351, INT-L3505-791462A122, INT-L3505-796B9774B7, INT-L3505-A7CD91FD70, INT-L3506-66E1F6396E, INT-L3506-875E91E87C, INT-L3506-BBA01E415D, INT-L3506-BDEAF77BFF, INT-L3506-FA1143062A, INT-L3507-4B0B65AF8E, INT-L3507-888E081732, INT-L3507-BADB4E3FE1, INT-L3507-DDAFE06671, INT-L3697-336E6FF406, INT-L3864-E08041858F, INT-L3869-B83EFBE68E, INT-L4005-35E9F28D33, INT-L4006-DBD603F8D3, INT-L4007-B274AEEC54, INT-L4025-12DEBBD97D, INT-L4698-E1D99EDA90, INT-L4706-99303786A1, INT-L5830-F872A848BF

### 2. Frontend Feature Interaction Surfaces

- Rows: 67
- Open rows: 59
- Status: conforming=8, missing=32, partial=27
- Categories: clickable=24, drill=20, modal=14, selection=9
- Dependency layer: Depends on shell routing/filter contracts, then owns source-specific drill, modal, matrix, card, and checkbox behavior.
- Disjoint file ownership:
  - apps/web/src/main.tsx
  - apps/web/src/secure-app.tsx
  - apps/web/src/App.test.tsx
  - apps/web/src/features/v20-surfaces/\*\*
  - apps/web/src/styles/v20-features.css
  - tests/e2e/v20-feature-interactions.spec.ts
  - tests/e2e/shell.a11y.spec.ts
- Interaction IDs:
  - INT-L1042-46708F9794, INT-L1042-7ACFEDE22A, INT-L1042-E13BC14709, INT-L1065-9637A8BDFC, INT-L1079-07D4C82C25, INT-L1079-47D275EE8F, INT-L1095-3FB95F9322, INT-L1099-61FD276EA1, INT-L2409-26A3B3C140, INT-L2463-D9E9588A41, INT-L2518-D38605DD4A, INT-L2572-F4D6DFC53D, INT-L2603-7221D15EE1, INT-L2603-F490A50C07, INT-L2604-5E6E6E9941, INT-L2619-2E75A5650A, INT-L2624-34AF533FBB, INT-L2659-5DE9BCDE1D, INT-L2660-BA02E65503, INT-L2731-9986266CFB, INT-L2759-6FA1B497B1, INT-L2775-45226709E3, INT-L2788-50C96B6417, INT-L2788-66DC058713, INT-L2789-D857FED6AD, INT-L2936-FBB8660E9E, INT-L2964-E9B9A8740E, INT-L2966-56043EED0E, INT-L3005-12F1B10559, INT-L3025-78023BA5CA, INT-L3027-FB44286DFB, INT-L3028-D4BD81CA55, INT-L3041-873DF70BC6, INT-L3042-F42ACB7195, INT-L3045-F9F299513F, INT-L3115-DC3B453268, INT-L3121-8883EEE709, INT-L3148-95EAC24FA1, INT-L3371-2CEB3380CF, INT-L3372-C1E32B7560, INT-L3634-7A8A08AF8F, INT-L4012-42890D7C00, INT-L4037-B380D8D985, INT-L4094-DE2F62809A, INT-L4096-EC21B249D0, INT-L4107-44D35C10C7, INT-L4110-CE37F0FDBC, INT-L4287-39B96E176D, INT-L4517-075AF7BE11, INT-L4535-00BB81DB94, INT-L4605-35D6349E49, INT-L4663-08A6CA83A3, INT-L4668-FFE0E6A17F, INT-L4675-BCDCCD3310, INT-L4744-6FFB3C3AE5, INT-L5141-8CA2CDCAF5, INT-L5142-CBB4D4A84C, INT-L5217-49574C0C01, INT-L5298-B21C8A43BF, INT-L5304-6305F46B31, INT-L5654-315C2929E5, INT-L5682-E89236EF1F, INT-L5723-9A41000F1F, INT-L5782-E8F7609EEC, INT-L6029-62CB75FF24, INT-L6045-A48CFFA803, INT-L6067-D221FC43A8

### 3. Governed Configuration And Report Builder Surfaces

- Rows: 27
- Open rows: 24
- Status: conforming=3, missing=10, partial=14
- Categories: selectable=11, settings=6, typable=10
- Dependency layer: Depends on shell route completion. This partition owns non-blocked settings/selectable/typable surfaces only; blocked prototype saves/emails/exports remain excluded.
- Disjoint file ownership:
  - packages/contracts/src/configuration.ts
  - apps/api/src/configuration-routes.ts
  - apps/web/src/features/configuration/\*\*
  - apps/web/src/features/report-builder/\*\*
  - apps/api/test/configuration-routes.test.ts
  - apps/web/src/features/configuration/configuration.test.tsx
- Interaction IDs:
  - INT-L1054-5F1CE9BB28, INT-L2296-934A203E78, INT-L2776-E1C6BB69A2, INT-L2782-92D495D563, INT-L2782-F137F18DA0, INT-L3161-002B02CAA3, INT-L4004-078EEABC07, INT-L4022-B7F919F610, INT-L4023-0E9AEA0018, INT-L4024-221B9F5FB5, INT-L4284-39FCC6990B, INT-L4285-86415CDD93, INT-L4286-05CB939A94, INT-L4321-69BA54F8FB, INT-L4322-13E4A936AF, INT-L4360-B6DD7C7202, INT-L4369-7A36C50C01, INT-L4370-FDC684B3B8, INT-L4375-F7C90729BA, INT-L4376-2A0D5400A6, INT-L4377-FB23E4BDBD, INT-L4378-F8D8ECD442, INT-L4399-E2C76F0CDB, INT-L4404-8BD2784306, INT-L4404-DF63D55ACD, INT-L5319-EE7EEA7C96, INT-L5320-B626C041DF

### 4. Help, Focus, And Keyboard Semantics

- Reviewed rows: 15
- Open rows: 9
- Reviewed status: conforming=6, missing=9
- Categories: hover_focus=14, keyboard=1
- Dependency layer: Depends on modal and feature surfaces so focus help and Escape behavior bind to real controls rather than placeholders.
- Disjoint file ownership:
  - apps/web/src/features/help-tooltips/\*\*
  - apps/web/src/features/keyboard-shortcuts/\*\*
  - apps/web/src/styles/v20-help.css
  - tests/e2e/v20-help-keyboard.spec.ts
  - tests/e2e/shell.a11y.spec.ts
- Interaction IDs:
  - INT-L2516-B15BEDD18F, INT-L2597-065141D49D, INT-L2598-59DFA5ABE7, INT-L2600-21D95720E5, INT-L3029-E2B77B5D92, INT-L3029-EEABE63AC7, INT-L3101-74B46F9C77, INT-L3116-E2F30357C5, INT-L3117-1EF0760FC5, INT-L3118-41AF7FA1E8, INT-L3122-AB5FC36AD9, INT-L3123-E29C3AE143, INT-L3498-4BF4A11DD9, INT-L3635-B1AE5E4758, INT-L3636-9E26090E8C

### 5. Governed Secure Replacements

- Missing rows: 41
- Status: missing=41
- Categories: action=27, export=9, settings=5
- Dependency layer: Server-side authorization, effective-dated configuration, audit, and idempotency land before any browser control is enabled. Approved export datasets/templates and action recipients/providers remain explicit external inputs.
- Disjoint file ownership:
  - packages/contracts/src/governance.ts
  - packages/governance/\*\*
  - apps/api/src/governance-routes.ts
  - apps/api/test/governance-routes.test.ts
  - apps/web/src/features/governance/\*\*
  - tests/e2e/governed-actions.spec.ts
- Interaction IDs:
  - INT-L2309-7CD8963067, INT-L2522-4D5F9F4218, INT-L2540-699D21256E, INT-L2547-9C6DD610EB, INT-L2548-3079B4C393, INT-L2549-136F81E4A1, INT-L2673-7D2EE85195, INT-L2701-153BE8E367, INT-L2704-FDACE10E96, INT-L2777-8CB0C8825D, INT-L2782-2C6DBE775A, INT-L2796-A6F698BFD8, INT-L2797-22EE25AD16, INT-L2798-FA3714498C, INT-L3033-28E720CC2E, INT-L3051-5E4CF38A6A, INT-L3052-6FCEFEB48E, INT-L3052-7A28C30401, INT-L3053-DBCAD55B0E, INT-L3304-5BB39C115B, INT-L3369-3DD00C3C70, INT-L3370-9CC6A955DA, INT-L3435-614937D321, INT-L3753-C44467CE1D, INT-L3832-BFA73BD28D, INT-L3870-B790BD97F7, INT-L4008-249E64758C, INT-L4029-3B0B927D3B, INT-L4029-6CDB8A6499, INT-L4029-8106991E6D, INT-L4048-AE5B29A7B2, INT-L4288-ACB64F5CAE, INT-L4323-76E3578303, INT-L4364-8FD2708101, INT-L4380-36A638BD95, INT-L4385-623B38616A, INT-L4390-3A82B1F08F, INT-L4572-D60C41391C, INT-L4681-758BD2D93E, INT-L4707-BD139C91AA, INT-L5321-7391983EE8
