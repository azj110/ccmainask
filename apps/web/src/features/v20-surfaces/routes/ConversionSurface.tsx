import { useMemo, useState } from "react";
import type { ShellUrlState } from "../../../shell/types.js";
import type {
  ConversionColumnKey,
  ConversionTabKey,
  FeatureModalDefinition,
  FeatureViewMode,
} from "../feature-state.js";
import {
  CONVERSION_COLUMNS,
  CONVERSION_TABS,
  createInitialConversionColumnsState,
  createInitialConversionSortState,
  toggleConversionColumn,
  toggleSortDirection,
} from "../feature-state.js";
import {
  EmptyState,
  MetricCardButton,
  ReadOnlyMetricCard,
  SectionTitle,
  SurfaceDialog,
  SurfaceModeToggle,
  SurfacePanel,
} from "../primitives.js";

const CONVERSION_MODAL_REGISTRY: Record<string, FeatureModalDefinition> = {
  reconcile: {
    key: "reconcile",
    title: "Reconcile — admitted without advice",
    subtitle: "HIS admissions not present in the advised conversion slice.",
    bodyTitle: "Governed reconciliation rows unavailable",
    description:
      "The v20 reconciliation shell is preserved, but admitted-without-advice rows are not connected in this worktree.",
  },
  leadlost: {
    key: "leadlost",
    title: "Lost leads — UHID detail",
    subtitle:
      "Lead-lost detail requires governed rows and approved loss reasons.",
    bodyTitle: "Governed loss detail unavailable",
    description:
      "The modal interaction is preserved, but the route cannot render safe lost-lead detail without approved governed records.",
  },
  leadsource: {
    key: "leadsource",
    title: "Lead Source — UHID detail",
    subtitle: "Source field detail requires governed CRM rows.",
    bodyTitle: "Governed source detail unavailable",
    description:
      "The source modal entry point is preserved, but service-line and UHID detail is not connected here.",
  },
  oppleak: {
    key: "oppleak",
    title: "Why prescriptions are filled outside",
    subtitle: "Recoverable pharmacy leakage reasons require governed records.",
    bodyTitle: "Governed fulfilment detail unavailable",
    description:
      "The OPP leakage explanation surface is preserved, but route-level reason rows and affected records are not connected.",
  },
};

function ConversionReportTable({
  isChooserOpen,
  hiddenColumns,
  sortKey,
  sortDirection,
  onToggleColumn,
  onSort,
}: {
  isChooserOpen: boolean;
  hiddenColumns: ReadonlySet<ConversionColumnKey>;
  sortKey: ConversionColumnKey;
  sortDirection: "asc" | "desc";
  onToggleColumn: (column: ConversionColumnKey) => void;
  onSort: (column: ConversionColumnKey) => void;
}) {
  const visibleColumns = useMemo(
    () => CONVERSION_COLUMNS.filter((column) => !hiddenColumns.has(column.key)),
    [hiddenColumns],
  );

  return (
    <>
      {isChooserOpen ? (
        <div
          aria-label="Choose columns to display"
          className="surface-column-panel"
          role="group"
        >
          {CONVERSION_COLUMNS.map((column) => (
            <label
              key={column.key}
              className={`surface-column-panel__item ${column.key === "department" ? "is-locked" : ""}`}
            >
              <input
                aria-label={column.label}
                checked={!hiddenColumns.has(column.key)}
                disabled={column.key === "department"}
                type="checkbox"
                onChange={() => onToggleColumn(column.key)}
              />
              <span>{column.label}</span>
            </label>
          ))}
        </div>
      ) : null}

      <div className="tbl-wrap surface-table-wrap">
        <table className="surface-table">
          <thead>
            <tr>
              {visibleColumns.map((column) => (
                <th
                  key={column.key}
                  aria-sort={
                    sortKey === column.key
                      ? sortDirection === "asc"
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  <button
                    className="surface-sort-header"
                    type="button"
                    onClick={() => onSort(column.key)}
                  >
                    <span>{column.label}</span>
                    <span aria-hidden="true">
                      {sortKey === column.key
                        ? sortDirection === "asc"
                          ? "^"
                          : "v"
                        : "<>"}
                    </span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td
                className="surface-table__empty"
                colSpan={visibleColumns.length}
              >
                Governed conversion detail is not connected in this worktree.
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </>
  );
}

function AdmissionPanel({
  mode,
  isChooserOpen,
  hiddenColumns,
  sortKey,
  sortDirection,
  onOpenModal,
  onToggleChooser,
  onToggleColumn,
  onSort,
  onModeChange,
}: {
  mode: FeatureViewMode;
  isChooserOpen: boolean;
  hiddenColumns: ReadonlySet<ConversionColumnKey>;
  sortKey: ConversionColumnKey;
  sortDirection: "asc" | "desc";
  onOpenModal: (key: keyof typeof CONVERSION_MODAL_REGISTRY) => void;
  onToggleChooser: () => void;
  onToggleColumn: (column: ConversionColumnKey) => void;
  onSort: (column: ConversionColumnKey) => void;
  onModeChange: (mode: FeatureViewMode) => void;
}) {
  return (
    <>
      <SurfaceModeToggle mode={mode} onChange={onModeChange} />
      <SurfacePanel title={mode === "pit" ? "Point in Time" : "Trendline"}>
        {mode === "pit" ? (
          <div className="surface-grid surface-grid--metrics">
            {[
              "OPD Billed",
              "Captured",
              "Advised",
              "Converted",
              "Pipeline",
              "Lost",
            ].map((title, index) => (
              <ReadOnlyMetricCard
                key={title}
                description="Governed conversion metrics are not connected in this worktree."
                title={title}
                tone={
                  index === 1 || index === 3
                    ? "teal"
                    : index === 2 || index === 4
                      ? "amber"
                      : index === 5
                        ? "red"
                        : "default"
                }
              />
            ))}
          </div>
        ) : (
          <div className="surface-grid surface-grid--trend">
            {[
              "OPD Billed",
              "Capture %",
              "Advised %",
              "Advised to IP Conversion %",
              "OP to IP %",
              "Lost %",
            ].map((title) => (
              <article key={title} className="surface-trend-card">
                <h4>{title}</h4>
                <EmptyState
                  description="Trendline series are withheld until governed conversion history is attached."
                  title="Trendline"
                />
              </article>
            ))}
          </div>
        )}

        <div className="surface-inline-card">
          <div>
            <p className="surface-inline-card__eyebrow">Hospital Actuals</p>
            <h4>HIS</h4>
            <p>
              Protected admission metrics remain unavailable in this worktree.
            </p>
          </div>
          <button type="button" onClick={() => onOpenModal("reconcile")}>
            Reconcile admission data
          </button>
        </div>
      </SurfacePanel>

      <SectionTitle title="Conversion report" />
      <div className="surface-action-row">
        <button
          aria-expanded={isChooserOpen}
          type="button"
          onClick={onToggleChooser}
        >
          Choose columns
        </button>
        <button disabled type="button">
          View: all columns unavailable
        </button>
        <button disabled type="button">
          Download view (Excel) unavailable
        </button>
        <span className="filterbar-note">Click a column header to sort.</span>
      </div>
      <ConversionReportTable
        hiddenColumns={hiddenColumns}
        isChooserOpen={isChooserOpen}
        onSort={onSort}
        onToggleColumn={onToggleColumn}
        sortDirection={sortDirection}
        sortKey={sortKey}
      />

      <div className="surface-grid surface-grid--split">
        <MetricCardButton
          description="Open the source loss detail shell in a safe unavailable state."
          onClick={() => onOpenModal("leadlost")}
          title="Lead Lost Details"
          tone="red"
        />
        <MetricCardButton
          description="Open the source lead-source shell in a safe unavailable state."
          onClick={() => onOpenModal("leadsource")}
          title="Lead Source"
        />
      </div>
    </>
  );
}

function OppPanel({
  onOpenModal,
}: {
  onOpenModal: (key: keyof typeof CONVERSION_MODAL_REGISTRY) => void;
}) {
  return (
    <>
      <SectionTitle title="OPP conversion report" />
      <div className="surface-grid surface-grid--metrics">
        {[
          "OPD Billed",
          "Rx Issued",
          "Filled In-house",
          "OP to OPP %",
          "Filled Outside",
        ].map((title, index) => (
          <ReadOnlyMetricCard
            key={title}
            description="Governed OPP metrics are not connected in this worktree."
            title={title}
            tone={
              index === 1 || index === 2
                ? "teal"
                : index === 3
                  ? "amber"
                  : index === 4
                    ? "red"
                    : "default"
            }
          />
        ))}
      </div>

      <div className="surface-inline-card">
        <div>
          <p className="surface-inline-card__eyebrow">Pharmacy Actuals</p>
          <h4>HIS</h4>
          <p>
            Pharmacy revenue, average basket, and leakage rows are not
            connected.
          </p>
        </div>
        <button type="button" onClick={() => onOpenModal("oppleak")}>
          Why scripts leak outside
        </button>
      </div>

      <div className="surface-grid surface-grid--split">
        <article className="surface-chart-card">
          <h3>In-house vs Outside fulfilment</h3>
          <EmptyState
            description="Fulfilment breakdown is not connected in this worktree."
            title="No data"
          />
        </article>
        <article className="surface-chart-card">
          <h3>OP to OPP % by department</h3>
          <EmptyState
            description="Department fulfilment breakdown is not connected in this worktree."
            title="No data"
          />
        </article>
      </div>
    </>
  );
}

function ServicePlaceholder({ label }: { label: string }) {
  return (
    <article className="surface-chart-card">
      <h3>{label}</h3>
      <EmptyState
        description="The v20 layout is preserved, but the selected service dataset is not connected in this worktree."
        title="No data"
      />
    </article>
  );
}

export function ConversionSurface({ state }: { state: ShellUrlState }) {
  void state;
  const [mode, setMode] = useState<FeatureViewMode>("pit");
  const [activeTab, setActiveTab] = useState<ConversionTabKey>("admission");
  const [hiddenColumns, setHiddenColumns] = useState(
    createInitialConversionColumnsState,
  );
  const [sortState, setSortState] = useState(createInitialConversionSortState);
  const [isChooserOpen, setIsChooserOpen] = useState(false);
  const [modalKey, setModalKey] = useState<
    keyof typeof CONVERSION_MODAL_REGISTRY | null
  >(null);

  const modal = modalKey ? CONVERSION_MODAL_REGISTRY[modalKey] : null;

  const content = (() => {
    switch (activeTab) {
      case "admission":
        return (
          <AdmissionPanel
            hiddenColumns={hiddenColumns}
            isChooserOpen={isChooserOpen}
            mode={mode}
            onModeChange={setMode}
            onOpenModal={setModalKey}
            onSort={(column) =>
              setSortState((current) => toggleSortDirection(current, column))
            }
            onToggleChooser={() => setIsChooserOpen((open) => !open)}
            onToggleColumn={(column) =>
              setHiddenColumns((current) =>
                toggleConversionColumn(current, column),
              )
            }
            sortDirection={sortState.direction}
            sortKey={sortState.key}
          />
        );
      case "opp":
        return <OppPanel onOpenModal={setModalKey} />;
      case "service":
        return <ServicePlaceholder label="Service" />;
      case "linac":
        return <ServicePlaceholder label="Conversion - LINAC" />;
      case "pet-ct":
        return <ServicePlaceholder label="Conversion - PET-CT" />;
      case "ct-scan":
        return <ServicePlaceholder label="Conversion - CT-Scan" />;
      case "mri":
        return <ServicePlaceholder label="Conversion - MRI" />;
    }
  })();

  return (
    <section
      className="content-outlet surface-route"
      aria-labelledby="content-title"
    >
      <div
        className="surface-tabs"
        aria-label="Conversion service tabs"
        role="tablist"
      >
        {CONVERSION_TABS.map((tab) => (
          <button
            key={tab.key}
            aria-selected={activeTab === tab.key}
            className={activeTab === tab.key ? "on" : undefined}
            role="tab"
            type="button"
            onClick={() => setActiveTab(tab.key)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {content}
      <SurfaceDialog modal={modal} onClose={() => setModalKey(null)} />
    </section>
  );
}
