import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConversionSurface } from "./routes/ConversionSurface.js";
import { expect, it } from "vitest";
import { createDefaultShellState } from "../../shell/url-state.js";
import {
  resolveConversionSavedViewScope,
  listConversionSavedViews,
  writeConversionSavedView,
  readConversionSavedViewShares,
  writeConversionSavedViewShares,
  listConversionSharedViews,
  readConversionSharedView,
} from "./conversion-saved-view.js";

const scope = { orgId: "aster-india", clusterId: "south", unitId: "HITECH" };
const owner = "owner@domain#1";
const state = {
  ...createDefaultShellState(new Date("2026-08-27T00:00:00+05:30")),
  view: "conversion" as const,
};
const config = {
  tab: "admission" as const,
  hiddenColumns: ["opd-billed" as const],
  sort: { key: "department" as const, direction: "asc" as const },
  datePreset: "custom-range" as const,
  from: "2026-08-01",
  to: "2026-08-27",
  filterPayor: "ehs" as const,
};
const view = {
  id: "00000000-0000-4000-8000-000000000001",
  scope,
  ownerUserId: owner,
  version: 1,
  updatedAt: "2026-10-14T00:00:00.000Z",
  name: "Admission",
  config,
};

it("resolves only the exact authorized unit, rejecting ambiguous and other scopes", () => {
  expect(
    resolveConversionSavedViewScope(state, "aster-india", [scope]),
  ).toEqual(scope);
  expect(
    resolveConversionSavedViewScope(state, "aster-india", [scope, scope]),
  ).toBeNull();
  expect(
    resolveConversionSavedViewScope(
      { ...state, scopeLevel: "cluster" },
      "aster-india",
      [scope],
    ),
  ).toBeNull();
  expect(resolveConversionSavedViewScope(state, "other", [scope])).toBeNull();
});

it("lists owner-private views and rejects a foreign owner without filtering it", async () => {
  const calls: string[] = [];
  const request: typeof fetch = async (url, init) => {
    calls.push(String(url));
    expect(init).toMatchObject({ credentials: "include", method: "GET" });
    return Response.json({ views: [view], nextCursor: null });
  };
  expect(await listConversionSavedViews(scope, owner, request)).toEqual({
    status: "ok",
    views: [view],
  });
  expect(calls[0]).toContain(
    "/api/v1/conversion/saved-views/HITECH?orgId=aster-india&clusterId=south",
  );
  expect(await listConversionSavedViews(scope, "other", request)).toEqual({
    status: "unavailable",
  });
});

it("writes only confirmed exact request/owner/version and sends CSRF", async () => {
  const calls: RequestInit[] = [];
  const request: typeof fetch = async (_url, init) => {
    calls.push(init!);
    return Response.json(view, { status: 201 });
  };
  expect(
    await writeConversionSavedView(
      scope,
      owner,
      { name: view.name, config },
      request,
    ),
  ).toEqual({ status: "ok", view });
  expect(calls[0]).toMatchObject({
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "x-aster-csrf": "governed-mutation",
    },
  });
  expect(JSON.parse(String(calls[0]?.body))).toEqual({
    name: view.name,
    config,
  });
  expect(
    await writeConversionSavedView(
      scope,
      owner,
      { name: "Different", config },
      request,
    ),
  ).toEqual({ status: "unavailable" });
});

it("requires advancing version on updates and distinguishes conflict/session/invalid pages", async () => {
  const update = { ...view, version: 2 };
  expect(
    await writeConversionSavedView(
      scope,
      owner,
      { name: view.name, config },
      async () => Response.json(update),
      view,
    ),
  ).toEqual({ status: "ok", view: update });
  expect(
    await writeConversionSavedView(
      scope,
      owner,
      { name: view.name, config },
      async () => Response.json(view),
      view,
    ),
  ).toEqual({ status: "unavailable" });
  expect(
    await writeConversionSavedView(
      scope,
      owner,
      { name: view.name, config },
      async () => Response.json({ error: "version_conflict" }, { status: 409 }),
      view,
    ),
  ).toEqual({ status: "conflict" });
  expect(
    await listConversionSavedViews(scope, owner, async () =>
      Response.json({ error: "unauthenticated" }, { status: 401 }),
    ),
  ).toEqual({ status: "unauthenticated" });
  expect(
    await listConversionSavedViews(scope, owner, async () =>
      Response.json({ views: [view], nextCursor: "bad" }),
    ),
  ).toEqual({ status: "unavailable" });
});

it("offers an owner-private save action for an authorized unit", () => {
  const markup = renderToStaticMarkup(
    createElement(ConversionSurface, {
      state,
      savedViewScope: scope,
      ownerUserId: owner,
    }),
  );
  expect(markup).toContain("Save new view");
  expect(markup).not.toContain("Saved view inventory is not configured");
});

it("reads owner ACL and conditionally replaces its exact version without self or duplicate recipients", async () => {
  const acl = {
    id: view.id,
    scope,
    ownerUserId: owner,
    version: 1,
    updatedAt: view.updatedAt,
    sharedWithUserIds: ["a@x#1", "b@x#2"],
  };
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const request: typeof fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return Response.json(
      init?.method === "PUT"
        ? { ...acl, version: 2, sharedWithUserIds: ["a@x#1"] }
        : acl,
    );
  };
  expect(
    await readConversionSavedViewShares(scope, owner, view, request),
  ).toEqual({ status: "ok", shares: acl });
  expect(
    await writeConversionSavedViewShares(scope, owner, acl, ["a@x#1"], request),
  ).toEqual({
    status: "ok",
    shares: { ...acl, version: 2, sharedWithUserIds: ["a@x#1"] },
  });
  expect(calls.map(({ url }) => url)).toEqual([
    expect.stringContaining(
      `/saved-views/HITECH/${view.id}/shares?orgId=aster-india&clusterId=south`,
    ),
    expect.stringContaining(
      `/saved-views/HITECH/${view.id}/shares?orgId=aster-india&clusterId=south`,
    ),
  ]);
  expect(JSON.parse(String(calls[1]!.init!.body))).toEqual({
    expectedVersion: 1,
    sharedWithUserIds: ["a@x#1"],
  });
  expect(calls[1]!.init).toMatchObject({
    method: "PUT",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "x-aster-csrf": "governed-mutation",
    },
  });
  expect(
    await writeConversionSavedViewShares(scope, owner, acl, [owner], request),
  ).toEqual({ status: "unavailable" });
  expect(
    await writeConversionSavedViewShares(
      scope,
      owner,
      acl,
      ["a", "a"],
      request,
    ),
  ).toEqual({ status: "unavailable" });
  expect(calls).toHaveLength(2);
});

it("rejects mismatched ACL versions, owners, scopes and uncertain writes", async () => {
  const acl = {
    id: view.id,
    scope,
    ownerUserId: owner,
    version: 1,
    updatedAt: view.updatedAt,
    sharedWithUserIds: [],
  };
  const bad = async () =>
    Response.json({ ...acl, scope: { ...scope, clusterId: "north" } });
  expect(await readConversionSavedViewShares(scope, owner, view, bad)).toEqual({
    status: "unavailable",
  });
  expect(
    await readConversionSavedViewShares(scope, owner, view, async () =>
      Response.json({ ...acl, version: 2 }),
    ),
  ).toEqual({ status: "unavailable" });
  expect(
    await writeConversionSavedViewShares(scope, owner, acl, [], async () =>
      Response.json({ error: "version_conflict" }, { status: 409 }),
    ),
  ).toEqual({ status: "conflict" });
  expect(
    await writeConversionSavedViewShares(scope, owner, acl, ["a"], async () =>
      Response.json({ ...acl, version: 2, sharedWithUserIds: [] }),
    ),
  ).toEqual({ status: "unavailable" });
});

it("paginates exact-scope shared inventory and refreshes the selected direct item", async () => {
  const shared = { ...view, ownerUserId: "another@x#1" };
  const cursor = "YQ";
  const calls: string[] = [];
  const request: typeof fetch = async (url) => {
    calls.push(String(url));
    return Response.json(
      calls.length === 1
        ? { scope, views: [shared], nextCursor: cursor }
        : { scope, views: [], nextCursor: null },
    );
  };
  expect(await listConversionSharedViews(scope, owner, request)).toEqual({
    status: "ok",
    views: [shared],
  });
  expect(calls[1]).toContain(`cursor=${cursor}`);
  expect(
    await readConversionSharedView(scope, owner, shared, async () =>
      Response.json(shared),
    ),
  ).toEqual({ status: "ok", view: shared });
  expect(
    await readConversionSharedView(scope, owner, shared, async () =>
      Response.json({ ...shared, version: 2 }),
    ),
  ).toEqual({ status: "unavailable" });
  expect(
    await listConversionSharedViews(scope, owner, async () =>
      Response.json({
        scope: { ...scope, clusterId: "north" },
        views: [],
        nextCursor: null,
      }),
    ),
  ).toEqual({ status: "unavailable" });
  expect(
    await listConversionSharedViews(scope, owner, async () =>
      Response.json({
        scope,
        views: [{ ...shared, ownerUserId: owner }],
        nextCursor: null,
      }),
    ),
  ).toEqual({ status: "unavailable" });
});

it("continues past an empty shared page to later valid shares", async () => {
  const shared = { ...view, ownerUserId: "another@x#1" };
  const cursors = ["YQ", "Yg"];
  const calls: string[] = [];
  const request: typeof fetch = async (url) => {
    calls.push(String(url));
    return Response.json(
      calls.length === 1
        ? { scope, views: [], nextCursor: cursors[0] }
        : calls.length === 2
          ? { scope, views: [], nextCursor: cursors[1] }
          : { scope, views: [shared], nextCursor: null },
    );
  };
  expect(await listConversionSharedViews(scope, owner, request)).toEqual({
    status: "ok",
    views: [shared],
  });
  expect(calls).toHaveLength(3);
  expect(calls[1]).toContain(`cursor=${cursors[0]}`);
  expect(calls[2]).toContain(`cursor=${cursors[1]}`);
});

it("separates owner sharing and recipient inventory in the authorized admission view", () => {
  const markup = renderToStaticMarkup(
    createElement(ConversionSurface, {
      state,
      savedViewScope: scope,
      ownerUserId: owner,
    }),
  );
  expect(markup).toContain("Manage sharing");
  expect(markup).toContain("Shared with me");
});
