import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { createDefaultShellState } from "../../shell/url-state.js";
import { SettingsSurface, settingsScopeKey } from "./routes/SettingsSurface.js";
import {
  readPetCapability,
  readPetCapabilityHistory,
  writePetCapability,
} from "./pet-capability.js";

const scope = { orgId: "aster-india", clusterId: "south", unitId: "HITECH" };
it("renders a separately governed PET approval editor only with an exact unit", () => {
  const state = createDefaultShellState(new Date("2026-08-27T00:00:00+05:30"));
  const selected = renderToStaticMarkup(
    createElement(SettingsSurface, { state, serviceWindowScope: scope }),
  );
  expect(selected).toContain('aria-label="PET capability"');
  expect(selected).toContain('name="pet-setting"');
  expect(selected).toContain('aria-label="PET change log"');
  expect(selected).toContain("Loading PET approval");
  expect(selected).toContain('disabled=""');
  const absent = renderToStaticMarkup(
    createElement(SettingsSurface, { state, serviceWindowScope: null }),
  );
  expect(absent).not.toContain('aria-label="PET capability"');
});

const approved = {
  scope,
  source: "configured",
  enabled: false,
  version: 2,
  approvedByUserId: "admin-1",
  approvedAt: "2026-10-14T00:00:00.000Z",
};

it("reads unset separately from an approved disabled value for the exact unit", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const request: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return Response.json({ scope, source: "unset", version: 0 });
  };
  await expect(readPetCapability(scope, request)).resolves.toEqual({
    status: "ok",
    value: { source: "unset", version: 0 },
  });
  const url = new URL(calls[0]!.url, "http://localhost");
  expect(url.pathname).toBe("/api/v1/settings/pet-capability/HITECH");
  expect(url.searchParams.get("orgId")).toBe(scope.orgId);
  expect(url.searchParams.get("clusterId")).toBe(scope.clusterId);
  expect(calls[0]!.init).toMatchObject({
    method: "GET",
    credentials: "include",
  });
  await expect(
    readPetCapability(scope, async () => Response.json(approved)),
  ).resolves.toEqual({
    status: "ok",
    value: {
      source: "configured",
      enabled: false,
      version: 2,
      approvedByUserId: "admin-1",
      approvedAt: approved.approvedAt,
    },
  });
});

it("rejects a different scope, extra fields and malformed approval metadata", async () => {
  for (const payload of [
    { ...approved, scope: { ...scope, unitId: "OTHER" } },
    { scope, source: "unset", version: 0, enabled: false },
    { ...approved, approvedAt: "bad-date" },
  ]) {
    await expect(
      readPetCapability(scope, async () => Response.json(payload)),
    ).resolves.toEqual({ status: "unavailable" });
  }
});

it("writes an explicit value at its exact version with CSRF and confirms only its next version", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const request: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return Response.json({ ...approved, enabled: true, version: 3 });
  };
  await expect(writePetCapability(scope, true, 2, request)).resolves.toEqual({
    status: "ok",
    value: {
      source: "configured",
      enabled: true,
      version: 3,
      approvedByUserId: "admin-1",
      approvedAt: approved.approvedAt,
    },
  });
  expect(calls[0]!.init).toMatchObject({
    method: "PUT",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "x-aster-csrf": "governed-mutation",
    },
  });
  expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
    enabled: true,
    expectedVersion: 2,
  });
});

it("fails closed on mismatched acknowledgement and reported HTTP failures", async () => {
  for (const payload of [
    approved,
    { ...approved, enabled: true },
    {
      ...approved,
      enabled: true,
      version: 3,
      scope: { ...scope, unitId: "OTHER" },
    },
    { ...approved, enabled: true, version: 3, approvedByUserId: "" },
  ]) {
    await expect(
      writePetCapability(scope, true, 2, async () => Response.json(payload)),
    ).resolves.toEqual({ status: "unavailable" });
  }
  for (const [code, status] of [
    [401, "unauthenticated"],
    [403, "forbidden"],
    [409, "conflict"],
    [429, "rate_limited"],
    [503, "unavailable"],
  ] as const) {
    const request: typeof fetch = async () =>
      new Response(null, { status: code });
    await expect(writePetCapability(scope, false, 0, request)).resolves.toEqual(
      { status },
    );
    await expect(readPetCapability(scope, request)).resolves.toEqual({
      status:
        code === 401
          ? "unauthenticated"
          : code === 403
            ? "forbidden"
            : "unavailable",
    });
  }
});

it("does not send malformed scopes or invalid versions", async () => {
  const request: typeof fetch = async () => {
    throw Error("must not send");
  };
  await expect(
    writePetCapability(scope, true, Number.MAX_SAFE_INTEGER, request),
  ).resolves.toEqual({ status: "unavailable" });
  await expect(
    readPetCapability({ ...scope, unitId: "" }, request),
  ).resolves.toEqual({ status: "unavailable" });
});

it("keeps distinct valid colon-containing scope tuples from sharing a React key", () => {
  const left = { orgId: "a:b", clusterId: "c", unitId: "d" };
  const right = { orgId: "a", clusterId: "b:c", unitId: "d" };
  expect(settingsScopeKey(left)).not.toBe(settingsScopeKey(right));
});

const history = {
  scope,
  entries: [
    {
      previousVersion: 2,
      version: 3,
      enabled: true,
      actorUserId: "admin-1",
      approvedByUserId: "admin-1",
      approvedAt: approved.approvedAt,
    },
    {
      previousVersion: 1,
      version: 2,
      enabled: false,
      actorUserId: "admin-2",
      approvedByUserId: "admin-2",
      approvedAt: approved.approvedAt,
    },
  ],
  nextBeforeVersion: 2,
};

it("reads only exact-scope bounded PET history with exclusive cursor and credentials", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const request: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return Response.json({
      ...history,
      entries: [history.entries[1]],
      nextBeforeVersion: null,
    });
  };
  await expect(readPetCapabilityHistory(scope, request, 3)).resolves.toEqual({
    status: "ok",
    page: { entries: [history.entries[1]], nextBeforeVersion: null },
  });
  const url = new URL(calls[0]!.url, "http://localhost");
  expect(url.pathname).toBe("/api/v1/settings/pet-capability/HITECH/history/3");
  expect([...url.searchParams.entries()]).toEqual([
    ["orgId", scope.orgId],
    ["clusterId", scope.clusterId],
  ]);
  expect(calls[0]!.init).toMatchObject({
    method: "GET",
    credentials: "include",
  });
  const controller = new AbortController();
  await readPetCapabilityHistory(scope, request, undefined, controller.signal);
  expect(calls[1]!.init?.signal).toBe(controller.signal);
});

it("rejects malformed, stale, contradictory, oversized, and unscoped PET history", async () => {
  for (const payload of [
    { ...history, scope: { ...scope, clusterId: "other" } },
    { ...history, entries: [history.entries[0], history.entries[0]] },
    { ...history, entries: [{ ...history.entries[0], actorUserId: "other" }] },
    { ...history, entries: Array(21).fill(history.entries[0]) },
    { ...history, nextBeforeVersion: 1 },
    {
      ...history,
      entries: [{ ...history.entries[1], version: 1, previousVersion: 0 }],
      nextBeforeVersion: null,
    },
  ]) {
    await expect(
      readPetCapabilityHistory(scope, async () => Response.json(payload), 3),
    ).resolves.toEqual({ status: "unavailable" });
  }
  const forbiddenRequest: typeof fetch = async () => {
    throw Error("must not fetch");
  };
  await expect(
    readPetCapabilityHistory({ ...scope, unitId: "" }, forbiddenRequest),
  ).resolves.toEqual({ status: "unavailable" });
  await expect(
    readPetCapabilityHistory(scope, forbiddenRequest, 0),
  ).resolves.toEqual({ status: "unavailable" });
  for (const [code, status] of [
    [401, "unauthenticated"],
    [403, "forbidden"],
    [503, "unavailable"],
  ] as const) {
    await expect(
      readPetCapabilityHistory(
        scope,
        async () => new Response(null, { status: code }),
      ),
    ).resolves.toEqual({ status });
  }
});
