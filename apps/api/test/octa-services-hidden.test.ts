import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// Owner decision 2026-12-05: the first client release publishes admission conversion and compliance
// only; every service stays hidden until SERVICES_RELEASED is turned on.
const app = readFileSync(
  new URL("../../web/public/octa/octa-app.js", import.meta.url),
  "utf8",
);
it("hides every service unless a test forces them on", () => {
  expect(app).toContain(
    "const SERVICES_RELEASED = window.OCTA_FORCE_SERVICES === true;",
  );
  const keys = app.slice(
    app.indexOf("const SERVICE_KEYS = ["),
    app.indexOf("];", app.indexOf("const SERVICE_KEYS = [")),
  );
  for (const key of ["opp", "linac", "pet", "ct", "mri", "pharm", "lab", "usg"])
    expect(keys).toContain(`"${key}"`);
  // Cards, the Conversion tabs, the KPI matrix and the KPI table's service picker all ask.
  expect(app).toContain(".filter((k) => serviceShown(k.key))");
  expect(app).toContain(".filter(serviceShown)");
  expect(app).toContain(
    "MATRIX_KPIS_DEF = MATRIX_KPIS_DEF.filter((k) => serviceShown(k.key));",
  );
  expect(app).toContain("].filter(([k]) => serviceShown(k));");
});
