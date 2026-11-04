import {
  GovernedScopeSchema,
  OppServiceListValueSchema,
} from "@aster/contracts";
import type { GovernedScope, OppServiceListValue } from "@aster/contracts";
import { stagePath } from "../../shell/stage-path.js";

export async function readOppServiceList(
  scope: GovernedScope,
  request: typeof fetch,
  signal?: AbortSignal,
): Promise<
  | { status: "ok"; value: OppServiceListValue }
  | { status: "unauthenticated" | "forbidden" | "unavailable" }
> {
  if (!GovernedScopeSchema.safeParse(scope).success)
    return { status: "unavailable" };
  const response = await request(
    stagePath(
      `/api/v1/settings/opp-services/${encodeURIComponent(scope.unitId)}?${new URLSearchParams({ orgId: scope.orgId, clusterId: scope.clusterId })}`,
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
    const { scope: responseScope, ...rawValue } = payload as Record<
      string,
      unknown
    >;
    const parsedScope = GovernedScopeSchema.safeParse(responseScope);
    const parsedValue = OppServiceListValueSchema.safeParse(rawValue);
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
