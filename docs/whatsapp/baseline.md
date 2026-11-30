# Gate baseline (Wave 0)

Taken on `feature/ayush-own-uat` at 59695ff (the code live since 26 Nov 2026), 30 Nov 2026, before any WhatsApp work.

| Gate             | Result                            |
| ---------------- | --------------------------------- |
| `npx eslint .`   | PASS                              |
| `npx tsc -b`     | PASS                              |
| `npx vitest run` | 2512 passed, 3 failed (141 files) |

Failures that already exist (PRE-EXISTING; not ours to fix in WhatsApp lanes):

1. `scripts/product-truth/interaction-ledger.test.ts` › derives deterministic rows from the exact attached v20 source
2. `scripts/product-truth/interaction-ledger.test.ts` › uses stable evidence-derived ids instead of positional numbering
3. `nonclinical runtime boundary` › preflight rejects missing ALB ingress and accepts a complete ALB… — failed in the first full run and passed in the second: treat as flaky (timing under load).
