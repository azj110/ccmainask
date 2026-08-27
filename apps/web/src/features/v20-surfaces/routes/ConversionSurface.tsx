import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ShellUrlState } from "../../../shell/types.js";
import {
  CONVERSION_TEMPLATE_PLACEHOLDER,
  OPP_FULFILMENT_OPTIONS,
  createInitialReportsDraft,
  getGovernedDraftScopeKey,
  sanitizeDraftText,
} from "../governed-draft-state.js";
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
  SurfaceFieldset,
  SurfaceInputField,
  SurfaceNotice,
  SurfaceSelectField,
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
  conversionTemplateName,
  mode,
  isChooserOpen,
  hiddenColumns,
  sortKey,
  sortDirection,
  onTemplateNameChange,
  onResetColumnsDraft,
  onOpenModal,
  onToggleChooser,
  onToggleColumn,
  onSort,
  onModeChange,
}: {
  conversionTemplateName: string;
  mode: FeatureViewMode;
  isChooserOpen: boolean;
  hiddenColumns: ReadonlySet<ConversionColumnKey>;
  sortKey: ConversionColumnKey;
  sortDirection: "asc" | "desc";
  onOpenModal: (key: keyof typeof CONVERSION_MODAL_REGISTRY) => void;
  onTemplateNameChange: (value: string) => void;
  onResetColumnsDraft: () => void;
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
        <SurfaceSelectField
          description="Saved view inventory is not configured in this worktree."
          disabled
          id="conv-tpl-sel"
          label="Saved view"
          options={[
            {
              value: "",
              label: CONVERSION_TEMPLATE_PLACEHOLDER,
            },
          ]}
          value=""
        />
        <button disabled type="button">
          Download view (Excel) unavailable
        </button>
        <span className="filterbar-note">Click a column header to sort.</span>
      </div>
      <SurfaceNotice title="Draft only">
        Saved conversion views remain local to this mounted surface.
        <br />
        Governed persistence unavailable.
      </SurfaceNotice>
      <ConversionReportTable
        hiddenColumns={hiddenColumns}
        isChooserOpen={isChooserOpen}
        onSort={onSort}
        onToggleColumn={onToggleColumn}
        sortDirection={sortDirection}
        sortKey={sortKey}
      />
      <div hidden={!isChooserOpen}>
        <SurfaceFieldset
          legend="View draft"
          note="Governed persistence unavailable. Drafts reset on scope change, route change, sign-out, or remount."
        >
          <SurfaceInputField
            description="Draft only. Save remains unavailable."
            id="conv-tpl-name"
            label="Name this view"
            maxLength={40}
            placeholder="Name this view"
            value={conversionTemplateName}
            onChange={onTemplateNameChange}
          />
          <div className="surface-form-field surface-form-field--action">
            <span className="surface-form-field__label">Local reset</span>
            <button type="button" onClick={onResetColumnsDraft}>
              Reset (all columns)
            </button>
            <p className="surface-form-field__description">
              Restores all columns and clears the local view name only. No
              governed persistence.
            </p>
          </div>
          <div className="surface-form-field surface-form-field--action">
            <span className="surface-form-field__label">Governed save</span>
            <button disabled type="button">
              Save view unavailable
            </button>
            <p className="surface-form-field__description">
              Governed persistence unavailable.
            </p>
          </div>
        </SurfaceFieldset>
      </div>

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

export function OppPanel({
  oppDepartment,
  oppFulfilment,
  onOpenModal,
  onDepartmentChange,
  onFulfilmentChange,
}: {
  oppDepartment: string;
  oppFulfilment: string;
  onOpenModal: (key: keyof typeof CONVERSION_MODAL_REGISTRY) => void;
  onDepartmentChange: (value: string) => void;
  onFulfilmentChange: (value: string) => void;
}) {
  return (
    <>
      <SectionTitle title="OPP conversion report" />
      <SurfaceFieldset
        legend="Report filters"
        note="Department inventory is governed elsewhere. Draft filters do not fetch or persist."
      >
        <SurfaceSelectField
          description="Governed department inventory unavailable."
          disabled
          id="opp-dept"
          label="Department"
          options={[{ value: "", label: "All" }]}
          value={oppDepartment}
          onChange={onDepartmentChange}
        />
        <SurfaceSelectField
          description="Draft only. Preview remains schema-only."
          id="opp-ful"
          label="Fulfilment"
          options={[...OPP_FULFILMENT_OPTIONS]}
          value={oppFulfilment}
          onChange={onFulfilmentChange}
        />
      </SurfaceFieldset>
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
  const [mode, setMode] = useState<FeatureViewMode>("pit");
  const [activeTab, setActiveTab] = useState<ConversionTabKey>("admission");
  const [draft, setDraft] = useState(() => createInitialReportsDraft(state));
  const draftScopeKey = getGovernedDraftScopeKey(state);
  const [hiddenColumns, setHiddenColumns] = useState(
    createInitialConversionColumnsState,
  );
  const [sortState, setSortState] = useState(createInitialConversionSortState);
  const [isChooserOpen, setIsChooserOpen] = useState(false);
  const [modalKey, setModalKey] = useState<
    keyof typeof CONVERSION_MODAL_REGISTRY | null
  >(null);
  const tabPrefix = useId();
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const modal = modalKey ? CONVERSION_MODAL_REGISTRY[modalKey] : null;

  useEffect(() => {
    setDraft(createInitialReportsDraft(state));
    setHiddenColumns(createInitialConversionColumnsState());
  }, [draftScopeKey]);

  const content = (() => {
    switch (activeTab) {
      case "admission":
        return (
          <AdmissionPanel
            conversionTemplateName={draft.conversionTemplateName}
            hiddenColumns={hiddenColumns}
            isChooserOpen={isChooserOpen}
            mode={mode}
            onModeChange={setMode}
            onOpenModal={setModalKey}
            onResetColumnsDraft={() => {
              setDraft((current) => ({
                ...current,
                conversionTemplateName: "",
              }));
              setHiddenColumns(createInitialConversionColumnsState());
            }}
            onTemplateNameChange={(value) =>
              setDraft((current) => ({
                ...current,
                conversionTemplateName: sanitizeDraftText(value, 40),
              }))
            }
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
        return (
          <OppPanel
            oppDepartment={draft.oppDepartment}
            oppFulfilment={draft.oppFulfilment}
            onDepartmentChange={(value) =>
              setDraft((current) => ({
                ...current,
                oppDepartment: value,
              }))
            }
            onFulfilmentChange={(value) =>
              setDraft((current) => ({
                ...current,
                oppFulfilment:
                  value as (typeof OPP_FULFILMENT_OPTIONS)[number]["value"],
              }))
            }
            onOpenModal={setModalKey}
          />
        );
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
  const activeTabIndex = CONVERSION_TABS.findIndex(
    (tab) => tab.key === activeTab,
  );

  const focusTab = (key: ConversionTabKey) => {
    if (typeof window === "undefined") {
      queueMicrotask(() => {
        tabRefs.current[key]?.focus();
      });
      return;
    }

    window.requestAnimationFrame(() => {
      tabRefs.current[key]?.focus();
    });
  };

  return (
    <section
      className="content-outlet surface-route"
      aria-labelledby="page-title"
    >
      <div
        className="surface-tabs"
        aria-label="Conversion service tabs"
        role="tablist"
      >
        {CONVERSION_TABS.map((tab) => (
          <button
            key={tab.key}
            ref={(element) => {
              tabRefs.current[tab.key] = element;
            }}
            aria-controls={`${tabPrefix}-${tab.key}-panel`}
            aria-selected={activeTab === tab.key}
            className={activeTab === tab.key ? "on" : undefined}
            id={`${tabPrefix}-${tab.key}-tab`}
            role="tab"
            tabIndex={activeTab === tab.key ? 0 : -1}
            type="button"
            onClick={() => setActiveTab(tab.key)}
            onKeyDown={(event) => {
              let nextKey: ConversionTabKey | null = null;

              if (event.key === "ArrowRight") {
                nextKey =
                  CONVERSION_TABS[(activeTabIndex + 1) % CONVERSION_TABS.length]
                    ?.key ?? null;
              } else if (event.key === "ArrowLeft") {
                nextKey =
                  CONVERSION_TABS[
                    (activeTabIndex - 1 + CONVERSION_TABS.length) %
                      CONVERSION_TABS.length
                  ]?.key ?? null;
              } else if (event.key === "Home") {
                nextKey = CONVERSION_TABS[0]?.key ?? null;
              } else if (event.key === "End") {
                nextKey =
                  CONVERSION_TABS[CONVERSION_TABS.length - 1]?.key ?? null;
              }

              if (!nextKey) {
                return;
              }

              event.preventDefault();
              setActiveTab(nextKey);
              focusTab(nextKey);
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {CONVERSION_TABS.map((tab) => {
        const isActive = activeTab === tab.key;

        return (
          <div
            key={tab.key}
            aria-labelledby={`${tabPrefix}-${tab.key}-tab`}
            hidden={!isActive}
            id={`${tabPrefix}-${tab.key}-panel`}
            role="tabpanel"
            tabIndex={isActive ? 0 : undefined}
          >
            {isActive ? content : null}
          </div>
        );
      })}
      <SurfaceDialog modal={modal} onClose={() => setModalKey(null)} />
    </section>
  );
}
