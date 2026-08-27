import { useMemo, useState } from "react";
import type { ShellUrlState } from "../../../shell/types.js";
import type { AdvisedServiceKey } from "../feature-state.js";
import { ADVISED_SERVICES, selectAdvisedService } from "../feature-state.js";
import {
  EmptyState,
  ExpandableUnavailableRow,
  SectionTitle,
  SurfacePanel,
  TableShell,
} from "../primitives.js";

function getServiceLabel(key: AdvisedServiceKey): string {
  return (
    ADVISED_SERVICES.find((service) => service.key === key)?.label ?? "OP to IP"
  );
}

export function AdvisedSurface({ state }: { state: ShellUrlState }) {
  void state;
  const [{ activeService, isDepartmentOpen }, setSurfaceState] = useState({
    activeService: "opip" as AdvisedServiceKey,
    isDepartmentOpen: false,
  });
  const selectedServiceLabel = useMemo(
    () => getServiceLabel(activeService),
    [activeService],
  );

  return (
    <section
      className="content-outlet surface-route"
      aria-labelledby="content-title"
    >
      <SectionTitle
        note="Click a service to drill into its trend, breakup, departments, and procedures."
        title="Service-Level Advisory"
      />
      <div className="surface-service-grid">
        {ADVISED_SERVICES.map((service) => (
          <button
            key={service.key}
            aria-label={service.label}
            aria-pressed={activeService === service.key}
            className={`surface-service-card ${activeService === service.key ? "on" : ""}`}
            type="button"
            onClick={() =>
              setSurfaceState((current) =>
                selectAdvisedService(current, service.key),
              )
            }
          >
            <span className="surface-service-card__eyebrow">
              {service.description}
            </span>
            <span className="surface-service-card__title">{service.label}</span>
            <span className="surface-service-card__value">Not configured</span>
            <span className="surface-service-card__description">
              Governed advised detail is not connected in this worktree.
            </span>
          </button>
        ))}
      </div>

      <SurfacePanel title={`${selectedServiceLabel} - Advisory Overview`}>
        <div className="surface-grid surface-grid--split">
          <article className="surface-chart-card">
            <h4>{selectedServiceLabel} Advised % - Monthly Trend</h4>
            <EmptyState
              description="Governed advised trend history is not connected in this worktree."
              title="No data"
            />
          </article>
          <article className="surface-chart-card">
            <h4>Surgical vs Medical Advice Breakup</h4>
            <EmptyState
              description="Governed breakup detail is not connected in this worktree."
              title="No data"
            />
          </article>
        </div>
      </SurfacePanel>

      <SectionTitle title="Department and Doctor Advices Report" />
      <TableShell
        columns={[
          "Department",
          "OPD Captured",
          "Advised from Captured",
          "Advised %",
          "Admitted from Advised %",
          "BIC",
        ]}
        emptyMessage="Governed advised detail is not connected in this worktree."
      >
        <ExpandableUnavailableRow
          buttonLabel="Advised department drill unavailable"
          colSpan={6}
          description="Doctor-level advisory detail is not connected."
          isOpen={isDepartmentOpen}
          onToggle={() =>
            setSurfaceState((current) => ({
              ...current,
              isDepartmentOpen: !current.isDepartmentOpen,
            }))
          }
        />
      </TableShell>

      <div className="surface-grid surface-grid--split">
        <article className="surface-chart-card">
          <h4>Top 5 Advised Procedures and Surgeries</h4>
          <EmptyState
            description="Procedure-level advised rows are not connected in this worktree."
            title="No data"
          />
        </article>
        <article className="surface-chart-card">
          <h4>Top 5 Diagnosis - Medical Management</h4>
          <EmptyState
            description="Diagnosis-level advised rows are not connected in this worktree."
            title="No data"
          />
        </article>
      </div>
    </section>
  );
}
