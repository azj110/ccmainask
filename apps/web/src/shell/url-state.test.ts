import { describe, expect, it } from "vitest";
import { SHELL_AUTHORITY } from "./authority.js";
import { getDatePresetRange } from "./date.js";
import type { ShellAuthority } from "./types.js";
import {
  createDefaultShellState,
  normalizeShellState,
  parseShellUrlState,
  toSearchParams,
  toUrl,
  transitionScopeLevel,
} from "./url-state.js";

const REFERENCE_NOW = new Date("2026-08-27T00:00:00+05:30");

const TEST_DOCTOR_AUTHORITY: ShellAuthority = {
  ...SHELL_AUTHORITY,
  clusters: SHELL_AUTHORITY.clusters.map((cluster) => ({
    ...cluster,
    units: cluster.units.map((unit) => ({
      ...unit,
      doctors:
        unit.id === "HITECH"
          ? [
              {
                id: "test-doctor-hitech",
                label: "Test Hitech Doctor",
                unitId: "HITECH",
              },
            ]
          : [],
    })),
  })),
};

describe("shell URL state", () => {
  it("derives the production default window from an injected local reference date", () => {
    const defaultState = createDefaultShellState(REFERENCE_NOW);

    expect(SHELL_AUTHORITY.group).toEqual({
      id: "aster-india",
      label: "Aster India",
    });
    expect(defaultState).toMatchObject({
      scopeLevel: "unit",
      cluster: "south",
      unit: "HITECH",
      doctor: null,
      period: "MTD",
      datePreset: "this-month",
      from: "2026-08-01",
      to: "2026-08-27",
    });
  });

  it("computes date preset ranges from an injected reference date without a global fake clock", () => {
    expect(getDatePresetRange("last-30-days", "2026-08-27")).toEqual({
      period: "CUSTOM",
      datePreset: "last-30-days",
      from: "2026-07-29",
      to: "2026-08-27",
    });
    expect(getDatePresetRange("this-quarter", "2026-08-27")).toEqual({
      period: "QTD",
      datePreset: "this-quarter",
      from: "2026-07-01",
      to: "2026-08-27",
    });
  });

  it("preserves supported query parameters while dropping direct comparison and basis state", () => {
    const defaultState = createDefaultShellState(REFERENCE_NOW);
    const state = parseShellUrlState(
      new URLSearchParams(
        "view=conversion&scopeLevel=doctor&cluster=south&unit=HITECH&doctor=test-doctor-hitech&period=YTD&comparison=qoq&datePreset=this-quarter&from=2026-07-01&to=2026-07-31&payor=cti&payorIds=payor-a&payorIds=payor-b&payorGroupIds=group-a&payorGroupIds=group-b&caseMix=medical&basis=op&department=surgery&filterDoctor=test-doctor-hitech&filterPayor=ehs",
      ),
      TEST_DOCTOR_AUTHORITY,
      {
        defaultState,
      },
    );

    expect(state).toMatchObject({
      view: "conversion",
      scopeLevel: "doctor",
      cluster: "south",
      unit: "HITECH",
      doctor: "test-doctor-hitech",
      period: "QTD",
      comparison: defaultState.comparison,
      datePreset: "this-quarter",
      from: "2026-07-01",
      to: "2026-07-31",
      payor: "cti",
      payorIds: ["payor-a", "payor-b"],
      payorGroupIds: ["group-a", "group-b"],
      caseMix: "medical",
      basis: defaultState.basis,
      department: "all",
      filterDoctor: null,
      filterPayor: "ehs",
    });
    expect(toUrl(state, { defaultState })).toBe(
      "/?view=conversion&scopeLevel=doctor&cluster=south&unit=HITECH&doctor=test-doctor-hitech&period=QTD&datePreset=this-quarter&from=2026-07-01&to=2026-07-31&payor=cti&payorIds=payor-a&payorIds=payor-b&payorGroupIds=group-a&payorGroupIds=group-b&caseMix=medical&filterPayor=ehs",
    );
  });

  it("drops invalid or unauthorized-looking values instead of trusting them", () => {
    const defaultState = createDefaultShellState(REFERENCE_NOW);
    const state = parseShellUrlState(
      new URLSearchParams(
        "view=hacked&scopeLevel=doctor&cluster=cluster-void&unit=patient-000123&doctor=doctor-void&period=FOREVER&comparison=sideways&datePreset=never&from=oops&to=2026-99-99&payor=<script>&caseMix=acute&basis=hack&department=unknown&serviceLine=none&filterDoctor=doctor-void&filterPayor=bad&filterLeadAge=eternal&filterChallenge=none&slmStatus=stuck",
      ),
      SHELL_AUTHORITY,
      {
        defaultState,
      },
    );

    expect(state).toEqual(defaultState);
    expect(toUrl(state, { defaultState })).toBe("/?cluster=south&unit=HITECH");
  });

  it("rejects invalid Gregorian ISO dates and removes them from the canonical URL", () => {
    const defaultState = createDefaultShellState(REFERENCE_NOW);
    const state = parseShellUrlState(
      new URLSearchParams(
        "scopeLevel=unit&cluster=south&unit=HITECH&from=2026-02-30&to=2026-99-99",
      ),
      SHELL_AUTHORITY,
      {
        defaultState,
      },
    );

    expect(state.from).toBe(defaultState.from);
    expect(state.to).toBe(defaultState.to);
    expect(toUrl(state, { defaultState })).toBe("/?cluster=south&unit=HITECH");
  });

  it("fails closed when the valid from date is after the valid to date", () => {
    const defaultState = createDefaultShellState(REFERENCE_NOW);
    const state = parseShellUrlState(
      new URLSearchParams("from=2026-08-31&to=2026-08-01"),
      SHELL_AUTHORITY,
      {
        defaultState,
      },
    );

    expect(state.from).toBe(defaultState.from);
    expect(state.to).toBe(defaultState.to);
    expect(toUrl(state, { defaultState })).toBe("/?cluster=south&unit=HITECH");
  });

  it("emits canonical search params for every supported scope level", () => {
    const defaultState = createDefaultShellState(REFERENCE_NOW);

    expect(
      toSearchParams(
        {
          ...defaultState,
          scopeLevel: "group",
          cluster: null,
          unit: null,
          doctor: null,
        },
        { defaultState },
      ).toString(),
    ).toBe("scopeLevel=group");

    expect(
      toSearchParams(
        {
          ...defaultState,
          scopeLevel: "cluster",
          cluster: "north",
          unit: null,
          doctor: null,
        },
        { defaultState },
      ).toString(),
    ).toBe("scopeLevel=cluster&cluster=north");

    expect(
      toSearchParams(
        {
          ...defaultState,
          scopeLevel: "unit",
          cluster: "north",
          unit: "DELHI",
          doctor: null,
        },
        { defaultState },
      ).toString(),
    ).toBe("cluster=north&unit=DELHI");

    expect(
      toSearchParams(
        {
          ...defaultState,
          view: "doctor",
          scopeLevel: "doctor",
          cluster: "south",
          unit: "HITECH",
          doctor: "test-doctor-hitech",
        },
        { defaultState },
      ).toString(),
    ).toBe(
      "view=doctor&scopeLevel=doctor&cluster=south&unit=HITECH&doctor=test-doctor-hitech",
    );

    expect(toSearchParams(defaultState, { defaultState }).toString()).toBe(
      "cluster=south&unit=HITECH",
    );
  });

  it("accepts the command alias but canonicalizes it back to the overview route", () => {
    const state = parseShellUrlState(
      new URLSearchParams(
        "view=command&scopeLevel=unit&cluster=south&unit=HITECH",
      ),
      SHELL_AUTHORITY,
      {
        defaultState: createDefaultShellState(REFERENCE_NOW),
      },
    );

    expect(state.view).toBe("overview");
    expect(
      toUrl(state, { defaultState: createDefaultShellState(REFERENCE_NOW) }),
    ).toBe("/?cluster=south&unit=HITECH");
  });

  it("supports reports and settings routes with shell-only placeholders", () => {
    expect(
      parseShellUrlState(new URLSearchParams("view=reports"), SHELL_AUTHORITY, {
        defaultState: createDefaultShellState(REFERENCE_NOW),
      }).view,
    ).toBe("reports");
    expect(
      parseShellUrlState(
        new URLSearchParams("view=settings"),
        SHELL_AUTHORITY,
        {
          defaultState: createDefaultShellState(REFERENCE_NOW),
        },
      ).view,
    ).toBe("settings");
  });

  it("fails safely on mixed or invalid hierarchy instead of substituting a doctor", () => {
    const defaultState = createDefaultShellState(REFERENCE_NOW);
    const mismatchedUnit = parseShellUrlState(
      new URLSearchParams(
        "scopeLevel=unit&cluster=north&unit=HITECH&doctor=foreign-doctor",
      ),
      SHELL_AUTHORITY,
      {
        defaultState,
      },
    );
    const invalidDoctor = parseShellUrlState(
      new URLSearchParams(
        "scopeLevel=doctor&cluster=south&unit=HITECH&doctor=doctor-void",
      ),
      SHELL_AUTHORITY,
      {
        defaultState,
      },
    );

    expect(mismatchedUnit).toEqual(defaultState);
    expect(invalidDoctor).toEqual(defaultState);
  });

  it("transitions scope level to doctor by selecting the current unit's first valid test doctor", () => {
    const defaultState = createDefaultShellState(REFERENCE_NOW);

    expect(
      transitionScopeLevel(defaultState, "doctor", TEST_DOCTOR_AUTHORITY),
    ).toEqual({
      scopeLevel: "doctor",
      cluster: "south",
      unit: "HITECH",
      doctor: "test-doctor-hitech",
    });
  });

  it("keeps production doctor scope unavailable until the governed doctor master exists", () => {
    const defaultState = createDefaultShellState(REFERENCE_NOW);

    expect(
      transitionScopeLevel(defaultState, "doctor", SHELL_AUTHORITY),
    ).toEqual({
      scopeLevel: "unit",
      cluster: "south",
      unit: "HITECH",
      doctor: null,
    });
  });

  it("emits a canonical search string without default noise", () => {
    const defaultState = createDefaultShellState(REFERENCE_NOW);
    const params = toSearchParams(
      {
        ...defaultState,
        view: "doctor",
        scopeLevel: "doctor",
        cluster: "south",
        unit: "HITECH",
        doctor: "test-doctor-hitech",
        payor: "non-cti",
        payorIds: ["payor-a", "payor-b"],
        payorGroupIds: ["group-a"],
      },
      { defaultState },
    );

    expect(params.toString()).toBe(
      "view=doctor&scopeLevel=doctor&cluster=south&unit=HITECH&doctor=test-doctor-hitech&payor=non-cti&payorIds=payor-a&payorIds=payor-b&payorGroupIds=group-a",
    );
  });

  it("serializes only the route filters that are valid for the active unavailable view", () => {
    const defaultState = createDefaultShellState(REFERENCE_NOW);
    const params = toSearchParams(
      {
        ...defaultState,
        view: "pipeline",
        comparison: "yoy",
        datePreset: "last-30-days",
        from: "2026-07-29",
        to: "2026-08-27",
        filterDoctor: "test-doctor-hitech",
        filterPayor: "ehs",
        filterLeadAge: "8-14-days",
        filterChallenge: "awaiting-tpa-approvals",
      },
      { defaultState },
    );

    expect(params.toString()).toBe(
      "view=pipeline&cluster=south&unit=HITECH&period=CUSTOM&datePreset=last-30-days&from=2026-07-29&filterPayor=ehs&filterLeadAge=8-14-days&filterChallenge=awaiting-tpa-approvals",
    );
  });

  it("drops stale route-only filters when they do not apply to the active route", () => {
    const defaultState = createDefaultShellState(REFERENCE_NOW);
    const normalized = normalizeShellState(
      {
        ...defaultState,
        view: "reports",
        filterPayor: "ehs",
        filterLeadAge: "8-14-days",
        filterChallenge: "not-marked",
      },
      SHELL_AUTHORITY,
      {
        defaultState,
      },
    );

    expect(normalized.filterPayor).toBe(defaultState.filterPayor);
    expect(normalized.filterLeadAge).toBe(defaultState.filterLeadAge);
    expect(normalized.filterChallenge).toBe(defaultState.filterChallenge);
  });

  it("removes legacy SLM status and invented service-line query state from the canonical URL", () => {
    const state = parseShellUrlState(
      new URLSearchParams(
        "view=slm&filterPayor=ehs&filterLeadAge=8-14-days&slmStatus=won&serviceLine=slm-alpha",
      ),
      SHELL_AUTHORITY,
      {
        defaultState: createDefaultShellState(REFERENCE_NOW),
      },
    );

    expect(
      toUrl(state, { defaultState: createDefaultShellState(REFERENCE_NOW) }),
    ).toBe("/?view=slm&cluster=south&unit=HITECH&filterPayor=ehs");
  });

  it("fails closed on page doctor filters because authoritative doctor masters are not connected", () => {
    const state = parseShellUrlState(
      new URLSearchParams(
        "view=compliance&scopeLevel=unit&cluster=south&unit=HITECH&filterDoctor=foreign-doctor",
      ),
      SHELL_AUTHORITY,
      {
        defaultState: createDefaultShellState(REFERENCE_NOW),
      },
    );

    expect(state.filterDoctor).toBeNull();
    expect(
      toUrl(state, { defaultState: createDefaultShellState(REFERENCE_NOW) }),
    ).toBe("/?view=compliance&cluster=south&unit=HITECH");
  });
});
