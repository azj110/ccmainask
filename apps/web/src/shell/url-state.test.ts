import { describe, expect, it } from "vitest";
import { SHELL_AUTHORITY } from "./authority.js";
import {
  DEFAULT_SHELL_STATE,
  parseShellUrlState,
  toUrl,
  toSearchParams,
  transitionScopeLevel,
} from "./url-state.js";

describe("shell URL state", () => {
  it("defaults to the governed HITECH unit authority path", () => {
    expect(SHELL_AUTHORITY.group).toEqual({
      id: "aster-india",
      label: "Aster India",
    });
    expect(DEFAULT_SHELL_STATE).toMatchObject({
      scopeLevel: "unit",
      cluster: "south",
      unit: "HITECH",
      doctor: null,
    });
  });

  it("preserves supported query parameters when they are authorized", () => {
    const state = parseShellUrlState(
      new URLSearchParams(
        "view=compliance&scopeLevel=doctor&cluster=south&unit=HITECH&doctor=doctor-hitech-01&period=YTD&from=2026-07-01&to=2026-07-31&payor=cti&payorIds=payor-a&payorIds=payor-b&payorGroupIds=group-a&payorGroupIds=group-b&caseMix=medical&basis=op&department=surgery&serviceLine=slm-alpha",
      ),
      SHELL_AUTHORITY,
    );

    expect(state).toMatchObject({
      view: "compliance",
      scopeLevel: "doctor",
      cluster: "south",
      unit: "HITECH",
      doctor: "doctor-hitech-01",
      period: "YTD",
      from: "2026-07-01",
      to: "2026-07-31",
      payor: "cti",
      payorIds: ["payor-a", "payor-b"],
      payorGroupIds: ["group-a", "group-b"],
      caseMix: "medical",
      basis: "op",
      department: "surgery",
      serviceLine: "slm-alpha",
    });
  });

  it("drops invalid or unauthorized-looking values instead of trusting them", () => {
    const state = parseShellUrlState(
      new URLSearchParams(
        "view=hacked&scopeLevel=doctor&cluster=cluster-void&unit=patient-000123&doctor=doctor-void&period=FOREVER&from=oops&to=2026-99-99&payor=<script>&caseMix=acute&basis=hack&department=unknown&serviceLine=none",
      ),
      SHELL_AUTHORITY,
    );

    expect(state).toEqual(DEFAULT_SHELL_STATE);
  });

  it("rejects invalid Gregorian ISO dates and removes them from the canonical URL", () => {
    const state = parseShellUrlState(
      new URLSearchParams(
        "scopeLevel=unit&cluster=south&unit=HITECH&from=2026-02-30&to=2026-99-99",
      ),
      SHELL_AUTHORITY,
    );

    expect(state.from).toBe(DEFAULT_SHELL_STATE.from);
    expect(state.to).toBe(DEFAULT_SHELL_STATE.to);
    expect(toUrl(state)).toBe("/?cluster=south&unit=HITECH");
  });

  it("fails closed when the valid from date is after the valid to date", () => {
    const state = parseShellUrlState(
      new URLSearchParams("from=2026-07-31&to=2026-07-01"),
      SHELL_AUTHORITY,
    );

    expect(state.from).toBe(DEFAULT_SHELL_STATE.from);
    expect(state.to).toBe(DEFAULT_SHELL_STATE.to);
    expect(toUrl(state)).toBe("/?cluster=south&unit=HITECH");
  });

  it("emits canonical search params for every supported scope level", () => {
    expect(
      toSearchParams({
        ...DEFAULT_SHELL_STATE,
        scopeLevel: "group",
        cluster: null,
        unit: null,
        doctor: null,
      }).toString(),
    ).toBe("scopeLevel=group");

    expect(
      toSearchParams({
        ...DEFAULT_SHELL_STATE,
        scopeLevel: "cluster",
        cluster: "north",
        unit: null,
        doctor: null,
      }).toString(),
    ).toBe("scopeLevel=cluster&cluster=north");

    expect(
      toSearchParams({
        ...DEFAULT_SHELL_STATE,
        scopeLevel: "unit",
        cluster: "north",
        unit: "DELHI",
        doctor: null,
      }).toString(),
    ).toBe("cluster=north&unit=DELHI");

    expect(
      toSearchParams({
        ...DEFAULT_SHELL_STATE,
        view: "doctor",
        scopeLevel: "doctor",
        cluster: "south",
        unit: "HITECH",
        doctor: "doctor-hitech-01",
      }).toString(),
    ).toBe(
      "view=doctor&scopeLevel=doctor&cluster=south&unit=HITECH&doctor=doctor-hitech-01",
    );

    expect(toSearchParams(DEFAULT_SHELL_STATE).toString()).toBe(
      "cluster=south&unit=HITECH",
    );
  });

  it("fails safely on mixed or invalid hierarchy instead of substituting a doctor", () => {
    const mismatchedUnit = parseShellUrlState(
      new URLSearchParams(
        "scopeLevel=unit&cluster=north&unit=HITECH&doctor=doctor-hitech-01",
      ),
      SHELL_AUTHORITY,
    );
    const invalidDoctor = parseShellUrlState(
      new URLSearchParams(
        "scopeLevel=doctor&cluster=south&unit=HITECH&doctor=doctor-void",
      ),
      SHELL_AUTHORITY,
    );

    expect(mismatchedUnit).toEqual(DEFAULT_SHELL_STATE);
    expect(invalidDoctor).toEqual(DEFAULT_SHELL_STATE);
  });

  it("transitions scope level to doctor by selecting the current unit's first valid doctor", () => {
    expect(
      transitionScopeLevel(DEFAULT_SHELL_STATE, "doctor", SHELL_AUTHORITY),
    ).toEqual({
      scopeLevel: "doctor",
      cluster: "south",
      unit: "HITECH",
      doctor: "doctor-hitech-01",
    });
  });

  it("emits a canonical search string without default noise", () => {
    const params = toSearchParams({
      ...DEFAULT_SHELL_STATE,
      view: "doctor",
      scopeLevel: "doctor",
      cluster: "south",
      unit: "HITECH",
      doctor: "doctor-hitech-01",
      payor: "non-cti",
      payorIds: ["payor-a", "payor-b"],
      payorGroupIds: ["group-a"],
    });

    expect(params.toString()).toBe(
      "view=doctor&scopeLevel=doctor&cluster=south&unit=HITECH&doctor=doctor-hitech-01&payor=non-cti&payorIds=payor-a&payorIds=payor-b&payorGroupIds=group-a",
    );
  });
});
