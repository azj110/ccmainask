import {
  GovernedScopeSchema,
  PetCapabilityValueSchema,
  PetCapabilityAuditPageSchema,
} from "@aster/contracts";
import type {
  GovernedScope,
  PetCapabilityValue,
  PetCapabilityAuditPage,
} from "@aster/contracts";
import { stagePath } from "../../shell/stage-path.js";

type Failure = "unauthenticated" | "forbidden" | "unavailable";
type Result =
  | { status: "ok"; value: PetCapabilityValue }
  | { status: Failure | "conflict" | "rate_limited" };

function url(scope: GovernedScope): string {
  return stagePath(
    `/api/v1/settings/pet-capability/${encodeURIComponent(scope.unitId)}?${new URLSearchParams({ orgId: scope.orgId, clusterId: scope.clusterId })}`,
  );
}

async function parse(
  response: Response,
  scope: GovernedScope,
): Promise<Result> {
  try {
    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object" || Array.isArray(payload))
      return { status: "unavailable" };
    const { scope: responseScope, ...value } = payload as Record<
      string,
      unknown
    >;
    const parsedScope = GovernedScopeSchema.safeParse(responseScope);
    const parsedValue = PetCapabilityValueSchema.safeParse(value);
    return parsedScope.success &&
      parsedValue.success &&
      parsedScope.data.orgId === scope.orgId &&
      parsedScope.data.clusterId === scope.clusterId &&
      parsedScope.data.unitId === scope.unitId
      ? { status: "ok", value: parsedValue.data }
      : { status: "unavailable" };
  } catch {
    return { status: "unavailable" };
  }
}

export async function readPetCapability(
  scope: GovernedScope,
  request: typeof fetch,
  signal?: AbortSignal,
): Promise<Result> {
  if (!GovernedScopeSchema.safeParse(scope).success)
    return { status: "unavailable" };
  const response = await request(url(scope), {
    method: "GET",
    credentials: "include",
    signal,
  });
  if (response.status === 401) return { status: "unauthenticated" };
  if (response.status === 403) return { status: "forbidden" };
  return response.status === 200
    ? parse(response, scope)
    : { status: "unavailable" };
}

export async function writePetCapability(
  scope: GovernedScope,
  enabled: boolean,
  expectedVersion: number,
  request: typeof fetch,
  signal?: AbortSignal,
): Promise<Result> {
  if (
    !GovernedScopeSchema.safeParse(scope).success ||
    typeof enabled !== "boolean" ||
    !Number.isSafeInteger(expectedVersion) ||
    expectedVersion < 0 ||
    expectedVersion >= Number.MAX_SAFE_INTEGER
  )
    return { status: "unavailable" };
  const response = await request(url(scope), {
    method: "PUT",
    credentials: "include",
    signal,
    headers: {
      "Content-Type": "application/json",
      "x-aster-csrf": "governed-mutation",
    },
    body: JSON.stringify({ enabled, expectedVersion }),
  });
  if (response.status === 401) return { status: "unauthenticated" };
  if (response.status === 403) return { status: "forbidden" };
  if (response.status === 409) return { status: "conflict" };
  if (response.status === 429) return { status: "rate_limited" };
  if (response.status !== 200) return { status: "unavailable" };
  const result = await parse(response, scope);
  return result.status === "ok" &&
    result.value.source === "configured" &&
    result.value.enabled === enabled &&
    result.value.version === expectedVersion + 1
    ? result
    : { status: "unavailable" };
}

export async function readPetCapabilityHistory(
  scope: GovernedScope,
  request: typeof fetch,
  beforeVersion?: number,
  signal?: AbortSignal,
): Promise<
  | { status: "ok"; page: PetCapabilityAuditPage }
  | { status: "unauthenticated" | "forbidden" | "unavailable" }
> {
  if (
    !GovernedScopeSchema.safeParse(scope).success ||
    (beforeVersion !== undefined &&
      (!Number.isSafeInteger(beforeVersion) || beforeVersion <= 0))
  )
    return { status: "unavailable" };
  const response = await request(
    stagePath(
      `/api/v1/settings/pet-capability/${encodeURIComponent(scope.unitId)}/history${beforeVersion === undefined ? "" : `/${beforeVersion}`}?${new URLSearchParams({ orgId: scope.orgId, clusterId: scope.clusterId })}`,
    ),
    { method: "GET", credentials: "include", signal },
  );
  if (response.status === 401) return { status: "unauthenticated" };
  if (response.status === 403) return { status: "forbidden" };
  if (response.status !== 200) return { status: "unavailable" };
  try {
    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object" || Array.isArray(payload))
      return { status: "unavailable" };
    const { scope: responseScope, ...rawPage } = payload as Record<
      string,
      unknown
    >;
    const parsedScope = GovernedScopeSchema.safeParse(responseScope);
    const parsedPage = PetCapabilityAuditPageSchema.safeParse(rawPage);
    return parsedScope.success &&
      parsedPage.success &&
      parsedScope.data.orgId === scope.orgId &&
      parsedScope.data.clusterId === scope.clusterId &&
      parsedScope.data.unitId === scope.unitId &&
      (beforeVersion === undefined ||
        parsedPage.data.entries.length === 0 ||
        parsedPage.data.entries[0]!.version === beforeVersion - 1)
      ? { status: "ok", page: parsedPage.data }
      : { status: "unavailable" };
  } catch {
    return { status: "unavailable" };
  }
}
