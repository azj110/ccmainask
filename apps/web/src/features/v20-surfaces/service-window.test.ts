import { expect, it } from "vitest";
import { createDefaultShellState } from "../../shell/url-state.js";
import {
  readServiceWindow,
  readServiceWindowHistory,
  resolveServiceWindowScope,
  writeServiceWindow,
} from "./service-window.js";

const state = createDefaultShellState(new Date("2026-08-27T00:00:00+05:30"));
const authorized = {
  orgId: "aster-india",
  clusterId: "south",
  unitId: "HITECH",
};

it("uses only the exact selected authorized unit for a service window", () => {
  expect(resolveServiceWindowScope(state, "aster-india", [authorized])).toEqual(
    authorized,
  );
  expect(
    resolveServiceWindowScope(state, "other-org", [authorized]),
  ).toBeNull();
  expect(
    resolveServiceWindowScope(
      { ...state, unit: null, scopeLevel: "cluster" },
      "aster-india",
      [authorized],
    ),
  ).toBeNull();
  expect(
    resolveServiceWindowScope(state, "aster-india", [authorized, authorized]),
  ).toBeNull();
});

it("rejects malformed request boundaries before a credentialed fetch", async () => {
  let calls = 0;
  const request: typeof fetch = async () => {
    calls++;
    throw new Error("invalid request reached fetch");
  };
  for (const scope of [
    { ...authorized, unitId: "" },
    null as unknown as typeof authorized,
    ...(["orgId", "clusterId", "unitId"] as const).map((key) => ({
      ...authorized,
      [key]: ` ${authorized[key]} `,
    })),
  ]) {
    await expect(readServiceWindow(scope, request)).resolves.toEqual({
      status: "unavailable",
    });
    await expect(writeServiceWindow(scope, 14, 2, request)).resolves.toEqual({
      status: "unavailable",
    });
    await expect(readServiceWindowHistory(scope, request)).resolves.toEqual({
      status: "unavailable",
    });
  }
  for (const [days, version, restore] of [
    [0, 2, undefined],
    [1.5, 2, undefined],
    [Number.MAX_SAFE_INTEGER + 1, 2, undefined],
    [14, -1, undefined],
    [14, 1.5, undefined],
    [14, Number.MAX_SAFE_INTEGER, undefined],
    [14, 2, 0],
    [14, 2, 1.5],
    [14, 2, 2],
    [14, 2, Number.MAX_SAFE_INTEGER + 1],
  ] as const) {
    await expect(
      writeServiceWindow(
        authorized,
        days,
        version,
        request,
        undefined,
        restore,
      ),
    ).resolves.toEqual({ status: "unavailable" });
  }
  for (const cursor of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(
      readServiceWindowHistory(authorized, request, cursor),
    ).resolves.toEqual({ status: "unavailable" });
  }
  expect(calls).toBe(0);
});

it("loads an approved service window only from the authenticated exact-scope API", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const request: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return Response.json({
      scope: authorized,
      days: 7,
      version: 0,
      source: "default",
    });
  };
  await expect(readServiceWindow(authorized, request)).resolves.toEqual({
    status: "ok",
    value: { days: 7, version: 0, source: "default" },
  });
  expect(calls).toHaveLength(1);
  const url = new URL(calls[0]!.url, "http://localhost");
  expect(url.pathname).toBe("/api/v1/settings/service-window/HITECH");
  expect(url.searchParams.get("orgId")).toBe("aster-india");
  expect(url.searchParams.get("clusterId")).toBe("south");
  expect(calls[0]!.init).toMatchObject({
    method: "GET",
    credentials: "include",
  });
});

it("continues to read legacy approved windows over 30 days", async () => {
  const request: typeof fetch = async () =>
    Response.json({
      scope: authorized,
      days: 31,
      version: 1,
      source: "configured",
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    });
  await expect(readServiceWindow(authorized, request)).resolves.toMatchObject({
    status: "ok",
    value: { days: 31, version: 1 },
  });
});

it("submits only the days and expected version with the existing CSRF boundary", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const responseValue = {
    scope: authorized,
    days: 14,
    version: 3,
    source: "configured",
    approvedByUserId: "admin-1",
    approvedAt: "2026-10-14T00:00:00.000Z",
  };
  const request: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return Response.json(responseValue);
  };
  await expect(writeServiceWindow(authorized, 14, 2, request)).resolves.toEqual(
    {
      status: "ok",
      value: {
        days: 14,
        version: 3,
        source: "configured",
        approvedByUserId: "admin-1",
        approvedAt: "2026-10-14T00:00:00.000Z",
      },
    },
  );
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).toContain("/api/v1/settings/service-window/HITECH?");
  expect(calls[0]!.init).toMatchObject({
    method: "PUT",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "x-aster-csrf": "governed-mutation",
    },
  });
  expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
    days: 14,
    expectedVersion: 2,
  });
});

it("submits a restore source version only for an explicit restore", async () => {
  const bodies: unknown[] = [];
  const request: typeof fetch = async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({
      scope: authorized,
      days: 14,
      version: 3,
      source: "configured",
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    });
  };
  await expect(
    writeServiceWindow(authorized, 14, 2, request, undefined, 1),
  ).resolves.toMatchObject({ status: "ok" });
  expect(bodies).toEqual([
    { days: 14, expectedVersion: 2, restoreFromVersion: 1 },
  ]);
});

it("never treats a different unit or malformed response as the configured window", async () => {
  const wrongUnit: typeof fetch = async () =>
    Response.json({
      scope: { ...authorized, unitId: "OTHER" },
      days: 7,
      version: 0,
      source: "default",
    });
  await expect(readServiceWindow(authorized, wrongUnit)).resolves.toEqual({
    status: "unavailable",
  });
  const malformed: typeof fetch = async () =>
    Response.json({
      scope: authorized,
      days: 0,
      version: 1,
      source: "configured",
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    });
  await expect(readServiceWindow(authorized, malformed)).resolves.toEqual({
    status: "unavailable",
  });
});

it("rejects noncanonical response scopes for read, save, and history", async () => {
  for (const key of ["orgId", "clusterId", "unitId"] as const) {
    const scope = { ...authorized, [key]: ` ${authorized[key]} ` };
    const request: typeof fetch = async (input, init) =>
      Response.json(
        String(input).includes("/history")
          ? { scope, entries: [], nextBeforeVersion: null }
          : {
              scope,
              days: 14,
              version: init?.method === "PUT" ? 3 : 2,
              source: "configured",
              approvedByUserId: "admin-1",
              approvedAt: "2026-10-14T00:00:00.000Z",
            },
      );
    await expect(readServiceWindow(authorized, request)).resolves.toEqual({
      status: "unavailable",
    });
    await expect(
      writeServiceWindow(authorized, 14, 2, request),
    ).resolves.toEqual({
      status: "unavailable",
    });
    await expect(
      readServiceWindowHistory(authorized, request),
    ).resolves.toEqual({ status: "unavailable" });
  }
});

it.each([
  [
    "different days",
    {
      days: 13,
      version: 3,
      source: "configured",
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    },
  ],
  [
    "unchanged version",
    {
      days: 14,
      version: 2,
      source: "configured",
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    },
  ],
  ["default source", { days: 14, version: 0, source: "default" }],
])("does not confirm a 200 save response with %s", async (_label, value) => {
  const request: typeof fetch = async () =>
    Response.json({ scope: authorized, ...value });
  await expect(writeServiceWindow(authorized, 14, 2, request)).resolves.toEqual(
    { status: "unavailable" },
  );
});

it("reads only a validated audit page for the selected unit and cursor", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const entry = {
    previousVersion: 1,
    version: 2,
    days: 14,
    actorUserId: "admin-1",
    approvedByUserId: "admin-1",
    approvedAt: "2026-10-14T00:00:00.000Z",
  };
  const request: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return Response.json({
      scope: authorized,
      entries: [entry],
      nextBeforeVersion: 2,
    });
  };
  await expect(
    readServiceWindowHistory(authorized, request, 3),
  ).resolves.toEqual({
    status: "ok",
    page: { entries: [entry], nextBeforeVersion: 2 },
  });
  const url = new URL(calls[0]!.url, "http://localhost");
  expect(url.pathname).toBe("/api/v1/settings/service-window/HITECH/history/3");
  expect(url.searchParams.get("orgId")).toBe("aster-india");
  expect(url.searchParams.get("clusterId")).toBe("south");
  expect(calls[0]!.init).toMatchObject({
    method: "GET",
    credentials: "include",
  });
});

it("retains validated restore provenance in the audit page", async () => {
  const entry = {
    previousVersion: 2,
    version: 3,
    days: 14,
    actorUserId: "admin-1",
    approvedByUserId: "admin-1",
    approvedAt: "2026-10-14T00:00:00.000Z",
    restoredFromVersion: 1,
  };
  const request: typeof fetch = async () =>
    Response.json({
      scope: authorized,
      entries: [entry],
      nextBeforeVersion: null,
    });
  await expect(readServiceWindowHistory(authorized, request)).resolves.toEqual({
    status: "ok",
    page: { entries: [entry], nextBeforeVersion: null },
  });
});

it("does not display cross-unit or malformed audit history", async () => {
  const goodEntry = {
    previousVersion: 0,
    version: 1,
    days: 14,
    actorUserId: "admin-1",
    approvedByUserId: "admin-1",
    approvedAt: "2026-10-14T00:00:00.000Z",
  };
  for (const payload of [
    {
      scope: { ...authorized, unitId: "OTHER" },
      entries: [goodEntry],
      nextBeforeVersion: null,
    },
    {
      scope: authorized,
      entries: [{ ...goodEntry, approvedByUserId: "other-admin" }],
      nextBeforeVersion: null,
    },
    { scope: authorized, entries: [goodEntry], nextBeforeVersion: 2 },
    {
      scope: authorized,
      entries: [{ ...goodEntry, restoredFromVersion: 1 }],
      nextBeforeVersion: null,
    },
  ]) {
    const request: typeof fetch = async () => Response.json(payload);
    await expect(
      readServiceWindowHistory(authorized, request),
    ).resolves.toEqual({ status: "unavailable" });
  }
  const expired: typeof fetch = async () =>
    Response.json({ error: "unauthenticated" }, { status: 401 });
  await expect(readServiceWindowHistory(authorized, expired)).resolves.toEqual({
    status: "unauthenticated",
  });
});
