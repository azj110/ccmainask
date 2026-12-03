// Writes docs/sql/octa-capture-keys.sql from the app's own capture-key SQL
// (apps/api/src/octa/data/capture-keys.ts), so the stored table and the app never disagree. Run after
// `npm --workspace apps/api run build`:
//   node scripts/sql/octa-capture-keys.mjs
import { writeFileSync } from "node:fs";
import { captureKeysProcedureSql } from "../../apps/api/dist/octa/data/capture-keys.js";

const out = new URL("../../docs/sql/octa-capture-keys.sql", import.meta.url);
writeFileSync(out, captureKeysProcedureSql());
console.log("wrote", out.pathname);
