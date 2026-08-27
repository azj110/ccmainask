import { useState } from "react";
import type { ShellUrlState } from "../../../shell/types.js";
import { SOURCE_PROVEN_TOOLTIP_TEXT } from "../../help-tooltips/source-proven-tooltips.js";
import type { FeatureModalDefinition } from "../feature-state.js";
import {
  EmptyState,
  ReadOnlyMetricCard,
  SectionTitle,
  SurfaceDialog,
  TableShell,
} from "../primitives.js";

const SLM_MODAL_REGISTRY: Record<string, FeatureModalDefinition> = {
  slmcalls: {
    key: "slmcalls",
    title: "Call Coverage — Full Detail",
    subtitle:
      "Every advised lead with its follow-up status requires governed rows.",
    bodyTitle: "Governed SLM call detail unavailable",
    description:
      "The source modal shell is preserved, but call-coverage rows and filters are not connected in this worktree.",
  },
  slmconv: {
    key: "slmconv",
    title: "Total Leads Converted — Full Detail",
    subtitle: "Won leads, organic vs SLM-driven, require governed rows.",
    bodyTitle: "Governed SLM conversion detail unavailable",
    description:
      "The source modal shell is preserved, but converted-lead rows and filters are not connected here.",
  },
};

const PERIOD_COLUMNS = [
  "Current",
  "Previous 1",
  "Previous 2",
  "Previous 3",
  "Previous 4",
  "Previous 5",
];

export function SlmSurface({ state }: { state: ShellUrlState }) {
  void state;
  const [modalKey, setModalKey] = useState<
    keyof typeof SLM_MODAL_REGISTRY | null
  >(null);

  return (
    <section
      className="content-outlet surface-route"
      aria-labelledby="content-title"
    >
      <SectionTitle title="Output Metrics" />
      <div className="surface-grid surface-grid--metrics">
        {[
          { title: "Total OPD Captured" },
          { title: "Total Advised Leads" },
          { title: "Won" },
          { title: "Lost" },
          { title: "Pipeline" },
          { title: "Pipeline Value" },
          {
            title: "SLM Incentive",
            helpText: SOURCE_PROVEN_TOOLTIP_TEXT.slmIncentive,
          },
        ].map((card, index) => (
          <ReadOnlyMetricCard
            key={card.title}
            description="Governed SLM output metrics are not connected in this worktree."
            helpText={card.helpText}
            title={card.title}
            tone={
              index === 0 || index === 1 || index === 2
                ? "teal"
                : index === 3
                  ? "red"
                  : index === 4 || index === 5
                    ? "amber"
                    : "default"
            }
          />
        ))}
      </div>

      <TableShell
        columns={["Metrics", ...PERIOD_COLUMNS]}
        emptyMessage="Governed period-on-period SLM metrics are not connected in this worktree."
      />

      <SectionTitle title="Input Metrics" />
      <div className="surface-slm-actions">
        <label className="filter-field">
          <span>Status</span>
          <select aria-label="SLM input status" disabled value="all">
            <option value="all">All leads</option>
          </select>
        </label>
      </div>

      <TableShell
        columns={[
          <>
            <span>Call Coverage</span>{" "}
            <button
              aria-label="Call Coverage Full Detail View"
              className="surface-inline-link"
              type="button"
              onClick={() => setModalKey("slmcalls")}
            >
              Full Detail View
            </button>
          </>,
          ...PERIOD_COLUMNS,
        ]}
        emptyMessage="Governed call-coverage metrics are not connected in this worktree."
      />

      <TableShell
        columns={[
          <>
            <span>Total Leads Converted</span>{" "}
            <button
              aria-label="Total Leads Converted Full Detail View"
              className="surface-inline-link"
              type="button"
              onClick={() => setModalKey("slmconv")}
            >
              Full Detail View
            </button>
          </>,
          "Current",
          "Previous 1",
          "Previous 2",
          "Previous 3",
        ]}
        emptyMessage="Governed conversion split metrics are not connected in this worktree."
      />

      <SectionTitle title="Detailed SLM Conversion Report" />
      <TableShell
        columns={[
          "SLM",
          "Total OPD Captured",
          "Advised From Captured",
          "Won",
          "Won (%)",
          "Lost",
          "Lost (%)",
          "Pipeline",
          "Pipeline (%)",
          "Prescription capture (%)",
          "Advised to IP (%)",
        ]}
        emptyMessage="Governed SLM assignee rows are not connected in this worktree."
      />

      <article className="surface-chart-card">
        <h3>Insights</h3>
        <EmptyState
          description="Insight narratives that depend on staff performance rows are intentionally withheld in this worktree."
          title="No data"
        />
      </article>

      <SurfaceDialog
        modal={modalKey ? SLM_MODAL_REGISTRY[modalKey] : null}
        onClose={() => setModalKey(null)}
      />
    </section>
  );
}
