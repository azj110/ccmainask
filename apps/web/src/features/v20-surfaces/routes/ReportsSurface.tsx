import { useEffect, useState } from "react";
import type { ShellUrlState } from "../../../shell/types.js";
import {
  CHART_TYPE_OPTIONS,
  REPORT_BUILDER_METRIC_PLACEHOLDER,
  REPORT_GROUP_BY_OPTIONS,
  createInitialReportsDraft,
  getGovernedDraftScopeKey,
  getDraftReportUnitOptions,
} from "../governed-draft-state.js";
import {
  SectionTitle,
  SurfaceFieldset,
  SurfaceNotice,
  SurfacePanel,
  SurfaceSelectField,
  TableShell,
} from "../primitives.js";

export function ReportsSurface({ state }: { state: ShellUrlState }) {
  const [draft, setDraft] = useState(() => createInitialReportsDraft(state));
  const draftScopeKey = getGovernedDraftScopeKey(state);
  const unitOptions = getDraftReportUnitOptions();

  useEffect(() => {
    setDraft(createInitialReportsDraft(state));
  }, [draftScopeKey]);

  return (
    <section
      className="content-outlet surface-route"
      aria-labelledby="content-title"
    >
      <SurfaceNotice title="Draft only">
        Governed persistence unavailable.
        <br />
        Report drafts reset on scope change, route change, sign-out, or remount.
        <br />
        The report builder shell is available, but governed report generation is
        pending.
      </SurfaceNotice>

      <SectionTitle
        note="Department and Doctor are always included. Column, preview, and export data remain governed-only."
        title="Custom Report Builder"
      />
      <SurfaceFieldset
        legend="Report scope"
        note="Not configured values remain disabled or schema-only."
      >
        <SurfaceSelectField
          description="Not configured. Governed report-unit inventory unavailable."
          disabled
          id="rep-unit"
          label="Unit"
          options={unitOptions}
          value={draft.reportUnit}
        />
      </SurfaceFieldset>
      <SurfaceFieldset
        legend="Chart (optional)"
        note="Metric and data rows are not configured in this worktree."
      >
        <SurfaceSelectField
          description="Draft only. Chart intent is previewed without data."
          id="cb-chart-type"
          label="Chart type"
          options={[...CHART_TYPE_OPTIONS]}
          value={draft.chartType}
          onChange={(value) =>
            setDraft((current) => ({
              ...current,
              chartType: value as (typeof CHART_TYPE_OPTIONS)[number]["value"],
            }))
          }
        />
        <SurfaceSelectField
          description="Not configured."
          disabled
          id="cb-chart-metric"
          label="Metric"
          options={[{ value: "", label: REPORT_BUILDER_METRIC_PLACEHOLDER }]}
          value={draft.chartMetric}
        />
        <SurfaceSelectField
          description="Draft only. Preview remains schema-only."
          id="cb-chart-group"
          label="Group by"
          options={[...REPORT_GROUP_BY_OPTIONS]}
          value={draft.chartGroup}
          onChange={(value) =>
            setDraft((current) => ({
              ...current,
              chartGroup:
                value as (typeof REPORT_GROUP_BY_OPTIONS)[number]["value"],
            }))
          }
        />
      </SurfaceFieldset>
      <div className="surface-action-row">
        <button disabled type="button">
          Generate report (unavailable)
        </button>
        <span className="filterbar-note">
          Preview stays schema-only and never fetches or persists.
        </span>
      </div>

      <SurfacePanel title="Report preview schema">
        <dl className="surface-schema-summary">
          <div>
            <dt>Draft unit</dt>
            <dd>
              {unitOptions.find((option) => option.value === draft.reportUnit)
                ?.label ?? "Not configured"}
            </dd>
          </div>
          <div>
            <dt>Chart type</dt>
            <dd>
              {CHART_TYPE_OPTIONS.find(
                (option) => option.value === draft.chartType,
              )?.label ?? "None"}
            </dd>
          </div>
          <div>
            <dt>Metric</dt>
            <dd>{REPORT_BUILDER_METRIC_PLACEHOLDER}</dd>
          </div>
          <div>
            <dt>Group by</dt>
            <dd>
              {REPORT_GROUP_BY_OPTIONS.find(
                (option) => option.value === draft.chartGroup,
              )?.label ?? "Department"}
            </dd>
          </div>
        </dl>
        <TableShell
          columns={["Department", "Doctor"]}
          emptyMessage="Governed preview rows are unavailable. Schema only."
        />
      </SurfacePanel>
    </section>
  );
}
