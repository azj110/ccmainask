import { useState } from "react";
import { prettyDateRange } from "../../../shell/date.js";
import type { ShellUrlState } from "../../../shell/types.js";
import type {
  FeatureModalDefinition,
  FeatureViewMode,
} from "../feature-state.js";
import { SOURCE_PROVEN_TOOLTIP_TEXT } from "../../help-tooltips/source-proven-tooltips.js";
import {
  EmptyState,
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
  const windowText = prettyDateRange(state.from, state.to);

  return (
    <section
      className="content-outlet surface-route"
      aria-labelledby="content-title"
    >
      <SurfaceModeToggle mode={mode} onChange={setMode} />
      <SurfacePanel title={mode === "pit" ? "Point in Time" : "Trendline"}>
        {mode === "pit" ? (
          <div className="surface-grid surface-grid--metrics">
            <ReadOnlyMetricCard
              description="HIS consult volume is not connected."
              helpText={SOURCE_PROVEN_TOOLTIP_TEXT.complianceOpdBilled}
              title="OPD Billed"
            />
            <ReadOnlyMetricCard
              description="OCTA capture volume is not connected."
              helpText={SOURCE_PROVEN_TOOLTIP_TEXT.complianceOpdCaptured}
              title="OPD Captured"
              tone="teal"
            />
            <ReadOnlyMetricCard
              description="Compliance is withheld until governed data is attached."
              title="Compliance Rate"
              tone="amber"
            />
            <ReadOnlyMetricCard
              description="Source split is unavailable in this worktree."
              helpText={SOURCE_PROVEN_TOOLTIP_TEXT.complianceCapturedSplit}
              title="EMR vs OCTA Captured"
              tone="teal"
            />
            <MetricCardButton
              description="Open the source recon surface in a safe unavailable state."
              onClick={() => setModalKey("capnotbilled")}
              title="Capture, not billed"
              tone="red"
            />
            <MetricCardButton
              description="Open the source recon surface in a safe unavailable state."
              onClick={() => setModalKey("billednotcap")}
              title="Billed, not captured"
            />
          </div>
        ) : (
          <div className="surface-grid surface-grid--trend">
            {[
              "OPD Billed",
              "OPD Captured",
              "Compliance Rate %",
              "OCTA Share of Captured %",
              "Capture, not billed",
              "Billed, not captured",
            ].map((title) => (
              <article key={title} className="surface-trend-card">
                <h4>{title}</h4>
                <EmptyState
                  description={`Trend data for ${windowText} is not connected in this worktree.`}
                  title="Trendline"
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
      />

      <SurfaceDialog modal={modal} onClose={() => setModalKey(null)} />
    </section>
  );
}
