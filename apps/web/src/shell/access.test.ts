import type { Principal } from "@aster/contracts";
import { describe, expect, it } from "vitest";
import { NONCLINICAL_SHELL_AUTHORITY, SHELL_AUTHORITY } from "./authority.js";
import {
  REPORTS_SURFACE_EXPORT_IDS,
  REPORTS_SURFACE_REPORT_IDS,
  createAuthorizedShellAuthority,
  getAccessibleViews,
  normalizeShellStateForPrincipal,
} from "./access.js";
import { createDefaultShellState } from "./url-state.js";

const REFERENCE_NOW = new Date("2026-08-27T00:00:00+05:30");

function createPrincipal(overrides?: Partial<Principal>): Principal {
  return {
    userId: "user-unit",
    displayName: "Test Operator",
    roleId: "unit_operator",
    permissions: ["dashboard.read"],
    scope: {
      authorizedUnits: [
        {
          orgId: SHELL_AUTHORITY.group.id,
          clusterId: "south",
          unitId: "HITECH",
        },
      ],
      patientDetail: false,
      reportIds: [],
      exportIds: [],
      admin: false,
    },
    ...overrides,
  };
}

describe("principal-scoped shell access", () => {
  it("selects only the exact synthetic nonclinical tuple and Settings; denies mixed and clinical scope", () => {
    const authority = NONCLINICAL_SHELL_AUTHORITY;
    const admin = createPrincipal({
      permissions: ["dashboard.read", "admin.write"],
      scope: {
        ...createPrincipal().scope,
        admin: true,
        authorizedUnits: [
          { orgId: "nonclinical", clusterId: "sandbox", unitId: "unit-1" },
        ],
      },
    });
    expect(
      createAuthorizedShellAuthority(authority, admin).clusters[0]?.units.map(
        (unit) => unit.id,
      ),
    ).toEqual(["unit-1"]);
    expect(getAccessibleViews(admin, authority)).toEqual([
      "overview",
      "compliance",
      "conversion",
      "advised",
      "pipeline",
      "slm",
      "doctor",
      "settings",
    ]);
    const selected = normalizeShellStateForPrincipal(
      {
        ...createDefaultShellState(REFERENCE_NOW),
        view: "settings",
        scopeLevel: "unit",
        cluster: "sandbox",
        unit: "unit-1",
      },
      authority,
      admin,
    );
    expect([selected.view, selected.cluster, selected.unit]).toEqual([
      "settings",
      "sandbox",
      "unit-1",
    ]);
    expect(
      normalizeShellStateForPrincipal(
        { ...selected, view: "compliance" },
        authority,
        admin,
      ).view,
    ).toBe("compliance");
    for (const authorizedUnits of [
      [{ orgId: "aster-india", clusterId: "south", unitId: "HITECH" }],
      [
        ...admin.scope.authorizedUnits,
        { orgId: "aster-india", clusterId: "south", unitId: "HITECH" },
      ],
    ]) {
      expect(
        createAuthorizedShellAuthority(authority, {
          ...admin,
          scope: { ...admin.scope, authorizedUnits },
        }).clusters,
      ).toEqual([]);
    }
  });
  it("derives selectable scope metadata from authorized units only and strips synthetic doctors", () => {
    const authority = createAuthorizedShellAuthority(
      SHELL_AUTHORITY,
      createPrincipal(),
    );

    expect(authority.clusters).toEqual([
      {
        id: "south",
        label: "South Cluster",
        units: [
          {
            id: "HITECH",
            label: "Hitech City",
            clusterId: "south",
            petEnabled: false,
            doctors: [],
          },
        ],
      },
    ]);
  });

  it("fails closed for unauthorized scope tuples and hidden routes", () => {
    const defaultState = createDefaultShellState(REFERENCE_NOW);
    const principal = createPrincipal();
    const state = normalizeShellStateForPrincipal(
      {
        ...defaultState,
        view: "settings",
        scopeLevel: "doctor",
        cluster: "north",
        unit: "DELHI",
        doctor: "foreign-doctor",
      },
      SHELL_AUTHORITY,
      principal,
    );

    expect(state.view).toBe("overview");
    expect(state.scopeLevel).toBe("unit");
    expect(state.cluster).toBe("south");
    expect(state.unit).toBe("HITECH");
    expect(state.doctor).toBeNull();
  });

  it("fails closed when authorized unit tuple has the right cluster and unit under the wrong org", () => {
    const defaultState = createDefaultShellState(REFERENCE_NOW);
    const principal = createPrincipal({
      scope: {
        ...createPrincipal().scope,
        authorizedUnits: [
          {
            orgId: "foreign-org",
            clusterId: "south",
            unitId: "HITECH",
          },
        ],
      },
    });

    const authority = createAuthorizedShellAuthority(
      SHELL_AUTHORITY,
      principal,
    );
    const state = normalizeShellStateForPrincipal(
      {
        ...defaultState,
        scopeLevel: "unit",
        cluster: "south",
        unit: "HITECH",
      },
      SHELL_AUTHORITY,
      principal,
    );

    expect(authority.clusters).toEqual([]);
    expect(state.scopeLevel).toBe("group");
    expect(state.cluster).toBeNull();
    expect(state.unit).toBeNull();
    expect(state.doctor).toBeNull();
  });

  it("gates reports by both permissions and concrete represented report/export IDs", () => {
    expect(getAccessibleViews(createPrincipal())).toEqual([
      "overview",
      "compliance",
      "conversion",
      "advised",
      "pipeline",
      "slm",
      "doctor",
    ]);
    expect(
      getAccessibleViews(
        createPrincipal({
          permissions: ["dashboard.read", "report.read", "export.run"],
          scope: {
            ...createPrincipal().scope,
            reportIds: [...REPORTS_SURFACE_REPORT_IDS],
            exportIds: [...REPORTS_SURFACE_EXPORT_IDS],
          },
        }),
      ),
    ).toContain("reports");
  });

  it("hides reports and normalizes direct reports URLs when dashboard.read is missing", () => {
    const principal = createPrincipal({
      permissions: ["report.read", "export.run"],
      scope: {
        ...createPrincipal().scope,
        reportIds: [...REPORTS_SURFACE_REPORT_IDS],
        exportIds: [...REPORTS_SURFACE_EXPORT_IDS],
      },
    });

    expect(getAccessibleViews(principal)).not.toContain("reports");
    expect(
      normalizeShellStateForPrincipal(
        {
          ...createDefaultShellState(REFERENCE_NOW),
          view: "reports",
        },
        SHELL_AUTHORITY,
        principal,
      ).view,
    ).toBe("overview");
  });

  it.each([
    [
      "missing report.read",
      createPrincipal({
        permissions: ["dashboard.read", "export.run"],
        scope: {
          ...createPrincipal().scope,
          reportIds: [...REPORTS_SURFACE_REPORT_IDS],
          exportIds: [...REPORTS_SURFACE_EXPORT_IDS],
        },
      }),
    ],
    [
      "missing export.run",
      createPrincipal({
        permissions: ["dashboard.read", "report.read"],
        scope: {
          ...createPrincipal().scope,
          reportIds: [...REPORTS_SURFACE_REPORT_IDS],
          exportIds: [...REPORTS_SURFACE_EXPORT_IDS],
        },
      }),
    ],
    [
      "wrong report ID",
      createPrincipal({
        permissions: ["dashboard.read", "report.read", "export.run"],
        scope: {
          ...createPrincipal().scope,
          reportIds: ["unknown-report"],
          exportIds: [...REPORTS_SURFACE_EXPORT_IDS],
        },
      }),
    ],
    [
      "wrong export ID",
      createPrincipal({
        permissions: ["dashboard.read", "report.read", "export.run"],
        scope: {
          ...createPrincipal().scope,
          reportIds: [...REPORTS_SURFACE_REPORT_IDS],
          exportIds: ["unknown-export"],
        },
      }),
    ],
  ])("hides reports for %s", (_, principal) => {
    expect(getAccessibleViews(principal)).not.toContain("reports");
    expect(
      normalizeShellStateForPrincipal(
        {
          ...createDefaultShellState(REFERENCE_NOW),
          view: "reports",
        },
        SHELL_AUTHORITY,
        principal,
      ).view,
    ).toBe("overview");
  });

  it("gates settings by admin entitlement after report access passes", () => {
    expect(
      getAccessibleViews(
        createPrincipal({
          permissions: [
            "dashboard.read",
            "report.read",
            "export.run",
            "admin.write",
          ],
          scope: {
            ...createPrincipal().scope,
            admin: true,
            reportIds: [...REPORTS_SURFACE_REPORT_IDS],
            exportIds: [...REPORTS_SURFACE_EXPORT_IDS],
          },
        }),
      ),
    ).toContain("settings");
  });

  it("hides settings and normalizes direct settings URLs when dashboard.read is missing", () => {
    const principal = createPrincipal({
      permissions: ["admin.write"],
      scope: {
        ...createPrincipal().scope,
        admin: true,
      },
    });

    expect(getAccessibleViews(principal)).not.toContain("settings");
    expect(
      normalizeShellStateForPrincipal(
        {
          ...createDefaultShellState(REFERENCE_NOW),
          view: "settings",
        },
        SHELL_AUTHORITY,
        principal,
      ).view,
    ).toBe("overview");
  });
});
