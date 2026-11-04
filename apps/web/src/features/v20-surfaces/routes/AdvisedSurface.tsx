import { useEffect, useMemo, useRef, useState } from "react";
import type { ShellUrlState } from "../../../shell/types.js";
import type { AdvisedServiceKey } from "../feature-state.js";
import { ADVISED_SERVICES, selectAdvisedService } from "../feature-state.js";
// ponytail: synthetic sandbox data until real governed sources are wired.
import {
  buildAdvisedDemo,
  buildTrendSeries,
  formatCount,
  formatPct,
} from "../demo-data.js";
import {
  DemoTrendList,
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

export function AdvisedSurface({
  state,
  petEnabled = false,
}: {
  state: ShellUrlState;
  petEnabled?: boolean;
}) {
  const [{ activeService, isDepartmentOpen }, setSurfaceState] = useState({
    activeService: "opip" as AdvisedServiceKey,
    isDepartmentOpen: false,
  });
  const demo = buildAdvisedDemo(state);
  const visibleService =
    !petEnabled && activeService === "pet" ? "opip" : activeService;
  const services = petEnabled
    ? ADVISED_SERVICES
    : ADVISED_SERVICES.filter((service) => service.key !== "pet");
  const petHadFocus = useRef(false);
  const opipRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (petEnabled) return;
    if (activeService === "pet")
      setSurfaceState((current) => selectAdvisedService(current, "opip"));
    if (petHadFocus.current) {
      opipRef.current?.focus();
      petHadFocus.current = false;
    }
  }, [petEnabled, activeService]);
  const selectedServiceLabel = useMemo(
    () => getServiceLabel(visibleService),
    [visibleService],
  );

  return (
    <section
      className="content-outlet surface-route"
      aria-labelledby="page-title"
    >
      <SectionTitle
        note="Click a service to drill into its trend, breakup, departments, and procedures."
        title="Service-Level Advisory"
      />
      <div className="surface-service-grid">
        {services.map((service) => (
          <button
            key={service.key}
            ref={service.key === "opip" ? opipRef : undefined}
            aria-label={service.label}
            aria-pressed={visibleService === service.key}
            className={`surface-service-card ${visibleService === service.key ? "on" : ""}`}
            type="button"
            onClick={() =>
              setSurfaceState((current) =>
                selectAdvisedService(current, service.key),
              )
            }
            onFocus={() => {
              if (service.key === "pet") petHadFocus.current = true;
            }}
            onBlur={() => {
              if (service.key === "pet") petHadFocus.current = false;
            }}
          >
            <span className="surface-service-card__eyebrow">
              {service.description}
            </span>
            <span className="surface-service-card__title">{service.label}</span>
            <span className="surface-service-card__value">
              {demo.serviceValues[service.key] ?? "Not configured"}
            </span>
            <span className="surface-service-card__description">
              Sandbox advised rate for the selected window.
            </span>
          </button>
        ))}
      </div>

      <SurfacePanel title={`${selectedServiceLabel} - Advisory Overview`}>
        <div className="surface-grid surface-grid--split">
          <article className="surface-chart-card">
            <h3>{selectedServiceLabel} Advised % - Monthly Trend</h3>
            <DemoTrendList
              points={buildTrendSeries(
                state,
                `advised:${visibleService}`,
                Number.parseFloat(demo.serviceValues[visibleService] ?? "10"),
                true,
              )}
            />
          </article>
          <article className="surface-chart-card">
            <h3>Surgical vs Medical Advice Breakup</h3>
            <DemoTrendList
              points={[
                { label: "Surgical", value: "58.0%", share: 58 },
                { label: "Medical", value: "42.0%", share: 42 },
              ]}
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
        {demo.deptRows.map((row) => (
          <tr key={row.department}>
            <td>{row.department}</td>
            <td>{formatCount(row.captured)}</td>
            <td>{formatCount(row.advised)}</td>
            <td>
              {formatPct(
                row.captured > 0 ? (row.advised / row.captured) * 100 : 0,
              )}
            </td>
            <td>{formatPct(row.admittedPct)}</td>
            <td>{formatCount(row.bic)}</td>
          </tr>
        ))}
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
          <h3>Top 5 Advised Procedures and Surgeries</h3>
          <DemoTrendList
            points={[
              { label: "TKR (B/L)", value: "34", share: 100 },
              { label: "PTCA", value: "29", share: 85 },
              { label: "Lap Chole", value: "24", share: 71 },
              { label: "CABG", value: "18", share: 53 },
              { label: "TURP", value: "12", share: 35 },
            ]}
          />
        </article>
        <article className="surface-chart-card">
          <h3>Top 5 Diagnosis - Medical Management</h3>
          <DemoTrendList
            points={[
              { label: "Dengue", value: "41", share: 100 },
              { label: "LRTI", value: "33", share: 80 },
              { label: "Acute gastroenteritis", value: "27", share: 66 },
              { label: "CVA", value: "19", share: 46 },
              { label: "DKA", value: "11", share: 27 },
            ]}
          />
        </article>
      </div>
    </section>
  );
}
