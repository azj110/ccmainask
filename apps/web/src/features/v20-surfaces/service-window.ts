import {
  GovernedScopeSchema,
  ServiceWindowAuditPageSchema,
  ServiceWindowValueSchema,
} from "@aster/contracts";
import type {
  GovernedScope,
  Principal,
  ServiceWindowAuditPage,
  ServiceWindowValue,
} from "@aster/contracts";
import type { ShellUrlState } from "../../shell/types.js";
import { stagePath } from "../../shell/stage-path.js";

export function resolveServiceWindowScope(
  state: ShellUrlState,
  groupId: string,
  authorizedUnits: Principal["scope"]["authorizedUnits"],
): GovernedScope | null {
  if (
    !state.cluster ||
    !state.unit ||
    !["unit", "doctor"].includes(state.scopeLevel)
  ) {
    return null;
  }
  const matches = authorizedUnits.filter(
    (scope) =>
      scope.orgId === groupId &&
      scope.clusterId === state.cluster &&
      scope.unitId === state.unit,
  );
  return matches.length === 1 ? matches[0] : null;
}

export async function readServiceWindow(
  scope: GovernedScope,
  request: typeof fetch,
  signal?: AbortSignal,
): Promise<
  | { status: "ok"; value: ServiceWindowValue }
  | { status: "unauthenticated" | "forbidden" | "unavailable" }
> {
  if (!isCanonicalScope(scope)) return { status: "unavailable" };
  const response = await request(serviceWindowUrl(scope), {
    method: "GET",
    credentials: "include",
    signal,
  });
  if (response.status === 401) return { status: "unauthenticated" };
  if (response.status === 403) return { status: "forbidden" };
  if (response.status !== 200) return { status: "unavailable" };
  try {
    const value = parseServiceWindowValue(await response.json(), scope);
    return value ? { status: "ok", value } : { status: "unavailable" };
  } catch {
    return { status: "unavailable" };
  }
}

export async function writeServiceWindow(
  scope: GovernedScope,
  days: number,
  expectedVersion: number,
  request: typeof fetch,
  signal?: AbortSignal,
  restoreFromVersion?: number,
): Promise<
  | { status: "ok"; value: ServiceWindowValue }
  | {
      status:
        | "conflict"
        | "unauthenticated"
        | "forbidden"
        | "rate_limited"
        | "unavailable";
    }
> {
  if (
    !isCanonicalScope(scope) ||
    !Number.isSafeInteger(days) ||
    days <= 0 ||
    !Number.isSafeInteger(expectedVersion) ||
    expectedVersion < 0 ||
    expectedVersion >= Number.MAX_SAFE_INTEGER ||
    (restoreFromVersion !== undefined &&
      (!Number.isSafeInteger(restoreFromVersion) ||
        restoreFromVersion <= 0 ||
        restoreFromVersion >= expectedVersion))
  )
    return { status: "unavailable" };
  const response = await request(serviceWindowUrl(scope), {
    method: "PUT",
    credentials: "include",
    signal,
    headers: {
      "Content-Type": "application/json",
      "x-aster-csrf": "governed-mutation",
    },
    body: JSON.stringify({
      days,
      expectedVersion,
      ...(restoreFromVersion === undefined ? {} : { restoreFromVersion }),
    }),
  });
  if (response.status === 401) return { status: "unauthenticated" };
  if (response.status === 403) return { status: "forbidden" };
  if (response.status === 409) return { status: "conflict" };
  if (response.status === 429) return { status: "rate_limited" };
  if (response.status !== 200) return { status: "unavailable" };
  try {
    const value = parseServiceWindowValue(await response.json(), scope);
    return value?.source === "configured" &&
      value.days === days &&
      value.version === expectedVersion + 1
      ? { status: "ok", value }
      : { status: "unavailable" };
  } catch {
    return { status: "unavailable" };
  }
}

export async function readServiceWindowHistory(
  scope: GovernedScope,
  request: typeof fetch,
  beforeVersion?: number,
  signal?: AbortSignal,
): Promise<
  | { status: "ok"; page: ServiceWindowAuditPage }
  | { status: "unauthenticated" | "forbidden" | "unavailable" }
> {
  if (
    !isCanonicalScope(scope) ||
    (beforeVersion !== undefined &&
      (!Number.isSafeInteger(beforeVersion) || beforeVersion <= 0))
  )
    return { status: "unavailable" };
  const response = await request(
    serviceWindowUrl(
      scope,
      `/history${beforeVersion === undefined ? "" : `/${beforeVersion}`}`,
    ),
    { method: "GET", credentials: "include", signal },
  );
  if (response.status === 401) return { status: "unauthenticated" };
  if (response.status === 403) return { status: "forbidden" };
  if (response.status !== 200) return { status: "unavailable" };
  try {
    const payload: unknown = await response.json();
    if (
      typeof payload !== "object" ||
      payload === null ||
      Array.isArray(payload)
    )
      return { status: "unavailable" };
    const { scope: responseScope, ...rawPage } = payload as Record<
      string,
      unknown
    >;
    const parsedPage = ServiceWindowAuditPageSchema.safeParse(rawPage);
    return isCanonicalScope(responseScope) &&
      parsedPage.success &&
      responseScope.orgId === scope.orgId &&
      responseScope.clusterId === scope.clusterId &&
      responseScope.unitId === scope.unitId &&
      (beforeVersion === undefined ||
        parsedPage.data.entries.every((entry) => entry.version < beforeVersion))
      ? { status: "ok", page: parsedPage.data }
      : { status: "unavailable" };
  } catch {
    return { status: "unavailable" };
  }
}

function serviceWindowUrl(scope: GovernedScope, suffix = ""): string {
  const query = new URLSearchParams({
    orgId: scope.orgId,
    clusterId: scope.clusterId,
  });
  return stagePath(
    `/api/v1/settings/service-window/${encodeURIComponent(scope.unitId)}${suffix}?${query}`,
  );
}

function isCanonicalScope(scope: unknown): scope is GovernedScope {
  const parsed = GovernedScopeSchema.safeParse(scope);
  return (
    parsed.success &&
    parsed.data.orgId === (scope as GovernedScope).orgId &&
    parsed.data.clusterId === (scope as GovernedScope).clusterId &&
    parsed.data.unitId === (scope as GovernedScope).unitId
  );
}

function parseServiceWindowValue(
  payload: unknown,
  scope: GovernedScope,
): ServiceWindowValue | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload))
    return null;
  const { scope: responseScope, ...rawValue } = payload as Record<
    string,
    unknown
  >;
  const parsedValue = ServiceWindowValueSchema.safeParse(rawValue);
  if (
    !isCanonicalScope(responseScope) ||
    !parsedValue.success ||
    responseScope.orgId !== scope.orgId ||
    responseScope.clusterId !== scope.clusterId ||
    responseScope.unitId !== scope.unitId
  )
    return null;
  return parsedValue.data;
}
