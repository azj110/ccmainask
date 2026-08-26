import { getDoctorById } from "./authority.js";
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
    windowLabel: "1-4 Jul 2026 / Morning brief",
    description:
      "v20 shell scaffold for the Command Center. No governed patient metrics are rendered in this isolated worktree.",
  },
  compliance: {
    title: "Prescription Capture Compliance",
    crumb: "OCTA App / OPD Digitisation",
    windowLabel: "1-4 Jul 2026",
    description:
      "Shell route for the compliance layer. Live compliance metrics are not connected here.",
  },
  conversion: {
    title: "Conversion Analysis",
    crumb: "OP to IP Funnel / All Specialties",
    windowLabel: "1-4 Jul 2026",
    description:
      "Conversion shell route. Metric wiring is intentionally absent until governed sources are connected.",
  },
  advised: {
    title: "Admission Advisory",
    crumb: "IP Advised / Marking and Sign-off",
    windowLabel: "1-4 Jul 2026",
    description:
      "Advised shell route. This slice preserves navigation and filters without synthetic volumes.",
  },
  pipeline: {
    title: "Admission Pipeline",
    crumb: "Open Surgical Opportunities",
    windowLabel: "Snapshot / 4 Jul 2026",
    description:
      "Pipeline shell route. Connection contracts are not configured in this worktree.",
  },
  slm: {
    title: "SLM Conversion Analysis",
    crumb: "Service Line Managers / Inputs and Outputs",
    windowLabel: "1-19 Jun 2026 / Aster",
    description:
      "SLM shell route. Service-level metrics are held back until integration is authorized.",
  },
  doctor: {
    title: "Doctor performance",
    crumb: "Scoped doctor detail",
    windowLabel: "1-4 Jul 2026 / Scoped",
    description:
      "Doctor shell route. Detailed records are intentionally withheld in this isolated shell slice.",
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
  const doctor = getDoctorById(state.doctor);
  const doctorUnit = getDoctorUnitLabel(state.doctor);
  const doctorLabel = doctor?.label ?? "Doctor";

  return {
    overview: [
      {
        tone: "stale" as const,
        title: "Freshness review pending",
        description:
          "The v20 shell was mapped from the July 2026 reference. Live refresh telemetry is not connected in this worktree.",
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
          <a
            className="text-link"
            href="#doctor-view"
            onClick={(event) => {
              event.preventDefault();
              onOpenDoctorView?.();
            }}
          >
            Open doctor view
          </a>
        </div>
      ) : null}
    </section>
  );
}
