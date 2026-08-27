import type { ChangeEvent, MouseEvent, ReactNode } from "react";
import {
  getClusterById,
  getDoctorById,
  getDoctorsForUnit,
  getScopeTrail,
  getUnitById,
  getUnitsForCluster,
  SHELL_CLUSTERS,
} from "./authority.js";
import { getPetEligibleUnits, isPetShellVisible } from "./capabilities.js";
import type {
  BasisKey,
  CaseMixKey,
  DepartmentKey,
  PeriodKey,
  PayorKey,
  ScopeLevel,
  ServiceLineKey,
  ShellAuthority,
  ShellHistoryState,
  ShellUrlState,
  ShellView,
} from "./types.js";
import { toUrl, transitionScopeLevel } from "./url-state.js";
import { ContentOutlet, VIEW_META } from "./views.js";

const NAV_ITEMS: Array<{ key: ShellView; label: string }> = [
  { key: "overview", label: "Command Center" },
  { key: "compliance", label: "Compliance" },
  { key: "conversion", label: "Conversion" },
  { key: "advised", label: "Advised" },
  { key: "pipeline", label: "Pipeline" },
  { key: "slm", label: "SLM Performance" },
];

type AppShellProps = {
  authority: ShellAuthority;
  state: ShellUrlState;
  historyState?: ShellHistoryState;
  isLoading?: boolean;
  contentOverride?: ReactNode;
  principalName?: string;
  onNavigateView?: (view: ShellView) => void;
  onStateChange?: (patch: Partial<ShellUrlState>) => void;
  onOpenDoctorView?: () => void;
  onGoBack?: () => void;
  onLogout?: () => void;
};

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="filter-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

function buildHref(state: ShellUrlState, patch: Partial<ShellUrlState>) {
  return toUrl({
    ...state,
    ...patch,
  });
}

function ScopeSelector({
  authority,
  state,
  onStateChange,
}: Pick<AppShellProps, "authority" | "state" | "onStateChange">) {
  const isGroupScope = state.scopeLevel === "group";
  const isClusterScope = state.scopeLevel === "cluster";
  const isDoctorScope = state.scopeLevel === "doctor";
  const units = state.cluster ? getUnitsForCluster(state.cluster) : [];
  const doctors = state.unit ? getDoctorsForUnit(state.unit) : [];

  return (
    <div className="filterbar" aria-label="Global filters">
      <Field label="Scope level">
        <select
          aria-label="Scope level"
          value={state.scopeLevel}
          onChange={(event: ChangeEvent<HTMLSelectElement>) =>
            onStateChange?.(
              transitionScopeLevel(
                state,
                event.target.value as ScopeLevel,
                authority,
              ),
            )
          }
        >
          <option value="group">Group</option>
          <option value="cluster">Cluster</option>
          <option value="unit">Unit</option>
          <option value="doctor">Doctor</option>
        </select>
      </Field>
      <Field label="Cluster">
        <select
          aria-label="Cluster"
          value={state.cluster ?? ""}
          disabled={isGroupScope}
          onChange={(event: ChangeEvent<HTMLSelectElement>) =>
            (() => {
              const cluster = getClusterById(event.target.value);

              if (!cluster) {
                return;
              }

              const currentUnit = getUnitById(state.unit);
              const nextUnit =
                currentUnit && currentUnit.clusterId === cluster.id
                  ? currentUnit
                  : (cluster.units[0] ?? null);

              onStateChange?.({
                cluster: cluster.id,
                unit:
                  state.scopeLevel === "cluster"
                    ? null
                    : (nextUnit?.id ?? null),
                doctor:
                  state.scopeLevel === "doctor"
                    ? (nextUnit?.doctors[0]?.id ?? null)
                    : null,
              });
            })()
          }
        >
          <option value="">Not scoped</option>
          {SHELL_CLUSTERS.map((cluster) => (
            <option key={cluster.id} value={cluster.id}>
              {cluster.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Unit">
        <select
          aria-label="Unit"
          value={state.unit ?? ""}
          disabled={isGroupScope || isClusterScope}
          onChange={(event: ChangeEvent<HTMLSelectElement>) =>
            (() => {
              const unit = getUnitById(event.target.value);

              if (!unit) {
                return;
              }

              const currentDoctor = getDoctorById(state.doctor);
              const nextDoctor =
                currentDoctor && currentDoctor.unitId === unit.id
                  ? currentDoctor
                  : (unit.doctors[0] ?? null);

              onStateChange?.({
                cluster: unit.clusterId,
                unit: unit.id,
                doctor: isDoctorScope ? (nextDoctor?.id ?? null) : null,
              });
            })()
          }
        >
          <option value="">Not scoped</option>
          {units.map((unit) => (
            <option key={unit.id} value={unit.id}>
              {unit.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Doctor">
        <select
          aria-label="Doctor"
          value={state.doctor ?? ""}
          disabled={!isDoctorScope}
          onChange={(event: ChangeEvent<HTMLSelectElement>) =>
            (() => {
              const doctor = getDoctorById(event.target.value || null);
              const unit = doctor ? getUnitById(doctor.unitId) : null;

              if (!doctor || !unit) {
                return;
              }

              onStateChange?.({
                cluster: unit.clusterId,
                unit: unit.id,
                doctor: doctor.id,
              });
            })()
          }
        >
          {!isDoctorScope ? <option value="">Not scoped</option> : null}
          {doctors.map((doctor) => (
            <option key={doctor.id} value={doctor.id}>
              {doctor.label}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}

function GlobalFilterBar({
  state,
  onStateChange,
}: Pick<AppShellProps, "state" | "onStateChange">) {
  return (
    <div className="filterbar filterbar-secondary">
      <Field label="Period">
        <select
          aria-label="Period"
          value={state.period}
          onChange={(event: ChangeEvent<HTMLSelectElement>) =>
            onStateChange?.({
              period: event.target.value as PeriodKey,
            })
          }
        >
          <option value="MTD">MTD</option>
          <option value="QTD">QTD</option>
          <option value="YTD">YTD</option>
          <option value="CUSTOM">Custom</option>
        </select>
      </Field>
      <Field label="Date from">
        <input
          aria-label="Date from"
          type="date"
          value={state.from}
          onChange={(event: ChangeEvent<HTMLInputElement>) =>
            onStateChange?.({ from: event.target.value })
          }
        />
      </Field>
      <Field label="Date to">
        <input
          aria-label="Date to"
          type="date"
          value={state.to}
          onChange={(event: ChangeEvent<HTMLInputElement>) =>
            onStateChange?.({ to: event.target.value })
          }
        />
      </Field>
      <Field label="Payor">
        <select
          aria-label="Payor"
          value={state.payor}
          onChange={(event: ChangeEvent<HTMLSelectElement>) =>
            onStateChange?.({
              payor: event.target.value as PayorKey,
            })
          }
        >
          <option value="all">All</option>
          <option value="cti">CTI</option>
          <option value="non-cti">Non-CTI</option>
        </select>
      </Field>
      <Field label="Case mix">
        <select
          aria-label="Case mix"
          value={state.caseMix}
          onChange={(event: ChangeEvent<HTMLSelectElement>) =>
            onStateChange?.({
              caseMix: event.target.value as CaseMixKey,
            })
          }
        >
          <option value="all">All</option>
          <option value="medical">Medical</option>
          <option value="surgical">Surgical</option>
        </select>
      </Field>
      <Field label="Basis">
        <select
          aria-label="Basis"
          value={state.basis}
          onChange={(event: ChangeEvent<HTMLSelectElement>) =>
            onStateChange?.({
              basis: event.target.value as BasisKey,
            })
          }
        >
          <option value="advised">Advised</option>
          <option value="op">OP</option>
        </select>
      </Field>
      <Field label="Department">
        <select
          aria-label="Department"
          value={state.department}
          onChange={(event: ChangeEvent<HTMLSelectElement>) =>
            onStateChange?.({
              department: event.target.value as DepartmentKey,
            })
          }
        >
          <option value="all">All</option>
          <option value="medicine">Medicine</option>
          <option value="surgery">Surgery</option>
          <option value="cardiology">Cardiology</option>
        </select>
      </Field>
      <Field label="SLM service">
        <select
          aria-label="SLM service"
          value={state.serviceLine}
          onChange={(event: ChangeEvent<HTMLSelectElement>) =>
            onStateChange?.({
              serviceLine: event.target.value as ServiceLineKey,
            })
          }
        >
          <option value="all">All</option>
          <option value="slm-alpha">SLM Alpha</option>
          <option value="slm-beta">SLM Beta</option>
        </select>
      </Field>
    </div>
  );
}

export function AppShell({
  authority,
  state,
  historyState,
  isLoading = false,
  contentOverride,
  principalName,
  onNavigateView,
  onStateChange,
  onOpenDoctorView,
  onGoBack,
  onLogout,
}: AppShellProps) {
  const meta = VIEW_META[state.view];
  const scopeTrail = getScopeTrail(state).join(" / ");
  const eligibleUnits = getPetEligibleUnits(state, authority);
  const showPetShell = isPetShellVisible(state, authority);
  const doctor = getDoctorById(state.doctor);
  const activeUnit = getUnitById(state.unit);

  return (
    <>
      <a className="skip-link" href="#content">
        Skip to content
      </a>
      <div className="page">
        <header className="masthead">
          <div className="mh-top">
            <div className="mh-brand">
              Aster Command Center <span>Hospital Operations</span>
            </div>
            <div className="mh-top-slot">
              <div className="mh-meta">
                Preserved from the verified v20 shell / UI-only isolated slice
              </div>
              {principalName ? (
                <div className="mh-session" aria-label="Signed-in session">
                  <span>{principalName}</span>
                  {onLogout ? (
                    <button
                      className="session-btn"
                      type="button"
                      onClick={onLogout}
                    >
                      Sign out
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
          <div className="mh-title-row">
            <div className="masthead-copy">
              <div
                className={`crumb-row ${historyState?.backView ? "has-back" : ""}`}
              >
                {historyState?.backView ? (
                  <button className="back-btn" type="button" onClick={onGoBack}>
                    Back to {VIEW_META[historyState.backView].title}
                  </button>
                ) : (
                  <span className="crumb">{meta.crumb}</span>
                )}
              </div>
              <h1 id="page-title">{meta.title}</h1>
              <p className="scope-trail">{scopeTrail}</p>
            </div>
            <div className="masthead-slots">
              <div className="window-chip" aria-label="Reporting window">
                <span className="dot" />
                <span>
                  <b>{meta.windowLabel}</b>
                </span>
              </div>
              {showPetShell ? (
                <div className="pet-chip" aria-live="polite">
                  <span>OP to PET</span>
                  <b>{eligibleUnits.length} eligible</b>
                </div>
              ) : null}
              {doctor ? (
                <div className="window-chip doctor-chip">
                  <span>Doctor</span>
                  <b>{doctor.label}</b>
                </div>
              ) : null}
              {activeUnit ? (
                <div className="window-chip">
                  <span>Unit</span>
                  <b>{activeUnit.label}</b>
                </div>
              ) : null}
            </div>
          </div>
          <nav className="tabs" aria-label="Dashboard views">
            {NAV_ITEMS.map((item) => (
              <a
                key={item.key}
                aria-current={state.view === item.key ? "page" : undefined}
                className={`nav-btn ${state.view === item.key ? "active" : ""}`}
                href={buildHref(state, { view: item.key })}
                onClick={(event: MouseEvent<HTMLAnchorElement>) => {
                  event.preventDefault();
                  onNavigateView?.(item.key);
                }}
              >
                {item.label}
              </a>
            ))}
          </nav>
        </header>
        <main id="content" className="main">
          <ScopeSelector
            authority={authority}
            state={state}
            onStateChange={onStateChange}
          />
          <GlobalFilterBar state={state} onStateChange={onStateChange} />
          {isLoading ? (
            <section className="content-outlet" aria-labelledby="content-title">
              <div className="sec-title">
                <h2 id="content-title">Loading shell context</h2>
                <div className="rule" />
                <p className="note">
                  Hydrating the isolated shell state before rendering the
                  current scoped view.
                </p>
              </div>
              <div className="status-grid">
                <article className="status-card tone-loading">
                  <p className="status-card__eyebrow">loading</p>
                  <h3>Preparing shell</h3>
                  <p>
                    View state, filters, and authorization scope are being
                    restored from the current URL.
                  </p>
                </article>
              </div>
            </section>
          ) : (
            (contentOverride ?? (
              <ContentOutlet
                authority={authority}
                state={state}
                onOpenDoctorView={onOpenDoctorView}
              />
            ))
          )}
        </main>
      </div>
    </>
  );
}
