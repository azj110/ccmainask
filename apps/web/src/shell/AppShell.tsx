import type {
  ChangeEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
} from "react";
import { useDocumentEscape } from "../features/keyboard-shortcuts/document-escape.js";
import { useEffect, useId, useRef, useState } from "react";
import {
  getClusterById,
  getDoctorById,
  getUnitForSelection,
  getUnitsForCluster,
} from "./authority.js";
import { getPetEligibleUnits, isPetShellVisible } from "./capabilities.js";
import { getDatePresetRange, prettyDateRange } from "./date.js";
import type {
  CaseMixKey,
  ChallengeKey,
  DatePresetKey,
  LeadAgeKey,
  RoutePayorKey,
  ScopeLevel,
  ShellAuthority,
  ShellHistoryState,
  ShellUrlState,
  ShellView,
} from "./types.js";
import {
  DEFAULT_SHELL_STATE,
  toUrl,
  transitionScopeLevel,
} from "./url-state.js";
import { ContentOutlet, VIEW_META } from "./views.js";
// ponytail: synthetic sandbox masters until real department/doctor feeds exist.
import {
  DEMO_COORDINATORS,
  DEMO_DEPARTMENTS,
  DEMO_DOCTORS,
  DEMO_SLMS,
} from "../features/v20-surfaces/demo-data.js";

const DEMO_DEPARTMENT_OPTIONS = [
  { value: "all", label: "All departments" },
  ...DEMO_DEPARTMENTS.map((name) => ({ value: name, label: name })),
];
const DEMO_DOCTOR_OPTIONS = [
  { value: "all", label: "All doctors" },
  ...DEMO_DOCTORS.map((name) => ({ value: name, label: name })),
];
const DEMO_COORDINATOR_OPTIONS = [
  { value: "all", label: "All coordinators" },
  ...DEMO_COORDINATORS.map((name) => ({ value: name, label: name })),
];
const DEMO_SLM_OPTIONS = [
  { value: "all", label: "All SLMs" },
  ...DEMO_SLMS.map((name) => ({ value: name, label: name })),
];

// ponytail: local draft state only; sandbox masters do not fetch or persist.
function DemoMasterSelect({
  label,
  ariaLabel,
  options,
}: {
  label: string;
  ariaLabel: string;
  options: Array<{ value: string; label: string }>;
}) {
  const [value, setValue] = useState("all");
  return (
    <SelectField
      ariaLabel={ariaLabel}
      label={label}
      options={options}
      value={value}
      onChange={setValue}
    />
  );
}

const NAV_ITEMS: Array<{ key: ShellView; label: string }> = [
  { key: "overview", label: "Command Center" },
  { key: "compliance", label: "Compliance" },
  { key: "conversion", label: "Conversion" },
  { key: "advised", label: "Advised" },
  { key: "pipeline", label: "Pipeline" },
  { key: "slm", label: "SLM Performance" },
  { key: "reports", label: "Reports" },
  { key: "settings", label: "Settings" },
];

const GLOBAL_PAYOR_OPTIONS: Array<{
  value: ShellUrlState["payor"];
  label: string;
}> = [
  { value: "all", label: "All" },
  { value: "cti", label: "CTI" },
  { value: "non-cti", label: "Non-CTI" },
];

const CASE_MIX_OPTIONS: Array<{ value: CaseMixKey; label: string }> = [
  { value: "all", label: "All" },
  { value: "medical", label: "Medical (MM)" },
  { value: "surgical", label: "Surgical" },
];

const DATE_PRESET_OPTIONS: Array<{ value: DatePresetKey; label: string }> = [
  { value: "today", label: "Today" },
  { value: "yesterday", label: "Yesterday" },
  { value: "last-7-days", label: "Last 7 days" },
  { value: "last-30-days", label: "Last 30 days" },
  { value: "this-month", label: "This month" },
  { value: "last-month", label: "Last month" },
  { value: "this-quarter", label: "This quarter" },
  { value: "this-year", label: "This year" },
  { value: "custom-range", label: "Custom range" },
];

const ROUTE_PAYOR_OPTIONS: Array<{ value: RoutePayorKey; label: string }> = [
  { value: "all", label: "All" },
  { value: "cash-self-pay", label: "Cash / Self-pay" },
  { value: "ehs", label: "EHS" },
  { value: "cghs", label: "CGHS" },
  { value: "aarogyasri", label: "Aarogyasri" },
  { value: "tpa-star-health", label: "TPA - Star Health" },
];

const LEAD_AGE_OPTIONS: Array<{ value: LeadAgeKey; label: string }> = [
  { value: "all", label: "All" },
  { value: "0-1-day", label: "0-1 day" },
  { value: "2-7-days", label: "2-7 days" },
  { value: "8-14-days", label: "8-14 days" },
  { value: "14-days-1-month", label: "14 days-1 month" },
  { value: "more-than-1-month", label: "More than 1 month" },
];

const CHALLENGE_OPTIONS: Array<{ value: ChallengeKey; label: string }> = [
  { value: "all", label: "All" },
  { value: "no-decision-yet", label: "No decision yet" },
  { value: "not-marked", label: "Not marked" },
  { value: "surgery-date-set", label: "Surgery date set" },
  { value: "awaiting-test-results", label: "Awaiting test results" },
  { value: "awaiting-tpa-approvals", label: "Awaiting TPA approvals" },
  { value: "under-mm", label: "Under MM" },
];

type AppShellProps = {
  authority: ShellAuthority;
  state: ShellUrlState;
  historyState?: ShellHistoryState;
  isLoading?: boolean;
  contentOverride?: ReactNode;
  liveWindow?: Pick<ShellUrlState, "from" | "to">;
  principalName?: string;
  availableViews?: ShellView[];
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

function dateTriggerLabel(state: ShellUrlState): string {
  const preset = DATE_PRESET_OPTIONS.find(
    (option) => option.value === state.datePreset,
  );

  if (!preset || preset.value === "custom-range") {
    return prettyDateRange(state.from, state.to);
  }

  return `${preset.label} | ${prettyDateRange(state.from, state.to)}`;
}

function SegmentedField<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className="filter-field filter-field-segmented">
      <span>{label}</span>
      <div className="segmented" role="group" aria-label={label}>
        {options.map((option) => (
          <button
            key={option.value}
            aria-pressed={value === option.value}
            className={value === option.value ? "on" : undefined}
            disabled={disabled}
            type="button"
            onClick={() => {
              if (!disabled && value !== option.value) {
                onChange(option.value);
              }
            }}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function UnavailableSelectField({
  label,
  ariaLabel,
  message,
}: {
  label: string;
  ariaLabel: string;
  message: string;
}) {
  return (
    <Field label={label}>
      <select aria-label={ariaLabel} disabled value={message}>
        <option value={message}>{message}</option>
      </select>
    </Field>
  );
}

function SelectField({
  label,
  ariaLabel,
  value,
  disabled = false,
  options,
  onChange,
}: {
  label: string;
  ariaLabel: string;
  value: string;
  disabled?: boolean;
  options: Array<{ value: string; label: string }>;
  onChange?: (value: string) => void;
}) {
  return (
    <Field label={label}>
      <select
        aria-label={ariaLabel}
        disabled={disabled}
        value={value}
        onChange={(event: ChangeEvent<HTMLSelectElement>) =>
          onChange?.(event.target.value)
        }
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

function ScopeSelector({
  authority,
  state,
  onStateChange,
}: Pick<AppShellProps, "authority" | "state" | "onStateChange">) {
  const isGroupScope = state.scopeLevel === "group";
  const isClusterScope = state.scopeLevel === "cluster";
  const isDoctorScope = state.scopeLevel === "doctor";
  const units = state.cluster
    ? getUnitsForCluster(state.cluster, authority)
    : [];
  const doctors =
    state.scopeLevel === "group"
      ? []
      : state.scopeLevel === "cluster"
        ? units.flatMap((unit) => unit.doctors)
        : (units.find((unit) => unit.id === state.unit)?.doctors ?? []);
  const allowDoctorScope = authority.clusters.some((cluster) =>
    cluster.units.some((unit) => unit.doctors.length > 0),
  );

  return (
    <div className="filterbar" aria-label="Scope filters">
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
          {allowDoctorScope ? <option value="doctor">Doctor</option> : null}
        </select>
      </Field>
      <Field label="Cluster">
        <select
          aria-label="Cluster"
          value={state.cluster ?? ""}
          disabled={isGroupScope}
          onChange={(event: ChangeEvent<HTMLSelectElement>) => {
            const cluster = getClusterById(event.target.value, authority);

            if (!cluster) {
              return;
            }

            const nextUnit = cluster.units[0] ?? null;
            onStateChange?.({
              cluster: cluster.id,
              unit:
                state.scopeLevel === "cluster"
                  ? null
                  : (nextUnit?.id ?? DEFAULT_SHELL_STATE.unit),
              doctor:
                state.scopeLevel === "doctor"
                  ? (nextUnit?.doctors[0]?.id ?? null)
                  : null,
            });
          }}
        >
          <option value="">Not scoped</option>
          {authority.clusters.map((cluster) => (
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
          onChange={(event: ChangeEvent<HTMLSelectElement>) => {
            const unit = units.find(
              (candidate) => candidate.id === event.target.value,
            );

            if (!unit) {
              return;
            }

            onStateChange?.({
              cluster: unit.clusterId,
              unit: unit.id,
              doctor: isDoctorScope ? (unit.doctors[0]?.id ?? null) : null,
            });
          }}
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
          onChange={(event: ChangeEvent<HTMLSelectElement>) => {
            const doctor = doctors.find(
              (candidate) => candidate.id === event.target.value,
            );

            if (!doctor) {
              return;
            }

            onStateChange?.({
              cluster: state.cluster,
              unit: doctor.unitId,
              doctor: doctor.id,
            });
          }}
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
  const dialogId = useId();
  const titleId = `${dialogId}-title`;
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [isDateOpen, setIsDateOpen] = useState(false);
  const [draftRange, setDraftRange] = useState({
    from: state.from,
    to: state.to,
  });
  const dateReference = DEFAULT_SHELL_STATE.to;
  const baseUnavailableMessage =
    state.view === "overview"
      ? "Unavailable in live overview"
      : "Unavailable in this view";
  const comparisonUnavailableMessage =
    state.view === "overview"
      ? "Unavailable in live overview"
      : "Unavailable in this view";
  const closeDatePanel = () => {
    setIsDateOpen(false);
    if (typeof window === "undefined") {
      queueMicrotask(() => {
        triggerRef.current?.focus();
      });
      return;
    }

    window.setTimeout(() => {
      triggerRef.current?.focus();
    }, 0);
  };

  useEffect(() => {
    setDraftRange({ from: state.from, to: state.to });
  }, [state.from, state.to]);

  useDocumentEscape(isDateOpen, closeDatePanel, { allowEditableTarget: true });

  useEffect(() => {
    if (!isDateOpen) {
      return;
    }

    const initialFocusTarget = panelRef.current?.querySelector<HTMLElement>(
      "[data-initial-focus='true']",
    );
    initialFocusTarget?.focus();
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target;

      if (!(target instanceof Node)) {
        return;
      }

      if (
        panelRef.current?.contains(target) ||
        triggerRef.current?.contains(target)
      ) {
        return;
      }

      closeDatePanel();
    };

    document.addEventListener("mousedown", handleMouseDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
    };
  }, [isDateOpen]);

  return (
    <div className="filterbar filterbar-secondary" aria-label="Global filters">
      <UnavailableSelectField
        ariaLabel="Base availability"
        label="Base"
        message={baseUnavailableMessage}
      />
      <UnavailableSelectField
        ariaLabel="Period availability"
        label="Period"
        message={comparisonUnavailableMessage}
      />
      {state.view === "overview" ? (
        <>
          <SegmentedField
            label="Payor"
            options={GLOBAL_PAYOR_OPTIONS}
            value={state.payor}
            onChange={(payor) => onStateChange?.({ payor })}
          />
          <SegmentedField
            label="Case Mix"
            options={CASE_MIX_OPTIONS}
            value={state.caseMix}
            onChange={(caseMix) => onStateChange?.({ caseMix })}
          />
        </>
      ) : (
        <>
          <UnavailableSelectField
            ariaLabel="Payor availability"
            label="Payor"
            message="Overview only"
          />
          <UnavailableSelectField
            ariaLabel="Case mix availability"
            label="Case Mix"
            message="Overview only"
          />
        </>
      )}
      <div className="filter-field filter-field-date">
        <span>Date</span>
        <button
          ref={triggerRef}
          aria-controls={dialogId}
          aria-expanded={isDateOpen}
          aria-haspopup="dialog"
          aria-label="Date range"
          className="date-trigger"
          type="button"
          onClick={() => {
            setDraftRange({ from: state.from, to: state.to });
            setIsDateOpen((open) => !open);
          }}
        >
          <span>{dateTriggerLabel(state)}</span>
          <span className="date-trigger__caret" aria-hidden="true">
            v
          </span>
        </button>
        {isDateOpen ? (
          <div
            id={dialogId}
            ref={panelRef}
            aria-labelledby={titleId}
            aria-modal="false"
            className="date-panel"
            role="dialog"
          >
            <h2 id={titleId} className="date-panel__title">
              Date range
            </h2>
            <div className="date-presets">
              {DATE_PRESET_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  aria-pressed={state.datePreset === option.value}
                  className={
                    state.datePreset === option.value ? "on" : undefined
                  }
                  data-initial-focus={
                    state.datePreset === option.value &&
                    option.value !== "custom-range"
                      ? "true"
                      : undefined
                  }
                  type="button"
                  onClick={() => {
                    if (option.value === "custom-range") {
                      onStateChange?.({
                        datePreset: "custom-range",
                        period: "CUSTOM",
                      });
                      return;
                    }

                    const nextRange = getDatePresetRange(
                      option.value,
                      dateReference,
                    );

                    if (!nextRange) {
                      return;
                    }

                    onStateChange?.(nextRange);
                    closeDatePanel();
                  }}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <div className="date-custom">
              <div className="date-custom__title">Custom range</div>
              <div className="date-range-grid">
                <Field label="Date from">
                  <input
                    aria-label="Date from"
                    data-initial-focus={
                      state.datePreset === "custom-range" ? "true" : undefined
                    }
                    type="date"
                    value={draftRange.from}
                    onChange={(event) =>
                      setDraftRange((current) => ({
                        ...current,
                        from: event.target.value,
                      }))
                    }
                  />
                </Field>
                <Field label="Date to">
                  <input
                    aria-label="Date to"
                    type="date"
                    value={draftRange.to}
                    onChange={(event) =>
                      setDraftRange((current) => ({
                        ...current,
                        to: event.target.value,
                      }))
                    }
                  />
                </Field>
              </div>
              <div className="date-panel__actions">
                <button
                  type="button"
                  onClick={() => {
                    setDraftRange({ from: state.from, to: state.to });
                    closeDatePanel();
                  }}
                >
                  Cancel
                </button>
                <button
                  className="primary"
                  type="button"
                  onClick={() => {
                    if (!draftRange.from || !draftRange.to) {
                      return;
                    }

                    const nextRange =
                      draftRange.from <= draftRange.to
                        ? draftRange
                        : {
                            from: draftRange.to,
                            to: draftRange.from,
                          };

                    onStateChange?.({
                      ...nextRange,
                      period: "CUSTOM",
                      datePreset: "custom-range",
                    });
                    closeDatePanel();
                  }}
                >
                  Apply
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function PageFilterBar({
  state,
  onStateChange,
}: Pick<AppShellProps, "state" | "onStateChange">) {
  if (
    state.view === "overview" ||
    state.view === "doctor" ||
    state.view === "settings"
  ) {
    return null;
  }

  if (state.view === "compliance") {
    return (
      <>
        <div
          className="filterbar filterbar-page"
          aria-label="Compliance filters"
        >
          <DemoMasterSelect
            ariaLabel="Department availability"
            label="Department"
            options={DEMO_DEPARTMENT_OPTIONS}
          />
          <DemoMasterSelect
            ariaLabel="Doctor availability"
            label="Doctor"
            options={DEMO_DOCTOR_OPTIONS}
          />
          <DemoMasterSelect
            ariaLabel="Coordinator availability"
            label="Coordinator"
            options={DEMO_COORDINATOR_OPTIONS}
          />
        </div>
        <p className="filterbar-note">
          Sandbox department and doctor masters (synthetic demo data).
        </p>
      </>
    );
  }

  if (state.view === "conversion") {
    return (
      <>
        <div
          className="filterbar filterbar-page"
          aria-label="Conversion filters"
        >
          <DemoMasterSelect
            ariaLabel="Department availability"
            label="Department"
            options={DEMO_DEPARTMENT_OPTIONS}
          />
          <DemoMasterSelect
            ariaLabel="Doctor availability"
            label="Doctor"
            options={DEMO_DOCTOR_OPTIONS}
          />
          <SelectField
            ariaLabel="Conversion payor filter"
            label="Payor"
            options={ROUTE_PAYOR_OPTIONS}
            value={state.filterPayor}
            onChange={(filterPayor) =>
              onStateChange?.({ filterPayor: filterPayor as RoutePayorKey })
            }
          />
        </div>
        <p className="filterbar-note">
          Sandbox department and doctor masters (synthetic demo data).
        </p>
      </>
    );
  }

  if (state.view === "pipeline") {
    return (
      <>
        <div className="filterbar filterbar-page" aria-label="Pipeline filters">
          <DemoMasterSelect
            ariaLabel="Department availability"
            label="Department"
            options={DEMO_DEPARTMENT_OPTIONS}
          />
          <DemoMasterSelect
            ariaLabel="Doctor availability"
            label="Doctor"
            options={DEMO_DOCTOR_OPTIONS}
          />
          <SelectField
            ariaLabel="Pipeline payor filter"
            label="Payor"
            options={ROUTE_PAYOR_OPTIONS}
            value={state.filterPayor}
            onChange={(filterPayor) =>
              onStateChange?.({ filterPayor: filterPayor as RoutePayorKey })
            }
          />
          <SelectField
            ariaLabel="Lead age filter"
            label="Lead age"
            options={LEAD_AGE_OPTIONS}
            value={state.filterLeadAge}
            onChange={(filterLeadAge) =>
              onStateChange?.({ filterLeadAge: filterLeadAge as LeadAgeKey })
            }
          />
          <SelectField
            ariaLabel="Challenge filter"
            label="Challenge"
            options={CHALLENGE_OPTIONS}
            value={state.filterChallenge}
            onChange={(filterChallenge) =>
              onStateChange?.({
                filterChallenge: filterChallenge as ChallengeKey,
              })
            }
          />
        </div>
        <p className="filterbar-note">
          Pipeline filters are shell-only in this worktree.
        </p>
      </>
    );
  }

  if (state.view === "slm") {
    return (
      <>
        <div className="filterbar filterbar-page" aria-label="SLM filters">
          <DemoMasterSelect
            ariaLabel="Department availability"
            label="Department"
            options={DEMO_DEPARTMENT_OPTIONS}
          />
          <DemoMasterSelect
            ariaLabel="Doctor availability"
            label="Doctor"
            options={DEMO_DOCTOR_OPTIONS}
          />
          <SelectField
            ariaLabel="SLM payor filter"
            label="Payor"
            options={ROUTE_PAYOR_OPTIONS}
            value={state.filterPayor}
            onChange={(filterPayor) =>
              onStateChange?.({ filterPayor: filterPayor as RoutePayorKey })
            }
          />
          <DemoMasterSelect
            ariaLabel="SLM availability"
            label="SLM"
            options={DEMO_SLM_OPTIONS}
          />
        </div>
        <p className="filterbar-note">
          Sandbox department, doctor, and SLM masters (synthetic demo data).
        </p>
      </>
    );
  }

  return (
    <>
      <div className="filterbar filterbar-page" aria-label="Reports filters">
        <DemoMasterSelect
          ariaLabel="Department availability"
          label="Department"
          options={DEMO_DEPARTMENT_OPTIONS}
        />
        <DemoMasterSelect
          ariaLabel="Doctor availability"
          label="Doctor"
          options={DEMO_DOCTOR_OPTIONS}
        />
      </div>
      <p className="filterbar-note">
        Report preview and generation are unavailable in this worktree.
      </p>
    </>
  );
}

export function AppShell({
  authority,
  state,
  historyState,
  isLoading = false,
  contentOverride,
  liveWindow,
  principalName,
  availableViews = NAV_ITEMS.map((item) => item.key),
  onNavigateView,
  onStateChange,
  onOpenDoctorView,
  onGoBack,
  onLogout,
}: AppShellProps) {
  const meta = VIEW_META[state.view];
  const activeUnit = getUnitForSelection(state, authority);
  const doctor = getDoctorById(state.doctor, activeUnit);
  const scopeTrail =
    state.scopeLevel === "group"
      ? authority.group.label
      : [
          authority.group.label,
          getClusterById(state.cluster, authority)?.label,
          activeUnit?.label,
          doctor?.label,
        ]
          .filter(Boolean)
          .join(" / ");
  const eligibleUnits = getPetEligibleUnits(state, authority);
  const showPetShell = isPetShellVisible(state, authority);
  const windowText = prettyDateRange(
    liveWindow?.from ?? state.from,
    liveWindow?.to ?? state.to,
  );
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
                {" / "}
                <a href="assets/v21.html" target="_blank" rel="noreferrer">
                  v21 full preview
                </a>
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
                  <b>{windowText}</b>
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
            {NAV_ITEMS.filter((item) => availableViews.includes(item.key)).map(
              (item) => (
                <button
                  key={item.key}
                  aria-current={state.view === item.key ? "page" : undefined}
                  className={`nav-btn ${state.view === item.key ? "active" : ""}`}
                  type="button"
                  onClick={(event: ReactMouseEvent<HTMLButtonElement>) => {
                    event.preventDefault();
                    if (state.view !== item.key) {
                      onNavigateView?.(item.key);
                    }
                  }}
                  data-href={buildHref(state, { view: item.key })}
                >
                  {item.label}
                </button>
              ),
            )}
          </nav>
        </header>
        <main id="content" className="main">
          <ScopeSelector
            authority={authority}
            state={state}
            onStateChange={onStateChange}
          />
          <GlobalFilterBar state={state} onStateChange={onStateChange} />
          <PageFilterBar state={state} onStateChange={onStateChange} />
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
                onOpenDoctorView={onOpenDoctorView}
                state={state}
              />
            ))
          )}
        </main>
      </div>
    </>
  );
}
