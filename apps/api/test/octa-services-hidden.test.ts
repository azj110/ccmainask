import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// Owner decision 2026-12-05: the first client release publishes admission conversion and compliance
// only. Every service keeps its card and tab, which read "Available in the next release".
const app = readFileSync(
  new URL("../../web/public/octa/octa-app.js", import.meta.url),
  "utf8",
);
const runtime = readFileSync(
  new URL("../../web/public/octa/runtime.js", import.meta.url),
  "utf8",
);
it("keeps every service's card and tab, saying it comes in the next release", () => {
  expect(app).toContain(
    "const SERVICES_RELEASED = window.OCTA_FORCE_SERVICES === true;",
  );
  expect(app).toContain(
    'const NEXT_RELEASE = "Available in the next release";',
  );
  const keys = app.slice(
    app.indexOf("const SERVICE_KEYS = ["),
    app.indexOf("];", app.indexOf("const SERVICE_KEYS = [")),
  );
  for (const key of ["opp", "linac", "pet", "ct", "mri", "pharm", "lab", "usg"])
    expect(keys).toContain(`"${key}"`);
  // Cards stay, with words for a figure; a service tab says the same.
  expect(app).toContain(
    ".map((k) => (serviceShown(k.key) ? k : nextReleaseCard(k)))",
  );
  expect(app).toContain("if (s && !serviceShown(svc))");
  expect(runtime).toContain('const later = "Available in the next release";');
});
