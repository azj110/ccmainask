import { getDoctorById, getUnitForSelection } from "./authority.js";
import { getDoctorUnitLabel, getPetEligibleUnits } from "./capabilities.js";
import type {
  ShellAuthority,
  ShellStatusTone,
  ShellUrlState,
  ShellView,
  ViewMeta,
} from "./types.js";

export const VIEW_META: Record<ShellView, ViewMeta> = {
  overview: {
    title: "Command Center",
    crumb: "Daily Operations Briefing",
    description:
      "The governed unit operational summary is the only live data surface in this isolated shell.",
  },
  compliance: {
    title: "Prescription Capture Compliance",
    crumb: "OCTA App / OPD Digitisation",
    description:
      "Governed compliance metrics are not connected in this worktree.",
  },
  conversion: {
    title: "Conversion Analysis",
    crumb: "OP to IP Funnel / All Specialties",
    description:
      "Governed conversion metrics are not connected in this worktree.",
  },
  advised: {
    title: "Admission Advisory",
    crumb: "IP Advised / Marking and Sign-off",
    description:
      "Governed advised workflow records are not connected in this worktree.",
  },
  pipeline: {
    title: "Admission Pipeline",
    crumb: "Open Surgical Opportunities",
    description:
      "Governed pipeline records are not connected in this worktree.",
  },
  slm: {
    title: "SLM Conversion Analysis",
    crumb: "Service Line Managers / Inputs and Outputs",
    description: "Governed SLM records are not connected in this worktree.",
  },
  reports: {
    title: "Reports",
    crumb: "Saved and Custom Reports",
    description:
      "The report builder shell is available, but governed report generation is pending.",
  },
  settings: {
    title: "Settings",
    crumb: "Access and Threshold Controls",
    description: "Governed settings and access-management writes are pending.",
  },
  doctor: {
    title: "Doctor performance",
    crumb: "Scoped doctor detail",
    description:
      "Governed doctor-level detail is intentionally withheld in this isolated shell slice.",
  },
};

type StatusCardProps = {
  tone: ShellStatusTone;
  title: string;
  description: string;
  value?: string;
};

function StatusCard({ tone, title, description, value }: StatusCardProps) {
  return (
    <article className={`status-card tone-${tone}`}>
      <p className="status-card__eyebrow">{tone.replaceAll("-", " ")}</p>
      <h3>{title}</h3>
      <p>{description}</p>
      {value ? (
        <dl className="status-card__metric">
          <div>
            <dt>Target</dt>
            <dd>{value}</dd>
          </div>
        </dl>
      ) : null}
    </article>
  );
}

function placeholderDeck(state: ShellUrlState, authority: ShellAuthority) {
  const petUnits = getPetEligibleUnits(state, authority).length;
  const doctor = getDoctorById(
    state.doctor,
    getUnitForSelection(state, authority),
  );
  const doctorUnit = getDoctorUnitLabel(state, authority);
  const doctorLabel = doctor?.label ?? "Doctor";

  return {
    overview: [
      {
        tone: "stale" as const,
        title: "Freshness review pending",
        description:
          "Live refresh telemetry is not connected in this worktree.",
      },
      {
        tone: "not-connected" as const,
        title: "Governed feeds unavailable",
        description:
          "Overview cards remain empty until governed contracts, freshness checks, and source reconciliation are wired.",
      },
      {
        tone: "not-configured" as const,
        title: "Target",
        description:
          "Targets are withheld until an approved configuration source is connected.",
        value: "Not configured",
      },
      {
        tone: "empty" as const,
        title: "Eligible OP to PET scope",
        description:
          petUnits > 0
            ? `${petUnits} eligible unit scopes are available for OP to PET navigation.`
            : "No authorized units in the current selection are PET-enabled.",
      },
    ],
    compliance: [
      {
        tone: "not-connected" as const,
        title: "Compliance data not connected",
        description:
          "This route preserves filters, breadcrumbing, and scope state only. No compliance metrics are rendered.",
      },
      {
        tone: "not-configured" as const,
        title: "Target",
        description:
          "Compliance targets must come from a governed configuration source.",
        value: "Not configured",
      },
    ],
    conversion: [
      {
        tone: "not-connected" as const,
        title: "Conversion feed not connected",
        description:
          "The OP to IP funnel shell is active, but governed conversion metrics are not exposed in this branch.",
      },
      {
        tone: "not-configured" as const,
        title: "Target",
        description:
          "Conversion targets are intentionally withheld rather than shown as zero.",
        value: "Not configured",
      },
    ],
    advised: [
      {
        tone: "empty" as const,
        title: "No scoped doctor records loaded",
        description:
          "Advised workflow shells are available, but no governed doctor-level rows are connected in this worktree.",
      },
      {
        tone: "not-configured" as const,
        title: "Target",
        description:
          "Sign-off targets remain unconfigured in the isolated shell slice.",
        value: "Not configured",
      },
    ],
    pipeline: [
      {
        tone: "error" as const,
        title: "Pipeline contract missing",
        description:
          "The pipeline route is reserved, but the protected source contract has not been bound in this worktree.",
      },
      {
        tone: "not-configured" as const,
        title: "Target",
        description:
          "Pipeline targets remain explicitly unconfigured until a trusted source is attached.",
        value: "Not configured",
      },
    ],
    slm: [
      {
        tone: "not-connected" as const,
        title: "SLM metrics withheld",
        description:
          "SLM conversion shells are present, but live service-line volumes are not connected here.",
      },
      {
        tone: "not-configured" as const,
        title: "Target",
        description: "SLM targets are intentionally marked as not configured.",
        value: "Not configured",
      },
    ],
    reports: [
      {
        tone: "not-connected" as const,
        title: "Reports unavailable",
        description:
          "The report builder shell is present, but governed previews and downloads are not connected here.",
      },
      {
        tone: "empty" as const,
        title: "Generate report",
        description:
          "Department, doctor, and date shell state are preserved, but no governed preview or export is produced in this partition.",
        value: "Unavailable",
      },
    ],
    settings: [
      {
        tone: "not-connected" as const,
        title: "Settings unavailable",
        description:
          "The settings shell is present, but governed configuration and access writes are not connected here.",
      },
    ],
    doctor: [
      {
        tone: "not-connected" as const,
        title: doctor
          ? `${doctor.label} detail not connected`
          : "Doctor detail not connected",
        description: doctorUnit
          ? `${doctorLabel} is scoped through ${doctorUnit}. Governed doctor-level detail is withheld in this shell slice.`
          : "Governed doctor-level detail is withheld in this shell slice.",
      },
      {
        tone: "not-configured" as const,
        title: "Target",
        description:
          "Doctor targets are not configured in this isolated shell branch.",
        value: "Not configured",
      },
    ],
  }[state.view];
}

type ContentOutletProps = {
  authority: ShellAuthority;
  state: ShellUrlState;
  onOpenDoctorView?: () => void;
};

export function ContentOutlet({
  authority,
  state,
  onOpenDoctorView,
}: ContentOutletProps) {
  const meta = VIEW_META[state.view];
  const cards = placeholderDeck(state, authority);

  return (
    <section className="content-outlet" aria-labelledby="content-title">
      <div className="sec-title">
        <h2 id="content-title">{meta.title}</h2>
        <div className="rule" />
        <p className="note">{meta.description}</p>
      </div>
      <div className="status-grid">
        {cards.map((card) => (
          <StatusCard key={`${state.view}-${card.title}`} {...card} />
        ))}
      </div>
      {state.view === "reports" ? (
        <div className="status-card__actions">
          <button disabled type="button">
            Generate report (unavailable)
          </button>
        </div>
      ) : null}
      {state.view !== "doctor" ? (
        <div className="drill-card">
          <div>
            <p className="drill-card__eyebrow">Scoped drill</p>
            <h3>Doctor route</h3>
            <p>
              Use the current scope and filters to prove breadcrumbing, URL
              restoration, and shell back behavior without exposing patient
              data.
            </p>
          </div>
          <button
            className="text-link text-link-button"
            type="button"
            onClick={() => {
              onOpenDoctorView?.();
            }}
          >
            Open doctor view
          </button>
        </div>
      ) : null}
    </section>
  );
}
