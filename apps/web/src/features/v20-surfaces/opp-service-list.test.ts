import { expect, it } from "vitest";
import { readOppServiceList } from "./opp-service-list.js";

const scope = { orgId: "aster-india", clusterId: "south", unitId: "HITECH" };
const configured = {
  scope,
  source: "configured",
  serviceIds: ["OPP.CONSULT", "OPP:LAB"],
  version: 2,
  approvedByUserId: "admin-1",
  approvedAt: "2026-10-14T00:00:00.000Z",
};

it("reads only the exact scoped, credentialed GET with abort support", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const controller = new AbortController();
  const request: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return Response.json(configured);
  };
  await expect(
    readOppServiceList(scope, request, controller.signal),
  ).resolves.toEqual({
    status: "ok",
    value: {
      source: "configured",
      serviceIds: ["OPP.CONSULT", "OPP:LAB"],
      version: 2,
      approvedByUserId: "admin-1",
      approvedAt: "2026-10-14T00:00:00.000Z",
    },
  });
  const url = new URL(calls[0]!.url, "http://localhost");
  expect(url.pathname).toBe("/api/v1/settings/opp-services/HITECH");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    orgId: "aster-india",
    clusterId: "south",
  });
  expect(calls[0]!.init).toMatchObject({
    method: "GET",
    credentials: "include",
    signal: controller.signal,
  });
});

it("preserves unset separately from approved empty", async () => {
  const request =
    (value: unknown): typeof fetch =>
    async () =>
      Response.json(value);
  await expect(
    readOppServiceList(scope, request({ scope, source: "unset", version: 0 })),
  ).resolves.toEqual({ status: "ok", value: { source: "unset", version: 0 } });
  await expect(
    readOppServiceList(scope, request({ ...configured, serviceIds: [] })),
  ).resolves.toMatchObject({
    status: "ok",
    value: { source: "configured", serviceIds: [] },
  });
});

it.each([
  [401, "unauthenticated"],
  [403, "forbidden"],
  [503, "unavailable"],
] as const)("fails closed for HTTP %s", async (code, status) => {
  await expect(
    readOppServiceList(scope, async () => new Response(null, { status: code })),
  ).resolves.toEqual({ status });
});

it.each([
  { ...configured, scope: { ...scope, clusterId: "north" } },
  { ...configured, serviceIds: ["OPP:LAB", "OPP:LAB"] },
  { ...configured, serviceIds: ["invalid id"] },
  { ...configured, version: 0 },
  { ...configured, approvedAt: "yesterday" },
  { scope, source: "unset", version: 0, serviceIds: [] },
  { scope, source: "configured", serviceIds: [] },
])("rejects malformed or mismatched approval %#", async (payload) => {
  await expect(
    readOppServiceList(scope, async () => Response.json(payload)),
  ).resolves.toEqual({ status: "unavailable" });
});

it("does not request an invalid scope", async () => {
  let called = false;
  await expect(
    readOppServiceList({ ...scope, unitId: "" }, async () => {
      called = true;
      throw Error("unexpected");
    }),
  ).resolves.toEqual({ status: "unavailable" });
  expect(called).toBe(false);
});
