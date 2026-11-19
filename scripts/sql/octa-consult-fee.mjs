// Writes docs/sql/octa-consult-fee.sql from the app's own fee SQL (apps/api/src/octa/data/drill.ts),
// so the stored table and the app never disagree. Run after `npm --workspace apps/api run build`:
//   node scripts/sql/octa-consult-fee.mjs
import { writeFileSync } from "node:fs";
import { consultFeeProcedureSql } from "../../apps/api/dist/octa/data/drill.js";

const out = new URL("../../docs/sql/octa-consult-fee.sql", import.meta.url);
writeFileSync(out, consultFeeProcedureSql());
console.log("wrote", out.pathname);
