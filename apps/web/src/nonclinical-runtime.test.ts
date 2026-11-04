import { describe, expect, it, vi } from "vitest";
import { createAppRuntime } from "./secure-app.js";
import { NONCLINICAL_SHELL_AUTHORITY } from "./shell/authority.js";

const scope = { orgId: "nonclinical", clusterId: "sandbox", unitId: "unit-1" };
const principal = {
  userId: "synthetic-admin",
  displayName: "Synthetic Admin",
  roleId: "nonclinical-admin",
  permissions: ["dashboard.read", "admin.write"],
  scope: {
    authorizedUnits: [scope],
    patientDetail: false,
    phiExport: false,
    reportIds: [],
    exportIds: [],
    actionIds: [],
    admin: true,
  },
};

describe("nonclinical session envelope", () => {
  it.each([
    ["exact synthetic principal", principal, "authenticated"],
    [
      "mixed scope",
      {
        ...principal,
        scope: {
          ...principal.scope,
          authorizedUnits: [
            scope,
            { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
          ],
        },
      },
      "unauthenticated",
    ],
    [
      "clinical role",
      { ...principal, roleId: "clinical-admin" },
      "unauthenticated",
    ],
    [
      "patient entitlement",
      { ...principal, scope: { ...principal.scope, patientDetail: true } },
      "unauthenticated",
    ],
    [
      "admin role mismatch",
      { ...principal, scope: { ...principal.scope, admin: false } },
      "unauthenticated",
    ],
  ])("%s", async (_label, value, expected) => {
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ principal: value }), { status: 200 }),
    );
    const runtime = createAppRuntime({
      authority: NONCLINICAL_SHELL_AUTHORITY,
      fetch,
    });
    await runtime.bootstrapSession();
    expect(runtime.getSnapshot().auth.status).toBe(expected);
    expect(fetch).toHaveBeenCalledWith("/auth/session", {
      method: "GET",
      credentials: "include",
    });
  });
});
