import { useState } from "react";
import type { ShellUrlState } from "../../../shell/types.js";
import type {
  FeatureModalDefinition,
  FeatureViewMode,
} from "../feature-state.js";
import { SOURCE_PROVEN_TOOLTIP_TEXT } from "../../help-tooltips/source-proven-tooltips.js";
// ponytail: synthetic sandbox data until real governed sources are wired.
import {
  buildComplianceDemo,
  buildTrendSeries,
  formatCount,
  formatPct,
} from "../demo-data.js";
import {
  DemoTrendList,
  ExpandableUnavailableRow,
  MetricCardButton,
  ReadOnlyMetricCard,
  SectionTitle,
  SurfaceDialog,
  SurfaceModeToggle,
  SurfacePanel,
  TableShell,
} from "../primitives.js";

const COMPLIANCE_MODALS: Record<string, FeatureModalDefinition> = {
  capnotbilled: {
    key: "capnotbilled",
    title: "Recon — captured but not billed",
    subtitle: "Direct revenue recovery list; hand to billing today.",
    bodyTitle: "Governed reconciliation rows unavailable",
    description:
      "The v20 modal entry point is preserved, but patient-level reconciliation rows are not connected in this worktree.",
  },
  billednotcap: {
    key: "billednotcap",
    title: "Recon — billed but not captured",
    subtitle:
      "OPDs billed in HIS with no OCTA digitisation; the compliance gap, patient by patient.",
    bodyTitle: "Governed compliance gap rows unavailable",
    description:
      "The route keeps the source modal shell and close semantics, but doctor and patient-level exceptions are not connected here.",
  },
};

export function ComplianceSurface({ state }: { state: ShellUrlState }) {
  const [mode, setMode] = useState<FeatureViewMode>("pit");
  const [isDepartmentOpen, setIsDepartmentOpen] = useState(false);
  const [modalKey, setModalKey] = useState<
    keyof typeof COMPLIANCE_MODALS | null
  >(null);

  const modal = modalKey ? COMPLIANCE_MODALS[modalKey] : null;
  const demo = buildComplianceDemo(state);

  return (
    <section
      className="content-outlet surface-route"
      aria-labelledby="page-title"
    >
      <SurfaceModeToggle mode={mode} onChange={setMode} />
      <SurfacePanel title={mode === "pit" ? "Point in Time" : "Trendline"}>
        {mode === "pit" ? (
          <div className="surface-grid surface-grid--metrics">
            <ReadOnlyMetricCard
              description="HIS consult volume is not connected."
              helpText={SOURCE_PROVEN_TOOLTIP_TEXT.complianceOpdBilled}
              title="OPD Billed"
              value={formatCount(demo.billed)}
            />
            <ReadOnlyMetricCard
              description="OCTA capture volume is not connected."
              helpText={SOURCE_PROVEN_TOOLTIP_TEXT.complianceOpdCaptured}
              title="OPD Captured"
              tone="teal"
              value={formatCount(demo.captured)}
            />
            <ReadOnlyMetricCard
              description="Compliance is withheld until governed data is attached."
              title="Compliance Rate"
              tone="amber"
              value={formatPct(demo.complianceRate)}
            />
            <ReadOnlyMetricCard
              description="Source split is unavailable in this worktree."
              helpText={SOURCE_PROVEN_TOOLTIP_TEXT.complianceCapturedSplit}
              title="EMR vs OCTA Captured"
              tone="teal"
              value={`${formatPct(100 - demo.octaShare)} / ${formatPct(demo.octaShare)}`}
            />
            <MetricCardButton
              description="Open the source recon surface in a safe unavailable state."
              onClick={() => setModalKey("capnotbilled")}
              title="Capture, not billed"
              tone="red"
              value={formatCount(demo.capNotBilled)}
            />
            <MetricCardButton
              description="Open the source recon surface in a safe unavailable state."
              onClick={() => setModalKey("billednotcap")}
              title="Billed, not captured"
              value={formatCount(demo.billedNotCap)}
            />
          </div>
        ) : (
          <div className="surface-grid surface-grid--trend">
            {[
              { title: "OPD Billed", base: demo.billed, pct: false },
              { title: "OPD Captured", base: demo.captured, pct: false },
              {
                title: "Compliance Rate %",
                base: demo.complianceRate,
                pct: true,
              },
              {
                title: "OCTA Share of Captured %",
                base: demo.octaShare,
                pct: true,
              },
              {
                title: "Capture, not billed",
                base: demo.capNotBilled,
                pct: false,
              },
              {
                title: "Billed, not captured",
                base: demo.billedNotCap,
                pct: false,
              },
            ].map(({ title, base, pct }) => (
              <article key={title} className="surface-trend-card">
                <h4>{title}</h4>
                <DemoTrendList
                  points={buildTrendSeries(state, title, base, pct)}
                />
              </article>
            ))}
          </div>
        )}
      </SurfacePanel>

      <SectionTitle
        note="Click a department to drill to doctors."
        title="Detailed Compliance Report"
      />
      <div className="surface-action-row">
        <button disabled type="button">
          Action: alert a department SLM unavailable
        </button>
      </div>
      <TableShell
        columns={[
          "Department",
          "Billed",
          "Captured",
          "Compliance %",
          "OCTA / EMR split",
          "Share of OPD",
        ]}
        emptyMessage="Governed detail is not connected in this worktree."
      >
        {demo.deptRows.map((row) => (
          <tr key={row.department}>
            <td>{row.department}</td>
            <td>{formatCount(row.billed)}</td>
            <td>{formatCount(row.captured)}</td>
            <td>{formatPct(row.compliance)}</td>
            <td>{row.octaSplit}</td>
            <td>{formatPct(row.opdShare)}</td>
          </tr>
        ))}
        <ExpandableUnavailableRow
          buttonLabel="Department drill unavailable"
          colSpan={6}
          description="Doctor-level compliance detail is not connected."
          isOpen={isDepartmentOpen}
          onToggle={() => setIsDepartmentOpen((open) => !open)}
        />
      </TableShell>

      <SectionTitle title="Coordinator Compliance Report" />
      <div className="surface-action-row">
        <button disabled type="button">
          Action: alert a coordinator SLM unavailable
        </button>
      </div>
      <TableShell
        columns={[
          "Coordinator",
          "Dept",
          "Doctor",
          "Doctor's Billed",
          "Captured",
          "Compliance %",
        ]}
        emptyMessage="Coordinator, doctor, and department masters are not connected in this worktree."
      >
        {demo.coordinatorRows.map((row) => (
          <tr key={row.coordinator}>
            <td>{row.coordinator}</td>
            <td>{row.department}</td>
            <td>{row.doctor}</td>
            <td>{formatCount(row.billed)}</td>
            <td>{formatCount(row.captured)}</td>
            <td>{formatPct(row.compliance)}</td>
          </tr>
        ))}
      </TableShell>

      <SurfaceDialog modal={modal} onClose={() => setModalKey(null)} />
    </section>
  );
}
