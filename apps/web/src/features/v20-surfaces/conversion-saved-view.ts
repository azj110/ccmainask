import {
  ConversionSavedViewInputSchema,
  ConversionSavedViewSchema,
  ConversionSavedViewShareStateSchema,
  ConversionSavedViewShareUpdateSchema,
  ConversionRecipientSavedViewPageSchema,
} from "@aster/contracts";
import type {
  ConversionSavedView,
  ConversionSavedViewShareState,
  GovernedScope,
  Principal,
} from "@aster/contracts";
import { z } from "zod";
import type { ShellUrlState } from "../../shell/types.js";
import { stagePath } from "../../shell/stage-path.js";
import { resolveServiceWindowScope } from "./service-window.js";

const PageSchema = z
  .object({
    views: z.array(ConversionSavedViewSchema).max(20),
    nextCursor: z.uuid().nullable(),
  })
  .strict();
type Failure = {
  status: "unauthenticated" | "forbidden" | "conflict" | "unavailable";
};

export function resolveConversionSavedViewScope(
  state: ShellUrlState,
  groupId: string,
  authorizedUnits: Principal["scope"]["authorizedUnits"],
): GovernedScope | null {
  return state.view === "conversion" && state.scopeLevel === "unit"
    ? resolveServiceWindowScope(state, groupId, authorizedUnits)
    : null;
}

function url(scope: GovernedScope, id?: string, cursor?: string) {
  const query = new URLSearchParams({
    orgId: scope.orgId,
    clusterId: scope.clusterId,
  });
  if (cursor) query.set("cursor", cursor);
  return stagePath(
    `/api/v1/conversion/saved-views/${encodeURIComponent(scope.unitId)}${id ? `/${encodeURIComponent(id)}` : ""}?${query}`,
  );
}

function validView(
  payload: unknown,
  scope: GovernedScope,
  owner: string,
  id?: string,
): ConversionSavedView | null {
  const parsed = ConversionSavedViewSchema.safeParse(payload);
  if (!parsed.success) return null;
  const view = parsed.data;
  return view.scope.orgId === scope.orgId &&
    view.scope.clusterId === scope.clusterId &&
    view.scope.unitId === scope.unitId &&
    view.ownerUserId === owner &&
    (!id || view.id === id)
    ? view
    : null;
}

function failure(status: number): Failure {
  return {
    status:
      status === 401
        ? "unauthenticated"
        : status === 403
          ? "forbidden"
          : status === 409
            ? "conflict"
            : "unavailable",
  };
}

export async function listConversionSavedViews(
  scope: GovernedScope,
  owner: string,
  request: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<{ status: "ok"; views: ConversionSavedView[] } | Failure> {
  try {
    const views: ConversionSavedView[] = [];
    const cursors = new Set<string>();
    let cursor: string | undefined;
    // ponytail: cap owner inventory at 2000; page UI only if real usage exceeds this.
    for (let pageNumber = 0; pageNumber < 100; pageNumber += 1) {
      const response = await request(url(scope, undefined, cursor), {
        method: "GET",
        credentials: "include",
        signal,
      });
      if (response.status !== 200) return failure(response.status);
      const page = PageSchema.safeParse(await response.json());
      if (
        !page.success ||
        page.data.views.some((view) => !validView(view, scope, owner)) ||
        (page.data.nextCursor !== null &&
          (page.data.views.length === 0 || cursors.has(page.data.nextCursor)))
      )
        return { status: "unavailable" };
      views.push(...page.data.views);
      if (page.data.nextCursor === null)
        return new Set(views.map((view) => view.id)).size === views.length
          ? { status: "ok", views }
          : { status: "unavailable" };
      cursors.add(page.data.nextCursor);
      cursor = page.data.nextCursor;
    }
  } catch {
    /* no partial inventory on parse/network failure */
  }
  return { status: "unavailable" };
}

export async function writeConversionSavedView(
  scope: GovernedScope,
  owner: string,
  input: { name: string; config: ConversionSavedView["config"] },
  request: typeof fetch = fetch,
  current?: ConversionSavedView,
  signal?: AbortSignal,
): Promise<{ status: "ok"; view: ConversionSavedView } | Failure> {
  const parsed = ConversionSavedViewInputSchema.safeParse(input);
  if (!parsed.success || (current && !validView(current, scope, owner)))
    return { status: "unavailable" };
  try {
    const response = await request(url(scope, current?.id), {
      method: current ? "PUT" : "POST",
      credentials: "include",
      signal,
      headers: {
        "Content-Type": "application/json",
        "x-aster-csrf": "governed-mutation",
      },
      body: JSON.stringify({
        ...parsed.data,
        ...(current ? { expectedVersion: current.version } : {}),
      }),
    });
    if (response.status !== (current ? 200 : 201))
      return failure(response.status);
    const view = validView(await response.json(), scope, owner, current?.id);
    return view &&
      view.name === parsed.data.name &&
      JSON.stringify(view.config) === JSON.stringify(parsed.data.config) &&
      view.version === (current ? current.version + 1 : 1)
      ? { status: "ok", view }
      : { status: "unavailable" };
  } catch {
    return { status: "unavailable" };
  }
}

function sharedUrl(
  scope: GovernedScope,
  owner?: string,
  id?: string,
  cursor?: string,
) {
  const query = new URLSearchParams({
    orgId: scope.orgId,
    clusterId: scope.clusterId,
  });
  if (cursor) query.set("cursor", cursor);
  return stagePath(
    `/api/v1/conversion/shared-views/${encodeURIComponent(scope.unitId)}${owner && id ? `/${encodeURIComponent(owner)}/${encodeURIComponent(id)}` : ""}?${query}`,
  );
}

function validShares(
  payload: unknown,
  scope: GovernedScope,
  owner: string,
  id: string,
  version: number,
): ConversionSavedViewShareState | null {
  const parsed = ConversionSavedViewShareStateSchema.safeParse(payload);
  if (!parsed.success) return null;
  const shares = parsed.data;
  return shares.scope.orgId === scope.orgId &&
    shares.scope.clusterId === scope.clusterId &&
    shares.scope.unitId === scope.unitId &&
    shares.ownerUserId === owner &&
    shares.id === id &&
    shares.version === version &&
    !shares.sharedWithUserIds.includes(owner)
    ? shares
    : null;
}

export async function readConversionSavedViewShares(
  scope: GovernedScope,
  owner: string,
  view: ConversionSavedView,
  request: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<{ status: "ok"; shares: ConversionSavedViewShareState } | Failure> {
  if (!validView(view, scope, owner)) return { status: "unavailable" };
  try {
    const response = await request(
      `${url(scope, view.id).split("?")[0]}/shares?${new URLSearchParams({ orgId: scope.orgId, clusterId: scope.clusterId })}`,
      { method: "GET", credentials: "include", signal },
    );
    if (response.status !== 200) return failure(response.status);
    const shares = validShares(
      await response.json(),
      scope,
      owner,
      view.id,
      view.version,
    );
    return shares ? { status: "ok", shares } : { status: "unavailable" };
  } catch {
    return { status: "unavailable" };
  }
}

export async function writeConversionSavedViewShares(
  scope: GovernedScope,
  owner: string,
  current: ConversionSavedViewShareState,
  sharedWithUserIds: string[],
  request: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<{ status: "ok"; shares: ConversionSavedViewShareState } | Failure> {
  const body = ConversionSavedViewShareUpdateSchema.safeParse({
    expectedVersion: current.version,
    sharedWithUserIds,
  });
  if (
    !body.success ||
    !validShares(current, scope, owner, current.id, current.version) ||
    sharedWithUserIds.includes(owner)
  )
    return { status: "unavailable" };
  try {
    const response = await request(
      `${url(scope, current.id).split("?")[0]}/shares?${new URLSearchParams({ orgId: scope.orgId, clusterId: scope.clusterId })}`,
      {
        method: "PUT",
        credentials: "include",
        signal,
        headers: {
          "Content-Type": "application/json",
          "x-aster-csrf": "governed-mutation",
        },
        body: JSON.stringify(body.data),
      },
    );
    if (response.status !== 200) return failure(response.status);
    const shares = validShares(
      await response.json(),
      scope,
      owner,
      current.id,
      current.version + 1,
    );
    return shares &&
      JSON.stringify(shares.sharedWithUserIds) ===
        JSON.stringify(sharedWithUserIds)
      ? { status: "ok", shares }
      : { status: "unavailable" };
  } catch {
    return { status: "unavailable" };
  }
}

export async function listConversionSharedViews(
  scope: GovernedScope,
  recipient: string,
  request: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<{ status: "ok"; views: ConversionSavedView[] } | Failure> {
  const views: ConversionSavedView[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  try {
    // ponytail: cap inventory at 2000; add incremental UI paging if usage exceeds this.
    for (let page = 0; page < 100; page += 1) {
      const response = await request(
        sharedUrl(scope, undefined, undefined, cursor),
        { method: "GET", credentials: "include", signal },
      );
      if (response.status !== 200) return failure(response.status);
      const parsed = ConversionRecipientSavedViewPageSchema.safeParse(
        await response.json(),
      );
      if (!parsed.success) return { status: "unavailable" };
      const data = parsed.data;
      if (
        data.scope.orgId !== scope.orgId ||
        data.scope.clusterId !== scope.clusterId ||
        data.scope.unitId !== scope.unitId ||
        data.views.some((view) => view.ownerUserId === recipient) ||
        (data.nextCursor !== null && cursors.has(data.nextCursor))
      )
        return { status: "unavailable" };
      views.push(...data.views);
      if (data.nextCursor === null)
        return new Set(views.map((view) => `${view.ownerUserId}:${view.id}`))
          .size === views.length
          ? { status: "ok", views }
          : { status: "unavailable" };
      cursors.add(data.nextCursor);
      cursor = data.nextCursor;
    }
  } catch {
    /* no partial inventory */
  }
  return { status: "unavailable" };
}

export async function readConversionSharedView(
  scope: GovernedScope,
  recipient: string,
  selected: ConversionSavedView,
  request: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<{ status: "ok"; view: ConversionSavedView } | Failure> {
  if (
    selected.ownerUserId === recipient ||
    !validView(selected, scope, selected.ownerUserId)
  )
    return { status: "unavailable" };
  try {
    const response = await request(
      sharedUrl(scope, selected.ownerUserId, selected.id),
      { method: "GET", credentials: "include", signal },
    );
    if (response.status !== 200) return failure(response.status);
    const view = validView(
      await response.json(),
      scope,
      selected.ownerUserId,
      selected.id,
    );
    return view && view.version === selected.version
      ? { status: "ok", view }
      : { status: "unavailable" };
  } catch {
    return { status: "unavailable" };
  }
}
