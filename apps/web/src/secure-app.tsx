import {
  OperationalSummaryQuerySchema,
  OperationalSummaryResponseSchema,
  PrincipalSchema,
  type OperationalSummaryCapability,
  type OperationalSummaryMetricId,
  type OperationalSummaryResponse,
  type Principal,
  type QualityState,
} from "@aster/contracts";
import type { FormEvent } from "react";
import { FeatureSurfaceOutlet } from "./features/v20-surfaces/FeatureSurfaceOutlet.js";
// ponytail: synthetic sandbox targets until a governed target config source exists.
import { DEMO_TARGETS } from "./features/v20-surfaces/demo-data.js";
import { resolveConversionSavedViewScope } from "./features/v20-surfaces/conversion-saved-view.js";
import { resolveServiceWindowScope } from "./features/v20-surfaces/service-window.js";
import { AppShell } from "./shell/AppShell.js";
import { getPetEligibleUnits } from "./shell/capabilities.js";
import { stagePath } from "./shell/stage-path.js";
import {
  createAuthorizedShellAuthority,
  getAccessibleViews,
  normalizeShellStateForPrincipal,
} from "./shell/access.js";
import type {
  ShellAuthority,
  ShellHistoryState,
  ShellUrlState,
  ShellView,
} from "./shell/types.js";

type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

type AuthMessage =
  | "invalid_credentials"
  | "login_unavailable"
  | "logout_unconfirmed"
  | "session_expired"
  | "session_unavailable";

type AuthSnapshot =
  | {
      status: "bootstrapping";
      message: AuthMessage | null;
      principal: null;
    }
  | {
      status: "unauthenticated";
      message: AuthMessage | null;
      principal: null;
    }
  | {
      status: "authenticated";
      message: null;
      principal: Principal;
    };

type SummarySnapshot =
  | {
      status: "idle";
    }
  | {
      status: "loading";
    }
  | {
      status: "forbidden";
      reason: "forbidden_scope";
    }
  | {
      status: "error";
      code:
        | "forbidden"
        | "mapping_unavailable"
        | "data_unavailable"
        | "invalid_response"
        | "network_unavailable";
    }
  | {
      status: "success";
      response: OperationalSummaryResponse;
    };

export type AppRuntimeSnapshot = {
  auth: AuthSnapshot;
  login: {
    username: string;
    password: string;
    isSubmitting: boolean;
  };
  summary: SummarySnapshot;
  pet?:
    | { status: "idle" | "loading" }
    | {
        status: "success";
        principal: Principal;
        selection: string;
        enabledScopeKeys: string[];
      };
};

type RuntimeDependencies = {
  authority: ShellAuthority;
  fetch?: FetchLike;
};

type OperationalSummaryRequest = {
  unitId: string;
  query: ReturnType<typeof OperationalSummaryQuerySchema.parse>;
  url: string;
  requestKey: string;
};

type MetricInventory = {
  label: string;
  format: "number";
};

type MetricDisplay = {
  valueText: string;
  note: string;
  freshnessText: string;
  tone: "success" | "stale" | "empty" | "error" | "not-configured";
};

type SafeQualityPresentation = {
  note: string;
  freshnessText: string;
};

const METRIC_INVENTORY: Record<OperationalSummaryMetricId, MetricInventory> = {
  U1: {
    label: "OP to IP %",
    format: "number",
  },
  U2: {
    label: "Admission Volume",
    format: "number",
  },
  U3: {
    label: "OPD Billed",
    format: "number",
  },
  U15: {
    label: "OP to PET %",
    format: "number",
  },
};

const INITIAL_SNAPSHOT: AppRuntimeSnapshot = {
  auth: {
    status: "bootstrapping",
    message: null,
    principal: null,
  },
  login: {
    username: "",
    password: "",
    isSubmitting: false,
  },
  summary: {
    status: "idle",
  },
  pet: { status: "idle" },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function petUnitScopeKey(
  orgId: string,
  clusterId: string,
  unitId: string,
): string {
  return JSON.stringify([orgId, clusterId, unitId]);
}

function petSelection(state: ShellUrlState): string {
  return JSON.stringify([
    state.view,
    state.scopeLevel,
    state.cluster,
    state.unit,
  ]);
}

function isApprovedPetResponse(
  payload: unknown,
  orgId: string,
  clusterId: string,
  unitId: string,
): payload is { enabled: boolean } {
  if (
    !isRecord(payload) ||
    Object.keys(payload).length !== 2 ||
    typeof payload.enabled !== "boolean" ||
    !isRecord(payload.scope)
  )
    return false;
  return (
    Object.keys(payload.scope).length === 3 &&
    payload.scope.orgId === orgId &&
    payload.scope.clusterId === clusterId &&
    payload.scope.unitId === unitId
  );
}

function parsePrincipalEnvelope(
  payload: unknown,
  authority: ShellAuthority,
): Principal | null {
  if (!isRecord(payload) || Object.keys(payload).length !== 1) {
    return null;
  }

  const principalResult = PrincipalSchema.safeParse(payload.principal);
  if (!principalResult.success) return null;
  const principal = principalResult.data;
  if (
    authority.group.id === "nonclinical" &&
    ((principal.roleId !== "nonclinical-admin" &&
      principal.roleId !== "nonclinical-viewer") ||
      principal.scope.admin !== (principal.roleId === "nonclinical-admin") ||
      new Set(principal.permissions).size !== (principal.scope.admin ? 2 : 1) ||
      !principal.permissions.includes("dashboard.read") ||
      principal.scope.admin !== principal.permissions.includes("admin.write") ||
      principal.scope.authorizedUnits.length !== 1 ||
      principal.scope.authorizedUnits[0]?.orgId !== "nonclinical" ||
      principal.scope.authorizedUnits[0]?.clusterId !== "sandbox" ||
      principal.scope.authorizedUnits[0]?.unitId !== "unit-1" ||
      principal.scope.patientDetail ||
      principal.scope.phiExport ||
      principal.scope.reportIds.length > 0 ||
      principal.scope.exportIds.length > 0 ||
      (principal.scope.actionIds?.length ?? 0) > 0 ||
      principal.permissions.some(
        (permission) => !["dashboard.read", "admin.write"].includes(permission),
      ))
  )
    return null;
  return principal;
}

function buildSessionExpiredSnapshot(
  login: AppRuntimeSnapshot["login"],
): AppRuntimeSnapshot {
  return {
    auth: {
      status: "unauthenticated",
      message: "session_expired",
      principal: null,
    },
    login: {
      ...login,
      password: "",
      isSubmitting: false,
    },
    summary: {
      status: "idle",
    },
  };
}

function mapCaseMix(
  value: ShellUrlState["caseMix"],
): "All" | "Medical" | "Surgical" {
  switch (value) {
    case "medical":
      return "Medical";
    case "surgical":
      return "Surgical";
    default:
      return "All";
  }
}

function derivePayorFilters(state: ShellUrlState) {
  const payorIds = [...state.payorIds];
  const payorGroupIds = [...state.payorGroupIds];

  if (payorIds.length === 0 && payorGroupIds.length === 0) {
    if (state.payor === "cti") {
      payorGroupIds.push("cti");
    } else if (state.payor === "non-cti") {
      payorGroupIds.push("non-cti");
    }
  }

  return {
    payorIds,
    payorGroupIds,
  };
}

function buildOperationalSummaryRequest(
  authority: ShellAuthority,
  principal: Principal,
  state: ShellUrlState,
): OperationalSummaryRequest | null {
  if (
    state.view !== "overview" ||
    state.scopeLevel !== "unit" ||
    !state.cluster ||
    !state.unit ||
    !principal.permissions.includes("dashboard.read")
  ) {
    return null;
  }

  const orgId = authority.group.id;
  const authorized = principal.scope.authorizedUnits.some(
    (scope) =>
      scope.orgId === orgId &&
      scope.clusterId === state.cluster &&
      scope.unitId === state.unit,
  );

  if (!authorized) {
    return null;
  }

  const filters = derivePayorFilters(state);
  const query = OperationalSummaryQuerySchema.parse({
    orgId,
    clusterId: state.cluster,
    period: state.period,
    from: state.from,
    to: state.to,
    payorIds: filters.payorIds,
    payorGroupIds: filters.payorGroupIds,
    caseMix: mapCaseMix(state.caseMix),
  });
  const searchParams = new URLSearchParams();

  searchParams.set("orgId", query.orgId);
  searchParams.set("clusterId", query.clusterId);
  searchParams.set("period", query.period);
  searchParams.set("from", query.from);
  searchParams.set("to", query.to);

  for (const payorId of query.payorIds) {
    searchParams.append("payorIds", payorId);
  }

  for (const payorGroupId of query.payorGroupIds) {
    searchParams.append("payorGroupIds", payorGroupId);
  }

  searchParams.set("caseMix", query.caseMix);

  return {
    unitId: state.unit,
    query,
    requestKey: `${state.view}|${state.scopeLevel}|${state.cluster}|${state.unit}|${state.period}|${state.from}|${state.to}|${query.payorIds.join(",")}|${query.payorGroupIds.join(",")}|${query.caseMix}`,
    url: stagePath(
      `/api/units/${encodeURIComponent(state.unit)}/operational-summary?${searchParams.toString()}`,
    ),
  };
}

function matchesSummaryRequest(
  response: OperationalSummaryResponse,
  request: OperationalSummaryRequest,
): boolean {
  return (
    response.scope.orgId === request.query.orgId &&
    response.scope.clusterId === request.query.clusterId &&
    response.scope.unitId === request.unitId &&
    response.period.preset === request.query.period &&
    response.period.from === request.query.from &&
    response.period.to === request.query.to &&
    response.filtersApplied.caseMix === request.query.caseMix &&
    arrayEquals(response.filtersApplied.payorIds, request.query.payorIds) &&
    arrayEquals(
      response.filtersApplied.payorGroupIds,
      request.query.payorGroupIds,
    )
  );
}

function arrayEquals(left: string[], right: string[]): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function parseOperationalSummaryEnvelope(
  payload: unknown,
  request: OperationalSummaryRequest,
): OperationalSummaryResponse | null {
  const result = OperationalSummaryResponseSchema.safeParse(payload);

  if (!result.success || !matchesSummaryRequest(result.data, request)) {
    return null;
  }

  return result.data;
}

function formatAuthMessage(message: AuthMessage | null): string | null {
  switch (message) {
    case "invalid_credentials":
      return "Unable to sign in with the provided credentials.";
    case "login_unavailable":
      return "Sign-in is temporarily unavailable. Try again.";
    case "logout_unconfirmed":
      return "Logout could not be confirmed. Sign in again.";
    case "session_expired":
      return "Your session expired. Sign in again.";
    case "session_unavailable":
      return "Session check is temporarily unavailable. Try again.";
    default:
      return null;
  }
}

function formatSummaryError(
  code: Extract<SummarySnapshot, { status: "error" }>["code"],
): string {
  switch (code) {
    case "forbidden":
      return "You do not have access to this unit.";
    case "mapping_unavailable":
      return "Unit mapping is unavailable right now.";
    case "data_unavailable":
      return "Summary data is unavailable right now.";
    case "network_unavailable":
      return "The summary could not be loaded. Try again.";
    case "invalid_response":
    default:
      return "Summary data is unavailable right now.";
  }
}

function formatGeneratedAt(value: string): string {
  const date = new Date(value);

  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  }).format(date);
}

function formatMetricValue(value: number): string {
  return new Intl.NumberFormat("en-IN", {
    maximumFractionDigits: 2,
  }).format(value);
}

function getSafeQualityPresentation(
  metricId: OperationalSummaryMetricId,
  quality: QualityState,
  petCapability: OperationalSummaryCapability,
): SafeQualityPresentation {
  if (metricId === "U15" && petCapability === "not_eligible") {
    return {
      note: "PET is not eligible for this unit.",
      freshnessText: "Source unavailable",
    };
  }

  if (metricId === "U15" && petCapability === "not_configured") {
    return {
      note: "PET is not configured for this unit.",
      freshnessText: "Source unavailable",
    };
  }

  switch (quality.status) {
    case "current":
      return {
        note: "Server-validated metric",
        freshnessText: "Current",
      };
    case "stale":
      return {
        note: "Data delayed",
        freshnessText: "Data delayed",
      };
    case "partial":
      return {
        note: "Partially available",
        freshnessText: "Partially available",
      };
    case "unavailable":
      return {
        note: "Source unavailable",
        freshnessText: "Source unavailable",
      };
  }
}

function getMetricDisplay(
  metric: OperationalSummaryResponse["metrics"][number],
  petCapability: OperationalSummaryCapability,
): MetricDisplay {
  const qualityPresentation = getSafeQualityPresentation(
    metric.metricId,
    metric.quality,
    petCapability,
  );

  if (metric.metricId === "U15" && petCapability === "not_eligible") {
    return {
      valueText: "Unavailable",
      note: qualityPresentation.note,
      freshnessText: qualityPresentation.freshnessText,
      tone: "empty",
    };
  }

  if (metric.metricId === "U15" && petCapability === "not_configured") {
    return {
      valueText: "Unavailable",
      note: qualityPresentation.note,
      freshnessText: qualityPresentation.freshnessText,
      tone: "not-configured",
    };
  }

  if (metric.value === null || metric.quality.status === "unavailable") {
    return {
      valueText: "Unavailable",
      note: qualityPresentation.note,
      freshnessText: qualityPresentation.freshnessText,
      tone: "error",
    };
  }

  if (metric.quality.status === "stale") {
    return {
      valueText: formatMetricValue(metric.value),
      note: qualityPresentation.note,
      freshnessText: qualityPresentation.freshnessText,
      tone: "stale",
    };
  }

  if (metric.quality.status === "partial") {
    return {
      valueText: formatMetricValue(metric.value),
      note: qualityPresentation.note,
      freshnessText: qualityPresentation.freshnessText,
      tone: "empty",
    };
  }

  return {
    valueText: formatMetricValue(metric.value),
    note: qualityPresentation.note,
    freshnessText: qualityPresentation.freshnessText,
    tone: "success",
  };
}

function SummaryContent({
  shellState,
  summary,
  petEnabled,
  onRetry,
}: {
  shellState: ShellUrlState;
  summary: SummarySnapshot;
  petEnabled: boolean;
  onRetry?: () => void;
}) {
  if (shellState.view !== "overview") {
    return null;
  }

  if (summary.status === "loading") {
    return (
      <section className="content-outlet" aria-labelledby="content-title">
        <div className="sec-title">
          <h2 id="content-title">Operational Summary</h2>
          <div className="rule" />
          <p className="note">Loading the current unit summary.</p>
        </div>
        <div className="status-grid">
          <article className="status-card tone-loading" aria-live="polite">
            <p className="status-card__eyebrow">loading</p>
            <h3>Loading unit operational summary</h3>
            <p>
              Protected metrics remain hidden until the current request
              completes.
            </p>
          </article>
        </div>
      </section>
    );
  }

  if (summary.status === "forbidden") {
    return (
      <section className="content-outlet" aria-labelledby="content-title">
        <div className="sec-title">
          <h2 id="content-title">Operational Summary</h2>
          <div className="rule" />
          <p className="note">
            Access is limited to authorized org, cluster, and unit tuples.
          </p>
        </div>
        <div className="status-grid">
          <article className="status-card tone-error" aria-live="polite">
            <p className="status-card__eyebrow">forbidden</p>
            <h3>Selected unit unavailable</h3>
            <p>You do not have access to this unit.</p>
          </article>
        </div>
      </section>
    );
  }

  if (summary.status === "error") {
    return (
      <section className="content-outlet" aria-labelledby="content-title">
        <div className="sec-title">
          <h2 id="content-title">Operational Summary</h2>
          <div className="rule" />
          <p className="note">
            Protected metrics are hidden while the summary is unavailable.
          </p>
        </div>
        <div className="status-grid">
          <article className="status-card tone-error" aria-live="assertive">
            <p className="status-card__eyebrow">unavailable</p>
            <h3>Summary unavailable</h3>
            <p>{formatSummaryError(summary.code)}</p>
            <div className="status-card__actions">
              <button
                className="text-link text-link-button"
                type="button"
                onClick={onRetry}
              >
                Retry summary load
              </button>
            </div>
          </article>
        </div>
      </section>
    );
  }

  if (summary.status !== "success") {
    return (
      <section className="content-outlet" aria-labelledby="content-title">
        <div className="sec-title">
          <h2 id="content-title">Operational Summary</h2>
          <div className="rule" />
          <p className="note">
            Select an authorized unit to load the governed summary.
          </p>
        </div>
      </section>
    );
  }

  const metricsById = new Map(
    summary.response.metrics.map(
      (metric) => [metric.metricId, metric] as const,
    ),
  );

  return (
    <section className="content-outlet" aria-labelledby="content-title">
      <div className="sec-title">
        <h2 id="content-title">Operational Summary</h2>
        <div className="rule" />
        <p className="note">
          Generated {formatGeneratedAt(summary.response.generatedAt)}. Source{" "}
          {summary.response.sourceStatus === "live" ? "live" : "unavailable"}.
        </p>
      </div>
      <div className="status-grid">
        {(
          [
            "U1",
            "U2",
            "U3",
            "U15",
          ] as const satisfies OperationalSummaryMetricId[]
        ).map((metricId) => {
          const metric = metricsById.get(metricId);

          if (!metric || (metricId === "U15" && !petEnabled)) {
            return null;
          }

          const display = getMetricDisplay(
            metric,
            summary.response.capabilities.pet,
          );

          return (
            <article
              key={metricId}
              className={`status-card tone-${display.tone} summary-card`}
              aria-labelledby={`metric-${metricId}`}
            >
              <p className="status-card__eyebrow">{metricId}</p>
              <h3 id={`metric-${metricId}`}>
                {METRIC_INVENTORY[metricId].label}
              </h3>
              <dl className="status-card__metric">
                <div>
                  <dt>Value</dt>
                  <dd>{display.valueText}</dd>
                </div>
                <div>
                  <dt>Target</dt>
                  <dd>{DEMO_TARGETS[metricId] ?? "Not configured"}</dd>
                </div>
              </dl>
              <p>{display.note}</p>
              <p className="summary-card__freshness">{display.freshnessText}</p>
            </article>
          );
        })}
      </div>
    </section>
  );
}

function LoginScreen({
  snapshot,
  onUsernameChange,
  onPasswordChange,
  onSubmit,
  onRetrySession,
}: {
  snapshot: AppRuntimeSnapshot;
  onUsernameChange?: (value: string) => void;
  onPasswordChange?: (value: string) => void;
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void;
  onRetrySession?: () => void;
}) {
  const message = formatAuthMessage(snapshot.auth.message);

  return (
    <div className="auth-page">
      <a className="skip-link" href="#login-card">
        Skip to sign in
      </a>
      <main className="auth-layout" aria-labelledby="login-title">
        <section className="auth-card" id="login-card">
          <p className="auth-card__eyebrow">Aster Command Center</p>
          <h1 id="login-title">Sign in</h1>
          <p className="auth-card__copy">
            Access to operational metrics requires an active authenticated
            session.
          </p>
          {message ? (
            <div
              className="auth-alert"
              role={
                snapshot.auth.message === "session_unavailable"
                  ? "status"
                  : "alert"
              }
            >
              {message}
            </div>
          ) : null}
          <form className="auth-form" onSubmit={onSubmit}>
            <label className="auth-field" htmlFor="login-username">
              <span>Username</span>
              <input
                autoComplete="username"
                id="login-username"
                name="username"
                type="text"
                value={snapshot.login.username}
                onChange={(event) => onUsernameChange?.(event.target.value)}
              />
            </label>
            <label className="auth-field" htmlFor="login-password">
              <span>Password</span>
              <input
                autoComplete="current-password"
                id="login-password"
                name="password"
                type="password"
                value={snapshot.login.password}
                onChange={(event) => onPasswordChange?.(event.target.value)}
              />
            </label>
            <div className="auth-actions">
              <button
                className="auth-submit"
                type="submit"
                disabled={snapshot.login.isSubmitting}
              >
                {snapshot.login.isSubmitting ? "Signing in..." : "Sign in"}
              </button>
              {snapshot.auth.message === "session_unavailable" ? (
                <button
                  className="text-link text-link-button"
                  type="button"
                  onClick={onRetrySession}
                >
                  Retry session check
                </button>
              ) : null}
            </div>
          </form>
        </section>
      </main>
    </div>
  );
}

function BootstrapScreen() {
  return (
    <div className="auth-page">
      <a className="skip-link" href="#bootstrap-status">
        Skip to loading status
      </a>
      <main className="auth-layout" aria-labelledby="bootstrap-title">
        <section className="auth-card" id="bootstrap-status">
          <p className="auth-card__eyebrow">Aster Command Center</p>
          <h1 id="bootstrap-title">Checking session</h1>
          <p className="auth-card__copy" aria-live="polite">
            Protected metrics remain hidden until the session check completes.
          </p>
        </section>
      </main>
    </div>
  );
}

export type AppScreenProps = {
  authority: ShellAuthority;
  historyState: ShellHistoryState;
  runtimeSnapshot: AppRuntimeSnapshot;
  shellState: ShellUrlState;
  isShellLoading?: boolean;
  onNavigateView?: (view: ShellView) => void;
  onStateChange?: (patch: Partial<ShellUrlState>) => void;
  onOpenDoctorView?: () => void;
  onGoBack?: () => void;
  onRetrySession?: () => void;
  onUsernameChange?: (value: string) => void;
  onPasswordChange?: (value: string) => void;
  onSubmitLogin?: (event: FormEvent<HTMLFormElement>) => void;
  onLogout?: () => void;
  onRetrySummary?: () => void;
  onPetCapabilitySaved?: () => void;
};

export function AppScreen({
  authority,
  historyState,
  runtimeSnapshot,
  shellState,
  isShellLoading = false,
  onNavigateView,
  onStateChange,
  onOpenDoctorView,
  onGoBack,
  onRetrySession,
  onUsernameChange,
  onPasswordChange,
  onSubmitLogin,
  onLogout,
  onRetrySummary,
  onPetCapabilitySaved,
}: AppScreenProps) {
  if (runtimeSnapshot.auth.status === "bootstrapping") {
    return <BootstrapScreen />;
  }

  if (runtimeSnapshot.auth.status === "unauthenticated") {
    return (
      <LoginScreen
        snapshot={runtimeSnapshot}
        onPasswordChange={onPasswordChange}
        onRetrySession={onRetrySession}
        onSubmit={onSubmitLogin}
        onUsernameChange={onUsernameChange}
      />
    );
  }

  const scopedAuthority = createAuthorizedShellAuthority(
    authority,
    runtimeSnapshot.auth.principal,
  );
  const effectiveShellState = normalizeShellStateForPrincipal(
    shellState,
    authority,
    runtimeSnapshot.auth.principal,
  );
  const availableViews = getAccessibleViews(
    runtimeSnapshot.auth.principal,
    authority,
  );
  const approvedUnits =
    runtimeSnapshot.pet?.status === "success" &&
    runtimeSnapshot.pet.principal === runtimeSnapshot.auth.principal &&
    runtimeSnapshot.pet.selection === petSelection(effectiveShellState)
      ? new Set(runtimeSnapshot.pet.enabledScopeKeys)
      : new Set<string>();
  const petAuthority: ShellAuthority = {
    ...scopedAuthority,
    clusters: scopedAuthority.clusters.map((cluster) => ({
      ...cluster,
      units: cluster.units.map((unit) => ({
        ...unit,
        petEnabled: approvedUnits.has(
          petUnitScopeKey(scopedAuthority.group.id, cluster.id, unit.id),
        ),
      })),
    })),
  };
  const petEnabled =
    getPetEligibleUnits(effectiveShellState, petAuthority).length > 0;
  const contentOverride =
    effectiveShellState.view === "overview" ? (
      <SummaryContent
        onRetry={onRetrySummary}
        shellState={effectiveShellState}
        summary={runtimeSnapshot.summary}
        petEnabled={effectiveShellState.scopeLevel === "unit" && petEnabled}
      />
    ) : effectiveShellState.view !== "doctor" ? (
      <FeatureSurfaceOutlet
        state={effectiveShellState}
        nonclinical={authority.group.id === "nonclinical"}
        petEnabled={petEnabled}
        savedViewScope={
          runtimeSnapshot.auth.principal.permissions.includes("dashboard.read")
            ? resolveConversionSavedViewScope(
                effectiveShellState,
                scopedAuthority.group.id,
                runtimeSnapshot.auth.principal.scope.authorizedUnits,
              )
            : null
        }
        ownerUserId={runtimeSnapshot.auth.principal.userId}
        onStateChange={onStateChange}
        serviceWindowScope={resolveServiceWindowScope(
          effectiveShellState,
          scopedAuthority.group.id,
          runtimeSnapshot.auth.principal.scope.authorizedUnits,
        )}
        onSessionExpired={onRetrySession}
        onPetCapabilitySaved={onPetCapabilitySaved}
      />
    ) : undefined;
  const liveWindow =
    effectiveShellState.view === "overview" &&
    runtimeSnapshot.summary.status === "success"
      ? {
          from: runtimeSnapshot.summary.response.period.from,
          to: runtimeSnapshot.summary.response.period.to,
        }
      : undefined;

  return (
    <AppShell
      authority={petAuthority}
      availableViews={availableViews}
      contentOverride={contentOverride}
      historyState={historyState}
      isLoading={isShellLoading}
      liveWindow={liveWindow}
      onGoBack={onGoBack}
      onLogout={onLogout}
      onNavigateView={onNavigateView}
      onOpenDoctorView={onOpenDoctorView}
      onStateChange={onStateChange}
      principalName={runtimeSnapshot.auth.principal.displayName}
      state={effectiveShellState}
    />
  );
}

export class AppRuntime {
  private readonly authority: ShellAuthority;

  private readonly fetchImpl: FetchLike;

  private readonly listeners = new Set<() => void>();

  private snapshot: AppRuntimeSnapshot = INITIAL_SNAPSHOT;

  private shellState: ShellUrlState | null = null;

  private summaryAbortController: AbortController | null = null;

  private petAbortController: AbortController | null = null;

  private activePetRequestId = 0;

  private activeSummaryRequestId = 0;

  private activeAuthOperationGeneration = 0;

  private pendingLoginMutation: Promise<void> | null = null;

  private pendingLogoutMutation: Promise<void> | null = null;

  constructor({ authority, fetch }: RuntimeDependencies) {
    this.authority = authority;
    this.fetchImpl = fetch ?? globalThis.fetch.bind(globalThis);
  }

  getSnapshot(): AppRuntimeSnapshot {
    return this.snapshot;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  updateUsername(username: string): void {
    this.snapshot = {
      ...this.snapshot,
      login: {
        ...this.snapshot.login,
        username,
      },
    };
    this.emit();
  }

  updatePassword(password: string): void {
    this.snapshot = {
      ...this.snapshot,
      login: {
        ...this.snapshot.login,
        password,
      },
    };
    this.emit();
  }

  async bootstrapSession(): Promise<void> {
    if (this.pendingLoginMutation || this.pendingLogoutMutation) {
      return;
    }

    const authGeneration = this.activeAuthOperationGeneration + 1;
    this.activeAuthOperationGeneration = authGeneration;
    this.abortPetRequest();
    this.snapshot = {
      ...this.snapshot,
      pet: { status: "idle" },
      auth: {
        status: "bootstrapping",
        message: null,
        principal: null,
      },
      summary: {
        status: "idle",
      },
    };
    this.emit();

    try {
      const response = await this.fetchImpl(stagePath("/auth/session"), {
        credentials: "include",
        method: "GET",
      });

      if (authGeneration !== this.activeAuthOperationGeneration) {
        return;
      }

      if (response.status === 401) {
        this.abortSummaryRequest();
        this.snapshot = {
          ...this.snapshot,
          auth: {
            status: "unauthenticated",
            message: null,
            principal: null,
          },
          summary: {
            status: "idle",
          },
        };
        this.emit();
        return;
      }

      if (response.status !== 200) {
        this.abortSummaryRequest();
        this.snapshot = {
          ...this.snapshot,
          auth: {
            status: "unauthenticated",
            message: "session_unavailable",
            principal: null,
          },
          summary: {
            status: "idle",
          },
        };
        this.emit();
        return;
      }

      const principal = parsePrincipalEnvelope(
        await response.json(),
        this.authority,
      );

      if (authGeneration !== this.activeAuthOperationGeneration) {
        return;
      }

      if (!principal) {
        this.abortSummaryRequest();
        this.snapshot = {
          ...this.snapshot,
          auth: {
            status: "unauthenticated",
            message: "session_unavailable",
            principal: null,
          },
          summary: {
            status: "idle",
          },
        };
        this.emit();
        return;
      }

      this.snapshot = {
        ...this.snapshot,
        auth: {
          status: "authenticated",
          message: null,
          principal,
        },
      };
      this.emit();
      void this.refreshPet();
      await this.refreshSummary();
    } catch {
      if (authGeneration !== this.activeAuthOperationGeneration) {
        return;
      }

      this.abortSummaryRequest();
      this.snapshot = {
        ...this.snapshot,
        auth: {
          status: "unauthenticated",
          message: "session_unavailable",
          principal: null,
        },
        summary: {
          status: "idle",
        },
      };
      this.emit();
    }
  }

  submitLogin(): Promise<void> {
    if (this.pendingLogoutMutation) {
      return Promise.resolve();
    }

    if (this.pendingLoginMutation) {
      return this.pendingLoginMutation;
    }

    const username = this.snapshot.login.username.trim();
    const password = this.snapshot.login.password;

    if (!username || !password) {
      return Promise.resolve();
    }

    const authGeneration = this.activeAuthOperationGeneration + 1;
    this.activeAuthOperationGeneration = authGeneration;
    const loginMutation = Promise.resolve().then(() =>
      this.performLogin(username, password, authGeneration),
    );
    this.pendingLoginMutation = loginMutation;
    void loginMutation.then(
      () => {
        if (this.pendingLoginMutation === loginMutation) {
          this.pendingLoginMutation = null;
        }
      },
      () => {
        if (this.pendingLoginMutation === loginMutation) {
          this.pendingLoginMutation = null;
        }
      },
    );

    return loginMutation;
  }

  private async performLogin(
    username: string,
    password: string,
    authGeneration: number,
  ): Promise<void> {
    if (authGeneration !== this.activeAuthOperationGeneration) {
      return;
    }

    this.snapshot = {
      ...this.snapshot,
      auth: {
        status: "unauthenticated",
        message: null,
        principal: null,
      },
      login: {
        ...this.snapshot.login,
        username,
        isSubmitting: true,
      },
    };
    this.emit();

    try {
      const response = await this.fetchImpl(stagePath("/auth/login"), {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ username, password }),
      });

      if (authGeneration !== this.activeAuthOperationGeneration) {
        return;
      }

      if (response.status !== 200) {
        this.abortSummaryRequest();
        this.snapshot = {
          ...this.snapshot,
          auth: {
            status: "unauthenticated",
            message:
              response.status === 401
                ? "invalid_credentials"
                : "login_unavailable",
            principal: null,
          },
          login: {
            ...this.snapshot.login,
            username,
            password: "",
            isSubmitting: false,
          },
          summary: {
            status: "idle",
          },
        };
        this.emit();
        return;
      }

      const principal = parsePrincipalEnvelope(
        await response.json(),
        this.authority,
      );

      if (authGeneration !== this.activeAuthOperationGeneration) {
        return;
      }

      if (!principal) {
        this.abortSummaryRequest();
        this.snapshot = {
          ...this.snapshot,
          auth: {
            status: "unauthenticated",
            message: "login_unavailable",
            principal: null,
          },
          login: {
            ...this.snapshot.login,
            username,
            password: "",
            isSubmitting: false,
          },
          summary: {
            status: "idle",
          },
        };
        this.emit();
        return;
      }

      this.snapshot = {
        ...this.snapshot,
        auth: {
          status: "authenticated",
          message: null,
          principal,
        },
        login: {
          ...this.snapshot.login,
          username,
          password: "",
          isSubmitting: false,
        },
      };
      this.emit();
      void this.refreshPet();
      await this.refreshSummary();
    } catch {
      if (authGeneration !== this.activeAuthOperationGeneration) {
        return;
      }

      this.abortSummaryRequest();
      this.snapshot = {
        ...this.snapshot,
        auth: {
          status: "unauthenticated",
          message: "login_unavailable",
          principal: null,
        },
        login: {
          ...this.snapshot.login,
          username,
          password: "",
          isSubmitting: false,
        },
        summary: {
          status: "idle",
        },
      };
      this.emit();
    }
  }

  logout(): Promise<void> {
    if (this.pendingLogoutMutation) {
      return this.pendingLogoutMutation;
    }

    const pendingLoginMutation = this.pendingLoginMutation;
    const authGeneration = this.activeAuthOperationGeneration + 1;
    let startLogoutSend: () => void = () => undefined;
    const logoutMutation = new Promise<void>((resolve, reject) => {
      startLogoutSend = () => {
        void this.sendLogout(authGeneration, pendingLoginMutation).then(
          resolve,
          reject,
        );
      };
    });
    this.pendingLogoutMutation = logoutMutation;
    void logoutMutation.then(
      () => {
        if (this.pendingLogoutMutation === logoutMutation) {
          this.pendingLogoutMutation = null;
        }
      },
      () => {
        if (this.pendingLogoutMutation === logoutMutation) {
          this.pendingLogoutMutation = null;
        }
      },
    );
    this.purgeLogout(authGeneration);
    startLogoutSend();

    return logoutMutation;
  }

  private purgeLogout(authGeneration: number): void {
    this.activeAuthOperationGeneration = authGeneration;
    this.abortSummaryRequest();
    this.abortPetRequest();
    this.snapshot = {
      auth: {
        status: "unauthenticated",
        message: "logout_unconfirmed",
        principal: null,
      },
      login: {
        ...this.snapshot.login,
        password: "",
        isSubmitting: true,
      },
      summary: {
        status: "idle",
      },
    };
    this.emit();
  }

  private async sendLogout(
    authGeneration: number,
    pendingLoginMutation: Promise<void> | null,
  ): Promise<void> {
    if (pendingLoginMutation) {
      await pendingLoginMutation.catch(() => undefined);
    }

    try {
      const response = await this.fetchImpl(stagePath("/auth/logout"), {
        method: "POST",
        credentials: "include",
        ...(this.authority.group.id === "nonclinical"
          ? { headers: { "x-aster-csrf": "governed-mutation" } }
          : {}),
      });

      if (
        response.status === 204 &&
        authGeneration === this.activeAuthOperationGeneration
      ) {
        this.snapshot = {
          ...this.snapshot,
          auth: {
            status: "unauthenticated",
            message: null,
            principal: null,
          },
          login: {
            ...this.snapshot.login,
            isSubmitting: false,
          },
        };
        this.emit();
        return;
      }
    } catch {
      // Keep logout_unconfirmed visible for transport failures.
    }

    if (authGeneration !== this.activeAuthOperationGeneration) {
      return;
    }

    this.snapshot = {
      ...this.snapshot,
      login: {
        ...this.snapshot.login,
        isSubmitting: false,
      },
    };
    this.emit();
  }

  async reconcile(shellState: ShellUrlState): Promise<void> {
    this.shellState = shellState;

    if (this.snapshot.auth.status !== "authenticated") {
      this.abortSummaryRequest();
      this.snapshot = {
        ...this.snapshot,
        summary: {
          status: "idle",
        },
      };
      this.emit();
      return;
    }

    void this.refreshPet();
    await this.refreshSummary();
  }

  async retrySummary(): Promise<void> {
    await this.refreshSummary();
  }

  async refreshPetCapabilities(): Promise<void> {
    await this.refreshPet();
  }

  private async refreshPet(): Promise<void> {
    this.abortPetRequest();
    const principal =
      this.snapshot.auth.status === "authenticated"
        ? this.snapshot.auth.principal
        : null;
    if (
      !principal ||
      !this.shellState ||
      this.authority.group.id === "nonclinical" ||
      !principal.permissions.includes("dashboard.read")
    ) {
      this.snapshot = { ...this.snapshot, pet: { status: "idle" } };
      this.emit();
      return;
    }
    const state = normalizeShellStateForPrincipal(
      this.shellState,
      this.authority,
      principal,
    );
    const authority = createAuthorizedShellAuthority(this.authority, principal);
    const units =
      state.scopeLevel === "doctor"
        ? []
        : authority.clusters.flatMap((cluster) =>
            cluster.units
              .filter(
                (unit) =>
                  state.scopeLevel === "group" ||
                  (state.scopeLevel === "cluster" &&
                    cluster.id === state.cluster) ||
                  (state.scopeLevel === "unit" &&
                    cluster.id === state.cluster &&
                    unit.id === state.unit),
              )
              .map((unit) => ({
                orgId: authority.group.id,
                clusterId: cluster.id,
                unitId: unit.id,
              })),
          );
    const selection = petSelection(state);
    if (units.length === 0) {
      this.snapshot = { ...this.snapshot, pet: { status: "idle" } };
      this.emit();
      return;
    }
    const controller = new AbortController();
    const requestId = ++this.activePetRequestId;
    this.petAbortController = controller;
    this.snapshot = { ...this.snapshot, pet: { status: "loading" } };
    this.emit();
    try {
      const responses = await Promise.all(
        units.map(async ({ orgId, clusterId, unitId }) => {
          const query = new URLSearchParams({ orgId, clusterId });
          const response = await this.fetchImpl(
            stagePath(
              `/api/v1/capabilities/pet/${encodeURIComponent(unitId)}?${query}`,
            ),
            {
              credentials: "include",
              method: "GET",
              signal: controller.signal,
            },
          );
          if (response.status === 401) {
            if (
              !controller.signal.aborted &&
              requestId === this.activePetRequestId &&
              this.snapshot.auth.status === "authenticated" &&
              this.snapshot.auth.principal === principal
            ) {
              this.abortSummaryRequest();
              this.abortPetRequest();
              this.snapshot = {
                ...buildSessionExpiredSnapshot(this.snapshot.login),
                pet: { status: "idle" },
              };
              this.emit();
            }
            throw new Error("PET session expired");
          }
          if (response.status !== 200) throw new Error("PET unavailable");
          const payload: unknown = await response.json();
          if (!isApprovedPetResponse(payload, orgId, clusterId, unitId))
            throw new Error("PET response mismatch");
          return {
            scopeKey: petUnitScopeKey(orgId, clusterId, unitId),
            enabled: payload.enabled,
          };
        }),
      );
      if (
        controller.signal.aborted ||
        requestId !== this.activePetRequestId ||
        this.snapshot.auth.status !== "authenticated" ||
        this.snapshot.auth.principal !== principal
      )
        return;
      this.snapshot = {
        ...this.snapshot,
        pet: {
          status: "success",
          principal,
          selection,
          enabledScopeKeys: responses
            .filter((response) => response.enabled)
            .map((response) => response.scopeKey),
        },
      };
      this.emit();
    } catch {
      if (controller.signal.aborted || requestId !== this.activePetRequestId)
        return;
      this.snapshot = { ...this.snapshot, pet: { status: "idle" } };
      this.emit();
    }
  }

  private abortPetRequest(): void {
    this.petAbortController?.abort();
    this.petAbortController = null;
    this.activePetRequestId += 1;
  }

  private async refreshSummary(): Promise<void> {
    if (this.snapshot.auth.status !== "authenticated" || !this.shellState) {
      this.abortSummaryRequest();
      this.snapshot = {
        ...this.snapshot,
        summary: {
          status: "idle",
        },
      };
      this.emit();
      return;
    }

    const request = buildOperationalSummaryRequest(
      this.authority,
      this.snapshot.auth.principal,
      this.shellState,
    );

    if (!request) {
      this.abortSummaryRequest();
      this.snapshot = {
        ...this.snapshot,
        summary:
          this.shellState.view === "overview"
            ? this.authority.group.id === "nonclinical"
              ? { status: "error", code: "data_unavailable" }
              : { status: "forbidden", reason: "forbidden_scope" }
            : { status: "idle" },
      };
      this.emit();
      return;
    }

    this.abortSummaryRequest();
    const abortController = new AbortController();
    const requestId = this.activeSummaryRequestId + 1;
    this.activeSummaryRequestId = requestId;
    this.summaryAbortController = abortController;

    this.snapshot = {
      ...this.snapshot,
      summary: {
        status: "loading",
      },
    };
    this.emit();

    try {
      const response = await this.fetchImpl(request.url, {
        credentials: "include",
        method: "GET",
        signal: abortController.signal,
      });

      if (
        abortController.signal.aborted ||
        requestId !== this.activeSummaryRequestId
      ) {
        return;
      }

      if (response.status === 401) {
        this.abortSummaryRequest();
        this.abortPetRequest();
        this.snapshot = {
          ...buildSessionExpiredSnapshot(this.snapshot.login),
          pet: { status: "idle" },
        };
        this.emit();
        return;
      }

      if (response.status === 403) {
        this.snapshot = {
          ...this.snapshot,
          summary: {
            status: "error",
            code: "forbidden",
          },
        };
        this.emit();
        return;
      }

      if (response.status === 422) {
        this.snapshot = {
          ...this.snapshot,
          summary: {
            status: "error",
            code: "mapping_unavailable",
          },
        };
        this.emit();
        return;
      }

      if (response.status === 503) {
        this.snapshot = {
          ...this.snapshot,
          summary: {
            status: "error",
            code: "data_unavailable",
          },
        };
        this.emit();
        return;
      }

      if (response.status !== 200) {
        this.snapshot = {
          ...this.snapshot,
          summary: {
            status: "error",
            code: "network_unavailable",
          },
        };
        this.emit();
        return;
      }

      const payload = parseOperationalSummaryEnvelope(
        await response.json(),
        request,
      );

      if (!payload) {
        this.snapshot = {
          ...this.snapshot,
          summary: {
            status: "error",
            code: "invalid_response",
          },
        };
        this.emit();
        return;
      }

      if (
        abortController.signal.aborted ||
        requestId !== this.activeSummaryRequestId
      ) {
        return;
      }

      this.snapshot = {
        ...this.snapshot,
        summary: {
          status: "success",
          response: payload,
        },
      };
      this.emit();
    } catch (error) {
      if (
        abortController.signal.aborted ||
        requestId !== this.activeSummaryRequestId ||
        isAbortError(error)
      ) {
        return;
      }

      this.snapshot = {
        ...this.snapshot,
        summary: {
          status: "error",
          code: "network_unavailable",
        },
      };
      this.emit();
    }
  }

  private abortSummaryRequest(): void {
    this.summaryAbortController?.abort();
    this.summaryAbortController = null;
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === "AbortError"
    : isRecord(error) && error.name === "AbortError";
}

export function createAppRuntime(
  dependencies: RuntimeDependencies,
): AppRuntime {
  return new AppRuntime(dependencies);
}
