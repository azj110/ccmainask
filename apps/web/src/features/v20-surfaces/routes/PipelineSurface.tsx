import { useState } from "react";
import type { ShellUrlState } from "../../../shell/types.js";
import { SOURCE_PROVEN_TOOLTIP_TEXT } from "../../help-tooltips/source-proven-tooltips.js";
// ponytail: synthetic sandbox data until real governed sources are wired.
import {
  buildPipelineDemo,
  buildTrendSeries,
  formatCount,
  formatLacs,
  formatPct,
} from "../demo-data.js";
import type {
  FeatureModalDefinition,
  FeatureViewMode,
} from "../feature-state.js";
import {
  DemoTrendList,
  MetricCardButton,
  ReadOnlyMetricCard,
  SectionTitle,
  SurfaceDialog,
  SurfaceModeToggle,
  SurfacePanel,
  TableShell,
} from "../primitives.js";

const PIPELINE_MODAL_REGISTRY: Record<string, FeatureModalDefinition> = {
  pipelineValue: {
    key: "pipelineValue",
    title: "Pipeline value — UHID detail",
    subtitle: "All open leads; governed UHID detail unavailable.",
    bodyTitle: "Governed pipeline detail unavailable",
    description:
      "The source card-to-detail flow is preserved, but UHID-level pipeline records are not connected in this worktree.",
  },
  staleLeads: {
    key: "staleLeads",
    title: "Stale leads — UHID detail",
    subtitle: "Lead age over 14 days; governed UHID detail unavailable.",
    bodyTitle: "Governed stale-lead detail unavailable",
    description:
      "The source drill entry point is preserved, but stale lead records and filters are not connected here.",
  },
  estimateCoverage: {
    key: "estimateCoverage",
    title: "Estimate coverage — UHID detail",
    subtitle: "Leads with and without an estimate given.",
    bodyTitle: "Governed estimate detail unavailable",
    description:
      "The source detail surface is preserved, but estimate coverage rows are not connected in this worktree.",
  },
  leadAge: {
    key: "leadAge",
    title: "Pipeline by lead age — UHID detail",
    subtitle: "Open leads across age buckets.",
    bodyTitle: "Governed lead-age detail unavailable",
    description:
      "The chart detail shell is preserved, but age-bucket records are not connected in this worktree.",
  },
  challenge: {
    key: "challenge",
    title: "Pipeline by challenge — UHID detail",
    subtitle: "Open leads by challenge state.",
    bodyTitle: "Governed challenge detail unavailable",
    description:
      "The chart detail shell is preserved, but challenge-state records are not connected in this worktree.",
  },
  full: {
    key: "full",
    title: "Pipeline — UHID-level detail",
    subtitle: "Snapshot detail requires governed open-lead rows.",
    bodyTitle: "Governed pipeline detail unavailable",
    description:
      "The full-detail modal shell is preserved, but open-lead records and inline filters are not connected here.",
    actionLabel: "Excel",
  },
};

export function PipelineSurface({ state }: { state: ShellUrlState }) {
  const [mode, setMode] = useState<FeatureViewMode>("pit");
  const [modalKey, setModalKey] = useState<
    keyof typeof PIPELINE_MODAL_REGISTRY | null
  >(null);
  const demo = buildPipelineDemo(state);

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
              description="Open advised leads are not connected in this worktree."
              title="Pipeline Volume"
              tone="teal"
              value={formatCount(demo.volume)}
            />
            <MetricCardButton
              description="Open the source UHID detail shell in a safe unavailable state."
              onClick={() => setModalKey("pipelineValue")}
              title="Pipeline Value"
              value={formatLacs(demo.valueLacs)}
            />
            <ReadOnlyMetricCard
              description="Average lead age is not connected in this worktree."
              title="Average Lead Age"
              tone="amber"
              value={`${demo.avgLeadAgeDays} d`}
            />
            <MetricCardButton
              description="Open the source stale-lead shell in a safe unavailable state."
              onClick={() => setModalKey("staleLeads")}
              title="Stale share (>14 d)"
              tone="red"
              value={formatPct(demo.stalePct)}
            />
            <MetricCardButton
              description="Open the source estimate-detail shell in a safe unavailable state."
              onClick={() => setModalKey("estimateCoverage")}
              title="Estimate coverage"
              tone="red"
              value={formatPct(demo.estimatePct)}
            />
            <ReadOnlyMetricCard
              description="Challenge tagging detail is not connected in this worktree."
              helpText={SOURCE_PROVEN_TOOLTIP_TEXT.pipelineNotMarked}
              title="Not marked"
              tone="amber"
              value={formatCount(demo.notMarked)}
            />
          </div>
        ) : (
          <div className="surface-grid surface-grid--trend">
            {[
              { title: "Pipeline Volume", base: demo.volume, pct: false },
              { title: "Pipeline Value", base: demo.valueLacs, pct: false },
              {
                title: "Average Lead Age",
                base: demo.avgLeadAgeDays,
                pct: false,
              },
              { title: "Stale share (>14 d)", base: demo.stalePct, pct: true },
              { title: "Estimate coverage", base: demo.estimatePct, pct: true },
              { title: "Not marked", base: demo.notMarked, pct: false },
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

      <article className="surface-inline-card surface-inline-card--warn">
        <div>
          <p className="surface-inline-card__eyebrow">Stale and valuable</p>
          <h4>Work queue unavailable</h4>
          <p>
            Value, age, and assignee rows require governed pipeline records.
          </p>
        </div>
        <button disabled type="button">
          Work now unavailable
        </button>
      </article>

      <div className="surface-grid surface-grid--split">
        <MetricCardButton
          description="Open the source lead-age detail shell in a safe unavailable state."
          onClick={() => setModalKey("leadAge")}
          title="Lead age distribution"
        />
        <MetricCardButton
          description="Open the source challenge detail shell in a safe unavailable state."
          onClick={() => setModalKey("challenge")}
          title="Challenge-wise pipeline"
        />
      </div>

      <SectionTitle
        note="Filter by SLM above; full UHID detail."
        title="SLM-wise pipeline"
      />
      <div className="surface-action-row">
        <button type="button" onClick={() => setModalKey("full")}>
          full UHID detail
        </button>
      </div>
      <TableShell
        columns={[
          "SLM",
          "Department",
          "Doctor",
          "Volume",
          "Vol Share",
          "Value Rs L",
          "Value Share",
          "Avg Lead Age",
        ]}
        emptyMessage="Governed SLM, department, doctor, and lead rows are not connected in this worktree."
      >
        {demo.slmRows.map((row) => (
          <tr key={row.slm}>
            <td>{row.slm}</td>
            <td>{row.department}</td>
            <td>{row.doctor}</td>
            <td>{formatCount(row.volume)}</td>
            <td>{formatPct(row.volShare)}</td>
            <td>{row.valueLacs.toFixed(1)}</td>
            <td>{formatPct(row.valueShare)}</td>
            <td>{`${row.avgLeadAge} d`}</td>
          </tr>
        ))}
      </TableShell>

      <SurfaceDialog
        modal={modalKey ? PIPELINE_MODAL_REGISTRY[modalKey] : null}
        onClose={() => setModalKey(null)}
      />
    </section>
  );
}
